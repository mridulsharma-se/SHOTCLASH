#!/usr/bin/env python3
from __future__ import annotations
import argparse
from array import array
import hashlib
import json
import math
import random
import struct
import sys
from pathlib import Path
import bpy
from mathutils import Vector
ANIMATION_NAMES = ('SHOTCLASH_Walk_Cycle', 'SHOTCLASH_Idle', 'SHOTCLASH_Run', 'SHOTCLASH_Aim', 'SHOTCLASH_Reload', 'SHOTCLASH_Jump', 'SHOTCLASH_Death')
REQUIRED_BONES = ('root', 'pelvis', 'spine', 'chest', 'neck', 'head', 'clavicle.L', 'upper_arm.L', 'lower_arm.L', 'hand.L', 'clavicle.R', 'upper_arm.R', 'lower_arm.R', 'hand.R', 'weapon_socket.R', 'thigh.L', 'knee.L', 'calf.L', 'ankle.L', 'foot.L', 'thigh.R', 'knee.R', 'calf.R', 'ankle.R', 'foot.R')

def arguments() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', default='client/public/assets/characters')
    parser.add_argument('--preview-dir', default='/tmp/shotclash-character-previews')
    parser.add_argument('--skip-preview', action='store_true')
    return parser.parse_args(argv)

def clear_scene() -> None:
    if bpy.context.object and bpy.context.object.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    for collection in (bpy.data.actions, bpy.data.materials, bpy.data.images, bpy.data.meshes, bpy.data.armatures, bpy.data.cameras, bpy.data.lights):
        for datablock in list(collection):
            if datablock.users == 0:
                collection.remove(datablock)

def apply_modifier(obj, modifier) -> None:
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    obj.select_set(False)

def packed_image(name: str, base: tuple[float, float, float], kind: str, seed: int):
    size = 128
    rng = random.Random(seed)
    pixels = array('f')
    for y in range(size):
        for x in range(size):
            grain = (rng.random() - 0.5) * 0.07
            weave = math.sin(x * 0.61 + math.sin(y * 0.17)) * math.sin(y * 0.53) * 0.018
            if kind == 'color':
                variation = 0.94 + grain + weave
                rgba = tuple((max(0.0, min(1.0, c * variation)) for c in base)) + (1.0,)
            elif kind == 'roughness':
                value = max(0.0, min(1.0, 0.68 + grain * 1.4 + weave))
                rgba = (value, value, value, 1.0)
            else:
                nx = max(0.0, min(1.0, 0.5 + math.sin(x * 0.42) * 0.018 + grain * 0.12))
                ny = max(0.0, min(1.0, 0.5 + math.cos(y * 0.39) * 0.018 + weave * 0.12))
                rgba = (nx, ny, 0.998, 1.0)
            pixels.extend(rgba)
    image = bpy.data.images.new(name, width=size, height=size, alpha=True)
    image.pixels.foreach_set(pixels)
    image.pack()
    return image

def make_material(name: str, base_color: tuple[float, float, float], metallic: float, roughness: float, seed: int, emission: float=0.0):
    material = bpy.data.materials.new(name)
    material.diffuse_color = (*base_color, 1.0)
    material.use_nodes = True
    nodes = material.node_tree.nodes
    links = material.node_tree.links
    shader = nodes.get('Principled BSDF')
    shader.inputs['Metallic'].default_value = metallic
    shader.inputs['Roughness'].default_value = roughness
    color_image = packed_image(name + '_BaseColor', base_color, 'color', seed)
    rough_image = packed_image(name + '_Roughness', base_color, 'roughness', seed + 1)
    normal_image = packed_image(name + '_Normal', base_color, 'normal', seed + 2)
    texcoord = nodes.new('ShaderNodeTexCoord')
    color_tex = nodes.new('ShaderNodeTexImage')
    color_tex.image = color_image
    color_tex.label = 'Packed base colour'
    links.new(texcoord.outputs['UV'], color_tex.inputs['Vector'])
    links.new(color_tex.outputs['Color'], shader.inputs['Base Color'])
    rough_tex = nodes.new('ShaderNodeTexImage')
    rough_tex.image = rough_image
    rough_tex.image.colorspace_settings.name = 'Non-Color'
    links.new(texcoord.outputs['UV'], rough_tex.inputs['Vector'])
    links.new(rough_tex.outputs['Color'], shader.inputs['Roughness'])
    normal_tex = nodes.new('ShaderNodeTexImage')
    normal_tex.image = normal_image
    normal_tex.image.colorspace_settings.name = 'Non-Color'
    links.new(texcoord.outputs['UV'], normal_tex.inputs['Vector'])
    normal_map = nodes.new('ShaderNodeNormalMap')
    links.new(normal_tex.outputs['Color'], normal_map.inputs['Color'])
    links.new(normal_map.outputs['Normal'], shader.inputs['Normal'])
    if emission > 0:
        if 'Emission Color' in shader.inputs:
            shader.inputs['Emission Color'].default_value = (*base_color, 1.0)
            shader.inputs['Emission Strength'].default_value = emission
        elif 'Emission' in shader.inputs:
            shader.inputs['Emission'].default_value = (*base_color, 1.0)
    return material

