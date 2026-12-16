#!/usr/bin/env python3
"""Shared, version-tolerant SHOTCLASH Blender and GLB validation.

This module is intentionally independent from weapon_pipeline.py so it can be
imported directly by generators, tests and CI without circular dependencies.
"""
from __future__ import annotations

import hashlib
import json
import math
import struct
from pathlib import Path
from typing import Any

import bpy
from mathutils import Vector

REQUIRED_NODES = ("SC_ROOT", "SC_MUZZLE", "SC_ADS", "SC_EJECT", "SC_GRIP")
OPTIONAL_COMPONENTS = (
    "SC_RECEIVER", "SC_BARREL", "SC_HANDGUARD", "SC_STOCK", "SC_MAGAZINE",
    "SC_BOLT", "SC_SLIDE", "SC_PUMP", "SC_CHARGING_HANDLE", "SC_TRIGGER",
    "SC_SAFETY", "SC_OPTIC",
)
ANIMATION_CLIPS = ("SC_Idle", "SC_Fire", "SC_Reload", "SC_Inspect")
# The hard ceiling supports future hero rifles. Class-specific lower bounds are
# review targets only; the validator never adds geometry to satisfy a target.
DEFAULT_BUDGETS = {
    "triangles": 45000,
    "file_bytes": 8 * 1024 * 1024,
    "texture_dimension": 4096,
    "texture_bytes": 16 * 1024 * 1024,
    "texture_total_bytes": 128 * 1024 * 1024,
}
GLB_MAGIC = b"glTF"
GLB_JSON_CHUNK = 0x4E4F534A
GLB_BIN_CHUNK = 0x004E4942
QUALITY_TARGETS = {
    "rifle": (30000, 45000),
    "smg": (25000, 40000),
    "shotgun": (25000, 40000),
    "pistol": (18000, 28000),
}


def _limits(budgets: dict | None = None) -> dict:
    result = dict(DEFAULT_BUDGETS)
    result.update(budgets or {})
    return result


def _objects(scene=None) -> list:
    scene = scene or bpy.context.scene
    return list(scene.objects)


def _action_curve_count(action) -> int:
    """Count keyframe curves in both legacy Actions (4.2) and layered Actions (5.x)."""
    curves = getattr(action, "fcurves", None)
    if curves is not None:
        try:
            return len(curves)
        except (TypeError, AttributeError):
            pass
    count = 0
    for layer in getattr(action, "layers", ()):
        for strip in getattr(layer, "strips", ()):
            for bag in getattr(strip, "channelbags", ()):
                count += len(getattr(bag, "fcurves", ()))
    return count


def _action_has_keyframes(action) -> bool:
    if _action_curve_count(action) <= 0:
        return False
    try:
        start, end = action.frame_range
        return math.isfinite(float(start)) and math.isfinite(float(end)) and end > start
    except (TypeError, ValueError, AttributeError):
        return True


def _action_names_in_scene(scene=None) -> dict[str, list]:
    found: dict[str, list] = {}
    for obj in _objects(scene):
        animation_data = getattr(obj, "animation_data", None)
        if not animation_data:
            continue
        action = getattr(animation_data, "action", None)
        if action:
            found.setdefault(action.name, []).append(action)
        for track in getattr(animation_data, "nla_tracks", ()):
            for strip in track.strips:
                if strip.action:
                    # Blender 4.2 imports clip actions with an object suffix, while
                    # preserving the exact animation clip name on the NLA track.
                    found.setdefault(track.name, []).append(strip.action)
                    found.setdefault(strip.name or strip.action.name, []).append(strip.action)
                    found.setdefault(strip.action.name, []).append(strip.action)
    # Orphaned Actions are deliberately ignored: a clip must be attached to a
    # scene object/NLA track, not merely exist in bpy.data.actions.
    return found


