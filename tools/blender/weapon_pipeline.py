#!/usr/bin/env python3
"""Reusable validation, export, inspection and manifest utilities for SHOTCLASH weapons.

Import from a weapon generator after adding this directory to sys.path:
    from weapon_pipeline import validate_weapon_scene, export_and_validate_weapon
"""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path

import bpy
from mathutils import Vector

REQUIRED_NODES = ("SC_ROOT", "SC_MUZZLE", "SC_ADS", "SC_EJECT", "SC_GRIP")
OPTIONAL_COMPONENTS = (
    "SC_MAGAZINE", "SC_BOLT", "SC_SLIDE", "SC_PUMP", "SC_CHARGING_HANDLE",
    "SC_STOCK", "SC_TRIGGER", "SC_SAFETY",
)
ANIMATION_CLIPS = ("SC_Idle", "SC_Fire", "SC_Reload", "SC_Inspect")
DEFAULT_BUDGETS = {"triangles": 18000, "file_bytes": 8 * 1024 * 1024,
                   "texture_dimension": 4096, "texture_bytes": 16 * 1024 * 1024}


def add_bevel(obj, width: float = 0.004, segments: int = 3, name: str = "SC / precision bevel"):
    if obj.type != "MESH" or width <= 0:
        return None
    modifier = obj.modifiers.new(name, "BEVEL")
    modifier.width = width
    modifier.segments = max(1, int(segments))
    modifier.limit_method = "ANGLE"
    return modifier


def add_weighted_normals(obj, name: str = "SC / weighted normals"):
    if obj.type != "MESH":
        return None
    modifier = obj.modifiers.new(name, "WEIGHTED_NORMAL")
    modifier.keep_sharp = True
    return modifier


def ensure_uv_map(obj, margin: float = 0.02):
    """Create deterministic smart-projected UVs for a mesh that has none."""
    if obj.type != "MESH":
        return False
    mesh = obj.data
    if not mesh.uv_layers:
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(island_margin=margin)
        bpy.ops.object.mode_set(mode="OBJECT")
    return bool(mesh.uv_layers)


def validate_uvs(obj):
    if obj.type != "MESH":
        return
    if not obj.data.uv_layers:
        raise RuntimeError(f"{obj.name}: missing UV map")
    uv_data = obj.data.uv_layers.active.data
    for loop_uv in uv_data:
        uv = loop_uv.uv
        if not (math.isfinite(uv.x) and math.isfinite(uv.y)):
            raise RuntimeError(f"{obj.name}: non-finite UV coordinate")
        if uv.x < -0.001 or uv.x > 1.001 or uv.y < -0.001 or uv.y > 1.001:
            raise RuntimeError(f"{obj.name}: UV outside 0-1 tile")


def validate_mesh_topology(obj):
    if obj.type != "MESH":
        return
    mesh = obj.data
    if not mesh.vertices or not mesh.polygons:
        raise RuntimeError(f"{obj.name}: empty mesh")
    if any(len(poly.vertices) < 3 for poly in mesh.polygons):
        raise RuntimeError(f"{obj.name}: face has fewer than three vertices")
    if any(poly.area <= 1e-10 for poly in mesh.polygons):
        raise RuntimeError(f"{obj.name}: degenerate zero-area face")
    if any(not math.isfinite(float(v)) for vertex in mesh.vertices for v in vertex.co):
        raise RuntimeError(f"{obj.name}: non-finite vertex coordinate")
    for edge in mesh.edges:
        if len(edge.vertices) != 2 or edge.vertices[0] == edge.vertices[1]:
            raise RuntimeError(f"{obj.name}: invalid edge topology")
    # Loose edges are tolerated for imported bevel geometry; non-manifold edges
    # with more than two linked faces are not.
    edge_lookup = {tuple(sorted(edge.vertices)): index for index, edge in enumerate(mesh.edges)}
    edge_faces = [0] * len(mesh.edges)
    for polygon in mesh.polygons:
        for edge_index in polygon.edge_keys:
            index = edge_lookup.get(tuple(sorted(edge_index)))
            if index is not None:
                edge_faces[index] += 1
    if any(count > 2 for count in edge_faces):
        raise RuntimeError(f"{obj.name}: non-manifold edge shared by more than two faces")


def _mesh_triangles(objects):
    return sum(max(0, len(poly.vertices) - 2) for obj in objects if obj.type == "MESH"
               for poly in obj.data.polygons)