def create_rig(team: str):
    bpy.ops.object.armature_add(enter_editmode=True, location=(0, 0, 0))
    rig = bpy.context.object
    rig.name = f'SHOTCLASH_{team.upper()}_OPERATIVE_RIG'
    rig.data.name = rig.name + '_Skeleton'
    edit = rig.data.edit_bones
    root = edit[0]
    root.name = 'root'
    root.head, root.tail = (0, 0, 0.02), (0, 0, 0.22)
    def bone(name, head, tail, parent, connected=False):
        item = edit.new(name)
        item.head, item.tail = head, tail
        item.parent = parent
        item.use_connect = connected
        return item
    pelvis = bone('pelvis', (0, 0, 0.83), (0, 0, 1.02), root)
    spine = bone('spine', (0, 0, 1.02), (0, 0, 1.32), pelvis, True)
    chest = bone('chest', (0, 0, 1.32), (0, 0, 1.51), spine, True)
    neck = bone('neck', (0, 0, 1.51), (0, 0, 1.63), chest, True)
    bone('head', (0, 0, 1.63), (0, 0, 1.82), neck, True)
    for side, sign in (('L', -1), ('R', 1)):
        clavicle = bone(f'clavicle.{side}', (sign * 0.025, 0, 1.46), (sign * 0.285, 0, 1.43), chest)
        upper = bone(f'upper_arm.{side}', (sign * 0.285, 0, 1.43), (sign * 0.405, -0.005, 1.14), clavicle, True)
        lower = bone(f'lower_arm.{side}', (sign * 0.405, -0.005, 1.14), (sign * 0.39, -0.045, 0.91), upper, True)
        hand = bone(f'hand.{side}', (sign * 0.39, -0.045, 0.91), (sign * 0.39, -0.15, 0.83), lower, True)
        if side == 'R':
            bone('weapon_socket.R', (0.39, -0.15, 0.86), (0.39, -0.43, 0.86), hand)
        thigh = bone(f'thigh.{side}', (sign * 0.135, 0, 0.94), (sign * 0.15, 0, 0.55), pelvis)
        knee = bone(f'knee.{side}', (sign * 0.15, 0, 0.55), (sign * 0.15, 0, 0.46), thigh, True)
        calf = bone(f'calf.{side}', (sign * 0.15, 0, 0.46), (sign * 0.15, -0.01, 0.17), knee, True)
        ankle = bone(f'ankle.{side}', (sign * 0.15, -0.01, 0.17), (sign * 0.15, -0.07, 0.105), calf, True)
        bone(f'foot.{side}', (sign * 0.15, -0.07, 0.105), (sign * 0.15, -0.34, 0.075), ankle, True)
    bpy.ops.object.mode_set(mode='OBJECT')
    rig.show_in_front = False
    rig.data.display_type = 'OCTAHEDRAL'
    for pose_bone in rig.pose.bones:
        pose_bone.rotation_mode = 'XYZ'
    return rig

def bind_mesh(obj, rig, bone_name: str, material):
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    obj.select_set(False)
    obj.data.materials.append(material)
    if not obj.data.uv_layers:
        obj.data.uv_layers.new(name='UVMap')
    group = obj.vertex_groups.new(name=bone_name)
    group.add(list(range(len(obj.data.vertices))), 1.0, 'REPLACE')
    armature = obj.modifiers.new('SHOTCLASH Skin', 'ARMATURE')
    armature.object = rig
    obj.parent = rig
    obj.matrix_parent_inverse = rig.matrix_world.inverted()
    obj.select_set(False)
    return obj

def bevel_and_normals(obj, width: float=0.018, segments: int=2):
    if width > 0:
        bevel = obj.modifiers.new('Machined edge radii', 'BEVEL')
        bevel.width = width
        bevel.segments = segments
        bevel.profile = 0.5
    normals = obj.modifiers.new('Hard-surface normals', 'WEIGHTED_NORMAL')
    normals.keep_sharp = True
    for modifier in list(obj.modifiers):
        if modifier.type != 'ARMATURE':
            apply_modifier(obj, modifier)
    return obj

def box(name, dims, loc, material, rig, bone_name, bevel=0.018, rotation=None):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = dims
    if rotation:
        obj.rotation_euler = rotation
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    bevel_and_normals(obj, bevel)
    return bind_mesh(obj, rig, bone_name, material)

def sphere(name, loc, scale, material, rig, bone_name, segments=20, rings=12):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segments, ring_count=rings, radius=1, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    for polygon in obj.data.polygons:
        polygon.use_smooth = True
    return bind_mesh(obj, rig, bone_name, material)

def cylinder_between(name, start, end, radius, material, rig, bone_name, vertices=12, bevel=0.006, radius_end=None):
    start_v, end_v = Vector(start), Vector(end)
    direction = end_v - start_v
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=direction.length, location=(start_v + end_v) * 0.5)
    obj = bpy.context.object
    obj.name = name
    obj.rotation_mode = 'QUATERNION'
    obj.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(direction.normalized())
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    if radius_end is not None:
        pass
    bevel_and_normals(obj, bevel, 2)
    return bind_mesh(obj, rig, bone_name, material)

def polygon_badge(name, vertices, material, rig, bone_name, thickness=0.018):
    count = len(vertices)
    verts = [(x, y, z) for x, y, z in vertices]
    verts += [(x, y + thickness, z) for x, y, z in vertices]
    faces = [tuple(range(count)), tuple(range(count, count * 2))]
    for i in range(count):
        j = (i + 1) % count
        faces.append((i, j, j + count, i + count))
    mesh = bpy.data.meshes.new(name + 'Mesh')
    mesh.from_pydata(verts, [], faces)
    mesh.materials.append(material)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bevel_and_normals(obj, 0.006, 2)
    return bind_mesh(obj, rig, bone_name, material)

def screw(name, loc, material, rig, bone_name, radius=0.012):
    bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=radius, depth=0.008, location=loc, rotation=(math.pi / 2, 0, 0))
    obj = bpy.context.object
    obj.name = name
    bevel_and_normals(obj, 0.002, 1)
    return bind_mesh(obj, rig, bone_name, material)