def validate_mesh_topology(obj) -> dict:
    if obj.type != "MESH":
        return {"object": obj.name, "skipped": True}
    mesh = obj.data
    if not mesh.vertices or not mesh.polygons:
        raise RuntimeError(f"{obj.name}: empty mesh")
    if any(len(poly.vertices) < 3 for poly in mesh.polygons):
        raise RuntimeError(f"{obj.name}: face has fewer than three vertices")
    mesh.update()
    if any(not math.isfinite(float(poly.area)) or poly.area <= 1e-10 for poly in mesh.polygons):
        raise RuntimeError(f"{obj.name}: degenerate or non-finite face area")
    if any(not math.isfinite(float(component)) for vertex in mesh.vertices for component in vertex.co):
        raise RuntimeError(f"{obj.name}: non-finite vertex coordinate")
    edge_lookup = {tuple(sorted(edge.vertices)): index for index, edge in enumerate(mesh.edges)}
    edge_faces = [0] * len(mesh.edges)
    for polygon in mesh.polygons:
        for edge_key in polygon.edge_keys:
            index = edge_lookup.get(tuple(sorted(edge_key)))
            if index is not None:
                edge_faces[index] += 1
    if any(count > 2 for count in edge_faces):
        raise RuntimeError(f"{obj.name}: non-manifold edge shared by more than two faces")
    return {"object": obj.name, "vertices": len(mesh.vertices), "faces": len(mesh.polygons),
            "edges": len(mesh.edges)}


def validate_uvs(obj, tolerance: float = 0.001) -> dict:
    if obj.type != "MESH":
        return {"object": obj.name, "skipped": True}
    mesh = obj.data
    if not mesh.uv_layers or mesh.uv_layers.active is None:
        raise RuntimeError(f"{obj.name}: missing UV map")
    uv_data = mesh.uv_layers.active.data
    if not uv_data:
        raise RuntimeError(f"{obj.name}: empty UV map")
    for loop_uv in uv_data:
        uv = loop_uv.uv
        if not (math.isfinite(float(uv.x)) and math.isfinite(float(uv.y))):
            raise RuntimeError(f"{obj.name}: non-finite UV coordinate")
        if uv.x < -tolerance or uv.x > 1.0 + tolerance or uv.y < -tolerance or uv.y > 1.0 + tolerance:
            raise RuntimeError(f"{obj.name}: UV outside 0-1 tile")
    return {"object": obj.name, "uvLayers": len(mesh.uv_layers), "uvLoops": len(uv_data)}


def validate_normals(obj, tolerance: float = 0.02) -> dict:
    if obj.type != "MESH":
        return {"object": obj.name, "skipped": True}
    obj.data.update()
    if not obj.data.polygons:
        raise RuntimeError(f"{obj.name}: cannot validate normals on an empty mesh")
    for polygon in obj.data.polygons:
        normal = polygon.normal
        values = (float(normal.x), float(normal.y), float(normal.z))
        length = math.sqrt(sum(value * value for value in values))
        if not all(math.isfinite(value) for value in values) or not math.isfinite(length):
            raise RuntimeError(f"{obj.name}: non-finite polygon normal")
        if abs(length - 1.0) > tolerance:
            raise RuntimeError(f"{obj.name}: polygon normal is not normalized ({length:.4f})")
    return {"object": obj.name, "normals": len(obj.data.polygons)}


def validate_materials(mesh_objects=None, require_principled: bool = True) -> dict:
    mesh_objects = list(mesh_objects if mesh_objects is not None else
                        [obj for obj in _objects() if obj.type == "MESH"])
    material_names = set()
    missing = []
    for obj in mesh_objects:
        if not obj.material_slots:
            missing.append(obj.name)
            continue
        assigned = [slot.material for slot in obj.material_slots if slot.material is not None]
        if not assigned:
            missing.append(obj.name)
            continue
        for material in assigned:
            material_names.add(material.name)
            if require_principled and not material.use_nodes:
                raise RuntimeError(f"{obj.name}: material {material.name} has no node-based PBR shader")
            if require_principled and material.use_nodes:
                nodes = material.node_tree.nodes if material.node_tree else ()
                principled = next((node for node in nodes if node.type == "BSDF_PRINCIPLED"), None)
                if principled is None:
                    raise RuntimeError(f"{obj.name}: material {material.name} has no Principled BSDF")
                for socket_name in ("Base Color", "Metallic", "Roughness"):
                    socket = principled.inputs.get(socket_name)
                    if socket is None:
                        continue
                    value = socket.default_value
                    values = tuple(value) if hasattr(value, "__iter__") else (value,)
                    if not all(math.isfinite(float(component)) for component in values):
                        raise RuntimeError(f"{material.name}: non-finite {socket_name}")
    if missing:
        raise RuntimeError("Meshes without assigned materials: " + ", ".join(sorted(missing)))
    if not material_names:
        raise RuntimeError("Weapon has no material references")
    return {"materialCount": len(material_names), "materials": sorted(material_names)}


