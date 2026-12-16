#!/usr/bin/env python3
"""Build and validate the original SHOTCLASH red/blue animated soldier GLBs.

Run from the repository root:
  blender --background --python tools/blender/generate_character_pack.py -- \
    --output client/public/assets/characters \
    --preview-dir /tmp/shotclash-character-previews

The script exports two skinned GLBs, re-imports each export, validates the actual
GLB skeleton/weights/materials/animation clips/orientation, and renders review PNGs.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
import struct
from pathlib import Path

import bpy
from mathutils import Vector


REQUIRED_BONES = (
    "root", "pelvis", "spine", "neck", "head",
    "shoulder.L", "upper_arm.L", "lower_arm.L", "hand.L",
    "shoulder.R", "upper_arm.R", "lower_arm.R", "hand.R",
    "thigh.L", "shin.L", "foot.L", "thigh.R", "shin.R", "foot.R",
)
ANIMATION_NAMES = {
    "idle": "SHOTCLASH_Idle",
    "walk": "SHOTCLASH_Walk",
    "run": "SHOTCLASH_Run",
    "death": "SHOTCLASH_Death",
}


def arguments() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", default="client/public/assets/characters")
    parser.add_argument("--preview-dir", default="/tmp/shotclash-character-previews")
    return parser.parse_args(argv)


def ensure_gltf_io() -> None:
    if hasattr(bpy.ops.export_scene, "gltf") and hasattr(bpy.ops.import_scene, "gltf"):
        return
    bpy.ops.preferences.addon_enable(module="io_scene_gltf2")
    if not hasattr(bpy.ops.export_scene, "gltf") or not hasattr(bpy.ops.import_scene, "gltf"):
        raise RuntimeError("Blender glTF 2.0 import/export operators are unavailable")


def clear_scene() -> None:
    # Remove every object directly, including hidden objects that object.select_all
    # can leave behind between preview rendering and GLB re-import validation.
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for action in list(bpy.data.actions):
        bpy.data.actions.remove(action)


def make_material(name: str, color: tuple[float, float, float, float],
                  metallic: float, roughness: float, emission: float = 0.0):
    material = bpy.data.materials.new(name)
    material.diffuse_color = color
    material.use_nodes = True
    shader = material.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = color
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    if emission > 0:
        shader.inputs["Emission Color"].default_value = color
        shader.inputs["Emission Strength"].default_value = emission
    return material


def make_rig(name: str):
    bpy.ops.object.armature_add(enter_editmode=True, location=(0, 0, 0))
    rig = bpy.context.object
    rig.name = name
    rig.data.name = name + "_Skeleton"
    bones = rig.data.edit_bones
    root = bones[0]
    root.name = "root"
    root.head = (0, 0, 0)
    root.tail = (0, 0, 0.38)

    def bone(bone_name, head, tail, parent):
        item = bones.new(bone_name)
        item.head = head
        item.tail = tail
        item.parent = parent
        item.use_connect = False
        return item

    pelvis = bone("pelvis", (0, 0, 0.72), (0, 0, 1.0), root)
    spine = bone("spine", (0, 0, 0.96), (0, 0, 1.4), pelvis)
    neck = bone("neck", (0, 0, 1.39), (0, 0, 1.56), spine)
    bone("head", (0, 0, 1.55), (0, 0, 1.91), neck)

    for side, sign in (("L", -1), ("R", 1)):
        shoulder = bone("shoulder." + side,
                        (sign * 0.26, 0, 1.38),
                        (sign * 0.36, -0.05, 1.32), spine)
        upper_arm = bone("upper_arm." + side,
                         (sign * 0.36, -0.05, 1.32),
                         (sign * 0.43, -0.18, 1.13), shoulder)
        lower_end = (sign * 0.12, -0.58, 0.98) if side == "L" else (sign * 0.17, -0.25, 0.98)
        lower_arm = bone("lower_arm." + side,
                         (sign * 0.43, -0.18, 1.13), lower_end, upper_arm)
        hand_tail = (sign * 0.08, -0.70, 0.97) if side == "L" else (sign * 0.10, -0.37, 0.97)
        bone("hand." + side, lower_end, hand_tail, lower_arm)

        thigh = bone("thigh." + side,
                     (sign * 0.14, 0, 0.84),
                     (sign * 0.15, 0, 0.46), pelvis)
        shin = bone("shin." + side,
                    (sign * 0.15, 0, 0.46),
                    (sign * 0.15, -0.04, 0.14), thigh)
        bone("foot." + side,
             (sign * 0.15, -0.04, 0.14),
             (sign * 0.15, -0.31, 0.11), shin)

    bpy.ops.object.mode_set(mode="OBJECT")
    rig.show_in_front = True
    rig.data.display_type = "OCTAHEDRAL"
    for pose_bone in rig.pose.bones:
        pose_bone.rotation_mode = "XYZ"
    return rig


def attach_skin(obj, rig, bone_name: str):
    group = obj.vertex_groups.new(name=bone_name)
    group.add(list(range(len(obj.data.vertices))), 1.0, "REPLACE")
    skin = obj.modifiers.new("SHOTCLASH_Skin", "ARMATURE")
    skin.object = rig
    obj.parent = rig
    obj.matrix_parent_inverse = rig.matrix_world.inverted()
    return obj


def weighted_box(name, dimensions, location, material, rig, bone_name, bevel=0.025):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = dimensions
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(material)
    if bevel > 0:
        modifier = obj.modifiers.new("Machined edge bevel", "BEVEL")
        modifier.width = bevel
        modifier.segments = 2
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=modifier.name)
        normals = obj.modifiers.new("Face weighted normals", "WEIGHTED_NORMAL")
        bpy.ops.object.modifier_apply(modifier=normals.name)
    return attach_skin(obj, rig, bone_name)


def weighted_sphere(name, radius, location, scale, material, rig, bone_name):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=14, radius=radius, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(material)
    for polygon in obj.data.polygons:
        polygon.use_smooth = True
    return attach_skin(obj, rig, bone_name)


def join_parts(parts, name, rig):
    if not parts:
        raise RuntimeError("Cannot join an empty character mesh group")
    bpy.ops.object.select_all(action="DESELECT")
    for part in parts:
        part.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    combined = bpy.context.object
    combined.name = name
    combined.parent = rig
    combined.matrix_parent_inverse = rig.matrix_world.inverted()
    armature_modifiers = [modifier for modifier in combined.modifiers if modifier.type == "ARMATURE"]
    if not armature_modifiers:
        modifier = combined.modifiers.new("SHOTCLASH_Skin", "ARMATURE")
        modifier.object = rig
    else:
        for modifier in armature_modifiers:
            modifier.object = rig
    combined.select_set(False)
    return combined


def add_animation(rig, name, frames, pose_for_frame):
    action = bpy.data.actions.new(name)
    rig.animation_data_create()
    rig.animation_data.action = action
    for frame in frames:
        bpy.context.scene.frame_set(frame)
        for pose_bone in rig.pose.bones:
            pose_bone.rotation_euler = (0, 0, 0)
            pose_bone.location = (0, 0, 0)
        pose_for_frame(frame)
        for pose_bone in rig.pose.bones:
            pose_bone.keyframe_insert(
                data_path="rotation_euler",
                frame=frame,
                group=pose_bone.name,
            )
            pose_bone.keyframe_insert(
                data_path="location",
                frame=frame,
                group=pose_bone.name,
            )
    # Blender 5.0+ uses layered Actions and stores F-Curves in a channel bag.
    # Blender 4.x exposes the legacy Action.fcurves collection instead.
    if hasattr(action, "fcurves"):
        fcurves = action.fcurves
    else:
        if not action.layers or not action.layers[0].strips or not action.slots:
            raise RuntimeError(f"{name}: Blender did not create an animation channel bag")
        channelbag = action.layers[0].strips[0].channelbag(action.slots[0])
        if channelbag is None:
            raise RuntimeError(f"{name}: animation channel bag is missing")
        fcurves = channelbag.fcurves
    for fcurve in fcurves:
        for keyframe in fcurve.keyframe_points:
            keyframe.interpolation = "BEZIER"
    rig.animation_data.action = None
    return action


def create_animation_set(rig):
    actions = []

    def idle_pose(frame):
        phase = (frame - 1) / 36 * math.tau
        rig.pose.bones["spine"].rotation_euler.x = math.sin(phase) * 0.012
        rig.pose.bones["head"].rotation_euler.z = math.sin(phase * 0.5) * 0.012
        rig.pose.bones["shoulder.L"].rotation_euler.x = math.sin(phase) * 0.008
        rig.pose.bones["shoulder.R"].rotation_euler.x = math.sin(phase) * 0.008

    def walk_pose(frame):
        phase = (frame - 1) / 48 * math.tau
        swing = math.sin(phase) * 0.4
        rig.pose.bones["thigh.L"].rotation_euler.x = swing
        rig.pose.bones["thigh.R"].rotation_euler.x = -swing
        rig.pose.bones["shin.L"].rotation_euler.x = max(0, -math.sin(phase)) * 0.62
        rig.pose.bones["shin.R"].rotation_euler.x = max(0, math.sin(phase)) * 0.62
        rig.pose.bones["spine"].rotation_euler.x = -0.025
        rig.pose.bones["shoulder.L"].rotation_euler.x = -swing * 0.07
        rig.pose.bones["shoulder.R"].rotation_euler.x = swing * 0.07
        rig.pose.bones["upper_arm.L"].rotation_euler.x = -swing * 0.06
        rig.pose.bones["upper_arm.R"].rotation_euler.x = swing * 0.06

    def run_pose(frame):
        phase = (frame - 1) / 48 * math.tau
        swing = math.sin(phase) * 0.66
        rig.pose.bones["thigh.L"].rotation_euler.x = swing
        rig.pose.bones["thigh.R"].rotation_euler.x = -swing
        rig.pose.bones["shin.L"].rotation_euler.x = max(0, -math.sin(phase)) * 0.94
        rig.pose.bones["shin.R"].rotation_euler.x = max(0, math.sin(phase)) * 0.94
        rig.pose.bones["spine"].rotation_euler.x = -0.075
        rig.pose.bones["pelvis"].rotation_euler.x = -0.035
        rig.pose.bones["shoulder.L"].rotation_euler.x = -swing * 0.1
        rig.pose.bones["shoulder.R"].rotation_euler.x = swing * 0.1
        rig.pose.bones["upper_arm.L"].rotation_euler.x = -swing * 0.08
        rig.pose.bones["upper_arm.R"].rotation_euler.x = swing * 0.08

    def death_pose(frame):
        progress = (frame - 1) / 31
        fall = min(1.0, max(0.0, progress))
        rig.pose.bones["root"].rotation_euler.x = fall * 1.08
        rig.pose.bones["spine"].rotation_euler.x = fall * 0.32
        rig.pose.bones["neck"].rotation_euler.x = fall * 0.12
        rig.pose.bones["head"].rotation_euler.x = -fall * 0.2
        rig.pose.bones["thigh.L"].rotation_euler.x = fall * -0.25
        rig.pose.bones["thigh.R"].rotation_euler.x = fall * 0.18
        rig.pose.bones["shin.L"].rotation_euler.x = fall * 0.5
        rig.pose.bones["shin.R"].rotation_euler.x = fall * 0.35
        rig.pose.bones["upper_arm.L"].rotation_euler.x = fall * 0.45
        rig.pose.bones["upper_arm.R"].rotation_euler.x = fall * 0.35

    actions.append(add_animation(rig, ANIMATION_NAMES["idle"], (1, 13, 25, 37), idle_pose))
    actions.append(add_animation(rig, ANIMATION_NAMES["walk"], (1, 13, 25, 37, 49), walk_pose))
    actions.append(add_animation(rig, ANIMATION_NAMES["run"], (1, 13, 25, 37, 49), run_pose))
    actions.append(add_animation(rig, ANIMATION_NAMES["death"], (1, 10, 20, 32), death_pose))

    for action in actions:
        track = rig.animation_data.nla_tracks.new()
        track.name = action.name
        strip = track.strips.new(action.name, 1, action)
        strip.action_frame_start = action.frame_range[0]
        strip.action_frame_end = action.frame_range[1]
        strip.blend_type = "REPLACE"
        strip.extrapolation = "NOTHING"

    scene = bpy.context.scene
    scene.frame_start = 1
    scene.frame_end = 49
    scene.render.fps = 30
    return actions


def build_character(team: str, output: Path):
    clear_scene()
    is_red = team == "red"
    team_label = team.upper()
    armor_color = (0.34, 0.055, 0.045, 1) if is_red else (0.035, 0.13, 0.28, 1)
    accent_color = (1.0, 0.22, 0.075, 1) if is_red else (0.055, 0.62, 0.95, 1)

    armor = make_material("SC_" + team_label + "_Armour", armor_color, 0.42, 0.48)
    accent = make_material("SC_" + team_label + "_TeamMark", accent_color, 0.56, 0.34, 0.12)
    polymer = make_material("SC_Tactical_Polymer", (0.018, 0.028, 0.038, 1), 0.18, 0.72)
    fabric = make_material("SC_Armour_Fabric", (0.055, 0.075, 0.085, 1), 0.08, 0.86)
    steel = make_material("SC_Brushed_Steel", (0.29, 0.37, 0.41, 1), 0.84, 0.26)
    visor = make_material("SC_Visor_Glass", (0.035, 0.32, 0.42, 1), 0.76, 0.16)
    rubber = make_material("SC_Boot_Rubber", (0.012, 0.018, 0.022, 1), 0.02, 0.94)

    rig = make_rig("SHOTCLASH_" + team_label + "_SOLDIER")
    body_parts = []
    weapon_parts = []

    def body_box(*args, **kwargs):
        body_parts.append(weighted_box(*args, **kwargs))

    def body_sphere(*args, **kwargs):
        body_parts.append(weighted_sphere(*args, **kwargs))

    def weapon_box(*args, **kwargs):
        weapon_parts.append(weighted_box(*args, **kwargs))

    # Core silhouette: pelvis, armoured torso, chest plate and layered team insignia.
    body_box("Armoured torso", (0.56, 0.36, 0.62), (0, 0, 1.17), armor, rig, "spine", 0.055)
    body_box("Armoured pelvis", (0.48, 0.34, 0.3), (0, 0.015, 0.83), fabric, rig, "pelvis", 0.04)
    body_box("Chest ballistic plate", (0.46, 0.075, 0.28), (0, -0.205, 1.27), steel, rig, "spine", 0.035)
    body_box("Chest team insignia", (0.13, 0.035, 0.19), (0, -0.25, 1.28), accent, rig, "spine", 0.012)
    body_box("Chest left panel", (0.105, 0.035, 0.15), (-0.15, -0.248, 1.25), armor, rig, "spine", 0.012)
    body_box("Chest right panel", (0.105, 0.035, 0.15), (0.15, -0.248, 1.25), armor, rig, "spine", 0.012)
    body_box("Chest radio housing", (0.105, 0.095, 0.17), (-0.235, -0.155, 1.18), polymer, rig, "spine", 0.018)
    body_box("Chest radio display", (0.072, 0.018, 0.045), (-0.235, -0.208, 1.215), accent, rig, "spine", 0.006)
    body_box("Radio antenna", (0.018, 0.02, 0.19), (-0.275, -0.15, 1.355), steel, rig, "spine", 0.006)
    for index, x in enumerate((-0.12, 0.0, 0.12)):
        body_box("Chest magazine pouch " + str(index + 1), (0.105, 0.075, 0.14), (x, -0.235, 1.08), fabric, rig, "spine", 0.014)
        body_box("Chest pouch flap " + str(index + 1), (0.095, 0.025, 0.035), (x, -0.28, 1.135), accent, rig, "spine", 0.008)

    # Helmet, wraparound visor, brow ridge, side comms and rear neck protection.
    body_box("Helmet shell", (0.43, 0.39, 0.36), (0, 0.005, 1.74), armor, rig, "head", 0.105)
    body_box("Helmet brow", (0.42, 0.19, 0.09), (0, -0.15, 1.82), polymer, rig, "head", 0.04)
    body_box("Armoured visor", (0.37, 0.065, 0.13), (0, -0.225, 1.72), visor, rig, "head", 0.025)
    body_box("Helmet team stripe", (0.075, 0.045, 0.19), (0, -0.015, 1.95), accent, rig, "head", 0.018)
    body_box("Helmet rear plate", (0.28, 0.08, 0.13), (0, 0.18, 1.72), polymer, rig, "head", 0.02)
    body_box("Helmet NVG mount", (0.16, 0.105, 0.075), (0, -0.205, 1.91), steel, rig, "head", 0.018)
    body_box("Helmet crown ridge", (0.105, 0.29, 0.045), (0, 0.005, 1.94), accent, rig, "head", 0.012)
    for side, sign in (("L", -1), ("R", 1)):
        body_box("Helmet accessory rail " + side, (0.055, 0.22, 0.055), (sign * 0.235, 0.015, 1.77), steel, rig, "head", 0.012)
        body_sphere("Helmet comms " + side, 0.078, (sign * 0.225, 0.015, 1.72), (1.0, 0.85, 1.0), steel, rig, "head")
        body_box("Comms accent " + side, (0.045, 0.08, 0.08), (sign * 0.25, -0.035, 1.72), accent, rig, "head", 0.012)

    # Shoulder armour, armoured sleeves, bracers, gloves and articulated hands.
    for side, sign in (("L", -1), ("R", 1)):
        body_box("Shoulder pauldron " + side, (0.30, 0.27, 0.22), (sign * 0.36, -0.045, 1.36), accent, rig, "shoulder." + side, 0.075)
        body_box("Shoulder armour inset " + side, (0.17, 0.065, 0.105), (sign * 0.36, -0.195, 1.37), steel, rig, "shoulder." + side, 0.025)
        body_box("Upper arm armour " + side, (0.21, 0.25, 0.36), (sign * 0.4, -0.12, 1.2), armor, rig, "upper_arm." + side, 0.035)
        body_box("Forearm bracer " + side, (0.19, 0.24, 0.32), (sign * 0.3, -0.34, 1.055), polymer, rig, "lower_arm." + side, 0.035)
        body_box("Forearm team plate " + side, (0.145, 0.055, 0.16), (sign * 0.3, -0.475, 1.07), accent, rig, "lower_arm." + side, 0.018)
        hand_location = (sign * 0.08, -0.64, 0.97) if side == "L" else (sign * 0.13, -0.31, 0.97)
        body_box("Tactical glove " + side, (0.17, 0.19, 0.14), hand_location, fabric, rig, "hand." + side, 0.035)
        body_box("Glove knuckle plate " + side, (0.13, 0.055, 0.055),
                 (hand_location[0], hand_location[1] - 0.07, hand_location[2] + 0.055),
                 steel, rig, "hand." + side, 0.018)

    # Utility belt, modular pouches and a compact high-back tactical pack.
    body_box("Utility belt", (0.54, 0.38, 0.13), (0, 0, 0.91), polymer, rig, "pelvis", 0.025)
    body_box("Belt front buckle", (0.14, 0.045, 0.095), (0, -0.21, 0.91), steel, rig, "pelvis", 0.012)
    for side, sign in (("L", -1), ("R", 1)):
        body_box("Utility pouch " + side, (0.15, 0.16, 0.18), (sign * 0.23, -0.13, 0.86), fabric, rig, "pelvis", 0.02)
        body_box("Pouch flap " + side, (0.15, 0.035, 0.06), (sign * 0.23, -0.225, 0.9), accent, rig, "pelvis", 0.012)
    body_box("Backpack shell", (0.42, 0.23, 0.47), (0, 0.245, 1.23), polymer, rig, "spine", 0.045)
    body_box("Backpack top lid", (0.35, 0.25, 0.11), (0, 0.24, 1.49), armor, rig, "spine", 0.025)
    body_box("Backpack left canister", (0.105, 0.14, 0.34), (-0.245, 0.23, 1.25), steel, rig, "spine", 0.025)
    body_box("Backpack right canister", (0.105, 0.14, 0.34), (0.245, 0.23, 1.25), steel, rig, "spine", 0.025)
    body_box("Backpack center strap", (0.075, 0.045, 0.44), (0, 0.37, 1.23), accent, rig, "spine", 0.012)

    # Armoured legs, reinforced knees, shin guards and heavy boots.
    for side, sign in (("L", -1), ("R", 1)):
        body_box("Thigh armour " + side, (0.24, 0.28, 0.42), (sign * 0.15, 0, 0.63), armor, rig, "thigh." + side, 0.04)
        body_box("Knee protection " + side, (0.22, 0.09, 0.19), (sign * 0.15, -0.17, 0.455), steel, rig, "shin." + side, 0.03)
        body_box("Knee team inset " + side, (0.11, 0.035, 0.09), (sign * 0.15, -0.22, 0.46), accent, rig, "shin." + side, 0.012)
        body_box("Shin guard " + side, (0.21, 0.25, 0.34), (sign * 0.15, -0.025, 0.275), polymer, rig, "shin." + side, 0.035)
        body_box("Boot upper " + side, (0.23, 0.36, 0.16), (sign * 0.15, -0.085, 0.09), steel, rig, "foot." + side, 0.035)
        body_box("Boot sole " + side, (0.24, 0.38, 0.055), (sign * 0.15, -0.09, 0.025), rubber, rig, "foot." + side, 0.012)
        body_box("Boot toe guard " + side, (0.2, 0.12, 0.07), (sign * 0.15, -0.235, 0.11), polymer, rig, "foot." + side, 0.018)
        for lace_index in range(3):
            body_box("Boot lace " + side + " " + str(lace_index + 1), (0.12, 0.022, 0.018),
                     (sign * 0.15, -0.275, 0.095 + lace_index * 0.028), steel, rig, "foot." + side, 0.005)
    body_box("Thigh utility holster", (0.15, 0.2, 0.23), (0.285, -0.13, 0.62), polymer, rig, "thigh.R", 0.022)
    body_box("Holster retention strap", (0.17, 0.045, 0.055), (0.285, -0.245, 0.66), accent, rig, "thigh.R", 0.01)

    # Original compact carbine, built as a separate skinned mesh on the weapon hand.
    weapon_box("Carried weapon receiver", (0.16, 0.46, 0.14), (0.05, -0.42, 1.0), polymer, rig, "hand.R", 0.025)
    weapon_box("Carried weapon handguard", (0.18, 0.31, 0.12), (0.05, -0.66, 1.0), armor, rig, "hand.R", 0.02)
    weapon_box("Carried weapon barrel", (0.065, 0.5, 0.065), (0.05, -0.84, 1.01), steel, rig, "hand.R", 0.012)
    weapon_box("Carried weapon stock", (0.17, 0.2, 0.13), (0.05, -0.13, 1.0), polymer, rig, "hand.R", 0.025)
    weapon_box("Carried weapon pistol grip", (0.105, 0.15, 0.19), (0.16, -0.27, 0.86), fabric, rig, "hand.R", 0.02)
    weapon_box("Carried weapon magazine", (0.12, 0.18, 0.2), (0.05, -0.43, 0.83), steel, rig, "hand.R", 0.018)
    weapon_box("Carried weapon optic", (0.095, 0.14, 0.09), (0.05, -0.4, 1.13), accent, rig, "hand.R", 0.015)
    weapon_box("Carried weapon muzzle", (0.09, 0.11, 0.09), (0.05, -1.12, 1.01), steel, rig, "hand.R", 0.012)
    weapon_box("Carried weapon foregrip", (0.095, 0.11, 0.16), (-0.075, -0.64, 0.88), polymer, rig, "hand.R", 0.018)

    body_mesh = join_parts(body_parts, "SHOTCLASH_" + team_label + "_Soldier_Mesh", rig)
    weapon_mesh = join_parts(weapon_parts, "SHOTCLASH_Carried_Weapon_Mesh", rig)
    create_animation_set(rig)

    bpy.ops.object.select_all(action="DESELECT")
    rig.select_set(True)
    body_mesh.select_set(True)
    weapon_mesh.select_set(True)
    bpy.context.view_layer.objects.active = rig
    filepath = output / ("shotclash_soldier_" + team + ".glb")
    bpy.ops.export_scene.gltf(
        filepath=str(filepath),
        export_format="GLB",
        use_selection=True,
        export_apply=False,
        export_animations=True,
        export_skins=True,
        export_nla_strips=True,
        export_anim_single_armature=True,
        export_force_sampling=True,
        export_optimize_animation_size=True,
        export_yup=True,
    )
    return filepath


def render_preview(team: str, preview_dir: Path) -> list[Path]:
    scene = bpy.context.scene
    scene.frame_set(1)
    scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items.keys() else "BLENDER_EEVEE"
    scene.render.resolution_x = 720
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    if hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
        scene.eevee.taa_render_samples = 16
    scene.world.color = (0.035, 0.045, 0.06)
    scene.world.use_nodes = True
    background = scene.world.node_tree.nodes.get("Background")
    if background:
        background.inputs["Color"].default_value = (0.035, 0.045, 0.06, 1)
        background.inputs["Strength"].default_value = 0.45

    bpy.ops.mesh.primitive_plane_add(size=200, location=(0, 0, -0.018))
    floor = bpy.context.object
    floor.name = "Preview_Floor"
    floor_material = make_material("Preview_Floor_Material", (0.025, 0.035, 0.045, 1), 0.22, 0.84)
    floor.data.materials.append(floor_material)

    camera_data = bpy.data.cameras.new("Character_Preview_Camera")
    camera = bpy.data.objects.new("Character_Preview_Camera", camera_data)
    scene.collection.objects.link(camera)
    target = Vector((0, -0.08, 1.0))
    camera_data.type = "ORTHO"
    camera_data.ortho_scale = 2.75
    scene.camera = camera

    def area_light(name, location, energy, color, size):
        data = bpy.data.lights.new(name, "AREA")
        data.energy = energy
        data.color = color
        data.shape = "DISK"
        data.size = size
        obj = bpy.data.objects.new(name, data)
        scene.collection.objects.link(obj)
        obj.location = location
        obj.rotation_euler = (Vector((0, 0, 1.0)) - obj.location).to_track_quat("-Z", "Y").to_euler()

    area_light("Preview_Key", (3.5, -4.0, 5.0), 720, (0.82, 0.9, 1.0), 4.0)
    area_light("Preview_Fill", (-3.5, -2.5, 2.8), 480, (1.0, 0.42, 0.25) if team == "red" else (0.24, 0.58, 1.0), 3.0)
    area_light("Preview_Rim", (0.0, 2.8, 4.2), 850, (0.35, 0.65, 1.0), 3.0)
    scene.view_settings.view_transform = "AgX"

    previews = []
    for view_name, camera_location in (
        ("front", (3.15, -5.6, 2.55)),
        ("rear", (-3.15, 5.6, 2.55)),
    ):
        camera.location = camera_location
        camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = str(preview_dir / ("shotclash_soldier_" + team + "_" + view_name + ".png"))
        bpy.context.view_layer.update()
        bpy.ops.render.render(write_still=True)
        previews.append(Path(scene.render.filepath))
    return previews


def bounds_for_objects(objects):
    points = []
    for obj in objects:
        for corner in obj.bound_box:
            points.append(obj.matrix_world @ Vector(corner))
    if not points:
        raise RuntimeError("Export contains no mesh bounds")
    minimum = Vector((min(p.x for p in points), min(p.y for p in points), min(p.z for p in points)))
    maximum = Vector((max(p.x for p in points), max(p.y for p in points), max(p.z for p in points)))
    return minimum, maximum


def glb_node_names(filepath: Path) -> set[str]:
    """Read node names from the GLB itself, independent of importer helper objects."""
    data = filepath.read_bytes()
    if len(data) < 20 or data[:4] != b"glTF":
        raise RuntimeError(filepath.name + ": invalid GLB header")
    offset = 12
    while offset + 8 <= len(data):
        chunk_length, chunk_type = struct.unpack_from("<II", data, offset)
        offset += 8
        chunk = data[offset:offset + chunk_length]
        offset += chunk_length
        if chunk_type == 0x4E4F534A:
            document = json.loads(chunk.decode("utf-8"))
            return {node.get("name", "") for node in document.get("nodes", [])}
    raise RuntimeError(filepath.name + ": GLB JSON chunk is missing")


def validate_export(filepath: Path, team: str):
    clear_scene()
    bpy.ops.import_scene.gltf(filepath=str(filepath))
    objects = list(bpy.context.scene.objects)
    armatures = [obj for obj in objects if obj.type == "ARMATURE"]
    expected_mesh_names = {
        "SHOTCLASH_" + team.upper() + "_Soldier_Mesh",
        "SHOTCLASH_Carried_Weapon_Mesh",
    }
    exported_node_names = glb_node_names(filepath)
    if "Icosphere" in exported_node_names:
        raise RuntimeError(filepath.name + ": unexpected Icosphere node is present in the exported GLB")
    exported_mesh_names = expected_mesh_names.intersection(exported_node_names)
    if exported_mesh_names != expected_mesh_names:
        missing = sorted(expected_mesh_names - exported_mesh_names)
        raise RuntimeError(filepath.name + ": exported GLB is missing mesh nodes " + ", ".join(missing))
    # Blender 5.3's glTF importer creates a detached 42-vertex Icosphere helper
    # that is not present in the GLB node table. Ignore that importer-only object.
    imported_meshes = [
        obj for obj in objects
        if obj.type == "MESH" and obj.name in expected_mesh_names
    ]
    unexpected_imported_meshes = [
        obj.name for obj in objects
        if obj.type == "MESH" and obj.name not in expected_mesh_names and obj.name != "Icosphere"
    ]
    if unexpected_imported_meshes:
        raise RuntimeError(filepath.name + ": unexpected imported mesh objects: " + repr(unexpected_imported_meshes))
    meshes = imported_meshes
    if len(armatures) != 1:
        raise RuntimeError(filepath.name + ": expected exactly one imported armature, got " + str(len(armatures)))
    if len(meshes) != 2:
        raise RuntimeError(filepath.name + ": expected separate body and carried-weapon meshes")
    unskinned_meshes = [
        {
            "name": mesh.name,
            "data": mesh.data.name,
            "parent": mesh.parent.name if mesh.parent else None,
            "vertex_groups": [group.name for group in mesh.vertex_groups],
            "modifiers": [
                modifier.type + ":" + modifier.name
                + (":" + modifier.object.name if modifier.type == "ARMATURE" and modifier.object else "")
                for modifier in mesh.modifiers
            ],
            "vertices": len(mesh.data.vertices),
        }
        for mesh in meshes
        if not any(modifier.type == "ARMATURE" for modifier in mesh.modifiers)
    ]
    if unskinned_meshes:
        raise RuntimeError(
            filepath.name + ": exported meshes are not armature-skinned: " + repr(unskinned_meshes)
        )

    rig = armatures[0]
    bone_names = sorted(bone.name for bone in rig.data.bones)
    missing_bones = sorted(set(REQUIRED_BONES) - set(bone_names))
    if missing_bones:
        raise RuntimeError(filepath.name + ": missing bones " + ", ".join(missing_bones))

    action_names = sorted(action.name for action in bpy.data.actions)
    missing_animations = [
        clip for clip in ANIMATION_NAMES.values()
        if not any(clip.lower() in action.lower() for action in action_names)
    ]
    if missing_animations:
        raise RuntimeError(filepath.name + ": missing exported animation clips " + ", ".join(missing_animations))

    weapon_meshes = [mesh for mesh in meshes if "weapon" in mesh.name.lower()]
    if not weapon_meshes:
        raise RuntimeError(filepath.name + ": carried weapon mesh name was not preserved")
    weapon_min, weapon_max = bounds_for_objects(weapon_meshes)
    weapon_dimensions = weapon_max - weapon_min
    if weapon_dimensions.y < weapon_dimensions.x * 1.5 or (weapon_min.y + weapon_max.y) * 0.5 > 0:
        raise RuntimeError(filepath.name + ": carried weapon is not aligned along the forward -Y axis")

    minimum, maximum = bounds_for_objects(meshes)
    dimensions = maximum - minimum
    if not 1.72 <= dimensions.z <= 2.2:
        raise RuntimeError(filepath.name + ": unexpected character height " + str(round(dimensions.z, 3)))
    if rig.location.length > 0.01:
        raise RuntimeError(filepath.name + ": armature origin is not at the character feet")

    material_names = sorted({
        material.name
        for mesh in meshes
        for material in mesh.data.materials
        if material is not None
    })
    expected_team_material = "SC_" + team.upper() + "_Armour"
    # Blender may suffix imported datablock names when the source materials
    # remain in bpy.data during same-process re-import validation.
    if not any(name == expected_team_material or name.startswith(expected_team_material + ".")
               for name in material_names):
        raise RuntimeError(filepath.name + ": missing team-specific armour material")

    total_vertices = sum(len(mesh.data.vertices) for mesh in meshes)
    weighted_vertices = sum(
        1
        for mesh in meshes
        for vertex in mesh.data.vertices
        if any(group.weight > 0 for group in vertex.groups)
    )
    if total_vertices == 0 or weighted_vertices < total_vertices * 0.98:
        raise RuntimeError(filepath.name + ": incomplete skin weights (" + str(weighted_vertices) + "/" + str(total_vertices) + ")")
    if not any(group.name == "hand.R" for mesh in weapon_meshes for group in mesh.vertex_groups):
        raise RuntimeError(filepath.name + ": carried weapon is not weighted to the right hand")

    return {
        "file": filepath.name,
        "team": team,
        "bytes": filepath.stat().st_size,
        "sha256": hashlib.sha256(filepath.read_bytes()).hexdigest(),
        "mesh_objects": len(meshes),
        "vertices": total_vertices,
        "materials": material_names,
        "bones": bone_names,
        "animations": action_names,
        "height_m": round(dimensions.z, 4),
        "bounds_m": {
            "width": round(dimensions.x, 4),
            "depth": round(dimensions.y, 4),
            "height": round(dimensions.z, 4),
        },
        "weapon_axis": "Blender -Y / glTF -Z forward",
        "skin_weight_coverage": round(weighted_vertices / total_vertices, 5),
    }


def main() -> None:
    args = arguments()
    output = Path(args.output).expanduser().resolve()
    preview_dir = Path(args.preview_dir).expanduser().resolve()
    output.mkdir(parents=True, exist_ok=True)
    preview_dir.mkdir(parents=True, exist_ok=True)

    version = bpy.app.version
    if version < (4, 0, 0):
        raise RuntimeError("Blender 4.0 or newer is required; found " + bpy.app.version_string)

    ensure_gltf_io()
    bpy.context.scene.unit_settings.system = "METRIC"
    asset_reports = []
    previews = []
    for team in ("red", "blue"):
        filepath = build_character(team, output)
        previews.extend(str(preview) for preview in render_preview(team, preview_dir))
        report = validate_export(filepath, team)
        asset_reports.append(report)
        print("Validated", filepath.name, json.dumps(report, sort_keys=True))

    manifest = {
        "generator": "tools/blender/generate_character_pack.py",
        "status": "generated-and-structurally-validated",
        "blender_version": bpy.app.version_string,
        "coordinate_system": "Z-up source, glTF Y-up; character faces Blender -Y / Three.js -Z",
        "units": "metres",
        "skeleton_signature": list(REQUIRED_BONES),
        "animations": ANIMATION_NAMES,
        "animation_playback": {
            "idle": "loop",
            "walk": "loop",
            "run": "loop",
            "death": "one-shot",
        },
        "assets": asset_reports,
        "preview_images": [Path(preview).name for preview in previews],
        "visual_review": "PNG previews emitted as a GitHub Actions artifact; visual review is separate from structural validation",
        "licence": "original procedural SHOTCLASH project geometry and materials",
        "third_party_assets": [],
    }
    manifest_path = output / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print("Exported and re-import-validated SHOTCLASH character pack to", output)


if __name__ == "__main__":
    main()