def add_strap(name, a, b, width, material, rig, bone_name):
    start, end = (Vector(a), Vector(b))
    direction = end - start
    bpy.ops.mesh.primitive_cube_add(size=1, location=(start + end) * 0.5)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = (width, 0.025, direction.length)
    obj.rotation_mode = 'QUATERNION'
    obj.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(direction.normalized())
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    bevel_and_normals(obj, 0.008, 2)
    return bind_mesh(obj, rig, bone_name, material)

def build_character(team: str):
    red = team == 'red'
    team_name = 'SHOTCLASH RED OPERATIVE' if red else 'SHOTCLASH BLUE OPERATIVE'
    palette = {'graphite': (0.035, 0.052, 0.065), 'fabric': (0.075, 0.09, 0.1), 'steel': (0.2, 0.245, 0.26), 'team': (0.28, 0.075, 0.062) if red else (0.045, 0.105, 0.19), 'accent': (1.0, 0.17, 0.055) if red else (0.035, 0.62, 0.94), 'visor': (0.012, 0.075, 0.09), 'rubber': (0.018, 0.025, 0.029)}
    mats = {key: make_material(f'SC_{team.upper()}_{key.upper()}', color, 0.72 if key == 'steel' else (0.42 if key in ('graphite', 'team') else 0.12), 0.34 if key == 'steel' else 0.62, seed=(100 if red else 200) + i * 11, emission=1.8 if key == 'accent' else 0.0) for i, (key, color) in enumerate(palette.items())}
    rig = create_rig(team)
    g, f, s, t, a, v, r = (mats[k] for k in ('graphite', 'fabric', 'steel', 'team', 'accent', 'visor', 'rubber'))
    box('Undersuit torso', (0.49, 0.3, 0.55), (0, 0.015, 1.285), f, rig, 'spine', 0.07)
    box('Pelvic armour shell', (0.45, 0.29, 0.22), (0, 0.012, 0.94), g, rig, 'pelvis', 0.045)
    box('Chest carrier plate', (0.47, 0.075, 0.36), (0, -0.166, 1.335), g, rig, 'chest', 0.045)
    box('Upper chest left plate', (0.205, 0.045, 0.205), (-0.112, -0.211, 1.39), t, rig, 'chest', 0.025)
    box('Upper chest right plate', (0.205, 0.045, 0.205), (0.112, -0.211, 1.39), t, rig, 'chest', 0.025)
    box('Lower abdominal plate A', (0.39, 0.052, 0.105), (0, -0.185, 1.17), s, rig, 'spine', 0.018)
    box('Lower abdominal plate B', (0.34, 0.048, 0.085), (0, -0.187, 1.075), g, rig, 'spine', 0.016)
    box('Chest centre spine', (0.065, 0.045, 0.27), (0, -0.246, 1.335), s, rig, 'chest', 0.012)
    box('Tactical data module', (0.12, 0.055, 0.095), (0, -0.25, 1.255), f, rig, 'chest', 0.012)
    for z in (1.215, 1.25, 1.285):
        box('Data module indicator', (0.064, 0.009, 0.009), (0, -0.282, z), a, rig, 'chest', 0.003)
    for x in (-0.17, 0.17):
        screw('Chest plate fastener', (x, -0.24, 1.47), s, rig, 'chest', 0.012)
        box('Rib side guard', (0.055, 0.11, 0.25), (x * 1.35, 0.005, 1.3), g, rig, 'spine', 0.018)
    box('Tactical backpack chassis', (0.34, 0.18, 0.39), (0, 0.205, 1.285), g, rig, 'chest', 0.04)
    box('Backpack upper lid', (0.3, 0.055, 0.12), (0, 0.3, 1.43), t, rig, 'chest', 0.022)
    box('Backpack lower pouch', (0.28, 0.065, 0.14), (0, 0.3, 1.19), f, rig, 'chest', 0.025)
    for x in (-0.19, 0.19):
        cylinder_between('Pack side canister', (x, 0.18, 1.18), (x, 0.18, 1.42), 0.045, s, rig, 'chest', 12)
        box('Pack strap anchor', (0.045, 0.04, 0.075), (x * 0.78, -0.13, 1.48), s, rig, 'chest', 0.009)
    add_strap('Left shoulder harness', (-0.22, -0.17, 1.48), (-0.11, -0.18, 1.02), 0.052, f, rig, 'chest')
    add_strap('Right shoulder harness', (0.22, -0.17, 1.48), (0.11, -0.18, 1.02), 0.052, f, rig, 'chest')
    box('Shoulder radio', (0.085, 0.07, 0.13), (0.09, -0.222, 1.49), g, rig, 'chest', 0.012)
    cylinder_between('Radio antenna', (0.13, -0.2, 1.5), (0.15, -0.2, 1.68), 0.006, s, rig, 'chest', 8, 0.002)
    sphere('Helmet inner shell', (0, 0, 1.705), (0.205, 0.19, 0.205), f, rig, 'head')
    sphere('Helmet ballistic crown', (0, 0.005, 1.755), (0.235, 0.205, 0.145), g, rig, 'head', 24, 16)
    box('Helmet brow rail', (0.35, 0.045, 0.045), (0, -0.177, 1.735), s, rig, 'head', 0.012)
    box('Protective panoramic visor', (0.34, 0.032, 0.105), (0, -0.184, 1.685), v, rig, 'head', 0.035)
    box('Visor lower seal', (0.29, 0.025, 0.025), (0, -0.191, 1.625), r, rig, 'head', 0.009)
    for x in (-0.205, 0.205):
        sphere('Helmet ear protection', (x, 0.005, 1.69), (0.052, 0.095, 0.075), s, rig, 'head')
        box('Helmet rail', (0.035, 0.18, 0.035), (x * 0.91, -0.005, 1.73), g, rig, 'head', 0.009)
        box('Helmet ID lamp', (0.032, 0.025, 0.025), (x * 0.92, -0.13, 1.78), a, rig, 'head', 0.006)
        screw('Helmet rail screw', (x * 0.9, -0.08, 1.7), s, rig, 'head', 0.009)
    box('Helmet NVG mount', (0.095, 0.065, 0.052), (0, -0.202, 1.82), s, rig, 'head', 0.012)
    box('Helmet team stripe', (0.06, 0.018, 0.1), (0, -0.05, 1.84), t, rig, 'head', 0.008)
    for side, sign in (('L', -1), ('R', 1)):
        shoulder = (sign * 0.335, -0.005, 1.425)
        sphere(f'Shoulder joint {side}', shoulder, (0.13, 0.13, 0.13), f, rig, f'clavicle.{side}')
        sphere(f'Shoulder armour {side}', (sign * 0.355, -0.015, 1.445), (0.155, 0.145, 0.105), t, rig, f'clavicle.{side}')
        box(f'Shoulder outer cap {side}', (0.13, 0.045, 0.1), (sign * 0.39, -0.135, 1.445), g, rig, f'clavicle.{side}', 0.018)
        cylinder_between(f'Upper arm soft armour {side}', (sign * 0.335, 0.0, 1.39), (sign * 0.405, -0.005, 1.15), 0.087, f, rig, f'upper_arm.{side}', 16, 0.012)
        box(f'Bicep plate {side}', (0.13, 0.055, 0.18), (sign * 0.39, -0.087, 1.285), g, rig, f'upper_arm.{side}', 0.022)
        sphere(f'Elbow articulation {side}', (sign * 0.405, -0.015, 1.13), (0.083, 0.09, 0.075), r, rig, f'lower_arm.{side}')
        cylinder_between(f'Forearm undersuit {side}', (sign * 0.405, -0.01, 1.12), (sign * 0.39, -0.045, 0.92), 0.072, f, rig, f'lower_arm.{side}', 16, 0.009)
        box(f'Forearm hard guard {side}', (0.13, 0.055, 0.18), (sign * 0.405, -0.093, 1.035), s, rig, f'lower_arm.{side}', 0.025)
        box(f'Wrist cuff {side}', (0.145, 0.13, 0.045), (sign * 0.39, -0.055, 0.915), g, rig, f'lower_arm.{side}', 0.012)
        sphere(f'Glove palm {side}', (sign * 0.39, -0.105, 0.865), (0.075, 0.07, 0.052), r, rig, f'hand.{side}')
        for finger in range(4):
            fx = sign * (0.35 + finger * 0.026)
            cylinder_between(f'Glove finger {side} {finger}', (fx, -0.13, 0.86), (fx, -0.185, 0.835), 0.012, r, rig, f'hand.{side}', 8, 0.002)
        cylinder_between(f'Glove thumb {side}', (sign * 0.33, -0.1, 0.87), (sign * 0.315, -0.155, 0.84), 0.014, r, rig, f'hand.{side}', 8, 0.002)
        box(f'Knee-side arm strap {side}', (0.14, 0.03, 0.025), (sign * 0.405, -0.09, 1.1), t, rig, f'lower_arm.{side}', 0.006)
    if red:
        polygon_badge('RED shoulder chevron', [(-0.46, -0.165, 1.47), (-0.34, -0.17, 1.47), (-0.4, -0.17, 1.405), (-0.46, -0.165, 1.47)], a, rig, 'clavicle.L')
        box('RED chest slash upper', (0.025, 0.016, 0.16), (0.16, -0.249, 1.37), a, rig, 'chest', 0.005, (0, 0, -0.28))
        box('RED chest slash lower', (0.025, 0.016, 0.11), (0.13, -0.249, 1.25), a, rig, 'chest', 0.005, (0, 0, -0.28))
        for z in (1.39, 1.34, 1.29):
            box('RED shoulder ID dash', (0.065, 0.018, 0.012), (-0.39, -0.178, z), a, rig, 'clavicle.L', 0.003)
    else:
        polygon_badge('BLUE shoulder shield', [(0.31, -0.165, 1.49), (0.45, -0.165, 1.49), (0.445, -0.165, 1.405), (0.38, -0.165, 1.375), (0.315, -0.165, 1.405)], a, rig, 'clavicle.R')
        for z in (1.455, 1.425, 1.395):
            box('BLUE shield luminous bar', (0.072, 0.014, 0.012), (0.38, -0.187, z), a, rig, 'clavicle.R', 0.003)
        box('BLUE chest slash', (0.028, 0.016, 0.25), (-0.16, -0.249, 1.34), a, rig, 'chest', 0.005, (0, 0, 0.24))
        box('BLUE shoulder light', (0.075, 0.02, 0.022), (0.39, -0.177, 1.51), a, rig, 'clavicle.R', 0.006)
    box('Load-bearing belt', (0.5, 0.32, 0.075), (0, 0, 0.995), r, rig, 'pelvis', 0.025)
    box('Belt front buckle', (0.105, 0.035, 0.07), (0, -0.177, 0.995), s, rig, 'pelvis', 0.012)
    box('Buckle inset', (0.045, 0.012, 0.035), (0, -0.199, 0.995), a, rig, 'pelvis', 0.005)
    for x in (-0.205, -0.12, 0.12, 0.205):
        box('Utility belt pouch', (0.075, 0.1, 0.12), (x, -0.11, 0.965), g, rig, 'pelvis', 0.016)
        box('Pouch flap', (0.077, 0.018, 0.035), (x, -0.17, 1.005), t, rig, 'pelvis', 0.006)
    box('Right thigh holster', (0.13, 0.13, 0.22), (0.22, -0.045, 0.7), g, rig, 'thigh.R', 0.022, (0, -0.1, 0))
    box('Holster retention strap', (0.145, 0.035, 0.035), (0.22, -0.12, 0.74), s, rig, 'thigh.R', 0.007)
    for side, sign in (('L', -1), ('R', 1)):
        hip = (sign * 0.15, 0.0, 0.75)
        knee_point = (sign * 0.15, 0.0, 0.5)
        shin_start = (sign * 0.15, 0.0, 0.45)
        ankle_point = (sign * 0.15, -0.015, 0.16)
        cylinder_between(f'Tactical trouser thigh {side}', hip, knee_point, 0.105, f, rig, f'thigh.{side}', 16, 0.012)
        sphere(f'Knee joint pad base {side}', (sign * 0.15, -0.015, 0.49), (0.102, 0.1, 0.095), r, rig, f'knee.{side}')
        box(f'Knee protection shell {side}', (0.16, 0.07, 0.15), (sign * 0.15, -0.088, 0.49), g, rig, f'knee.{side}', 0.03)
        box(f'Knee centre insert {side}', (0.075, 0.02, 0.075), (sign * 0.15, -0.129, 0.49), t, rig, f'knee.{side}', 0.012)
        cylinder_between(f'Tactical trouser calf {side}', shin_start, ankle_point, 0.079, f, rig, f'calf.{side}', 16, 0.01)
        box(f'Shin ballistic guard {side}', (0.14, 0.055, 0.22), (sign * 0.15, -0.073, 0.305), g, rig, f'calf.{side}', 0.022)
        box(f'Shin side rail {side}', (0.022, 0.025, 0.19), (sign * 0.21, -0.075, 0.31), t, rig, f'calf.{side}', 0.006)
        box(f'Ankle gaiter {side}', (0.16, 0.16, 0.065), (sign * 0.15, -0.025, 0.145), r, rig, f'ankle.{side}', 0.014)
        box(f'Boot upper {side}', (0.18, 0.25, 0.16), (sign * 0.15, -0.045, 0.115), g, rig, f'foot.{side}', 0.025)
        box(f'Boot toe cap {side}', (0.18, 0.13, 0.085), (sign * 0.15, -0.18, 0.095), s, rig, f'foot.{side}', 0.025)
        box(f'Boot outsole {side}', (0.205, 0.37, 0.045), (sign * 0.15, -0.13, 0.045), r, rig, f'foot.{side}', 0.012)
        for lace in range(3):
            box(f'Boot lace {side}', (0.095, 0.012, 0.008), (sign * 0.15, -0.11 - lace * 0.035, 0.18), s, rig, f'foot.{side}', 0.002)
        for xoff in (-0.055, 0.055):
            screw('Knee plate fastener', (sign * 0.15 + xoff, -0.128, 0.49), s, rig, f'knee.{side}', 0.008)
    box('Backpack team panel', (0.17, 0.018, 0.1), (0, 0.304, 1.3), t, rig, 'chest', 0.012)
    box('Backpack locator light', (0.09, 0.012, 0.018), (0, 0.317, 1.3), a, rig, 'chest', 0.004)
    mesh_objects = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
    for obj in mesh_objects:
        for modifier in list(obj.modifiers):
            if modifier.type != 'ARMATURE':
                apply_modifier(obj, modifier)
    bpy.ops.object.select_all(action='DESELECT')
    for obj in mesh_objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = mesh_objects[0]
    bpy.ops.object.join()
    body = bpy.context.object
    body.name = f'SHOTCLASH_{team.upper()}_OPERATIVE_MESH'
    body.parent = rig
    arm_mod = next((m for m in body.modifiers if m.type == 'ARMATURE'), None)
    if arm_mod is None:
        arm_mod = body.modifiers.new('SHOTCLASH Skin', 'ARMATURE')
    arm_mod.object = rig
    body.data.validate(verbose=True)
    body.data.update()
    create_animations(rig)
    return (rig, body, team_name)