def validate_texture_budgets(budgets: dict | None = None, mesh_objects=None) -> dict:
    """Validate images used by this weapon, not orphan images left by prior imports.

    ``mesh_objects=None`` retains the historical all-scene behavior for callers
    that use this helper directly. ``validate_weapon_scene`` passes its mesh set
    so repeated clean-scene imports cannot double-count stale Blender image data.
    """
    limits = _limits(budgets)
    if mesh_objects is None:
        images_to_check = list(bpy.data.images)
    else:
        referenced_images = {}
        for obj in mesh_objects:
            for slot in obj.material_slots:
                material = slot.material
                if material is None or not material.use_nodes or material.node_tree is None:
                    continue
                for node in material.node_tree.nodes:
                    image = getattr(node, "image", None)
                    if image is not None:
                        referenced_images[image.as_pointer()] = image
        images_to_check = list(referenced_images.values())
    images = []
    total_bytes = 0
    for image in images_to_check:
        if image.source not in {"FILE", "GENERATED", "TILED"}:
            continue
        width, height = (int(image.size[0]), int(image.size[1]))
        if width <= 0 or height <= 0:
            raise RuntimeError(f"{image.name}: texture has invalid dimensions {width}x{height}")
        if width > limits["texture_dimension"] or height > limits["texture_dimension"]:
            raise RuntimeError(f"{image.name}: texture exceeds {limits['texture_dimension']}px")
        packed = getattr(image, "packed_file", None)
        payload_bytes = len(packed.data) if packed else 0
        if not payload_bytes and image.source == "FILE" and image.filepath:
            image_path = Path(bpy.path.abspath(image.filepath))
            if image_path.is_file():
                payload_bytes = image_path.stat().st_size
        # The uncompressed RGBA estimate catches oversized generated/in-memory maps.
        memory_bytes = width * height * 4
        budget_bytes = max(payload_bytes, memory_bytes)
        if budget_bytes > limits["texture_bytes"]:
            raise RuntimeError(f"{image.name}: texture payload/memory estimate {budget_bytes} exceeds {limits['texture_bytes']} bytes")
        total_bytes += budget_bytes
        images.append({"name": image.name, "width": width, "height": height,
                       "payloadBytes": payload_bytes, "estimatedMemoryBytes": memory_bytes})
    if total_bytes > limits["texture_total_bytes"]:
        raise RuntimeError(f"Combined texture budget exceeded: {total_bytes}/{limits['texture_total_bytes']} bytes")
    return {"textureCount": len(images), "textureBytes": total_bytes, "textures": sorted(images, key=lambda item: item["name"])}


def validate_attachment_nodes(root, required=REQUIRED_NODES, scene=None) -> dict:
    objects = {obj.name: obj for obj in _objects(scene)}
    if root is None or root.name != "SC_ROOT" or root.parent is not None:
        raise RuntimeError("Weapon hierarchy must have a top-level SC_ROOT")
    if root.type != "EMPTY":
        raise RuntimeError("SC_ROOT must be an Empty transform node")
    missing = [name for name in required if name not in objects]
    if missing:
        raise RuntimeError("Missing attachment nodes: " + ", ".join(missing))
    for name in required:
        marker = objects[name]
        if name == "SC_ROOT":
            continue
        if marker.type != "EMPTY":
            raise RuntimeError(f"{name} must be an Empty transform marker")
        if marker.parent != root:
            raise RuntimeError(f"{name} must be parented directly to SC_ROOT")
    grip = objects["SC_GRIP"]
    if grip.location.length > 1e-4:
        raise RuntimeError("SC_GRIP must have zero local translation at the weapon origin")
    muzzle = objects["SC_MUZZLE"]
    if muzzle.matrix_world.translation.y <= grip.matrix_world.translation.y + 0.1:
        raise RuntimeError("SC_MUZZLE must point along positive Blender Y")
    return objects


