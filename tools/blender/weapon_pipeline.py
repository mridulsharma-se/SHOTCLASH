#!/usr/bin/env python3
"""Backward-compatible SHOTCLASH Blender weapon production facade.

New generators may import from weapon_pipeline, weapon_materials,
weapon_validation and weapon_render. Implementations live in the focused
modules; this facade preserves the original imports used by existing scripts.
"""
from __future__ import annotations

import json
from pathlib import Path

import bpy

from weapon_validation import (
    ANIMATION_CLIPS,
    DEFAULT_BUDGETS,
    OPTIONAL_COMPONENTS,
    REQUIRED_NODES,
    build_manifest_entry,
    clear_scene_for_import,
    diagnose_legacy_glb,
    get_bounding_box,
    parse_glb,
    reimport_and_validate,
    sha256_file,
    validate_animation_clips,
    validate_attachment_nodes,
    validate_component_hierarchy,
    validate_coordinate_orientation,
    validate_glb_integrity,
    validate_materials,
    validate_mesh_topology,
    validate_normals,
    validate_texture_budgets,
    validate_uvs,
    validate_weapon_scene,
    verify_manifest_entry,
    write_validation_report,
)
from weapon_render import (
    configure_studio_scene,
    render_all_previews,
    render_first_person_preview,
    render_inspection_views,
    render_material_closeup,
)
from weapon_validation import write_validation_report as _write_validation_report


def add_bevel(obj, width: float = 0.004, segments: int = 3,
              name: str = "SC / precision bevel"):
    """Add a version-tolerant angle-limited hard-surface bevel modifier."""
    if obj.type != "MESH" or width <= 0:
        return None
    modifier = obj.modifiers.new(name, "BEVEL")
    if hasattr(modifier, "width"):
        modifier.width = float(width)
    if hasattr(modifier, "segments"):
        modifier.segments = max(1, int(segments))
    if hasattr(modifier, "limit_method"):
        modifier.limit_method = "ANGLE"
    if hasattr(modifier, "harden_normals"):
        modifier.harden_normals = True
    return modifier


def add_weighted_normals(obj, name: str = "SC / weighted normals"):
    """Add weighted normals where supported; retain Blender's smooth normals otherwise."""
    if obj.type != "MESH":
        return None
    try:
        modifier = obj.modifiers.new(name, "WEIGHTED_NORMAL")
    except (TypeError, RuntimeError):
        # Blender builds without the modifier still retain valid mesh normals.
        return None
    if hasattr(modifier, "keep_sharp"):
        modifier.keep_sharp = True
    if hasattr(modifier, "weight"):
        modifier.weight = 50
    return modifier


def ensure_uv_map(obj, margin: float = 0.02):
    """Create a deterministic smart-projected UV layer if the mesh has none."""
    if obj.type != "MESH":
        return False
    mesh = obj.data
    if mesh.uv_layers:
        return True
    view_layer = bpy.context.view_layer
    previous_active = view_layer.objects.active
    previous_mode = obj.mode
    try:
        if previous_mode != "OBJECT":
            bpy.ops.object.mode_set(mode="OBJECT")
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        view_layer.objects.active = obj
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(island_margin=float(margin))
        bpy.ops.object.mode_set(mode="OBJECT")
    finally:
        if obj.name in bpy.data.objects and obj.mode != "OBJECT":
            bpy.ops.object.mode_set(mode="OBJECT")
        bpy.ops.object.select_all(action="DESELECT")
        if previous_active and previous_active.name in bpy.data.objects:
            previous_active.select_set(True)
            view_layer.objects.active = previous_active
    return bool(mesh.uv_layers)


def export_glb(root, filepath: Path | str):
    """Export the selected weapon hierarchy as GLB, including NLA animation clips."""
    import addon_utils
    addon_utils.enable("io_scene_gltf2", default_set=True, persistent=True)
    filepath = Path(filepath)
    filepath.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    selected = [root]
    frontier = list(root.children)
    while frontier:
        child = frontier.pop()
        selected.append(child)
        frontier.extend(child.children)
    for obj in selected:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = root
    operator = bpy.ops.export_scene.gltf
    available = {prop.identifier for prop in operator.get_rna_type().properties}
    preferred = {
        "filepath": str(filepath),
        "export_format": "GLB",
        "use_selection": True,
        "export_apply": True,
        "export_yup": True,
        "export_materials": "EXPORT",
        "export_cameras": False,
        "export_lights": False,
        "export_animations": True,
        "export_nla_strips": True,
        "export_force_sampling": True,
        "export_frame_range": True,
    }
    kwargs = {key: value for key, value in preferred.items() if key in available}
    operator(**kwargs)
    if not filepath.is_file() or filepath.stat().st_size <= 20:
        raise RuntimeError(f"GLB export did not produce a valid file: {filepath}")
    return filepath


def save_editable_source(path: Path | str, overwrite: bool = False):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and not overwrite:
        raise RuntimeError(f"Refusing to overwrite editable Blender source: {path}")
    bpy.ops.wm.save_as_mainfile(filepath=str(path))
    return path


def write_manifest(path: Path | str, entries, metadata=None):
    """Write stable, sorted JSON; caller-provided metadata must not contain timestamps."""
    payload = {
        "schemaVersion": 2,
        "pipeline": "SHOTCLASH Blender weapon pipeline",
        "assets": sorted(entries, key=lambda entry: entry["file"]),
    }
    if metadata:
        payload.update(metadata)
    output = Path(path)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(payload, indent=2, sort_keys=True, allow_nan=False) + "\n",
                      encoding="utf-8")
    return output


def export_and_validate_weapon(root, filepath: Path | str, source_path: Path | str,
                               budgets=None):
    """Validate authored scene, preserve source, export, then validate a clean re-import."""
    authored = validate_weapon_scene(root, budgets)
    save_editable_source(source_path)
    output = export_glb(root, filepath)
    imported = reimport_and_validate(output, budgets=budgets)
    return {"authored": authored, "reimported": imported,
            "bytes": output.stat().st_size, "sha256": sha256_file(output)}


# Explicit compatibility alias retained for scripts that used the old helper name.
write_validation_report_json = _write_validation_report