def pose_values(rig, values):
    for pose_bone in rig.pose.bones:
        pose_bone.rotation_euler = (0.0, 0.0, 0.0)
        pose_bone.location = (0.0, 0.0, 0.0)
    for bone_name, rotation in values.items():
        rig.pose.bones[bone_name].rotation_euler = rotation

def add_clip(rig, name, keyed_poses):
    animation_data = rig.animation_data_create()
    action = bpy.data.actions.new(name)
    animation_data.action = action
    for frame, values in keyed_poses:
        bpy.context.scene.frame_set(frame)
        pose_values(rig, values)
        for pose_bone in rig.pose.bones:
            pose_bone.keyframe_insert(data_path='rotation_euler', frame=frame, group=pose_bone.name)
    for fcurve in action.fcurves:
        for point in fcurve.keyframe_points:
            point.interpolation = 'BEZIER'
    track = animation_data.nla_tracks.new()
    track.name = name
    strip = track.strips.new(name, int(action.frame_range[0]), action)
    strip.name = name
    strip.blend_type = 'REPLACE'
    strip.extrapolation = 'NOTHING'
    animation_data.action = None

def create_animations(rig):
    walk = []
    for frame, phase in ((1, 0), (13, math.pi / 2), (25, math.pi), (37, 3 * math.pi / 2), (49, 2 * math.pi)):
        swing = math.sin(phase) * 0.34
        lift_l = max(0.0, -math.sin(phase)) * 0.4
        lift_r = max(0.0, math.sin(phase)) * 0.4
        walk.append((frame, {'thigh.L': (swing, 0, 0), 'thigh.R': (-swing, 0, 0), 'knee.L': (lift_l, 0, 0), 'knee.R': (lift_r, 0, 0), 'foot.L': (-swing * 0.48 - lift_l * 0.45, 0, 0), 'foot.R': (swing * 0.48 - lift_r * 0.45, 0, 0), 'upper_arm.L': (-swing * 0.72, 0, 0), 'upper_arm.R': (swing * 0.72, 0, 0), 'lower_arm.L': (-0.12, 0, 0), 'lower_arm.R': (-0.12, 0, 0), 'spine': (0, 0, -math.sin(phase) * 0.025)}))
    add_clip(rig, 'SHOTCLASH_Walk_Cycle', walk)
    add_clip(rig, 'SHOTCLASH_Idle', [(1, {}), (13, {'chest': (0.012, 0, 0), 'head': (0, 0, 0.012)}), (25, {'chest': (0, 0, 0), 'head': (0, 0, 0)}), (37, {'chest': (-0.012, 0, 0), 'head': (0, 0, -0.012)}), (49, {})])
    run = []
    for frame, phase in ((1, 0), (7, math.pi / 2), (13, math.pi), (19, 3 * math.pi / 2), (25, 2 * math.pi)):
        swing = math.sin(phase) * 0.58
        bend_l = max(0.0, -math.sin(phase)) * 0.78
        bend_r = max(0.0, math.sin(phase)) * 0.78
        run.append((frame, {'thigh.L': (swing, 0, 0), 'thigh.R': (-swing, 0, 0), 'knee.L': (bend_l, 0, 0), 'knee.R': (bend_r, 0, 0), 'foot.L': (-swing * 0.5 - bend_l * 0.45, 0, 0), 'foot.R': (swing * 0.5 - bend_r * 0.45, 0, 0), 'upper_arm.L': (-swing * 0.82, 0, 0), 'upper_arm.R': (swing * 0.82, 0, 0), 'lower_arm.L': (-0.3, 0, 0), 'lower_arm.R': (-0.3, 0, 0), 'spine': (0.035, 0, -math.sin(phase) * 0.04)}))
    add_clip(rig, 'SHOTCLASH_Run', run)
    add_clip(rig, 'SHOTCLASH_Aim', [(1, {}), (8, {'chest': (-0.1, 0, 0), 'clavicle.R': (-0.1, 0, -0.06), 'upper_arm.R': (-0.92, 0, -0.12), 'lower_arm.R': (-0.38, 0, 0), 'hand.R': (0.08, 0, 0), 'clavicle.L': (-0.16, 0, 0.04), 'upper_arm.L': (-0.78, 0, 0.08), 'lower_arm.L': (-0.72, 0, 0), 'hand.L': (0.1, 0, 0)}), (25, {'chest': (-0.1, 0, 0), 'clavicle.R': (-0.1, 0, -0.06), 'upper_arm.R': (-0.92, 0, -0.12), 'lower_arm.R': (-0.38, 0, 0), 'hand.R': (0.08, 0, 0), 'clavicle.L': (-0.16, 0, 0.04), 'upper_arm.L': (-0.78, 0, 0.08), 'lower_arm.L': (-0.72, 0, 0), 'hand.L': (0.1, 0, 0)})])
    add_clip(rig, 'SHOTCLASH_Reload', [(1, {}), (10, {'chest': (-0.06, 0, 0), 'upper_arm.R': (-0.7, 0, -0.18), 'lower_arm.R': (-0.52, 0, 0.08), 'upper_arm.L': (-0.88, 0, 0.12), 'lower_arm.L': (-1.02, 0, 0.05), 'hand.L': (0.15, 0, 0)}), (25, {'chest': (-0.05, 0, 0), 'upper_arm.R': (-0.62, 0, -0.16), 'lower_arm.R': (-0.45, 0, 0.08), 'upper_arm.L': (-0.72, 0, 0.12), 'lower_arm.L': (-0.65, 0, 0.05), 'hand.L': (0.1, 0, 0)}), (38, {'chest': (-0.02, 0, 0), 'upper_arm.R': (-0.25, 0, -0.05), 'lower_arm.R': (-0.2, 0, 0), 'upper_arm.L': (-0.3, 0, 0.04), 'lower_arm.L': (-0.28, 0, 0)}), (49, {})])
    add_clip(rig, 'SHOTCLASH_Jump', [(1, {}), (6, {'thigh.L': (-0.52, 0, 0), 'thigh.R': (-0.52, 0, 0), 'knee.L': (0.9, 0, 0), 'knee.R': (0.9, 0, 0), 'upper_arm.L': (-0.45, 0, -0.12), 'upper_arm.R': (-0.45, 0, 0.12), 'chest': (-0.05, 0, 0)}), (13, {'thigh.L': (-0.18, 0, 0), 'thigh.R': (-0.18, 0, 0), 'knee.L': (0.35, 0, 0), 'knee.R': (0.35, 0, 0), 'upper_arm.L': (-0.65, 0, -0.18), 'upper_arm.R': (-0.65, 0, 0.18)}), (19, {'thigh.L': (0.2, 0, 0), 'thigh.R': (0.2, 0, 0), 'knee.L': (0.08, 0, 0), 'knee.R': (0.08, 0, 0), 'upper_arm.L': (-0.25, 0, -0.1), 'upper_arm.R': (-0.25, 0, 0.1)}), (25, {})])
    add_clip(rig, 'SHOTCLASH_Death', [(1, {}), (12, {'chest': (0.28, 0, 0.1), 'spine': (0.1, 0, 0.08), 'upper_arm.L': (-0.55, 0, -0.55), 'upper_arm.R': (0.3, 0, 0.42), 'lower_arm.L': (-0.3, 0, 0), 'lower_arm.R': (-0.2, 0, 0), 'thigh.L': (0.24, 0, 0), 'thigh.R': (-0.28, 0, 0), 'knee.L': (0.52, 0, 0), 'knee.R': (0.22, 0, 0)}), (25, {'chest': (0.7, 0, 0.22), 'spine': (0.22, 0, 0.14), 'upper_arm.L': (-0.82, 0, -0.68), 'upper_arm.R': (0.55, 0, 0.6), 'lower_arm.L': (-0.4, 0, 0), 'lower_arm.R': (-0.35, 0, 0), 'thigh.L': (0.55, 0, 0), 'thigh.R': (-0.48, 0, 0), 'knee.L': (0.95, 0, 0), 'knee.R': (0.72, 0, 0), 'head': (0.16, 0, 0.2)}), (49, {'chest': (0.7, 0, 0.22), 'spine': (0.22, 0, 0.14), 'upper_arm.L': (-0.82, 0, -0.68), 'upper_arm.R': (0.55, 0, 0.6), 'lower_arm.L': (-0.4, 0, 0), 'lower_arm.R': (-0.35, 0, 0), 'thigh.L': (0.55, 0, 0), 'thigh.R': (-0.48, 0, 0), 'knee.L': (0.95, 0, 0), 'knee.R': (0.72, 0, 0), 'head': (0.16, 0, 0.2)})])

