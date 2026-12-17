#!/usr/bin/env python3
"""Shared studio lighting, camera and preview rendering for SHOTCLASH assets."""
from __future__ import annotations

from pathlib import Path

import bpy
from mathutils import Vector


def configure_studio_scene(scene=None, resolution=(1200, 800), samples=24):
    """Set a deterministic neutral studio render environment (Blender 4.2+)."""
    scene = scene or bpy.context.scene
    engine_ids = {item.identifier for item in scene.render.bl_rna.properties["engine"].enum_items}
    if "BLENDER_EEVEE_NEXT" in engine_ids:
        scene.render.engine = "BLENDER_EEVEE_NEXT"
    elif "BLENDER_EEVEE" in engine_ids:
        scene.render.engine = "BLENDER_EEVEE"
    else:
        scene.render.engine = "CYCLES"
        scene.cycles.device = "CPU"
        scene.cycles.samples = max(8, int(samples))
        if hasattr(scene.cycles, "use_denoising"):
            scene.cycles.use_denoising = True
    scene.render.resolution_x = int(resolution[0])
    scene.render.resolution_y = int(resolution[1])
    scene.render.resolution_percentage = 100
    if hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
        scene.eevee.taa_render_samples = max(8, int(samples))
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.film_transparent = False
    transforms = {item.name for item in scene.view_settings.bl_rna.properties["view_transform"].enum_items}
    scene.view_settings.view_transform = "AgX" if "AgX" in transforms else "Standard"
    world = scene.world or bpy.data.worlds.new("SC / neutral inspection studio")
    scene.world = world
    world.use_nodes = True
    background = world.node_tree.nodes.get("Background")
    if background is None:
        background = world.node_tree.nodes.new("ShaderNodeBackground")
        output = world.node_tree.nodes.get("World Output") or world.node_tree.nodes.new("ShaderNodeOutputWorld")
        world.node_tree.links.new(background.outputs["Background"], output.inputs["Surface"])
    background.inputs["Color"].default_value = (0.075, 0.085, 0.095, 1.0)
    background.inputs["Strength"].default_value = 0.42
    return scene