def validate_texture_budgets(budgets=None):
    limits = dict(DEFAULT_BUDGETS)
    limits.update(budgets or {})
    for image in bpy.data.images:
        if image.source not in {"FILE", "GENERATED"}:
            continue
        width, height = image.size
        if width > limits["texture_dimension"] or height > limits["texture_dimension"]:
            raise RuntimeError(f"{image.name}: texture exceeds {limits['texture_dimension']}px")
        texture_bytes = 0
        if image.packed_file:
            texture_bytes = len(image.packed_file.data)
        elif image.source == "FILE" and image.filepath:
            image_path = Path(bpy.path.abspath(image.filepath))
            if image_path.is_file():
                texture_bytes = image_path.stat().st_size
        if texture_bytes > limits["texture_bytes"]:
            raise RuntimeError(f"{image.name}: texture exceeds byte budget")


def validate_animation_clips(root, required=ANIMATION_CLIPS):
    names = set()
    for track in getattr(getattr(root, "animation_data", None), "nla_tracks", []):
        for strip in track.strips:
            if strip.action:
                names.add(strip.action.name)
    for action in bpy.data.actions:
        if action.name.startswith("SC_"):
            names.add(action.name)
    missing = sorted(set(required) - names)
    if missing:
        raise RuntimeError(f"{root.name}: missing animation clips: {', '.join(missing)}")
    for name in required:
        action = bpy.data.actions.get(name)
        if action is not None:
            curves = getattr(action, "fcurves", [])
            if not curves and not getattr(action, "layers", None):
                raise RuntimeError(f"{name}: animation clip has no channels")


def validate_attachment_nodes(root, required=REQUIRED_NODES):
    objects = {obj.name: obj for obj in bpy.context.scene.objects}
    if root is None or root.name != "SC_ROOT" or root.parent is not None:
        raise RuntimeError("Weapon hierarchy must have a top-level SC_ROOT")
    missing = [name for name in required if name not in objects]
    if missing:
        raise RuntimeError(f"Missing attachment nodes: {', '.join(missing)}")
    grip = objects["SC_GRIP"]
    if grip.parent is None or (root and grip.parent != root):
        raise RuntimeError("SC_GRIP must be parented directly to SC_ROOT")
    if grip.parent and (grip.location.length > 1e-4):
        raise RuntimeError("SC_GRIP must remain at the weapon origin")
    muzzle = objects["SC_MUZZLE"]
    if muzzle.matrix_world.translation.y <= grip.matrix_world.translation.y + 0.1:
        raise RuntimeError("SC_MUZZLE must point along positive Blender Y")
    return objects


def validate_weapon_scene(root, budgets=None, required_animations=ANIMATION_CLIPS):
    limits = dict(DEFAULT_BUDGETS)
    limits.update(budgets or {})
    nodes = validate_attachment_nodes(root)
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if not meshes:
        raise RuntimeError("Weapon contains no mesh objects")
    # Animated subassemblies must stay separate; never join the entire weapon.
    for obj in meshes:
        validate_mesh_topology(obj)
        validate_uvs(obj)
    triangles = _mesh_triangles(meshes)
    if triangles < 1 or triangles > limits["triangles"]:
        raise RuntimeError(f"Triangle budget exceeded: {triangles}/{limits['triangles']}")
    validate_texture_budgets(limits)
    validate_animation_clips(root, required_animations)
    return {"triangles": triangles, "meshObjects": len(meshes),
            "nodes": sorted(nodes), "animations": list(required_animations)}


def export_glb(root, filepath: Path):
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
    bpy.ops.export_scene.gltf(filepath=str(filepath), export_format="GLB", use_selection=True,
                              export_apply=True, export_yup=True, export_materials="EXPORT",
                              export_cameras=False, export_lights=False, export_animations=True)
    return filepath


def reimport_and_validate(filepath: Path, root_name="SC_ROOT", budgets=None):
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    bpy.ops.import_scene.gltf(filepath=str(filepath))
    root = bpy.data.objects.get(root_name)
    if root is None:
        # Importers may promote the first scene node; find the top-level empty.
        root = next((obj for obj in bpy.context.scene.objects if obj.type == "EMPTY" and obj.parent is None), None)
    if root is None:
        raise RuntimeError("GLB re-import has no SC_ROOT hierarchy")
    return validate_weapon_scene(root, budgets)


