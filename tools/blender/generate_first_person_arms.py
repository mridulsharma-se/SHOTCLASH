#!/usr/bin/env python3
"""Generate the SHOTCLASH reusable first-person tactical arms asset.

Run from the repository root with Blender 4.2+:
  blender --background --factory-startup \\
    --python tools/blender/generate_first_person_arms.py -- \\
    --output client/public/assets/arms/shotclash_fp_arms.glb \\
    --preview /tmp/shotclash-fp-arms.png

The model is authored in Blender Z-up, then exported to glTF Y-up. The asset
uses the same grip-pivot contract as the SHOTCLASH weapon pack: weapon SC_GRIP
is aligned to FP_WeaponGripSocket; the five FP_Support_* nodes identify each
weapon's left-hand contact point. No weapon geometry is included.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from pathlib import Path

import addon_utils
import bpy
import numpy as np
from mathutils import Vector


GLTF_SUPPORTS = {
    "FP_Support_VX4_CARBINE": (0.0, 0.33, -0.535),
    "FP_Support_LONGSHOT_7": (0.0, 0.29, -0.76),
    "FP_Support_BREACH_12": (0.0, 0.26, -0.675),
    "FP_Support_VECTOR_9": (0.0, 0.095, -0.62),
    "FP_Support_SIDEKICK": (-0.09, -0.05, 0.03),
}
CLIPS = ("FP_Idle", "FP_Aim", "FP_Fire", "FP_Reload_Base")


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Generate SHOTCLASH FP arms GLB")
    parser.add_argument("--output", default="client/public/assets/arms/shotclash_fp_arms.glb")
    parser.add_argument("--preview", default="/tmp/shotclash-fp-arms.png")
    return parser.parse_args(argv)


def g2b(point) -> Vector:
    """Convert glTF (X right, Y up, -Z forward) to Blender Z-up coordinates."""
    x, y, z = point
    return Vector((x, -z, y))


def g2b_dims(dims):
    x, y, z = dims
    return (x, z, y)


def clear_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for action in list(bpy.data.actions):
        bpy.data.actions.remove(action)
    for track in list(bpy.data.collections):
        if track.name.startswith("SHOTCLASH_FP_"):
            bpy.data.collections.remove(track)


def generated_image(name: str, kind: str, tint=(1.0, 1.0, 1.0), size: int = 128):
    rng = np.random.default_rng(47 + sum(ord(c) for c in kind))
    yy, xx = np.mgrid[0:size, 0:size]
    noise = rng.normal(0.0, 0.025, (size, size))
    if kind == "fabric":
        weave = ((xx % 5 == 0) * 0.055 + (yy % 5 == 0) * 0.035)
        height = np.clip(0.92 + noise - weave, 0.0, 1.0)
    elif kind == "rubber":
        dots = (((xx % 8 - 4) ** 2 + (yy % 8 - 4) ** 2) < 5) * 0.12
        height = np.clip(0.90 + noise - dots, 0.0, 1.0)
    elif kind == "armor":
        height = np.clip(0.95 + noise + 0.025 * np.sin((xx + yy * 0.3) * 0.45), 0.0, 1.0)
    elif kind == "steel":
        height = np.clip(0.95 + noise + 0.03 * np.sin(yy * 0.65), 0.0, 1.0)
    else:
        height = np.clip(0.95 + noise, 0.0, 1.0)
    pixels = np.empty((size, size, 4), dtype=np.float32)
    pixels[:, :, 0] = height * tint[0]
    pixels[:, :, 1] = height * tint[1]
    pixels[:, :, 2] = height * tint[2]
    pixels[:, :, 3] = 1.0
    image = bpy.data.images.new(name, width=size, height=size, alpha=True, float_buffer=False)
    image.pixels.foreach_set(pixels.reshape(-1))
    image.pack()
    return image


def make_material(name, color, metallic, roughness, texture_kind="fabric", emission=0.0):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*color, 1.0)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    shader = nodes.get("Principled BSDF")
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    texture = generated_image(name + " / packed microtexture", texture_kind, color)
    image_node = nodes.new("ShaderNodeTexImage")
    image_node.image = texture
    image_node.label = "Embedded SHOTCLASH microtexture"
    image_node.location = (-360, 100)
    links.new(image_node.outputs["Color"], shader.inputs["Base Color"])
    if emission > 0:
        shader.inputs["Emission Color"].default_value = (*color, 1.0)
        shader.inputs["Emission Strength"].default_value = emission
    return mat


def make_materials():
    return {
        "fabric": make_material("SC / Tactical fabric weave", (0.035, 0.047, 0.054), 0.04, 0.91, "fabric"),
        "polymer": make_material("SC / Reinforced polymer", (0.055, 0.066, 0.072), 0.12, 0.72, "polymer"),
        "armor": make_material("SC / Graphite armour", (0.085, 0.103, 0.112), 0.62, 0.38, "armor"),
        "rubber": make_material("SC / Grip rubber", (0.018, 0.023, 0.026), 0.01, 0.96, "rubber"),
        "steel": make_material("SC / Brushed hardware", (0.23, 0.29, 0.31), 0.82, 0.28, "steel"),
        "orange": make_material("SC / Signal orange", (0.88, 0.19, 0.035), 0.34, 0.42, "orange", 0.025),
        "thread": make_material("SC / Orange textile thread", (0.68, 0.12, 0.025), 0.08, 0.82, "fabric"),
        "seam": make_material("SC / Soft seam fabric", (0.07, 0.085, 0.091), 0.02, 0.88, "fabric"),
    }


def add_bone(edit_bones, name, head, tail, parent=None):
    bone = edit_bones.new(name)
    bone.head = g2b(head)
    bone.tail = g2b(tail)
    bone.use_connect = False
    if parent:
        bone.parent = parent
    return bone


def build_rig():
    bpy.ops.object.armature_add(enter_editmode=True, location=(0, 0, 0))
    rig = bpy.context.object
    rig.name = "SHOTCLASH_FP_Arms_Rig"
    rig.data.name = "SHOTCLASH_FP_Arms_Skeleton"
    bones = rig.data.edit_bones
    root = bones[0]
    root.name = "FP_Root"
    root.head = g2b((0, 0, 0))
    root.tail = g2b((0, 0.08, 0))

    # Rest positions are in glTF coordinates relative to the weapon grip pivot.
    l_shoulder = (-0.78, -0.50, 0.28)
    l_elbow = (-0.42, -0.05, -0.02)
    l_wrist = (-0.07, 0.20, -0.39)
    l_hand = (0.0, 0.26, -0.57)
    r_shoulder = (0.72, -0.50, 0.28)
    r_elbow = (0.42, -0.22, 0.10)
    r_wrist = (0.08, -0.02, 0.07)
    r_hand = (0.0, 0.0, 0.0)

    lsh = add_bone(bones, "FP_LeftShoulder", l_shoulder, l_elbow, root)
    lel = add_bone(bones, "FP_LeftElbow", l_elbow, l_wrist, lsh)
    lw = add_bone(bones, "FP_LeftWrist", l_wrist, l_hand, lel)
    lh = add_bone(bones, "FP_LeftHand", l_hand, (0.0, 0.32, -0.57), lw)
    rsh = add_bone(bones, "FP_RightShoulder", r_shoulder, r_elbow, root)
    rel = add_bone(bones, "FP_RightElbow", r_elbow, r_wrist, rsh)
    rw = add_bone(bones, "FP_RightWrist", r_wrist, r_hand, rel)
    rh = add_bone(bones, "FP_RightHand", r_hand, (0.0, 0.06, 0.0), rw)

    left_paths = {
        "Thumb": [(-.09,.25,-.55),(-.13,.30,-.59),(-.10,.34,-.63)],
        "Index": [(-.060,.235,-.505),(-.060,.285,-.545),(-.055,.325,-.585),(-.050,.345,-.620)],
        "Middle": [(-.020,.230,-.495),(-.020,.285,-.540),(-.015,.330,-.585),(-.010,.350,-.620)],
        "Ring": [(.022,.230,-.495),(.022,.282,-.540),(.027,.322,-.582),(.032,.340,-.612)],
        "Pinky": [(.060,.235,-.505),(.060,.275,-.545),(.065,.310,-.580),(.070,.325,-.605)],
    }
    right_paths = {
        "Thumb": [(-.075,.020,.025),(-.120,-.005,-.020),(-.105,-.045,-.070)],
        "Index": [(.055,.060,.075),(.058,.052,.020),(.050,.040,-.035),(.040,.025,-.080)],
        "Middle": [(.020,.020,.085),(.020,.012,.028),(.015,.000,-.030),(.008,-.015,-.080)],
        "Ring": [(-.020,-.022,.080),(-.020,-.030,.025),(-.026,-.040,-.025),(-.035,-.055,-.072)],
        "Pinky": [(-.055,-.060,.068),(-.055,-.068,.020),(-.060,-.080,-.022),(-.068,-.095,-.065)],
    }
    finger_bones = {}
    for side, hand_bone, paths in (("Left", lh, left_paths), ("Right", rh, right_paths)):
        for finger, points in paths.items():
            parent = hand_bone
            names = []
            for index in range(len(points)-1):
                name = f"FP_{side}{finger}_{index+1:02d}"
                tail = points[index+1]
                bone = add_bone(bones, name, points[index], tail, parent)
                parent = bone
                names.append(name)
            finger_bones[(side, finger)] = names

    # Grip socket follows the right firing hand. Support socket sits at the left palm contact.
    grip_world = r_hand
    grip = add_bone(bones, "FP_WeaponGripSocket", grip_world, (0.0, 0.03, 0.0), rh)
    support_world = (0.0, 0.34, -0.54)
    support = add_bone(bones, "FP_WeaponSupportSocket", support_world, (0.0, 0.37, -0.54), lh)
    support_targets = {}
    for name, point in GLTF_SUPPORTS.items():
        support_targets[name] = add_bone(bones, name, point, (point[0], point[1]+0.035, point[2]), root)
    add_bone(bones, "FP_MuzzleClearance", (0.0,0.0,-1.7), (0.0,0.035,-1.7), root)

    bpy.ops.object.mode_set(mode="OBJECT")
    rig.show_in_front = True
    rig.data.display_type = "OCTAHEDRAL"
    return rig, {
        "l_shoulder": l_shoulder, "l_elbow": l_elbow, "l_wrist": l_wrist, "l_hand": l_hand,
        "r_shoulder": r_shoulder, "r_elbow": r_elbow, "r_wrist": r_wrist, "r_hand": r_hand,
        "left_paths": left_paths, "right_paths": right_paths, "finger_bones": finger_bones,
    }


def assign_bone(obj, bone_name, blend_bones=None, start=None, end=None):
    if blend_bones and start is not None and end is not None:
        proximal = obj.vertex_groups.new(name=blend_bones[0])
        distal = obj.vertex_groups.new(name=blend_bones[1])
        a, b = g2b(start), g2b(end)
        axis = b - a
        length_sq = max(axis.length_squared, 1e-8)
        for vertex in obj.data.vertices:
            world = obj.matrix_world @ vertex.co
            t = max(0.0, min(1.0, (world - a).dot(axis) / length_sq))
            if 1.0 - t > 0.001: proximal.add([vertex.index], 1.0 - t, "REPLACE")
            if t > 0.001: distal.add([vertex.index], t, "REPLACE")
    else:
        group = obj.vertex_groups.new(name=bone_name)
        if obj.data.vertices:
            group.add(list(range(len(obj.data.vertices))), 1.0, "REPLACE")
    return obj


def finish_mesh_object(obj, material, bone_name, blend_bones=None, start=None, end=None):
    obj.data.materials.append(material)
    assign_bone(obj, bone_name, blend_bones, start, end)
    # Bake object transforms so every part shares the armature/model origin.
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    obj.select_set(False)
    return obj


def add_ellipsoid(name, center, radii, material, bone_name, segments=12, rings=8):
    segments=min(segments,12); rings=min(rings,8)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segments, ring_count=rings, radius=1.0, location=g2b(center))
    obj = bpy.context.object
    obj.name = name
    rx, ry, rz = radii
    obj.scale = (rx, rz, ry)
    for polygon in obj.data.polygons: polygon.use_smooth = True
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return finish_mesh_object(obj, material, bone_name)


def add_capsule(name, start, end, width, depth, material, bone_name, segments=12, rings=8, blend_bones=None):
    segments=min(segments,12); rings=min(rings,8)
    a=g2b(start); b=g2b(end); direction=b-a; length=direction.length
    if length < 1e-5: return None
    midpoint=(a+b)*0.5
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segments, ring_count=rings, radius=1.0, location=midpoint)
    obj=bpy.context.object; obj.name=name
    obj.scale=(width,depth,length*0.5+max(width,depth)*0.82)
    obj.rotation_mode="QUATERNION"
    obj.rotation_quaternion=Vector((0,0,1)).rotation_difference(direction.normalized())
    for polygon in obj.data.polygons: polygon.use_smooth = True
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    return finish_mesh_object(obj,material,bone_name,blend_bones,start,end)


def add_box(name, center, dims, material, bone_name, bevel=0.008, rotation_z=0.0, blend_bones=None, blend_start=None, blend_end=None):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=g2b(center))
    obj=bpy.context.object; obj.name=name
    obj.dimensions=g2b_dims(dims)
    # Blender Z rotation corresponds to a local glTF X/Y-plane rotation after axis conversion.
    obj.rotation_euler.y=rotation_z
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    obj.data.materials.append(material)
    if bevel>0:
        mod=obj.modifiers.new("Soft tactical edge radii","BEVEL")
        mod.width=min(bevel,min(obj.dimensions)*0.22)
        mod.segments=2
        obj.modifiers.new("Weighted corner normals","WEIGHTED_NORMAL")
    for modifier in list(obj.modifiers):
        bpy.context.view_layer.objects.active=obj
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    return finish_mesh_object(obj,material,bone_name,blend_bones,blend_start,blend_end)


def add_torus(name, center, axis, major, minor, material, bone_name, segments=16):
    location=g2b(center); direction=g2b(axis).normalized()
    bpy.ops.mesh.primitive_torus_add(major_segments=segments,minor_segments=6,major_radius=major,minor_radius=minor,location=location)
    obj=bpy.context.object; obj.name=name
    obj.rotation_mode="QUATERNION"
    obj.rotation_quaternion=Vector((0,0,1)).rotation_difference(direction)
    bpy.ops.object.transform_apply(location=False,rotation=True,scale=True)
    return finish_mesh_object(obj,material,bone_name)


def add_brand_text(center, material, bone_name):
    bpy.ops.object.text_add(location=g2b(center))
    obj=bpy.context.object; obj.name="SHOTCLASH / wrist identity"
    obj.data.body="SHOTCLASH"
    obj.data.size=0.012
    obj.data.extrude=0.0008
    obj.data.align_x="CENTER"
    obj.rotation_euler=(math.pi/2,0,0)
    bpy.context.view_layer.objects.active=obj
    bpy.ops.object.convert(target="MESH")
    obj=bpy.context.object
    return finish_mesh_object(obj,material,bone_name)


def build_geometry(rig, points, mats):
    objects=[]
    def keep(obj):
        if obj: objects.append(obj)
        return obj
    LSH,LEL,LW,LH=[points[k] for k in ("l_shoulder","l_elbow","l_wrist","l_hand")]
    RSH,REL,RW,RH=[points[k] for k in ("r_shoulder","r_elbow","r_wrist","r_hand")]
    # Layered sleeves, forearms and articulated elbow transitions.
    keep(add_capsule("FP Left / upper fabric sleeve",LSH,LEL,.105,.092,mats["fabric"],"FP_LeftShoulder",12,8,("FP_LeftShoulder","FP_LeftElbow")))
    keep(add_capsule("FP Left / forearm sleeve",LEL,LW,.088,.078,mats["fabric"],"FP_LeftElbow",12,8,("FP_LeftElbow","FP_LeftWrist")))
    keep(add_capsule("FP Right / upper fabric sleeve",RSH,REL,.108,.095,mats["fabric"],"FP_RightShoulder",12,8,("FP_RightShoulder","FP_RightElbow")))
    keep(add_capsule("FP Right / forearm sleeve",REL,RW,.090,.080,mats["fabric"],"FP_RightElbow",12,8,("FP_RightElbow","FP_RightWrist")))
    for side,elbow,wrist,shoulder,elbow_bone,shoulder_bone in (
        ("Left",LEL,LW,LSH,"FP_LeftElbow","FP_LeftShoulder"),
        ("Right",REL,RW,RSH,"FP_RightElbow","FP_RightShoulder"),
    ):
        axis=Vector(g2b(wrist)-g2b(elbow)).normalized()
        keep(add_ellipsoid(f"FP {side} / elbow articulation",elbow,(.105,.095,.095),mats["seam"],elbow_bone,12,8))
        keep(add_torus(f"FP {side} / elbow seam ring",tuple(Vector(elbow)+Vector(wrist-elbow)*.08),tuple(wrist[i]-elbow[i] for i in range(3)),.080,.007,mats["seam"],elbow_bone))
        keep(add_ellipsoid(f"FP {side} / shoulder shell",tuple(Vector(shoulder)+Vector((0,.012,.015))),(.13,.12,.13),mats["armor"],shoulder_bone,14,9))
        keep(add_box(f"FP {side} / shoulder retention plate",tuple(Vector(shoulder)+Vector((0,.07,.105))),(.13,.06,.035),mats["polymer"],shoulder_bone,.008))
        mid=Vector(elbow)*.43+Vector(wrist)*.57
        angle=math.atan2(wrist[1]-elbow[1],wrist[0]-elbow[0])
        keep(add_box(f"FP {side} / dorsal forearm shell",tuple(mid+Vector((0,0,.075))),(.13,.24,.045),mats["armor"],elbow_bone,.014,angle,("FP_"+side+"Elbow","FP_"+side+"Wrist"),elbow,wrist))
        keep(add_box(f"FP {side} / forearm inset",tuple(mid+Vector((0,0,.101))),(.085,.14,.018),mats["polymer"],elbow_bone,.008,angle,("FP_"+side+"Elbow","FP_"+side+"Wrist"),elbow,wrist))
        for sign in (-1,1):
            keep(add_box(f"FP {side} / orange service dash {sign}",tuple(mid+Vector((sign*.025,0,.114))),(.008,.055,.006),mats["orange"],elbow_bone,.001,angle,("FP_"+side+"Elbow","FP_"+side+"Wrist"),elbow,wrist))
            keep(add_ellipsoid(f"FP {side} / armour fastener {sign}",tuple(mid+Vector((sign*.047,.085,.105))),(.009,.009,.004),mats["steel"],elbow_bone,8,6))
    # Wrist gauntlets, straps, buckles and signal stitching.
    for side,wrist,hand,bone in (("Left",LW,LH,"FP_LeftWrist"),("Right",RW,RH,"FP_RightWrist")):
        axis=tuple(hand[i]-wrist[i] for i in range(3))
        keep(add_capsule(f"FP {side} / glove gauntlet",wrist,hand,.074,.069,mats["polymer"],bone,12,8,("FP_"+side+"Wrist","FP_"+side+"Hand")))
        keep(add_torus(f"FP {side} / cuff retention ring",tuple(Vector(wrist)+Vector(axis)*.035),axis,.073,.010,mats["armor"],bone))
        keep(add_torus(f"FP {side} / cuff hardware ring",tuple(Vector(wrist)+Vector(axis)*.095),axis,.070,.006,mats["steel"],bone))
        keep(add_box(f"FP {side} / cuff badge plate",tuple(Vector(wrist)+Vector((0,0,.073))),(.095,.055,.025),mats["armor"],bone,.009))
        keep(add_box(f"FP {side} / orange cuff marker",tuple(Vector(wrist)+Vector((0,0,.091))),(.048,.018,.008),mats["orange"],bone,.002))
        for sign in (-1,1):
            keep(add_ellipsoid(f"FP {side} / strap rivet {sign}",tuple(Vector(wrist)+Vector((sign*.056,.02,.055))),(.006,.006,.004),mats["steel"],bone,8,6))
            for k in range(3):
                keep(add_box(f"FP {side} / cuff stitch {sign}-{k}",tuple(Vector(wrist)+Vector((sign*.032,-.015+k*.018,.084))),(.004,.009,.003),mats["thread"],bone,.001))
    # Palms, dorsal plates and high-friction grip pads.
    keep(add_ellipsoid("FP Left / glove palm",LH,(.093,.080,.115),mats["rubber"],"FP_LeftHand",16,10))
    keep(add_ellipsoid("FP Right / glove palm",RH,(.090,.086,.118),mats["rubber"],"FP_RightHand",16,10))
    keep(add_box("FP Left / dorsal glove shell",tuple(Vector(LH)+Vector((0,.015,.075))),(.125,.105,.030),mats["polymer"],"FP_LeftHand",.014))
    keep(add_box("FP Right / dorsal glove shell",tuple(Vector(RH)+Vector((0,.005,.078))),(.122,.110,.032),mats["polymer"],"FP_RightHand",.014))
    for side,hand,bone in (("Left",LH,"FP_LeftHand"),("Right",RH,"FP_RightHand")):
        for row in range(3):
            for col in range(4):
                x=(col-1.5)*.028; y=(row-1)*.030
                z=(-.055 if side=="Left" else -.020)+row*.003
                keep(add_ellipsoid(f"FP {side} / palm traction node {row}-{col}",tuple(Vector(hand)+Vector((x,y,z))),(.004,.004,.003),mats["steel"],bone,6,5))
        for k in range(4):
            keep(add_box(f"FP {side} / palm heel seam {k}",tuple(Vector(hand)+Vector((-.04+k*.025,-.065,.065))),(.012,.0035,.003),mats["thread"],bone,.001))
        keep(add_ellipsoid(f"FP {side} / thumb web guard",tuple(Vector(hand)+Vector((.085,-.005,.005))),(.038,.045,.060),mats["polymer"],bone,12,8))
        keep(add_box(f"FP {side} / palm heel armour",tuple(Vector(hand)+Vector((0,-.075,.074))),(.095,.020,.020),mats["armor"],bone,.006))

    # Finger phalanges are individual mesh segments, each weighted to its named finger bone.
    for side,paths in (("Left",points["left_paths"]),("Right",points["right_paths"])):
        for finger,raw_points in paths.items():
            finger_points=[Vector(p) for p in raw_points]
            for k in range(len(finger_points)-1):
                radius={"Thumb":.018,"Index":.016,"Middle":.017,"Ring":.016,"Pinky":.014}[finger]
                bone=f"FP_{side}{finger}_{k+1:02d}"
                keep(add_capsule(f"FP {side} / {finger} phalanx {k+1}",tuple(finger_points[k]),tuple(finger_points[k+1]),radius,radius*.94,mats["rubber"],bone,8,6))
                if k < len(finger_points)-2:
                    mid=(finger_points[k]+finger_points[k+1])*.5
                    dorsal=mid+Vector((0,0,.014 if side=="Right" else .012))
                    keep(add_box(f"FP {side} / {finger} knuckle shell {k+1}",tuple(dorsal),(radius*2.1,radius*1.75,.012),mats["armor"],bone,.003))
                    keep(add_box(f"FP {side} / {finger} knuckle rib {k+1}",tuple(dorsal+Vector((0,0,.007))),(radius*1.15,radius*.32,.003),mats["steel"],bone,.001))
    # Subtle orange SHOTCLASH branding on both wrist cuffs.
    keep(add_brand_text(tuple(Vector(RW)+Vector((0,.035,.102))),mats["orange"],"FP_RightWrist"))
    keep(add_brand_text(tuple(Vector(LW)+Vector((0,.035,.102))),mats["orange"],"FP_LeftWrist"))
    return objects


def join_and_skin(objects, rig):
    mesh_objects=[obj for obj in objects if obj and obj.type=="MESH"]
    if not mesh_objects:
        raise RuntimeError("No first-person arm geometry was generated")
    bpy.ops.object.select_all(action="DESELECT")
    for obj in mesh_objects: obj.select_set(True)
    active=mesh_objects[0]
    bpy.context.view_layer.objects.active=active
    bpy.ops.object.join()
    mesh=bpy.context.object
    mesh.name="SHOTCLASH_FP_ARMS_MESH"
    mesh.parent=rig
    mesh.matrix_parent_inverse=rig.matrix_world.inverted()
    modifier=mesh.modifiers.new("SHOTCLASH FP skeletal deformation","ARMATURE")
    modifier.object=rig
    triangulate=mesh.modifiers.new("Triangle budget / triangulate","TRIANGULATE")
    bpy.context.view_layer.objects.active=mesh
    bpy.ops.object.modifier_apply(modifier=triangulate.name)
    mesh.data.update()
    triangles=len(mesh.data.polygons)
    if triangles >= 10000:
        raise RuntimeError(f"First-person arms exceed the 10,000 triangle budget: {triangles}")
    return mesh,triangles


def set_pose(rig, rotations=None, locations=None):
    rotations=rotations or {}; locations=locations or {}
    for bone in rig.pose.bones:
        bone.rotation_mode="XYZ"
        bone.rotation_euler=(0,0,0)
        bone.location=(0,0,0)
    for name,value in rotations.items(): rig.pose.bones[name].rotation_euler=value
    for name,value in locations.items(): rig.pose.bones[name].location=value


def push_action_to_nla(rig, name, keyframes):
    action=bpy.data.actions.new(name)
    rig.animation_data_create()
    rig.animation_data.action=action
    for frame,rotations,locations in keyframes:
        set_pose(rig,rotations,locations)
        for bone in rig.pose.bones:
            bone.keyframe_insert(data_path="rotation_euler",frame=frame,group=bone.name)
            bone.keyframe_insert(data_path="location",frame=frame,group=bone.name)
    for fcurve in getattr(action,"fcurves",[]):
        for key in fcurve.keyframe_points: key.interpolation="BEZIER"
    rig.animation_data.action=None
    track=rig.animation_data.nla_tracks.new()
    track.name=name
    strip=track.strips.new(name,1,action)
    strip.name=name
    strip.blend_type="REPLACE"
    strip.extrapolation="NOTHING"
    return action


def pose_local_delta(rig, bone_name, gltf_delta):
    delta = g2b(gltf_delta)
    basis = rig.data.bones[bone_name].matrix_local.to_3x3()
    return tuple(basis.inverted() @ delta)


def build_animations(rig):
    zero={}; no_location={}
    push_action_to_nla(rig,"FP_Idle",[
        (1,zero,no_location),(25,{"FP_LeftShoulder":(.012,0,0),"FP_RightShoulder":(-.010,0,0)},no_location),
        (49,zero,no_location),(73,{"FP_LeftShoulder":(-.012,0,0),"FP_RightShoulder":(.010,0,0)},no_location),(97,zero,no_location),
    ])
    push_action_to_nla(rig,"FP_Aim",[
        (1,zero,no_location),(12,{"FP_LeftShoulder":(-.035,0,.045),"FP_LeftElbow":(-.025,0,.055),"FP_RightShoulder":(.015,0,-.035),"FP_RightWrist":(-.025,0,0)},{}),
        (24,{"FP_LeftShoulder":(-.035,0,.045),"FP_LeftElbow":(-.025,0,.055),"FP_RightShoulder":(.015,0,-.035),"FP_RightWrist":(-.025,0,0)},{}),
    ])
    push_action_to_nla(rig,"FP_Fire",[
        (1,zero,{}),(3,{"FP_RightWrist":(-.075,0,0),"FP_LeftWrist":(-.035,0,0)},{"FP_Root":pose_local_delta(rig,"FP_Root",(0,.018,.052))}),
        (6,{"FP_RightWrist":(.018,0,0),"FP_LeftWrist":(.008,0,0)},{"FP_Root":pose_local_delta(rig,"FP_Root",(0,-.004,.014))}),(12,zero,{}),
    ])
    # Wrist translation is a controlled support-hand reach to the magazine well.
    reload_rot_a={"FP_LeftElbow":(.18,0,.08),"FP_LeftWrist":(-.22,0,.18),"FP_LeftHand":(.15,0,-.12)}
    reload_rot_b={"FP_LeftElbow":(.32,0,.15),"FP_LeftWrist":(-.38,0,.32),"FP_LeftHand":(.30,0,-.18)}
    push_action_to_nla(rig,"FP_Reload_Base",[
        (1,zero,{}),(10,reload_rot_a,{"FP_LeftWrist":pose_local_delta(rig,"FP_LeftWrist",(0,-.20,.28))}),(22,reload_rot_b,{"FP_LeftWrist":pose_local_delta(rig,"FP_LeftWrist",(0,-.37,.48))}),
        (34,reload_rot_a,{"FP_LeftWrist":pose_local_delta(rig,"FP_LeftWrist",(0,-.24,.32))}),(45,zero,{}),(60,zero,{}),
    ])
    bpy.context.scene.frame_start=1
    bpy.context.scene.frame_end=97
    bpy.context.scene.render.fps=60


def render_fps_preview(rig, preview_path: Path):
    scene=bpy.context.scene
    scene.render.engine="CYCLES"
    scene.cycles.samples=24
    scene.cycles.use_denoising=True
    scene.render.resolution_x=1280
    scene.render.resolution_y=720
    scene.render.resolution_percentage=100
    scene.render.image_settings.file_format="PNG"
    scene.view_settings.view_transform="AgX"
    world=bpy.data.worlds.new("SHOTCLASH / FP studio") if not bpy.data.worlds else bpy.data.worlds[0]
    scene.world=world; world.use_nodes=True
    world.node_tree.nodes["Background"].inputs["Color"].default_value=(.012,.018,.023,1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value=.28
    bpy.ops.object.camera_add(location=(0,0,0))
    camera=bpy.context.object; camera.name="Inspection only / first-person camera"
    camera.rotation_euler=(math.pi/2,0,0)
    camera.data.lens=24
    camera.data.sensor_width=36
    scene.camera=camera
    # Standard VX-4 hip transform for the inspection render only.
    rig.location=g2b((.34,-.31,-.62))
    lights=[((-2.5,-2.5,2.5),850,3.0,(.78,.88,1.0)),((2.2,2.0,2.0),900,2.6,(1.0,.56,.32)),((0.0,3.0,1.4),500,2.0,(.32,.62,.78))]
    for i,(loc,power,size,color) in enumerate(lights):
        data=bpy.data.lights.new(f"Inspection / softbox {i+1}",type="AREA")
        data.energy=power; data.shape="DISK"; data.size=size; data.color=color
        obj=bpy.data.objects.new(data.name,data); scene.collection.objects.link(obj); obj.location=loc
        obj.rotation_euler=(Vector((0,0,0))-obj.location).to_track_quat("-Z","Y").to_euler()
    scene.render.filepath=str(preview_path)
    bpy.ops.render.render(write_still=True)
    rig.location=(0,0,0)
    # Remove inspection-only camera and lights before export/validation if called pre-export.
    bpy.data.objects.remove(camera,do_unlink=True)
    for obj in list(scene.objects):
        if obj.name.startswith("Inspection / softbox"):
            bpy.data.objects.remove(obj,do_unlink=True)


def export_glb(rig, mesh, output: Path):
    bpy.ops.object.select_all(action="DESELECT")
    rig.select_set(True); mesh.select_set(True)
    bpy.context.view_layer.objects.active=rig
    bpy.ops.export_scene.gltf(
        filepath=str(output),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_animations=True,
        export_skins=True,
        export_nla_strips=True,
        export_force_sampling=True,
        export_materials="EXPORT",
        export_cameras=False,
        export_lights=False,
    )
    if not output.is_file() or output.stat().st_size < 100000:
        raise RuntimeError(f"GLB export missing or unexpectedly small: {output}")


def validate_glb(path: Path):
    # Re-import into a clean scene and validate the exported, not merely source, model.
    clear_scene()
    bpy.ops.import_scene.gltf(filepath=str(path))
    armatures=[obj for obj in bpy.context.scene.objects if obj.type=="ARMATURE"]
    meshes=[obj for obj in bpy.context.scene.objects if obj.type=="MESH"]
    if len(armatures)!=1 or not meshes:
        raise RuntimeError(f"Expected one armature and mesh geometry after GLB re-import; got {len(armatures)} rigs / {len(meshes)} meshes")
    bone_names={bone.name for bone in armatures[0].data.bones}
    required={"FP_LeftShoulder","FP_LeftElbow","FP_LeftWrist","FP_LeftHand","FP_RightShoulder","FP_RightElbow","FP_RightWrist","FP_RightHand","FP_WeaponGripSocket","FP_WeaponSupportSocket",*GLTF_SUPPORTS.keys()}
    missing=required-bone_names
    if missing: raise RuntimeError("Missing exported rig/socket bones: "+", ".join(sorted(missing)))
    triangles=sum(sum(max(1,len(poly.vertices)-2) for poly in obj.data.polygons) for obj in meshes)
    if triangles>=10000: raise RuntimeError(f"Exported arms exceed 10,000 triangles: {triangles}")
    actions={action.name for action in bpy.data.actions}
    missing_clips=[name for name in CLIPS if not any(name in action for action in actions)]
    if missing_clips: raise RuntimeError("Missing exported animation clips: "+", ".join(missing_clips))
    materials={slot.material.name for obj in meshes for slot in obj.material_slots if slot.material}
    if len(materials)<5: raise RuntimeError(f"Expected layered PBR materials; found only {len(materials)}")
    if any("Weapon" in obj.name or "Rifle" in obj.name for obj in meshes):
        raise RuntimeError("Weapon mesh must not be included in the first-person arms asset")
    return {
        "file":path.name,"bytes":path.stat().st_size,"sha256":hashlib.sha256(path.read_bytes()).hexdigest(),
        "triangles":triangles,"materials":sorted(materials),"boneCount":len(bone_names),
        "animationClips":sorted(name for name in CLIPS),"weaponMeshIncluded":False,
        "supportSockets":GLTF_SUPPORTS,"inspection":"GLB re-import passed rig, socket, animation, PBR and triangle-budget checks",
    }


def main():
    addon_utils.enable("io_scene_gltf2",default_set=True,persistent=True)
    if bpy.app.version<(4,2,0): raise RuntimeError(f"Blender 4.2+ required; found {bpy.app.version_string}")
    args=parse_args(); output=Path(args.output).expanduser().resolve(); output.parent.mkdir(parents=True,exist_ok=True)
    preview=Path(args.preview).expanduser().resolve(); preview.parent.mkdir(parents=True,exist_ok=True)
    clear_scene(); bpy.context.scene.unit_settings.system="METRIC"
    mats=make_materials(); rig,points=build_rig(); objects=build_geometry(rig,points,mats)
    mesh,triangles=join_and_skin(objects,rig)
    build_animations(rig)
    render_fps_preview(rig,preview)
    export_glb(rig,mesh,output)
    report=validate_glb(output)
    manifest={
        "schemaVersion":1,"generator":"tools/blender/generate_first_person_arms.py","blenderVersion":bpy.app.version_string,
        "coordinateSystem":{"authoring":"Blender Z-up","glb":"glTF Y-up; camera forward -Z","weaponPivot":"FP_WeaponGripSocket aligns to weapon SC_GRIP","units":"meters"},
        "assets":[report],"license":"Original procedural SHOTCLASH geometry; no third-party meshes or textures.",
        "thirdPartyAssets":[],
    }
    print("[SHOTCLASH] generated and re-imported first-person arms:",json.dumps(manifest,indent=2))
    print("[SHOTCLASH] preview:",preview)


if __name__=="__main__":
    main()