def _look_at(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


def _make_camera(scene, name, location, target, *, ortho_scale=2.5, perspective=False):
    data = bpy.data.cameras.new(name)
    camera = bpy.data.objects.new(name, data)
    scene.collection.objects.link(camera)
    camera.location = Vector(location)
    camera.data.type = "PERSP" if perspective else "ORTHO"
    if perspective:
        camera.data.lens = 52
    else:
        camera.data.ortho_scale = float(ortho_scale)
    _look_at(camera, target)
    return camera


def _make_lights(scene, target, prefix="SC_STUDIO"):
    target = Vector(target)
    specifications = [
        ((-3.2, 1.6, 4.2), 900, 4.0, (0.82, 0.90, 1.0)),
        ((3.6, 2.4, 2.8), 1100, 3.2, (1.0, 0.78, 0.58)),
        ((-2.2, -3.0, 1.8), 720, 2.8, (0.52, 0.72, 1.0)),
    ]
    created = []
    for index, (offset, energy, size, color) in enumerate(specifications):
        name = f"{prefix}_{index + 1}"
        data = bpy.data.lights.new(name, "AREA")
        data.energy = energy
        data.shape = "DISK"
        data.size = size
        data.color = color
        light = bpy.data.objects.new(name, data)
        scene.collection.objects.link(light)
        light.location = target + Vector(offset)
        _look_at(light, target)
        created.append(light)
    return created


def _render_camera(scene, camera, output_path: Path, target):
    rig = _make_lights(scene, target)
    previous_camera = scene.camera
    previous_filepath = scene.render.filepath
    scene.camera = camera
    scene.render.filepath = str(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.render.render(write_still=True)
    scene.camera = previous_camera
    scene.render.filepath = previous_filepath
    for obj in [camera, *rig]:
        if obj and obj.name in bpy.data.objects:
            bpy.data.objects.remove(obj, do_unlink=True)
    return output_path


def render_inspection_views(output_dir: Path | str, basename: str,
                            target=(0.0, 0.0, 0.0), scale=2.5,
                            resolution=(1200, 800)) -> list[Path]:
    """Render front (muzzle end), side, top and three-quarter inspection PNGs."""
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    scene = configure_studio_scene(resolution=resolution)
    target_v = Vector(target)
    distance = max(float(scale) * 1.7, 2.5)
    height = max(float(scale) * 0.22, 0.35)
    views = {
        "front": (target_v + Vector((0.0, distance, height)), False),
        "side": (target_v + Vector((distance, 0.0, height)), False),
        "top": (target_v + Vector((0.0, 0.0, distance)), False),
        "three-quarter": (target_v + Vector((distance * 0.78, distance * 0.88, distance * 0.55)), False),
    }
    created = []
    for view, (location, perspective) in views.items():
        camera = _make_camera(scene, f"SC_INSPECTION_CAMERA_{view}", location, target_v,
                              ortho_scale=scale, perspective=perspective)
        path = output_dir / f"{basename}_{view}.png"
        created.append(_render_camera(scene, camera, path, target_v))
    return created


def render_material_closeup(output_dir: Path | str, basename: str,
                            target=None, scale=None, resolution=(1200, 800)) -> Path:
    """Render a close material study centered on the largest assigned mesh."""
    output_dir = Path(output_dir)
    scene = configure_studio_scene(resolution=resolution)
    meshes = [obj for obj in scene.objects if obj.type == "MESH" and obj.material_slots]
    if not meshes:
        raise RuntimeError("Cannot render material close-up: no mesh has an assigned material")
    mesh = max(meshes, key=lambda obj: obj.dimensions.length)
    center = Vector(target) if target is not None else mesh.matrix_world.translation
    extent = max(float(value) for value in mesh.dimensions)
    ortho = float(scale) if scale is not None else max(extent * 2.2, 0.35)
    camera = _make_camera(scene, "SC_MATERIAL_CLOSEUP_CAMERA",
                          center + Vector((extent * 1.2, -extent * 1.6, extent * 1.1)),
                          center, ortho_scale=ortho)
    return _render_camera(scene, camera, output_dir / f"{basename}_material-closeup.png", center)


def render_first_person_preview(output_dir: Path | str, basename: str,
                                resolution=(1280, 720)) -> Path:
    """Render from behind the grip looking down the authored +Y barrel axis."""
    output_dir = Path(output_dir)
    scene = configure_studio_scene(resolution=resolution)
    objects = {obj.name: obj for obj in scene.objects}
    grip = objects.get("SC_GRIP")
    muzzle = objects.get("SC_MUZZLE")
    if grip is None or muzzle is None:
        raise RuntimeError("First-person preview requires SC_GRIP and SC_MUZZLE markers")
    grip_position = grip.matrix_world.translation.copy()
    muzzle_position = muzzle.matrix_world.translation.copy()
    camera_location = grip_position + Vector((0.36, -0.48, 0.24))
    look_target = muzzle_position + Vector((0.0, 0.25, 0.0))
    camera = _make_camera(scene, "SC_FIRST_PERSON_CAMERA", camera_location,
                          look_target, perspective=True)
    return _render_camera(scene, camera, output_dir / f"{basename}_first-person.png", look_target)


def render_all_previews(output_dir: Path | str, basename: str,
                        target=(0.0, 0.0, 0.0), scale=2.5,
                        resolution=(1200, 800)) -> dict[str, Path]:
    """Render the four contract views plus material and first-person studies."""
    views = render_inspection_views(output_dir, basename, target, scale, resolution=resolution)
    material = render_material_closeup(output_dir, basename, resolution=resolution)
    first_person = render_first_person_preview(
        output_dir, basename, resolution=(int(resolution[0] * 1.2), int(resolution[1] * 0.9))
    )
    return {
        "front": views[0], "side": views[1], "top": views[2],
        "three-quarter": views[3], "material-closeup": material,
        "first-person": first_person,
    }
