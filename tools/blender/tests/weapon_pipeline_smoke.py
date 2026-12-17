#!/usr/bin/env python3
"""Cross-version end-to-end smoke test for the reusable SHOTCLASH weapon toolkit.

Run from the repository root:
  blender --background --factory-startup --python tools/blender/tests/weapon_pipeline_smoke.py -- --output /tmp/shotclash-weapon-smoke
"""
from __future__ import annotations

import argparse
import importlib
import json
import sys
from pathlib import Path

import bpy

BLENDER_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BLENDER_DIR))

import weapon_materials
import weapon_pipeline
import weapon_render
import weapon_validation
from weapon_materials import attach_pbr_texture, build_weapon_materials
from weapon_pipeline import (
    add_bevel, add_weighted_normals, ensure_uv_map, export_glb,
    reimport_and_validate, save_editable_source, write_manifest,
)
from weapon_render import render_all_previews
from weapon_validation import (
    build_manifest_entry, clear_scene_for_import, diagnose_legacy_glb,
    validate_animation_clips, validate_attachment_nodes, validate_component_hierarchy,
    validate_materials, validate_mesh_topology,
    validate_normals, validate_texture_budgets, validate_uvs,
    validate_weapon_scene, verify_manifest_entry, write_validation_report,
)


def _new_empty(name, parent, location=(0.0, 0.0, 0.0)):
    obj = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(obj)
    obj.parent = parent
    obj.location = location
    return obj


def _add_mesh(name, dimensions, location, parent, material):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 0.0, 0.0))
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = dimensions
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.parent = parent
    obj.location = location
    obj.data.materials.append(material)
    add_bevel(obj, min(0.006, min(dimensions) * 0.12), 2)
    add_weighted_normals(obj)
    ensure_uv_map(obj)
    return obj


def _create_clip(obj, name, keys, channel="location", axis=2):
    obj.animation_data_create()
    obj.animation_data.action = None
    original_location = obj.location.copy()
    original_rotation = obj.rotation_euler.copy()
    for frame, amount in keys:
        bpy.context.scene.frame_set(frame)
        if channel == "location":
            value = original_location.copy()
            value[axis] += amount
            obj.location = value
        else:
            value = original_rotation.copy()
            value[axis] += amount
            obj.rotation_euler = value
        obj.keyframe_insert(data_path=channel, frame=frame, group=name)
    action = obj.animation_data.action
    if action is None:
        raise RuntimeError(f"{name}: Blender did not create an Action")
    action.name = name
    track = obj.animation_data.nla_tracks.new()
    track.name = name
    strip = track.strips.new(name, int(keys[0][0]), action)
    strip.name = name
    obj.animation_data.action = None
    obj.location = original_location
    obj.rotation_euler = original_rotation
    return action


