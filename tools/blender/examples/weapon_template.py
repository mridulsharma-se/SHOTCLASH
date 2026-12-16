#!/usr/bin/env python3
"""Copyable starter generator for a SHOTCLASH weapon.

This deliberately creates a small neutral fixture, not a production weapon.
Run from the repository root:
  blender --background --factory-startup --python tools/blender/examples/weapon_template.py -- --output /tmp/shotclash-template-weapon
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import bpy

BLENDER_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BLENDER_DIR))

from weapon_materials import build_weapon_materials
from weapon_pipeline import (
    add_bevel, add_weighted_normals, ensure_uv_map, export_glb,
    save_editable_source, write_manifest,
)
from weapon_render import render_all_previews
from weapon_validation import (
    build_manifest_entry, reimport_and_validate, validate_weapon_scene,
)


def create_marker(name, root, location):
    marker = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(marker)
    marker.parent = root
    marker.location = location
    return marker


def create_mesh(name, dimensions, location, parent, material):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 0.0, 0.0))
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = dimensions
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.parent = parent
    obj.location = location
    obj.data.materials.append(material)
    add_bevel(obj, min(0.006, min(dimensions) * 0.12), segments=3)
    add_weighted_normals(obj)
    ensure_uv_map(obj)
    return obj


def create_clip(obj, name, channel, axis, keys):
    """Create a real keyframed Action and expose it as a named NLA clip."""
    obj.animation_data_create()
    obj.animation_data.action = None
    base_location = obj.location.copy()
    base_rotation = obj.rotation_euler.copy()
    for frame, offset in keys:
        bpy.context.scene.frame_set(frame)
        if channel == "location":
            value = base_location.copy()
            value[axis] += offset
            obj.location = value
        else:
            value = base_rotation.copy()
            value[axis] += offset
            obj.rotation_euler = value
        obj.keyframe_insert(data_path=channel, frame=frame, group=name)
    action = obj.animation_data.action
    if action is None:
        raise RuntimeError(f"{name}: failed to create keyframed Action")
    action.name = name
    track = obj.animation_data.nla_tracks.new()
    track.name = name
    strip = track.strips.new(name, int(keys[0][0]), action)
    strip.name = name
    obj.animation_data.action = None
    obj.location = base_location
    obj.rotation_euler = base_rotation
    return action


def build_weapon():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    bpy.context.scene.unit_settings.system = "METRIC"

    root = bpy.data.objects.new("SC_ROOT", None)
    bpy.context.collection.objects.link(root)
    root.location = (0.0, 0.0, 0.0)

    # Required marker empties are direct children of SC_ROOT. Blender muzzle +Y
    # becomes glTF/Three.js forward -Z when exported with export_yup enabled.
    create_marker("SC_MUZZLE", root, (0.0, 1.10, 0.20))
    create_marker("SC_ADS", root, (0.0, 0.24, 0.44))
    create_marker("SC_EJECT", root, (0.16, 0.20, 0.20))
    create_marker("SC_GRIP", root, (0.0, 0.0, 0.0))

    materials = build_weapon_materials("SC TEMPLATE")
    create_mesh("SC_RECEIVER_BODY", (0.20, 0.52, 0.18),
                (0.0, 0.18, 0.18), root, materials["graphite"])
    create_mesh("SC_HANDGUARD_BODY", (0.17, 0.40, 0.14),
                (0.0, 0.62, 0.20), root, materials["reinforced_polymer"])
    create_mesh("SC_BARREL_BODY", (0.055, 0.48, 0.055),
                (0.0, 0.90, 0.21), root, materials["brushed_steel"])

    # Moving assemblies remain independent pivots with their own mesh children.
    magazine = create_marker("SC_MAGAZINE", root, (0.0, 0.10, -0.12))
    create_mesh("SC_MAGAZINE_MESH", (0.11, 0.15, 0.25),
                (0.0, 0.0, 0.0), magazine, materials["reinforced_polymer"])
    bolt = create_marker("SC_BOLT", root, (0.0, 0.22, 0.30))
    create_mesh("SC_BOLT_MESH", (0.09, 0.18, 0.055),
                (0.0, 0.0, 0.0), bolt, materials["brushed_steel"])

    create_clip(root, "SC_Idle", "location", 2, ((1, 0.0), (24, 0.005), (48, 0.0)))
    create_clip(bolt, "SC_Fire", "location", 1, ((1, 0.0), (3, -0.02), (7, 0.0)))
    create_clip(magazine, "SC_Reload", "location", 2, ((1, 0.0), (12, -0.06), (24, -0.10), (36, 0.0)))
    create_clip(root, "SC_Inspect", "rotation_euler", 1, ((1, 0.0), (18, 0.10), (36, 0.0)))
    bpy.context.scene.frame_set(1)
    return root


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", default="/tmp/shotclash-template-weapon")
    args = parser.parse_args(argv)
    output = Path(args.output).expanduser().resolve()
    output.mkdir(parents=True, exist_ok=True)
    glb = output / "shotclash_template_weapon.glb"
    source = output / "shotclash_template_weapon.blend"
    if glb.exists() or source.exists() or (output / "manifest.json").exists():
        raise RuntimeError(f"Refusing to overwrite existing template output in {output}")

    root = build_weapon()
    authored = validate_weapon_scene(root)
    save_editable_source(source)
    export_glb(root, glb)
    imported = reimport_and_validate(glb)
    previews = render_all_previews(output / "previews", "shotclash_template_weapon",
                                   target=(0.0, 0.30, 0.20), scale=2.0, resolution=(800, 533))
    entry = build_manifest_entry(glb, imported)
    write_manifest(output / "manifest.json", [entry], {
        "exampleGenerator": "tools/blender/examples/weapon_template.py",
        "blenderVersion": bpy.app.version_string,
    })
    print(f"[SHOTCLASH] example generated: {glb}")
    print(f"[SHOTCLASH] authored triangles: {authored['triangles']}; GLB bytes: {glb.stat().st_size}")
    for name, path in previews.items():
        print(f"[SHOTCLASH] preview {name}: {path}")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"[SHOTCLASH] example generator FAILED: {error}", file=sys.stderr)
        raise SystemExit(1)