def glb_json(path: Path):
    with path.open('rb') as handle:
        magic, version, total_length = struct.unpack('<4sII', handle.read(12))
        if magic != b'glTF' or version != 2:
            raise RuntimeError(f'{path.name}: invalid GLB header')
        chunk_length, chunk_type = struct.unpack('<II', handle.read(8))
        if chunk_type != 0x4e4f534a:
            raise RuntimeError(f'{path.name}: missing JSON chunk')
        return json.loads(handle.read(chunk_length).decode('utf-8'))

def world_bounds(mesh_objects):
    points = []
    for obj in mesh_objects:
        for corner in obj.bound_box:
            points.append(obj.matrix_world @ Vector(corner))
    if not points:
        raise RuntimeError('No mesh bounds found in exported character')
    return (min((p.z for p in points)), max((p.z for p in points)))

def triangle_count(mesh_objects):
    total = 0
    for obj in mesh_objects:
        evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
        mesh = evaluated.to_mesh()
        mesh.calc_loop_triangles()
        total += len(mesh.loop_triangles)
        evaluated.to_mesh_clear()
    return total

def render_preview(path: Path, preview_path: Path):
    bpy.ops.object.select_all(action='DESELECT')
    mesh_objects = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
    armatures = [obj for obj in bpy.context.scene.objects if obj.type == 'ARMATURE']
    if not mesh_objects or not armatures:
        raise RuntimeError(f'{path.name}: cannot render missing mesh or armature')
    bpy.ops.mesh.primitive_plane_add(size=200, location=(0, 0, 0))
    floor = bpy.context.object
    floor.name = 'Preview floor (not exported)'
    floor_mat = bpy.data.materials.new('Preview charcoal floor')
    floor_mat.diffuse_color = (0.025, 0.032, 0.04, 1)
    floor.data.materials.append(floor_mat)
    def area_light(name, loc, energy, size):
        data = bpy.data.lights.new(name, 'AREA')
        data.energy = energy
        data.shape = 'DISK'
        data.size = size
        obj = bpy.data.objects.new(name, data)
        bpy.context.collection.objects.link(obj)
        obj.location = loc
        obj.rotation_euler = (Vector((0, 0, 0.95)) - obj.location).to_track_quat('-Z', 'Y').to_euler()
    area_light('Preview key', (3.2, -4.2, 4.2), 520, 3.5)
    area_light('Preview fill', (-3.5, -2.2, 2.5), 330, 3.0)
    area_light('Preview rim', (0.5, 2.5, 3.4), 620, 2.8)
    camera_data = bpy.data.cameras.new('Character inspection camera')
    camera = bpy.data.objects.new('Character inspection camera', camera_data)
    bpy.context.collection.objects.link(camera)
    camera.location = (2.8, -4.8, 2.35)
    camera.rotation_euler = (Vector((0, 0, 0.93)) - camera.location).to_track_quat('-Z', 'Y').to_euler()
    camera_data.lens = 58
    bpy.context.scene.camera = camera
    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_EEVEE_NEXT'
    scene.render.resolution_x = 900
    scene.render.resolution_y = 900
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.render.film_transparent = False
    scene.world.color = (0.018, 0.022, 0.03)
    scene.render.filepath = str(preview_path)
    bpy.ops.render.render(write_still=True)

