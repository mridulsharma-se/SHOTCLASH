#!/usr/bin/env python3
"""Generate an original low-poly SHOTCLASH weapon pack as GLB files.

Run from the repository root:
  blender --background --python tools/blender/generate_weapon_pack.py -- --output client/public/assets/weapons

This script has not been executed in the current development environment.
Inspect each exported GLB in a viewer before integrating it into the game.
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
    parser.add_argument("--output", default="client/public/assets/weapons")
    return parser.parse_args(argv)


def material(name: str, color: tuple[float, float, float, float], metallic: float, roughness: float):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = color
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = color
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    return mat


def box(name: str, size: tuple[float, float, float], location: tuple[float, float, float], mat, bevel: float = 0.015):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(mat)
    if bevel > 0:
        modifier = obj.modifiers.new("Machined edge bevel", "BEVEL")
        modifier.width = bevel
        modifier.segments = 2
        modifier.limit_method = "ANGLE"
        obj.modifiers.new("Weighted corner normals", "WEIGHTED_NORMAL")
    return obj


def cylinder_y(name: str, radius: float, depth: float, location: tuple[float, float, float], mat, vertices: int = 20):
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=vertices,
        radius=radius,
        depth=depth,
        location=location,
        rotation=(math.radians(90), 0, 0),
    )
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    for polygon in obj.data.polygons:
        polygon.use_smooth = True
    bevel = obj.modifiers.new("Barrel edge bevel", "BEVEL")
    bevel.width = 0.006
    bevel.segments = 2
    obj.modifiers.new("Weighted normals", "WEIGHTED_NORMAL")
    return obj


def cylinder_z(name: str, radius: float, depth: float, location: tuple[float, float, float], mat):
    bpy.ops.mesh.primitive_cylinder_add(vertices=20, radius=radius, depth=depth, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    for polygon in obj.data.polygons:
        polygon.use_smooth = True
    return obj


def clear_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)


def build_weapon(weapon_id: str, mats: dict):
    dark, steel, orange, polymer = mats["dark"], mats["steel"], mats["orange"], mats["polymer"]
    parts = []
    def add(obj):
        parts.append(obj)
        return obj

    if weapon_id == "assault_rifle":
        add(box("AR receiver", (0.22, 0.58, 0.18), (0, -0.2, 0.04), dark))
        add(box("AR handguard", (0.19, 0.34, 0.14), (0, -0.56, 0.04), steel))
        add(cylinder_y("AR barrel", 0.034, 0.68, (0, -0.92, 0.08), steel))
        add(box("AR stock", (0.18, 0.34, 0.15), (0, 0.25, 0.02), polymer))
        add(box("AR magazine", (0.12, 0.28, 0.14), (0, -0.24, -0.18), steel, 0.01))
        add(box("AR pistol grip", (0.12, 0.22, 0.14), (0, -0.08, -0.17), polymer))
        add(box("AR optic base", (0.12, 0.12, 0.08), (0, -0.25, 0.16), dark))
        add(box("AR optic", (0.08, 0.11, 0.1), (0, -0.25, 0.25), orange, 0.008))
        add(box("AR muzzle brake", (0.09, 0.08, 0.08), (0, -1.29, 0.08), dark))
    elif weapon_id == "sniper":
        add(box("Sniper receiver", (0.24, 0.78, 0.18), (0, -0.34, 0.04), dark))
        add(box("Sniper fore-end", (0.17, 0.5, 0.13), (0, -0.82, 0.03), steel))
        add(cylinder_y("Sniper long barrel", 0.026, 1.05, (0, -1.45, 0.09), steel))
        add(box("Sniper stock", (0.2, 0.48, 0.16), (0, 0.28, 0.02), polymer))
        add(box("Sniper cheek rest", (0.19, 0.18, 0.08), (0, 0.22, 0.14), orange))
        add(cylinder_y("Sniper scope tube", 0.064, 0.42, (0, -0.42, 0.23), dark))
        add(cylinder_y("Sniper scope front ring", 0.08, 0.045, (0, -0.64, 0.23), steel))
        add(box("Sniper bipod left", (0.035, 0.28, 0.035), (-0.08, -0.88, -0.1), steel))
        add(box("Sniper bipod right", (0.035, 0.28, 0.035), (0.08, -0.88, -0.1), steel))
    elif weapon_id == "shotgun":
        add(box("Shotgun receiver", (0.25, 0.58, 0.2), (0, -0.2, 0.04), dark))
        add(cylinder_y("Shotgun left barrel", 0.046, 0.78, (-0.065, -0.85, 0.09), steel))
        add(cylinder_y("Shotgun right barrel", 0.046, 0.78, (0.065, -0.85, 0.09), steel))
        add(box("Shotgun pump", (0.29, 0.25, 0.16), (0, -0.62, -0.015), polymer))
        add(box("Shotgun stock", (0.18, 0.38, 0.16), (0, 0.26, 0.015), polymer))
        add(box("Shotgun grip", (0.13, 0.23, 0.15), (0, -0.12, -0.17), dark))
        add(cylinder_y("Shotgun magazine tube", 0.035, 0.54, (0, -0.78, -0.1), dark))
        add(box("Shotgun top sight", (0.07, 0.1, 0.05), (0, -0.34, 0.16), orange))
    elif weapon_id == "smg":
        add(box("SMG receiver", (0.19, 0.45, 0.16), (0, -0.18, 0.04), dark))
        add(box("SMG handguard", (0.16, 0.24, 0.13), (0, -0.52, 0.03), steel))
        add(cylinder_y("SMG short barrel", 0.03, 0.42, (0, -0.76, 0.08), steel))
        add(box("SMG folding stock", (0.15, 0.22, 0.12), (0, 0.12, 0.02), polymer))
        add(box("SMG curved magazine", (0.12, 0.29, 0.14), (0.04, -0.18, -0.17), steel, 0.025))
        add(box("SMG grip", (0.12, 0.2, 0.14), (0, -0.1, -0.17), polymer))
        add(box("SMG top rail", (0.13, 0.22, 0.05), (0, -0.22, 0.14), orange))
    else:
        add(box("Pistol slide", (0.17, 0.42, 0.14), (0, -0.16, 0.09), steel, 0.012))
        add(box("Pistol frame", (0.15, 0.36, 0.12), (0, -0.2, 0.01), dark))
        add(cylinder_y("Pistol barrel", 0.027, 0.34, (0, -0.54, 0.11), steel))
        add(box("Pistol grip", (0.13, 0.25, 0.15), (0, -0.1, -0.16), polymer))
        add(box("Pistol magazine base", (0.1, 0.07, 0.13), (0, -0.13, -0.3), steel))
        add(box("Pistol rear sight", (0.07, 0.05, 0.07), (0, 0.03, 0.18), orange))

    root = bpy.data.objects.new("SHOTCLASH_" + weapon_id.upper(), None)
    bpy.context.collection.objects.link(root)
    root.empty_display_type = "PLAIN_AXES"
    for obj in parts:
        obj.parent = root
    return root, parts


def export_weapon(weapon_id: str, output: Path, mats: dict) -> str:
    clear_scene()
    root, parts = build_weapon(weapon_id, mats)
    bpy.ops.object.select_all(action="DESELECT")
    root.select_set(True)
    for obj in parts:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = root
    filepath = output / f"shotclash_{weapon_id}.glb"
    bpy.ops.export_scene.gltf(
        filepath=str(filepath),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
    )
    return filepath.name


def main() -> None:
    args = arguments()
    output = Path(args.output).expanduser().resolve()
    output.mkdir(parents=True, exist_ok=True)

    bpy.context.scene.unit_settings.system = "METRIC"
    mats = {
        "dark": material("SC | Graphite Alloy", (0.035, 0.055, 0.07, 1), 0.78, 0.3),
        "steel": material("SC | Brushed Steel", (0.25, 0.31, 0.34, 1), 0.82, 0.26),
        "orange": material("SC | Signal Orange", (0.95, 0.25, 0.055, 1), 0.42, 0.38),
        "polymer": material("SC | Tactical Polymer", (0.045, 0.065, 0.075, 1), 0.12, 0.82),
    }

    exported = []
    for weapon_id in ("assault_rifle", "sniper", "shotgun", "smg", "pistol"):
        exported.append(export_weapon(weapon_id, output, mats))

    manifest = {
        "generator": "tools/blender/generate_weapon_pack.py",
        "status": "generated by this script when executed; inspect before game integration",
        "assets": exported,
        "licence": "original procedural SHOTCLASH project geometry",
        "third_party_assets": [],
    }
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print("Exported SHOTCLASH weapon pack to", output)


if __name__ == "__main__":
    main()