def validate_component_hierarchy(root, scene=None, optional_components=OPTIONAL_COMPONENTS) -> dict:
    objects = {obj.name: obj for obj in _objects(scene)}
    components = []
    for name in optional_components:
        pivot = objects.get(name)
        if pivot is None:
            continue
        if pivot.parent != root:
            raise RuntimeError(f"{name}: component pivot must be a direct child of SC_ROOT")
        if pivot.type != "EMPTY":
            raise RuntimeError(f"{name}: independently addressable moving components must use an Empty pivot")
        descendants = list(pivot.children_recursive)
        mesh_descendants = sum(child.type == "MESH" for child in descendants)
        # Empty named pivots are valid placeholders in the original generator.
        # An animated pivot, however, must own separate mesh geometry.
        if getattr(pivot, "animation_data", None) and mesh_descendants == 0:
            raise RuntimeError(f"{name}: animated component pivot has no independent mesh descendants")
        components.append({"name": name, "meshDescendants": mesh_descendants,
                           "placeholder": mesh_descendants == 0})
    return {"componentPivots": components}


def validate_animation_clips(root=None, required=ANIMATION_CLIPS, scene=None) -> dict:
    found = _action_names_in_scene(scene)
    missing = sorted(set(required) - set(found))
    if missing:
        raise RuntimeError("Missing animation clips: " + ", ".join(missing))
    details = []
    for name in required:
        actions = found[name]
        valid = [action for action in actions if _action_has_keyframes(action)]
        if not valid:
            raise RuntimeError(f"{name}: animation clip has no keyframed channels or non-zero frame range")
        details.append({"name": name, "channels": max(_action_curve_count(action) for action in valid),
                        "frameRange": [float(valid[0].frame_range[0]), float(valid[0].frame_range[1])]})
    return {"animations": details, "animationNames": list(required)}


def get_bounding_box(mesh_objects=None) -> dict:
    mesh_objects = list(mesh_objects if mesh_objects is not None else
                        [obj for obj in _objects() if obj.type == "MESH"])
    points = []
    for obj in mesh_objects:
        points.extend(obj.matrix_world @ Vector(corner) for corner in obj.bound_box)
    if not points:
        raise RuntimeError("Weapon contains no mesh geometry for bounding-box validation")
    minimum = [min(float(point[i]) for point in points) for i in range(3)]
    maximum = [max(float(point[i]) for point in points) for i in range(3)]
    dimensions = [maximum[i] - minimum[i] for i in range(3)]
    if not all(math.isfinite(value) for value in minimum + maximum + dimensions):
        raise RuntimeError("Weapon bounding box contains non-finite values")
    if any(value <= 1e-5 for value in dimensions):
        raise RuntimeError(f"Weapon has degenerate bounding-box dimensions: {dimensions}")
    return {"minimum": minimum, "maximum": maximum, "dimensions": dimensions}


def validate_coordinate_orientation(root, scene=None, glb_json: dict | None = None) -> dict:
    objects = validate_attachment_nodes(root, scene=scene)
    grip = objects["SC_GRIP"].matrix_world.translation
    muzzle = objects["SC_MUZZLE"].matrix_world.translation
    ads = objects["SC_ADS"].matrix_world.translation
    if muzzle.y <= grip.y + 0.1:
        raise RuntimeError("Blender muzzle direction must be +Y")
    if ads.z <= grip.z:
        raise RuntimeError("SC_ADS must be above the grip on the sightline")
    result = {"blenderMuzzleAxis": "+Y", "gripOrigin": [float(v) for v in grip],
              "muzzle": [float(v) for v in muzzle], "ads": [float(v) for v in ads]}
    if glb_json is not None:
        nodes = {node.get("name"): node for node in glb_json.get("nodes", []) if node.get("name")}
        root_node = nodes.get("SC_ROOT")
        muzzle_node = nodes.get("SC_MUZZLE")
        grip_node = nodes.get("SC_GRIP")
        if not all((root_node, muzzle_node, grip_node)):
            raise RuntimeError("GLB JSON is missing required coordinate marker nodes")
        children = set(root_node.get("children", []))
        node_list = glb_json.get("nodes", [])
        indices = {node.get("name"): index for index, node in enumerate(node_list) if node.get("name")}
        if indices.get("SC_MUZZLE") not in children or indices.get("SC_GRIP") not in children:
            raise RuntimeError("GLB markers are not direct children of SC_ROOT")
        muzzle_z = float(muzzle_node.get("translation", [0, 0, 0])[2])
        grip_z = float(grip_node.get("translation", [0, 0, 0])[2])
        if muzzle_z >= grip_z - 0.1:
            raise RuntimeError("Exported GLB muzzle must point along negative Z")
        result["gltfMuzzleAxis"] = "-Z"
    return result