def validate_export(path: Path, preview_path: Path | None):
    document = glb_json(path)
    animation_names = [item.get('name', '') for item in document.get('animations', [])]
    missing_animations = [name for name in ANIMATION_NAMES if name not in animation_names]
    if missing_animations:
        raise RuntimeError(f'{path.name}: missing exported animations {missing_animations}; found {animation_names}')
    if animation_names[:len(ANIMATION_NAMES)] != list(ANIMATION_NAMES):
        raise RuntimeError(f'{path.name}: walk cycle must be first and clip order must be stable; found {animation_names}')
    nodes = document.get('nodes', [])
    root_index = next((i for i, node in enumerate(nodes) if node.get('name') == 'root'), None)
    if root_index is None:
        raise RuntimeError(f'{path.name}: root bone was not exported')
    for animation in document.get('animations', []):
        for channel in animation.get('channels', []):
            target = channel.get('target', {})
            if target.get('node') == root_index and target.get('path') == 'translation':
                raise RuntimeError(f'{path.name}: root-motion translation found in {animation.get("name", "unnamed clip")}')
    node_names = {node.get('name', '') for node in nodes}
    missing_bones = [name for name in REQUIRED_BONES if name not in node_names]
    if missing_bones:
        raise RuntimeError(f'{path.name}: missing exported rig bones {missing_bones}')
    if not document.get('skins'):
        raise RuntimeError(f'{path.name}: no skin/skeleton exported')
    if len(document.get('textures', [])) < 3:
        raise RuntimeError(f'{path.name}: expected embedded PBR textures, found {len(document.get("textures", []))}')
    if any('uri' in image for image in document.get('images', [])):
        raise RuntimeError(f'{path.name}: external texture URI found; GLB textures must be embedded')
    if not document.get('materials'):
        raise RuntimeError(f'{path.name}: no PBR materials exported')
    clear_scene()
    bpy.ops.import_scene.gltf(filepath=str(path))
    armatures = [obj for obj in bpy.context.scene.objects if obj.type == 'ARMATURE']
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
    if len(armatures) != 1:
        raise RuntimeError(f'{path.name}: expected one imported armature, got {len(armatures)}')
    imported_bones = set(armatures[0].data.bones.keys())
    if not set(REQUIRED_BONES).issubset(imported_bones):
        raise RuntimeError(f'{path.name}: imported skeleton is incomplete')
    if not meshes:
        raise RuntimeError(f'{path.name}: no imported skinned mesh')
    height_min, height_max = world_bounds(meshes)
    height = height_max - height_min
    if not 1.72 <= height <= 1.92:
        raise RuntimeError(f'{path.name}: expected ~1.8m character, measured {height:.3f}m')
    triangles = triangle_count(meshes)
    if triangles > 15000:
        raise RuntimeError(f'{path.name}: {triangles:,} triangles exceeds 15,000 limit')
    if not any((mod.type == 'ARMATURE' for obj in meshes for mod in obj.modifiers)):
        raise RuntimeError(f'{path.name}: imported mesh is not skinned')
    for obj in meshes:
        for vertex in obj.data.vertices:
            total_weight = sum(group.weight for group in vertex.groups)
            if not 0.98 <= total_weight <= 1.02:
                raise RuntimeError(f'{path.name}: invalid skin weight sum {total_weight:.4f} on vertex {vertex.index}')
    if preview_path:
        render_preview(path, preview_path)
    return {'file': path.name, 'bytes': path.stat().st_size, 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'height_m': round(height, 4), 'triangle_count': triangles, 'mesh_objects_after_import': len(meshes), 'skeleton_bones': sorted(imported_bones), 'animations_in_export_order': animation_names, 'pbr_material_count': len(document.get('materials', [])), 'embedded_texture_count': len(document.get('textures', [])), 'embedded_image_count': len(document.get('images', [])), 'preview': str(preview_path) if preview_path else None}