def sha256_file(path: Path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def build_manifest_entry(filepath: Path, report: dict, budgets=None):
    limits = dict(DEFAULT_BUDGETS)
    limits.update(budgets or {})
    size = filepath.stat().st_size
    if size > limits["file_bytes"]:
        raise RuntimeError(f"{filepath.name}: file size {size} exceeds {limits['file_bytes']} bytes")
    return {"file": filepath.name, "bytes": size, "sha256": sha256_file(filepath), **report}


def write_manifest(path: Path, entries, metadata=None):
    payload = {"schemaVersion": 2, "pipeline": "SHOTCLASH Blender weapon pipeline",
               "assets": sorted(entries, key=lambda entry: entry["file"])}
    if metadata:
        payload.update(metadata)
    # Stable ordering and no wall-clock timestamp keep identical builds reproducible.
    path.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def save_editable_source(path: Path, overwrite: bool = False):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and not overwrite:
        raise RuntimeError(f"Refusing to overwrite editable Blender source: {path}")
    bpy.ops.wm.save_as_mainfile(filepath=str(path))


def render_inspection_views(output_dir: Path, basename: str, target=(0, 0, 0), scale=2.5):
    """Render front, side, top and three-quarter views in a neutral studio."""
    output_dir.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    engine_items = scene.render.bl_rna.properties["engine"].enum_items.keys()
    preferred_engine = "BLENDER_EEVEE_NEXT" if bpy.app.version >= (4, 2, 0) else "BLENDER_EEVEE"
    scene.render.engine = preferred_engine if preferred_engine in engine_items else ("BLENDER_EEVEE" if "BLENDER_EEVEE" in engine_items else "CYCLES")
    scene.render.resolution_x, scene.render.resolution_y = 1200, 800
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "AgX"
    world = scene.world or bpy.data.worlds.new("SC / neutral inspection studio")
    scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.055, 0.065, 0.075, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.45
    target_v = Vector(target)
    views = {
        "front": ((0, -4.2, 0.5), "-Z"),
        "side": ((4.2, 0, 0.5), "X"),
        "top": ((0, 0, 4.2), "Z"),
        "three-quarter": ((3.2, -3.8, 2.5), "3Q"),
    }
    created = []
    for view, (location, _) in views.items():
        bpy.ops.object.camera_add(location=location)
        camera = bpy.context.object
        camera.name = f"SC_INSPECTION_CAMERA_{view}"
        camera.data.type = "ORTHO"
        camera.data.ortho_scale = scale
        camera.rotation_euler = (target_v - camera.location).to_track_quat("-Z", "Y").to_euler()
        scene.camera = camera
        for index, (loc, energy, color) in enumerate([
            ((-3, -2, 4), 850, (0.82, 0.89, 1.0)),
            ((3, 2, 3), 1050, (1.0, 0.72, 0.5)),
            ((-2, 3, 1), 650, (0.42, 0.72, 1.0)),
        ]):
            data = bpy.data.lights.new(f"SC_STUDIO_{view}_{index}", "AREA")
            data.energy, data.shape, data.size, data.color = energy, "DISK", 3.0, color
            light = bpy.data.objects.new(data.name, data)
            scene.collection.objects.link(light)
            light.location = loc
            light.rotation_euler = (target_v - light.location).to_track_quat("-Z", "Y").to_euler()
            created.append(light)
        scene.render.filepath = str(output_dir / f"{basename}_{view}.png")
        bpy.ops.render.render(write_still=True)
        created.extend([camera])
        for obj in list(created):
            if obj and obj.name in bpy.data.objects:
                bpy.data.objects.remove(obj, do_unlink=True)
        created.clear()
    return [output_dir / f"{basename}_{view}.png" for view in views]


def export_and_validate_weapon(root, filepath: Path, source_path: Path, budgets=None):
    """Validate authored scene, save .blend, export GLB, then clean-scene re-import."""
    authored = validate_weapon_scene(root, budgets)
    save_editable_source(source_path)
    export_glb(root, filepath)
    if filepath.stat().st_size > (budgets or {}).get("file_bytes", DEFAULT_BUDGETS["file_bytes"]):
        raise RuntimeError("Exported GLB exceeds file-size budget")
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    bpy.ops.import_scene.gltf(filepath=str(filepath))
    imported_root = bpy.data.objects.get("SC_ROOT")
    if imported_root is None:
        imported_root = next((obj for obj in bpy.context.scene.objects if obj.type == "EMPTY" and obj.parent is None), None)
    imported = validate_weapon_scene(imported_root, budgets)
    return {"authored": authored, "reimported": imported,
            "bytes": filepath.stat().st_size, "sha256": sha256_file(filepath)}
