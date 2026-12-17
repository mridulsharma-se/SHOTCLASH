#!/usr/bin/env python3
"""Headless end-to-end smoke test for the reusable weapon pipeline."""
from __future__ import annotations
import argparse
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import bpy
from weapon_pipeline import (add_bevel, add_weighted_normals, ensure_uv_map,
    validate_mesh_topology, validate_uvs, validate_weapon_scene, save_editable_source,
    export_glb, reimport_and_validate, build_manifest_entry, render_inspection_views,
    write_manifest)


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", default="/tmp/shotclash-weapon-pipeline-smoke")
    args = parser.parse_args(argv)
    output = Path(args.output).resolve()
    output.mkdir(parents=True, exist_ok=True)
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    root = bpy.data.objects.new("SC_ROOT", None)
    bpy.context.collection.objects.link(root)
    for name, location in (("SC_MUZZLE", (0, 0.8, 0.1)), ("SC_ADS", (0, 0.1, 0.42)),
                           ("SC_EJECT", (0.18, 0.05, 0.1)), ("SC_GRIP", (0, 0, 0))):
        marker = bpy.data.objects.new(name, None)
        bpy.context.collection.objects.link(marker)
        marker.parent = root
        marker.location = location
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0.2, 0.1))
    mesh = bpy.context.object
    mesh.name = "SC_SMOKE_RECEIVER"
    mesh.dimensions = (0.18, 0.6, 0.16)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    mesh.parent = root
    add_bevel(mesh, 0.008, 2)
    add_weighted_normals(mesh)
    bpy.context.view_layer.objects.active = mesh
    bpy.ops.object.modifier_apply(modifier=mesh.modifiers[0].name)
    bpy.ops.object.modifier_apply(modifier=mesh.modifiers[0].name)
    ensure_uv_map(mesh)
    validate_mesh_topology(mesh)
    validate_uvs(mesh)
    root.animation_data_create()
    for name, end in (("SC_Idle", 24), ("SC_Fire", 7), ("SC_Reload", 36), ("SC_Inspect", 36)):
        action = bpy.data.actions.new(name)
        root.animation_data.action = action
        root.location.z = 0.0
        root.keyframe_insert(data_path="location", frame=1)
        root.location.z = 0.02
        root.keyframe_insert(data_path="location", frame=end)
        track = root.animation_data.nla_tracks.new()
        track.name = name
        track.strips.new(name, 1, action)
        root.animation_data.action = None
    report = validate_weapon_scene(root)
    source = output / "pipeline_smoke.blend"
    save_editable_source(source, overwrite=True)
    glb = output / "pipeline_smoke.glb"
    export_glb(root, glb)
    imported_report = reimport_and_validate(glb)
    entry = build_manifest_entry(glb, imported_report)
    write_manifest(output / "manifest.json", [entry], {"smokeTest": True})
    render_inspection_views(output / "views", "pipeline_smoke", target=(0, 0.2, 0.1), scale=1.8)
    print("[SHOTCLASH] Blender weapon pipeline smoke test passed:", report, imported_report)


if __name__ == "__main__":
    main()