def export_character(team: str, output: Path, preview_dir: Path, skip_preview: bool):
    clear_scene()
    bpy.context.scene.unit_settings.system = 'METRIC'
    rig, body, display_name = build_character(team)
    rig.location = (0, 0, 0)
    rig.animation_data.action = None
    for track in rig.animation_data.nla_tracks:
        track.mute = False
    bpy.context.scene.frame_start = 1
    bpy.context.scene.frame_end = 49
    bpy.context.scene.render.fps = 30
    bpy.ops.object.select_all(action='DESELECT')
    rig.select_set(True)
    body.select_set(True)
    bpy.context.view_layer.objects.active = rig
    output_path = output / f'shotclash_soldier_{team}.glb'
    bpy.ops.export_scene.gltf(filepath=str(output_path), export_format='GLB', use_selection=True, export_apply=True, export_animations=True, export_skins=True, export_nla_strips=True, export_force_sampling=True, export_frame_range=True, export_frame_step=1, export_materials='EXPORT', export_image_format='AUTO', export_yup=True)
    preview_path = None if skip_preview else preview_dir / f'shotclash_soldier_{team}.png'
    report = validate_export(output_path, preview_path)
    report['display_name'] = display_name
    report['rig_name'] = f'SHOTCLASH_{team.upper()}_OPERATIVE_RIG'
    return report

