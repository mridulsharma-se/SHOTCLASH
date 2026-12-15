#!/usr/bin/env python3
"""Generate original rigged SHOTCLASH red/blue soldier characters as animated GLBs.

Run from the repository root:
  blender --background --python tools/blender/generate_character_pack.py -- --output client/public/assets/characters

The generator is authored but not executed in environments without Blender.
Inspect exported GLBs and test their skeleton/animation before game integration.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import bpy


def arguments() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", default="client/public/assets/characters")
    return parser.parse_args(argv)


def clear_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for action in list(bpy.data.actions):
        bpy.data.actions.remove(action)


def make_material(name: str, color: tuple[float, float, float, float], metallic: float, roughness: float):
    material = bpy.data.materials.new(name)
    material.diffuse_color = color
    material.use_nodes = True
    shader = material.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = color
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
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
    root.tail = (0, 0, 0.82)

    def bone(bone_name, head, tail, parent):
        item = bones.new(bone_name)
        item.head = head
        item.tail = tail
        item.parent = parent
        item.use_connect = False
        return item

    spine = bone("spine", (0, 0, 0.82), (0, 0, 1.42), root)
    bone("head", (0, 0, 1.42), (0, 0, 1.92), spine)
    for side, sign in (("L", -1), ("R", 1)):
        upper_arm = bone("upper_arm." + side, (sign * 0.28, 0, 1.34), (sign * 0.43, 0, 1.05), spine)
        bone("lower_arm." + side, (sign * 0.43, 0, 1.05), (sign * 0.39, -0.08, 0.82), upper_arm)
        thigh = bone("thigh." + side, (sign * 0.14, 0, 0.82), (sign * 0.15, 0, 0.43), root)
        bone("shin." + side, (sign * 0.15, 0, 0.43), (sign * 0.15, -0.04, 0.1), thigh)

    bpy.ops.object.mode_set(mode="OBJECT")
    rig.show_in_front = True
    rig.data.display_type = "OCTAHEDRAL"
    return rig


def weighted_box(name, dimensions, location, material, rig, bone_name, bevel=0.025):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = dimensions
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(material)
    if bevel > 0:
        modifier = obj.modifiers.new("Armour bevel", "BEVEL")
        modifier.width = bevel
        modifier.segments = 2
        obj.modifiers.new("Weighted normals", "WEIGHTED_NORMAL")
    group = obj.vertex_groups.new(name=bone_name)
    group.add(list(range(len(obj.data.vertices))), 1.0, "REPLACE")
    skin = obj.modifiers.new("Character armature", "ARMATURE")
    skin.object = rig
    obj.parent = rig
    return obj


def weighted_sphere(name, radius, location, scale, material, rig, bone_name):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=12, radius=radius, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(material)
    for polygon in obj.data.polygons:
        polygon.use_smooth = True
    group = obj.vertex_groups.new(name=bone_name)
    group.add(list(range(len(obj.data.vertices))), 1.0, "REPLACE")
    skin = obj.modifiers.new("Character armature", "ARMATURE")
    skin.object = rig
    obj.parent = rig
    return obj


def add_walk_cycle(rig) -> None:
    action = bpy.data.actions.new("SHOTCLASH_Walk_Cycle")
    rig.animation_data_create()
    rig.animation_data.action = action
    for pose_bone in rig.pose.bones:
        pose_bone.rotation_mode = "XYZ"

    for frame in (1, 13, 25, 37, 49):
        phase = (frame - 1) / 48 * math.tau
        swing = math.sin(phase) * 0.48
        rig.pose.bones["thigh.L"].rotation_euler.x = swing
        rig.pose.bones["thigh.R"].rotation_euler.x = -swing
        rig.pose.bones["shin.L"].rotation_euler.x = max(0, -math.sin(phase)) * 0.52
        rig.pose.bones["shin.R"].rotation_euler.x = max(0, math.sin(phase)) * 0.52
        rig.pose.bones["upper_arm.L"].rotation_euler.x = -swing * 0.65
        rig.pose.bones["upper_arm.R"].rotation_euler.x = swing * 0.65
        rig.pose.bones["lower_arm.L"].rotation_euler.x = 0.12
        rig.pose.bones["lower_arm.R"].rotation_euler.x = 0.12
        for pose_bone in rig.pose.bones:
            pose_bone.keyframe_insert(data_path="rotation_euler", frame=frame, group=pose_bone.name)

    for fcurve in action.fcurves:
        for keyframe in fcurve.keyframe_points:
            keyframe.interpolation = "BEZIER"
    bpy.context.scene.frame_start = 1
    bpy.context.scene.frame_end = 48
    bpy.context.scene.render.fps = 24


def build_character(team: str, output: Path) -> str:
    clear_scene()
    is_red = team == "red"
    armor_color = (0.42, 0.12, 0.08, 1) if is_red else (0.07, 0.22, 0.34, 1)
    accent_color = (0.96, 0.32, 0.12, 1) if is_red else (0.16, 0.66, 0.92, 1)
    armor = make_material("SC_" + team.upper() + "_Armour", armor_color, 0.34, 0.58)
    accent = make_material("SC_" + team.upper() + "_TeamMark", accent_color, 0.48, 0.38)
    polymer = make_material("SC_Tactical_Polymer", (0.025, 0.045, 0.06, 1), 0.12, 0.78)
    steel = make_material("SC_Brushed_Steel", (0.27, 0.34, 0.38, 1), 0.82, 0.28)
    visor = make_material("SC_Visor", (0.12, 0.48, 0.58, 1), 0.72, 0.2)

    rig = make_rig("SHOTCLASH_" + team.upper() + "_SOLDIER")
    weighted_box("Armoured torso", (0.56, 0.34, 0.62), (0, 0, 1.13), armor, rig, "spine")
    weighted_box("Chest plate", (0.42, 0.055, 0.24), (0, -0.19, 1.22), steel, rig, "spine", 0.018)
    weighted_box("Team insignia", (0.08, 0.035, 0.2), (0, -0.226, 1.22), accent, rig, "spine", 0.008)
    weighted_box("Backpack", (0.38, 0.2, 0.46), (0, 0.22, 1.22), polymer, rig, "spine")
    weighted_sphere("Helmet", 0.23, (0, 0, 1.72), (1, 0.92, 1.08), armor, rig, "head")
    weighted_box("Armoured visor", (0.34, 0.055, 0.1), (0, -0.205, 1.72), visor, rig, "head", 0.012)
    weighted_box("Helmet stripe", (0.07, 0.04, 0.18), (0, -0.02, 1.92), accent, rig, "head", 0.01)

    for side, sign in (("L", -1), ("R", 1)):
        weighted_sphere("Shoulder_" + side, 0.17, (sign * 0.34, 0, 1.35), (1.1, 0.9, 0.9), accent, rig, "spine")
        weighted_box("Upper_arm_" + side, (0.18, 0.2, 0.38), (sign * 0.37, 0, 1.18), armor, rig, "upper_arm." + side)
        weighted_box("Forearm_" + side, (0.16, 0.18, 0.3), (sign * 0.4, -0.045, 0.94), polymer, rig, "lower_arm." + side)
        weighted_box("Glove_" + side, (0.16, 0.17, 0.13), (sign * 0.39, -0.08, 0.79), steel, rig, "lower_arm." + side)
        weighted_box("Thigh_" + side, (0.22, 0.24, 0.4), (sign * 0.15, 0, 0.62), armor, rig, "thigh." + side)
        weighted_box("Shin_" + side, (0.2, 0.23, 0.34), (sign * 0.15, -0.025, 0.27), polymer, rig, "shin." + side)
        weighted_box("Boot_" + side, (0.22, 0.36, 0.14), (sign * 0.15, -0.08, 0.08), steel, rig, "shin." + side)

    weighted_box("Carried rifle receiver", (0.12, 0.48, 0.11), (0.42, -0.12, 1.02), polymer, rig, "lower_arm.R")
    weighted_box("Carried rifle barrel", (0.055, 0.42, 0.055), (0.42, -0.48, 1.03), steel, rig, "lower_arm.R", 0.008)
    weighted_box("Carried rifle optic", (0.08, 0.11, 0.07), (0.42, -0.16, 1.13), accent, rig, "lower_arm.R", 0.008)

    add_walk_cycle(rig)
    bpy.ops.object.select_all(action="DESELECT")
    rig.select_set(True)
    for obj in bpy.context.scene.objects:
        if obj != rig and obj.type == "MESH":
            obj.select_set(True)
    bpy.context.view_layer.objects.active = rig
    filepath = output / f"shotclash_soldier_{team}.glb"
    bpy.ops.export_scene.gltf(
        filepath=str(filepath),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_animations=True,
        export_skins=True,
    )
    return filepath.name


def main() -> None:
    args = arguments()
    output = Path(args.output).expanduser().resolve()
    output.mkdir(parents=True, exist_ok=True)
    bpy.context.scene.unit_settings.system = "METRIC"
    assets = [build_character(team, output) for team in ("red", "blue")]
    manifest = {
        "generator": "tools/blender/generate_character_pack.py",
        "status": "generated by this script when executed; inspect before game integration",
        "assets": assets,
        "rig": "root/spine/head/upper_arm/lower_arm/thigh/shin",
        "animation": "SHOTCLASH_Walk_Cycle",
        "licence": "original procedural SHOTCLASH project geometry",
        "third_party_assets": [],
    }
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\\n", encoding="utf-8")
    print("Exported SHOTCLASH rigged character pack to", output)


if __name__ == "__main__":
    main()