def parse_glb(filepath: Path | str) -> tuple[dict, bytes]:
    path = Path(filepath)
    data = path.read_bytes()
    if len(data) < 20:
        raise RuntimeError(f"{path.name}: GLB is truncated")
    magic, version, declared_length = struct.unpack_from("<4sII", data, 0)
    if magic != GLB_MAGIC:
        raise RuntimeError(f"{path.name}: invalid GLB magic header")
    if version != 2:
        raise RuntimeError(f"{path.name}: expected GLB version 2, got {version}")
    if declared_length != len(data):
        raise RuntimeError(f"{path.name}: GLB length header mismatch ({declared_length} != {len(data)})")
    offset = 12
    json_chunk = None
    binary_chunk = None
    chunk_types = []
    while offset < len(data):
        if offset + 8 > len(data):
            raise RuntimeError(f"{path.name}: incomplete GLB chunk header")
        chunk_length, chunk_type = struct.unpack_from("<II", data, offset)
        offset += 8
        end = offset + chunk_length
        if end > len(data):
            raise RuntimeError(f"{path.name}: GLB chunk extends beyond file")
        chunk = data[offset:end]
        chunk_types.append(chunk_type)
        if chunk_type == GLB_JSON_CHUNK and json_chunk is None:
            json_chunk = chunk
        elif chunk_type == GLB_BIN_CHUNK and binary_chunk is None:
            binary_chunk = chunk
        offset = end
    if offset != len(data) or json_chunk is None or not chunk_types or chunk_types[0] != GLB_JSON_CHUNK:
        raise RuntimeError(f"{path.name}: missing first JSON chunk or invalid chunk boundaries")
    try:
        document = json.loads(json_chunk.decode("utf-8").rstrip(" \t\r\n\0"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise RuntimeError(f"{path.name}: invalid GLB JSON chunk: {error}") from error
    if document.get("asset", {}).get("version") != "2.0":
        raise RuntimeError(f"{path.name}: glTF asset.version must be 2.0")
    binary_data = binary_chunk or b""
    for buffer in document.get("buffers", []):
        if buffer.get("uri"):
            raise RuntimeError(f"{path.name}: GLB contains an external buffer URI")
        if int(buffer.get("byteLength", 0)) > len(binary_data):
            raise RuntimeError(f"{path.name}: buffer byteLength exceeds BIN chunk")
    for view in document.get("bufferViews", []):
        start = int(view.get("byteOffset", 0))
        end = start + int(view.get("byteLength", 0))
        if start < 0 or end > len(binary_data):
            raise RuntimeError(f"{path.name}: bufferView exceeds embedded BIN chunk")
    for image in document.get("images", []):
        uri = image.get("uri")
        if uri and not uri.startswith("data:"):
            raise RuntimeError(f"{path.name}: GLB contains an external image URI")
    for animation in document.get("animations", []):
        if not animation.get("channels") or not animation.get("samplers"):
            raise RuntimeError(f"{path.name}: animation {animation.get('name', '<unnamed>')} has no channels/samplers")
    return document, binary_data


def validate_glb_integrity(filepath: Path | str, budgets: dict | None = None) -> dict:
    path = Path(filepath)
    limits = _limits(budgets)
    if not path.is_file():
        raise RuntimeError(f"GLB does not exist: {path}")
    size = path.stat().st_size
    if size > limits["file_bytes"]:
        raise RuntimeError(f"{path.name}: file size {size} exceeds {limits['file_bytes']} bytes")
    document, binary = parse_glb(path)
    nodes = [node.get("name") for node in document.get("nodes", []) if node.get("name")]
    animations = [animation.get("name") for animation in document.get("animations", [])]
    return {"file": path.name, "bytes": size, "sha256": sha256_file(path),
            "gltfVersion": document["asset"]["version"], "nodeCount": len(document.get("nodes", [])),
            "namedNodes": sorted(nodes), "animationNames": sorted(name for name in animations if name),
            "binaryChunkBytes": len(binary)}


def sha256_file(path: Path | str) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def validate_weapon_scene(root, budgets: dict | None = None,
                          required_animations=ANIMATION_CLIPS, scene=None) -> dict:
    limits = _limits(budgets)
    scene = scene or bpy.context.scene
    nodes = validate_attachment_nodes(root, scene=scene)
    components = validate_component_hierarchy(root, scene=scene)
    meshes = [obj for obj in _objects(scene) if obj.type == "MESH"]
    if not meshes:
        raise RuntimeError("Weapon contains no mesh objects")
    topology = [validate_mesh_topology(obj) for obj in meshes]
    uvs = [validate_uvs(obj) for obj in meshes]
    normals = [validate_normals(obj) for obj in meshes]
    materials = validate_materials(meshes)
    # Scope image budgets to textures referenced by this weapon's mesh materials.
    # Blender retains orphan image datablocks after object deletion/re-import.
    textures = validate_texture_budgets(limits, mesh_objects=meshes)
    triangles = sum(max(0, len(poly.vertices) - 2) for obj in meshes for poly in obj.data.polygons)
    if triangles < 1 or triangles > limits["triangles"]:
        raise RuntimeError(f"Triangle budget exceeded: {triangles}/{limits['triangles']}")
    animations = validate_animation_clips(root, required_animations, scene=scene)
    bounds = get_bounding_box(meshes)
    orientation = validate_coordinate_orientation(root, scene=scene)
    return {
        "triangles": triangles, "meshObjects": len(meshes), "nodes": sorted(nodes),
        "animations": [item["name"] for item in animations["animations"]],
        "animationDetails": animations["animations"], "components": components["componentPivots"],
        "materials": materials["materials"], "materialCount": materials["materialCount"],
        "textures": textures, "bounds": bounds, "orientation": orientation,
        "topology": topology, "uvs": uvs, "normals": normals,
    }


def clear_scene_for_import() -> None:
    """Remove scene objects and stale Actions so a GLB re-import cannot pass on old data."""
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for action in list(bpy.data.actions):
        bpy.data.actions.remove(action)
    for collection in list(bpy.data.collections):
        if collection.name != bpy.context.scene.collection.name:
            try:
                bpy.data.collections.remove(collection)
            except RuntimeError:
                pass


def reimport_and_validate(filepath: Path | str, root_name: str = "SC_ROOT",
                          budgets: dict | None = None) -> dict:
    import addon_utils
    addon_utils.enable("io_scene_gltf2", default_set=True, persistent=True)
    path = Path(filepath)
    glb_report = validate_glb_integrity(path, budgets)
    document, _ = parse_glb(path)
    exported_clips = {animation.get("name") for animation in document.get("animations", [])}
    missing_clips = sorted(set(ANIMATION_CLIPS) - exported_clips)
    if missing_clips:
        raise RuntimeError(f"{path.name}: exported GLB is missing animation clips: {', '.join(missing_clips)}")
    clear_scene_for_import()
    bpy.ops.import_scene.gltf(filepath=str(path))
    root = bpy.data.objects.get(root_name)
    if root is None:
        raise RuntimeError(f"{path.name}: clean GLB re-import is missing {root_name}")
    report = validate_weapon_scene(root, budgets)
    orientation = validate_coordinate_orientation(root, glb_json=document)
    return {"glb": glb_report, **report, "orientation": orientation, "reimported": True}


def diagnose_legacy_glb(filepath: Path | str, budgets: dict | None = None) -> dict:
    """Inspect an old GLB without upgrading, mutating or silently approving it."""
    path = Path(filepath)
    try:
        # Structural corruption is invalid; size-budget violations are diagnostics
        # for legacy files, not evidence that their GLB container is corrupt.
        size = path.stat().st_size
        limits = _limits(budgets)
        glb = validate_glb_integrity(path, {**limits, "file_bytes": max(size, limits["file_bytes"])})
    except Exception as error:
        return {"classification": "invalid", "file": str(path), "errors": [str(error)], "warnings": []}
    report: dict[str, Any] = {"classification": "legacy", "file": path.name, "glb": glb,
                              "errors": [], "warnings": []}
    if size > limits["file_bytes"]:
        report["warnings"].append(f"GLB file size {size} exceeds the {limits['file_bytes']} byte pipeline budget")
    try:
        import addon_utils
        addon_utils.enable("io_scene_gltf2", default_set=True, persistent=True)
        clear_scene_for_import()
        bpy.ops.import_scene.gltf(filepath=str(path))
        objects = {obj.name: obj for obj in _objects()}
        root = objects.get("SC_ROOT")
        missing_nodes = [name for name in REQUIRED_NODES if name not in objects]
        if missing_nodes:
            report["warnings"].append("Missing contract nodes: " + ", ".join(missing_nodes))
        if root is None:
            report["warnings"].append("Missing SC_ROOT; runtime hierarchy contract is not satisfied")
        meshes = [obj for obj in _objects() if obj.type == "MESH"]
        report["meshObjects"] = len(meshes)
        report["triangles"] = sum(max(0, len(poly.vertices) - 2) for obj in meshes for poly in obj.data.polygons)
        filename = path.name.lower()
        asset_class = ("rifle" if "rifle" in filename or "sniper" in filename else
                       "smg" if "smg" in filename else
                       "shotgun" if "shotgun" in filename else
                       "pistol" if "pistol" in filename else None)
        if asset_class:
            target_min, target_max = QUALITY_TARGETS[asset_class]
            report["advisoryTriangleTarget"] = [target_min, target_max]
            if report["triangles"] < target_min:
                report["warnings"].append(
                    f"Triangle count {report['triangles']} is below the advisory {asset_class} target "
                    f"{target_min}-{target_max}; review visual detail, but do not add meaningless geometry"
                )
        if len(meshes) <= 1:
            report["warnings"].append("Imported as a single mesh; moving components are not independently addressable")
        missing_clips = [name for name in ANIMATION_CLIPS if name not in _action_names_in_scene()]
        if missing_clips:
            report["warnings"].append("Missing animation clips: " + ", ".join(missing_clips))
        if root is not None:
            try:
                report["strictValidation"] = validate_weapon_scene(root, budgets)
                report["strictValidation"]["orientation"] = validate_coordinate_orientation(
                    root, glb_json=parse_glb(path)[0]
                )
                report["classification"] = "pipeline-compliant"
            except Exception as error:
                report["errors"].append(str(error))
        if report["classification"] == "legacy" and not report["warnings"] and not report["errors"]:
            report["warnings"].append("Asset was inspected in diagnostic mode; strict pipeline compliance was not established")
    except Exception as error:
        report["errors"].append(str(error))
    report["sha256"] = sha256_file(path)
    return report


def write_validation_report(path: Path | str, report: dict) -> Path:
    output = Path(path)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, indent=2, sort_keys=True, allow_nan=False) + "\n", encoding="utf-8")
    return output


def build_manifest_entry(filepath: Path | str, report: dict, budgets: dict | None = None) -> dict:
    limits = _limits(budgets)
    path = Path(filepath)
    size = path.stat().st_size
    if size > limits["file_bytes"]:
        raise RuntimeError(f"{path.name}: file size {size} exceeds {limits['file_bytes']} bytes")
    return {"file": path.name, "bytes": size, "sha256": sha256_file(path), **report}


def verify_manifest_entry(filepath: Path | str, entry: dict) -> bool:
    path = Path(filepath)
    return path.is_file() and path.stat().st_size == int(entry.get("bytes", -1)) and sha256_file(path) == entry.get("sha256")