def _build_fixture():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    root = bpy.data.objects.new("SC_ROOT", None)
    bpy.context.collection.objects.link(root)
    root.location = (0.0, 0.0, 0.0)

    markers = {
        "SC_MUZZLE": (0.0, 1.12, 0.20),
        "SC_ADS": (0.0, 0.30, 0.46),
        "SC_EJECT": (0.16, 0.22, 0.22),
        "SC_GRIP": (0.0, 0.0, 0.0),
    }
    for name, location in markers.items():
        _new_empty(name, root, location)

    materials = build_weapon_materials("SC SMOKE")
    legacy_material_keys = {"steel", "polymer", "rubber", "orange", "glass", "brass", "shell"}
    if not legacy_material_keys.issubset(materials):
        raise RuntimeError("Shared material library dropped a legacy generator key")
    # Tiny packed generated maps exercise image-node wiring and GLB embedding.
    basecolor_image = bpy.data.images.new("SC_SMOKE_BASECOLOR", width=64, height=64, alpha=True)
    basecolor_image.generated_color = (0.08, 0.12, 0.16, 1.0)
    basecolor_image.pack()
    attach_pbr_texture(materials["graphite"], basecolor_image, "base_color")
    normal_image = bpy.data.images.new("SC_SMOKE_NORMAL", width=64, height=64, alpha=True)
    normal_image.generated_color = (0.5, 0.5, 1.0, 1.0)
    normal_image.pack()
    attach_pbr_texture(materials["brushed_steel"], normal_image, "normal")
    _add_mesh("SC_RECEIVER_BODY", (0.20, 0.54, 0.18), (0.0, 0.18, 0.18), root, materials["graphite"])
    _add_mesh("SC_HANDGUARD_BODY", (0.17, 0.42, 0.14), (0.0, 0.63, 0.20), root, materials["reinforced_polymer"])
    _add_mesh("SC_BARREL_BODY", (0.055, 0.48, 0.055), (0.0, 0.90, 0.21), root, materials["brushed_steel"])
    _add_mesh("SC_STOCK_BODY", (0.15, 0.30, 0.14), (0.0, -0.34, 0.17), root, materials["coated_metal"])
    _add_mesh("SC_OPTIC_BODY", (0.11, 0.16, 0.10), (0.0, 0.27, 0.46), root, materials["optic_glass"])

    magazine = _new_empty("SC_MAGAZINE", root, (0.0, 0.10, -0.12))
    _add_mesh("SC_MAGAZINE_SHELL", (0.11, 0.15, 0.25), (0.0, 0.0, 0.0), magazine, materials["reinforced_polymer"])
    bolt = _new_empty("SC_BOLT", root, (0.0, 0.22, 0.30))
    _add_mesh("SC_BOLT_CARRIER", (0.09, 0.18, 0.055), (0.0, 0.0, 0.0), bolt, materials["brushed_steel"])

    _create_clip(root, "SC_Idle", ((1, 0.0), (24, 0.006), (48, 0.0)), "location", 2)
    _create_clip(bolt, "SC_Fire", ((1, 0.0), (3, -0.025), (7, 0.0)), "location", 1)
    _create_clip(magazine, "SC_Reload", ((1, 0.0), (12, -0.06), (24, -0.10), (36, 0.0)), "location", 2)
    _create_clip(root, "SC_Inspect", ((1, 0.0), (18, 0.11), (36, 0.0)), "rotation_euler", 1)

    bpy.context.scene.frame_set(1)
    return root


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", default="/tmp/shotclash-weapon-pipeline-smoke")
    args = parser.parse_args(argv)
    output = Path(args.output).expanduser().resolve()
    if output.exists() and any(output.iterdir()):
        raise RuntimeError(f"Refusing to overwrite non-empty smoke output directory: {output}")
    output.mkdir(parents=True, exist_ok=True)

    modules = {}
    for name in ("weapon_pipeline", "weapon_materials", "weapon_validation", "weapon_render"):
        modules[name] = importlib.import_module(name).__file__

    root = _build_fixture()
    authored = validate_weapon_scene(root)
    validate_attachment_nodes(root)
    validate_component_hierarchy(root)
    validate_animation_clips(root)
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    for mesh in meshes:
        validate_mesh_topology(mesh)
        validate_uvs(mesh)
        validate_normals(mesh)
    material_report = validate_materials(meshes)
    texture_report = validate_texture_budgets()
    if texture_report["textureCount"] < 2:
        raise RuntimeError("Smoke fixture did not exercise packed PBR texture validation")

    source_path = output / "weapon_pipeline_fixture.blend"
    save_editable_source(source_path)
    glb_path = output / "weapon_pipeline_fixture.glb"
    export_glb(root, glb_path)
    imported = reimport_and_validate(glb_path)
    if imported["textures"]["textureCount"] != texture_report["textureCount"]:
        raise RuntimeError(
            "Clean re-import texture validation counted stale/unreferenced Blender images: "
            f"authored={texture_report['textureCount']} imported={imported['textures']['textureCount']}"
        )

    previews = render_all_previews(output / "previews", "weapon_pipeline_fixture",
                                   target=(0.0, 0.35, 0.20), scale=2.0, resolution=(800, 533))
    missing_previews = [str(path) for path in previews.values() if not path.is_file() or path.stat().st_size == 0]
    if missing_previews:
        raise RuntimeError("Missing/empty preview renders: " + ", ".join(missing_previews))

    entry = build_manifest_entry(glb_path, imported)
    manifest_path = write_manifest(output / "manifest.json", [entry], {
        "smokeTest": True,
        "blenderVersion": bpy.app.version_string,
    })
    if not verify_manifest_entry(glb_path, entry):
        raise RuntimeError("SHA-256 manifest verification failed")

    # A deliberately old-style single-mesh GLB proves legacy files are diagnosed,
    # not silently accepted as strict pipeline assets or automatically migrated.
    clear_scene_for_import()
    bpy.ops.mesh.primitive_cube_add(size=0.25)
    legacy_mesh = bpy.context.object
    legacy_mesh.name = "LEGACY_SINGLE_MESH"
    ensure_uv_map(legacy_mesh)
    bpy.ops.object.select_all(action="DESELECT")
    legacy_mesh.select_set(True)
    bpy.context.view_layer.objects.active = legacy_mesh
    legacy_path = output / "legacy_diagnostic_fixture.glb"
    import addon_utils
    addon_utils.enable("io_scene_gltf2", default_set=True, persistent=True)
    operator = bpy.ops.export_scene.gltf
    available = {prop.identifier for prop in operator.get_rna_type().properties}
    legacy_options = {
        "filepath": str(legacy_path), "export_format": "GLB", "use_selection": True,
        "export_yup": True, "export_animations": False,
    }
    operator(**{key: value for key, value in legacy_options.items() if key in available})
    legacy_report = diagnose_legacy_glb(legacy_path)
    if legacy_report["classification"] != "legacy":
        raise RuntimeError(f"Legacy diagnostic fixture was misclassified: {legacy_report['classification']}")
    if not any("SC_ROOT" in warning for warning in legacy_report["warnings"]):
        raise RuntimeError("Legacy diagnostic did not report the missing SC_ROOT marker")

    report = {
        "status": "passed",
        "blenderVersion": bpy.app.version_string,
        "modules": modules,
        "authoredScene": authored,
        "cleanReimport": imported,
        "materials": material_report,
        "textures": texture_report,
        "glb": {"path": str(glb_path), "bytes": glb_path.stat().st_size,
                "sha256": entry["sha256"]},
        "editableSource": str(source_path),
        "manifest": str(manifest_path),
        "legacyDiagnostic": legacy_report,
        "previews": {name: str(path) for name, path in previews.items()},
        "checks": [
            "four module imports", "separate magazine and bolt pivots",
            "shared material assignment", "packed base-color and normal PBR textures",
            "texture dimension, payload and memory budgets", "UV generation and validation",
            "actual SC_Idle/SC_Fire/SC_Reload/SC_Inspect animation channels",
            "GLB export and clean-scene re-import", "required markers and axes",
            "topology, normals, materials, textures and bounds",
            "front/side/top/three-quarter renders", "material close-up",
            "first-person preview", "deterministic SHA-256 manifest",
            "legacy single-mesh GLB classified as legacy with missing-contract warnings",
        ],
    }
    report_path = write_validation_report(output / "validation-report.json", report)
    print("[SHOTCLASH] weapon pipeline smoke test passed")
    print(json.dumps({"report": str(report_path), "glb": report["glb"],
                      "previews": report["previews"], "blenderVersion": bpy.app.version_string},
                     indent=2, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"[SHOTCLASH] weapon pipeline smoke test FAILED: {error}", file=sys.stderr)
        raise SystemExit(1)