def main():
    if bpy.app.version < (4, 2, 0):
        raise RuntimeError(f'Blender 4.2+ required; found {bpy.app.version_string}')
    args = arguments()
    output = Path(args.output).expanduser().resolve()
    preview_dir = Path(args.preview_dir).expanduser().resolve()
    output.mkdir(parents=True, exist_ok=True)
    if not args.skip_preview:
        preview_dir.mkdir(parents=True, exist_ok=True)
    reports = {}
    for team in ('red', 'blue'):
        reports[team] = export_character(team, output, preview_dir, args.skip_preview)
    manifest = {'schema_version': 1, 'pack': 'SHOTCLASH third-person operative characters', 'generator': 'tools/blender/generate_character_pack.py', 'blender_version': bpy.app.version_string, 'coordinate_system': 'Blender Z-up; glTF Y-up; character forward is -Z in Three.js', 'approximate_height_m': 1.8, 'triangle_budget_per_character': 15000, 'root_motion': False, 'skin_weighting': 'rigid per-part weights, normalized to 1.0 per vertex', 'weapon_attachment_bone': 'weapon_socket.R', 'animation_order_contract': list(ANIMATION_NAMES), 'characters': reports, 'third_party_assets': [], 'textures': 'Packed base-colour, roughness and normal maps embedded in each GLB'}
    manifest_path = output / 'manifest.json'
    temporary = output / 'manifest.json.tmp'
    temporary.write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    temporary.replace(manifest_path)
    print(json.dumps({'status': 'validated', 'output': str(output), 'manifest': str(manifest_path), 'characters': {k: {'file': v['file'], 'triangles': v['triangle_count'], 'height_m': v['height_m'], 'animations': v['animations_in_export_order']} for k, v in reports.items()}}, indent=2))

if __name__ == '__main__':
    main()
