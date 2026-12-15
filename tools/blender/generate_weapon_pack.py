#!/usr/bin/env python3
"""Build and inspect the original SHOTCLASH first-person weapon pack.

Run from the repository root with Blender 4.2+:
  blender --background --factory-startup --python tools/blender/generate_weapon_pack.py -- \
    --output client/public/assets/weapons --preview-dir /tmp/shotclash-weapon-previews

The weapon meshes are authored in Blender's Z-up coordinates with the muzzle
along +Y. Blender's glTF exporter converts this to glTF's Y-up coordinates,
where the muzzle points along -Z, matching the Three.js first-person camera.
Every export is re-imported into Blender, checked for named muzzle/ADS/ejection
markers, bounds, materials and triangle budget, then rendered for inspection.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import random
import sys
from datetime import datetime, timezone
from pathlib import Path

import bpy
import addon_utils
from mathutils import Vector


WEAPONS = {
    "assaultRifle": {
        "slug": "assault_rifle",
        "label": "VX-4 CARBINE",
        "minimum_length": 1.25,
        "camera_target": (0.0, 0.245, 0.31),
        "preview_scale": 2.5,
    },
    "sniper": {
        "slug": "sniper",
        "label": "LONGSHOT 7",
        "minimum_length": 2.15,
        "camera_target": (0.0, 0.61, 0.31),
        "preview_scale": 3.5,
    },
    "shotgun": {
        "slug": "shotgun",
        "label": "BREACH-12",
        "minimum_length": 1.25,
        "camera_target": (0.0, 0.435, 0.26),
        "preview_scale": 2.7,
    },
    "smg": {
        "slug": "smg",
        "label": "VECTOR-9",
        "minimum_length": 0.95,
        "camera_target": (0.0, 0.26, 0.25),
        "preview_scale": 2.2,
    },
    "pistol": {
        "slug": "pistol",
        "label": "SIDEKICK",
        "minimum_length": 0.58,
        "camera_target": (0.0, 0.12, 0.17),
        "preview_scale": 1.6,
    },
}


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Generate SHOTCLASH weapon GLBs.")
    parser.add_argument("--output", default="client/public/assets/weapons")
    parser.add_argument("--preview-dir", default=None)
    return parser.parse_args(argv)


def make_wear_texture(name: str, color: tuple[float, float, float, float], seed: int):
    """Create a small packed albedo tile with restrained machining grain and scuffs."""
    size = 96
    rng = random.Random(seed)
    pixels = [0.0] * (size * size * 4)
    for y in range(size):
        for x in range(size):
            factor = 1.0 + rng.uniform(-0.035, 0.035)
            offset = (y * size + x) * 4
            for channel in range(3):
                pixels[offset + channel] = max(0.0, min(1.0, color[channel] * factor))
            pixels[offset + 3] = 1.0
    for _ in range(34):
        x0, y0 = rng.randrange(size), rng.randrange(size)
        dx, dy = rng.choice((-1, 0, 1)), rng.choice((-1, 0, 1))
        for step in range(rng.randrange(4, 19)):
            x, y = (x0 + dx * step) % size, (y0 + dy * step) % size
            offset = (y * size + x) * 4
            for channel in range(3):
                pixels[offset + channel] = min(1.0, color[channel] * 1.22 + 0.035)
    image = bpy.data.images.new(name, width=size, height=size, alpha=False, float_buffer=False)
    image.pixels.foreach_set(pixels)
    image.colorspace_settings.name = "sRGB"
    image.pack()
    return image


def make_material(name: str, color: tuple[float, float, float, float],
                  metallic: float, roughness: float, emission: float = 0.0):
    material = bpy.data.materials.new(name)
    material.diffuse_color = color
    material.use_nodes = True
    nodes = material.node_tree.nodes
    links = material.node_tree.links
    shader = nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = color
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    if "SC / Optic glass" not in name:
        seed = sum((index + 1) * ord(char) for index, char in enumerate(name))
        image = make_wear_texture(f"{name} / embedded micro-wear", color, seed)
        texture = nodes.new("ShaderNodeTexImage")
        texture.name = f"{name} / packed albedo"
        texture.label = "Embedded micro-wear / edge scuff"
        texture.image = image
        texture.interpolation = "Linear"
        links.new(texture.outputs["Color"], shader.inputs["Base Color"])
        material["sc_embedded_albedo"] = image.name
    if emission > 0:
        shader.inputs["Emission Color"].default_value = color
        shader.inputs["Emission Strength"].default_value = emission
    return material


def make_materials():
    return {
        "graphite": make_material("SC / Brushed gunmetal", (0.035, 0.052, 0.064, 1), 0.86, 0.28),
        "steel": make_material("SC / Machined anodized steel", (0.27, 0.34, 0.37, 1), 0.88, 0.23),
        "polymer": make_material("SC / Matte reinforced polymer", (0.045, 0.061, 0.068, 1), 0.08, 0.82),
        "rubber": make_material("SC / Tactical grip rubber", (0.014, 0.020, 0.024, 1), 0.02, 0.94),
        "orange": make_material("SC / Signal orange", (0.92, 0.22, 0.045, 1), 0.35, 0.36, 0.06),
        "glass": make_material("SC / Optic glass", (0.035, 0.26, 0.32, 1), 0.58, 0.14, 0.10),
        "brass": make_material("SC / Cartridge brass", (0.58, 0.34, 0.10, 1), 0.78, 0.26),
        "shell": make_material("SC / Polymer shell casing", (0.48, 0.045, 0.025, 1), 0.18, 0.48),
    }

def add_box(name: str, dimensions: tuple[float, float, float],
            location: tuple[float, float, float], mat, bevel: float = 0.012,
            rotation: tuple[float, float, float] = (0.0, 0.0, 0.0)):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = dimensions
    obj.rotation_euler = rotation
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(mat)
    if bevel > 0:
        modifier = obj.modifiers.new("CNC edge radii", "BEVEL")
        modifier.width = min(bevel, min(dimensions) * 0.22)
        modifier.segments = 3
        modifier.limit_method = "ANGLE"
        normal = obj.modifiers.new("Machined weighted normals", "WEIGHTED_NORMAL")
        normal.keep_sharp = True
    return obj


def add_cylinder_y(name: str, radius: float, depth: float,
                   location: tuple[float, float, float], mat, vertices: int = 24):
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=vertices, radius=radius, depth=depth, location=location,
        rotation=(-math.pi / 2, 0.0, 0.0)
    )
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    for polygon in obj.data.polygons:
        polygon.use_smooth = len(polygon.vertices) == 4
    bevel = obj.modifiers.new("Turned edge radii", "BEVEL")
    bevel.width = min(0.004, radius * 0.16)
    bevel.segments = 2
    obj.modifiers.new("Turned weighted normals", "WEIGHTED_NORMAL")
    return obj


def add_cylinder_x(name: str, radius: float, depth: float,
                   location: tuple[float, float, float], mat, vertices: int = 16):
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=vertices, radius=radius, depth=depth, location=location,
        rotation=(0.0, math.pi / 2, 0.0)
    )
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    for polygon in obj.data.polygons:
        polygon.use_smooth = len(polygon.vertices) == 4
    return obj


def add_cylinder_z(name: str, radius: float, depth: float,
                   location: tuple[float, float, float], mat, vertices: int = 16):
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius,
                                        depth=depth, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    for polygon in obj.data.polygons:
        polygon.use_smooth = len(polygon.vertices) == 4
    return obj


def add_sphere(name: str, radius: float, location: tuple[float, float, float], mat):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=8,
                                         radius=radius, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    for polygon in obj.data.polygons:
        polygon.use_smooth = True
    return obj


def add_torus(name: str, major: float, minor: float,
              location: tuple[float, float, float], mat):
    bpy.ops.mesh.primitive_torus_add(
        major_radius=major, minor_radius=minor, major_segments=20,
        minor_segments=8, location=location,
        rotation=(0.0, math.pi / 2, 0.0)
    )
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    for polygon in obj.data.polygons:
        polygon.use_smooth = True
    return obj


def add_rail(parts: list, name: str, start_y: float, end_y: float,
             z: float, width: float, mat, pitch: float = 0.045):
    parts.append(add_box(f"{name} / rail spine", (width, end_y - start_y, 0.025),
                         (0.0, (start_y + end_y) / 2, z), mat, 0.004))
    count = max(2, int((end_y - start_y) / pitch))
    for index in range(count + 1):
        y = start_y + (end_y - start_y) * index / count
        parts.append(add_box(f"{name} / transverse tooth {index:02d}",
                             (width + 0.012, 0.018, 0.018), (0.0, y, z + 0.018),
                             mat, 0.003))


def add_screw(parts: list, name: str, x: float, y: float, z: float,
              mats: dict, radius: float = 0.012):
    parts.append(add_cylinder_x(f"{name} / head", radius, 0.012,
                                (x, y, z), mats["steel"], 12))
    parts.append(add_box(f"{name} / slot", (0.003, radius * 1.25, 0.002),
                         (x + (0.007 if x >= 0 else -0.007), y, z),
                         mats["graphite"], 0.0005))


def add_trigger(parts: list, name: str, y: float, z: float, mats: dict):
    parts.append(add_torus(f"{name} / guard", 0.065, 0.012,
                           (0.0, y, z - 0.035), mats["steel"]))
    parts.append(add_box(f"{name} / curved trigger", (0.018, 0.025, 0.095),
                         (0.0, y + 0.015, z - 0.035), mats["orange"], 0.006,
                         (math.radians(-12), 0.0, 0.0)))


def add_grip(parts: list, name: str, y: float, z: float, mats: dict,
             width: float = 0.14, length: float = 0.22, height: float = 0.28):
    parts.append(add_box(f"{name} / polymer grip core", (width, length, height),
                         (0.0, y, z), mats["rubber"], 0.025,
                         (math.radians(-8), 0.0, 0.0)))
    for index in range(6):
        offset = (index - 2.5) * height / 7
        parts.append(add_box(f"{name} / grip rib {index + 1}", (width + 0.006, 0.012, 0.012),
                             (0.0, y - 0.005, z + offset), mats["graphite"], 0.003))


def add_reflex_sight(parts: list, name: str, y: float, z: float, mats: dict,
                     compact: bool = False):
    width = 0.105 if compact else 0.14
    height = 0.115 if compact else 0.15
    parts.append(add_box(f"{name} / mounting shoe", (width * 0.8, 0.13, 0.035),
                         (0.0, y, z - height * 0.55), mats["graphite"], 0.006))
    parts.append(add_box(f"{name} / optic hood", (width, 0.035, height),
                         (0.0, y, z), mats["graphite"], 0.012))
    parts.append(add_box(f"{name} / forward lens", (width * 0.72, 0.012, height * 0.72),
                         (0.0, y + 0.02, z), mats["glass"], 0.004))
    parts.append(add_box(f"{name} / rear lens", (width * 0.72, 0.012, height * 0.72),
                         (0.0, y - 0.02, z), mats["glass"], 0.004))
    parts.append(add_box(f"{name} / orange witness mark", (0.018, 0.012, 0.012),
                         (width * 0.34, y, z + height * 0.44), mats["orange"], 0.003))


def add_scope(parts: list, name: str, y: float, z: float, mats: dict):
    parts.append(add_box(f"{name} / rail mount", (0.11, 0.42, 0.045),
                         (0.0, y, z - 0.095), mats["graphite"], 0.009))
    parts.append(add_cylinder_y(f"{name} / 30mm tube", 0.061, 0.56,
                                (0.0, y, z), mats["graphite"], 32))
    for side, offset in (("objective", 0.25), ("ocular", -0.25)):
        parts.append(add_cylinder_y(f"{name} / {side} ring", 0.082, 0.055,
                                    (0.0, y + offset, z), mats["steel"], 32))
        parts.append(add_cylinder_y(f"{name} / {side} glass", 0.068, 0.012,
                                    (0.0, y + offset * 1.08, z), mats["glass"], 32))
    parts.append(add_cylinder_z(f"{name} / elevation turret", 0.052, 0.13,
                                (0.0, y, z + 0.105), mats["steel"], 24))
    parts.append(add_cylinder_x(f"{name} / windage turret", 0.048, 0.13,
                                (0.095, y, z), mats["steel"], 24))
    parts.append(add_cylinder_z(f"{name} / turret cap", 0.035, 0.012,
                                (0.0, y, z + 0.18), mats["orange"], 20))


def add_muzzle_brake(parts: list, name: str, y: float, z: float,
                     mats: dict, radius: float = 0.052):
    parts.append(add_cylinder_y(f"{name} / brake body", radius, 0.13,
                                (0.0, y, z), mats["graphite"], 28))
    parts.append(add_cylinder_y(f"{name} / crown ring", radius * 1.12, 0.025,
                                (0.0, y + 0.065, z), mats["steel"], 28))
    parts.append(add_cylinder_y(f"{name} / recessed bore", radius * 0.48, 0.012,
                                (0.0, y + 0.073, z), mats["rubber"], 28))
    parts.append(add_cylinder_y(f"{name} / inner bore lip", radius * 0.72, 0.009,
                                (0.0, y + 0.078, z), mats["steel"], 28))
    for side in (-1, 1):
        for row in (-1, 1):
            parts.append(add_box(f"{name} / side port", (0.012, 0.045, 0.018),
                                 (side * radius * 0.82, y + row * 0.027, z),
                                 mats["polymer"], 0.003))


def add_bipod(parts: list, name: str, y: float, z: float, mats: dict):
    parts.append(add_box(f"{name} / hinge block", (0.13, 0.09, 0.09),
                         (0.0, y, z - 0.07), mats["steel"], 0.012))
    for side in (-1, 1):
        parts.append(add_box(f"{name} / leg {side:+d}", (0.035, 0.045, 0.39),
                             (side * 0.09, y + 0.035, z - 0.27), mats["steel"],
                             0.008, (math.radians(12), side * math.radians(9), 0.0)))
        parts.append(add_box(f"{name} / rubber foot {side:+d}", (0.06, 0.07, 0.045),
                             (side * 0.09, y + 0.08, z - 0.48), mats["rubber"], 0.01))


def add_stock(parts: list, name: str, mats: dict, compact: bool = False):
    length = 0.28 if compact else 0.43
    parts.append(add_cylinder_y(f"{name} / buffer tube", 0.045, length,
                                (0.0, -0.28, 0.16), mats["steel"], 20))
    parts.append(add_box(f"{name} / adjustable stock body",
                         (0.19, 0.32 if compact else 0.39, 0.19),
                         (0.0, -0.48 if not compact else -0.42, 0.13),
                         mats["polymer"], 0.035))
    parts.append(add_box(f"{name} / rubber butt pad", (0.205, 0.045, 0.22),
                         (0.0, -0.69 if not compact else -0.58, 0.13),
                         mats["rubber"], 0.014))
    if not compact:
        parts.append(add_box(f"{name} / cheek riser", (0.17, 0.26, 0.055),
                             (0.0, -0.43, 0.255), mats["polymer"], 0.018))


def add_magazine(parts: list, name: str, y: float, z: float, mats: dict,
                 curved: bool = True, width: float = 0.14):
    if curved:
        segments = [
            (y, z, 0.17, 0.14),
            (y + 0.025, z - 0.11, 0.16, 0.13),
            (y + 0.075, z - 0.21, 0.14, 0.12),
        ]
        for index, (segment_y, segment_z, height, depth) in enumerate(segments):
            parts.append(add_box(f"{name} / curved magazine segment {index + 1}",
                                 (width, depth, height), (0.0, segment_y, segment_z),
                                 mats["steel"], 0.018,
                                 (math.radians(4 + index * 7), 0.0, 0.0)))
    else:
        parts.append(add_box(f"{name} / straight magazine", (width, 0.18, 0.28),
                             (0.0, y, z - 0.12), mats["steel"], 0.018))
    parts.append(add_box(f"{name} / floor plate", (width + 0.012, 0.055, 0.025),
                         (0.0, y + 0.045, z - 0.34), mats["graphite"], 0.006))


def add_shell(parts: list, name: str, x: float, y: float, z: float, mats: dict):
    parts.append(add_cylinder_x(f"{name} / polymer hull", 0.025, 0.13,
                                (x, y, z), mats["shell"], 16))
    parts.append(add_cylinder_x(f"{name} / brass head", 0.026, 0.025,
                                (x + (0.075 if x > 0 else -0.075), y, z),
                                mats["brass"], 16))


def add_branding_and_wear(parts: list, weapon_id: str, mats: dict):
    """Add restrained SHOTCLASH ID plates and physical edge-scuff accents."""
    specs = {
        "assaultRifle": (0.118, 0.08, 0.22),
        "sniper": (0.128, 0.08, 0.20),
        "shotgun": (0.143, 0.10, 0.20),
        "smg": (0.108, 0.05, 0.20),
        "pistol": (0.093, 0.02, 0.22),
    }
    side_x, receiver_y, receiver_z = specs[weapon_id]
    parts.append(add_box(f"SC / {weapon_id} SHOTCLASH crest plate",
                         (0.006, 0.145, 0.052),
                         (side_x, receiver_y, receiver_z + 0.055),
                         mats["graphite"], 0.003))
    # A compact orange SC monogram: three separate machined strokes.
    parts.append(add_box(f"SC / {weapon_id} crest vertical",
                         (0.004, 0.008, 0.032),
                         (side_x + 0.004, receiver_y - 0.047, receiver_z + 0.055),
                         mats["orange"], 0.001))
    parts.append(add_box(f"SC / {weapon_id} crest upper",
                         (0.004, 0.025, 0.006),
                         (side_x + 0.004, receiver_y - 0.032, receiver_z + 0.068),
                         mats["orange"], 0.001))
    parts.append(add_box(f"SC / {weapon_id} crest lower",
                         (0.004, 0.021, 0.006),
                         (side_x + 0.004, receiver_y - 0.030, receiver_z + 0.043),
                         mats["orange"], 0.001))
    scratches = (
        (-0.075, 0.012, 0.034), (-0.018, -0.010, 0.052),
        (0.052, 0.014, 0.028), (0.105, -0.012, 0.041),
        (0.158, 0.008, 0.025), (0.205, -0.008, 0.032),
    )
    for index, (offset_y, offset_z, length) in enumerate(scratches):
        parts.append(add_box(f"SC / {weapon_id} receiver edge scuff {index + 1}",
                             (0.0025, length, 0.0025),
                             (side_x + 0.008, receiver_y + offset_y,
                              receiver_z + offset_z),
                             mats["steel"] if index % 2 == 0 else mats["graphite"],
                             0.0004,
                             (math.radians((index % 3 - 1) * 7), 0.0, 0.0)))
    for index, offset_y in enumerate((-0.12, 0.17)):
        parts.append(add_box(f"SC / {weapon_id} worn receiver corner {index + 1}",
                             (0.003, 0.018, 0.006),
                             (side_x + 0.006, receiver_y + offset_y, receiver_z + 0.082),
                             mats["steel"], 0.0006))


def uv_unwrap_object(obj):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.018,
                             correct_aspect=True, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode="OBJECT")


def join_mesh_group(objects: list, name: str):
    if not objects:
        return None
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.object.join()
    joined = bpy.context.object
    joined.name = name
    return joined


def world_center(objects: list):
    corners = []
    for obj in objects:
        corners.extend(obj.matrix_world @ Vector(corner) for corner in obj.bound_box)
    if not corners:
        return Vector((0.0, 0.0, 0.0))
    minimum = Vector(tuple(min(point[index] for point in corners) for index in range(3)))
    maximum = Vector(tuple(max(point[index] for point in corners) for index in range(3)))
    return (minimum + maximum) * 0.5


def add_marker(name: str, location: tuple[float, float, float], root):
    marker = bpy.data.objects.new(name, None)
    marker.empty_display_type = "PLAIN_AXES"
    marker.empty_display_size = 0.045
    bpy.context.collection.objects.link(marker)
    marker.location = location
    marker.parent = root
    return marker


def build_assault_rifle(mats: dict):
    parts = []
    parts.append(add_box("VX4 / forged upper receiver", (0.22, 0.46, 0.13),
                         (0.0, 0.08, 0.22), mats["graphite"], 0.024))
    parts.append(add_box("VX4 / lower receiver", (0.205, 0.36, 0.12),
                         (0.0, -0.025, 0.12), mats["steel"], 0.018))
    parts.append(add_box("VX4 / handguard shell", (0.19, 0.59, 0.14),
                         (0.0, 0.49, 0.20), mats["polymer"], 0.022))
    parts.append(add_box("VX4 / handguard top spine", (0.13, 0.52, 0.035),
                         (0.0, 0.48, 0.29), mats["graphite"], 0.006))
    parts.append(add_cylinder_y("VX4 / free-float barrel", 0.034, 1.02,
                                (0.0, 0.91, 0.205), mats["steel"], 24))
    add_muzzle_brake(parts, "VX4 / compensator", 1.48, 0.205, mats, 0.049)
    add_stock(parts, "VX4 / six-position stock", mats)
    add_magazine(parts, "VX4 / 30-round curved magazine", 0.07, -0.015, mats, True, 0.14)
    add_grip(parts, "VX4 / ergonomic pistol grip", -0.045, -0.13, mats)
    add_trigger(parts, "VX4 / trigger assembly", -0.04, 0.10, mats)
    add_rail(parts, "VX4 / full-length picatinny", -0.12, 0.82, 0.315, 0.12, mats["steel"])
    add_reflex_sight(parts, "VX4 / prism reflex optic", 0.08, 0.48, mats)
    parts.append(add_box("VX4 / charging handle", (0.08, 0.10, 0.035),
                         (0.0, -0.12, 0.30), mats["steel"], 0.006))
    parts.append(add_box("VX4 / bolt carrier", (0.085, 0.16, 0.042),
                         (0.105, 0.035, 0.235), mats["steel"], 0.008))
    parts.append(add_box("VX4 / ejection port cover", (0.014, 0.19, 0.065),
                         (0.116, 0.07, 0.235), mats["steel"], 0.006))
    parts.append(add_box("VX4 / selector plate", (0.018, 0.13, 0.08),
                         (0.116, -0.10, 0.12), mats["orange"], 0.006))
    for side in (-1, 1):
        for index in range(5):
            parts.append(add_box(f"VX4 / M-LOK slot {side:+d}-{index}",
                                 (0.008, 0.065, 0.018),
                                 (side * 0.097, 0.30 + index * 0.085, 0.20),
                                 mats["graphite"], 0.004))
        for y in (-0.12, 0.12, 0.52, 0.75):
            add_screw(parts, f"VX4 / receiver fastener {side:+d}-{y:.2f}",
                      side * 0.12, y, 0.20, mats)
    parts.append(add_box("VX4 / front sight tower", (0.07, 0.055, 0.12),
                         (0.0, 0.88, 0.35), mats["steel"], 0.009))
    parts.append(add_box("VX4 / front sight post", (0.018, 0.025, 0.08),
                         (0.0, 0.88, 0.45), mats["orange"], 0.004))
    root = bpy.data.objects.new("SHOTCLASH_VX4_CARBINE", None)
    bpy.context.collection.objects.link(root)
    markers = [
        add_marker("SC_MUZZLE", (0.0, 1.56, 0.205), root),
        add_marker("SC_ADS", (0.0, 0.08, 0.48), root),
        add_marker("SC_EJECT", (0.14, 0.08, 0.235), root),
        add_marker("SC_GRIP", (0.0, -0.045, -0.13), root),
    ]
    return root, parts, markers


def build_sniper(mats: dict):
    parts = []
    parts.append(add_box("LONGSHOT / precision receiver", (0.24, 0.55, 0.17),
                         (0.0, 0.08, 0.20), mats["graphite"], 0.028))
    parts.append(add_box("LONGSHOT / chassis spine", (0.18, 0.82, 0.11),
                         (0.0, 0.46, 0.16), mats["steel"], 0.022))
    parts.append(add_box("LONGSHOT / free-float fore-end", (0.19, 0.73, 0.16),
                         (0.0, 0.70, 0.16), mats["polymer"], 0.026))
    parts.append(add_cylinder_y("LONGSHOT / heavy precision barrel", 0.029, 1.82,
                                (0.0, 1.12, 0.20), mats["steel"], 32))
    for index in range(5):
        parts.append(add_cylinder_y(f"LONGSHOT / barrel fluting band {index + 1}",
                                    0.032, 0.018, (0.0, 0.52 + index * 0.23, 0.20),
                                    mats["graphite"], 24))
    add_muzzle_brake(parts, "LONGSHOT / multi-port brake", 2.03, 0.20, mats, 0.052)
    add_stock(parts, "LONGSHOT / adjustable chassis stock", mats)
    add_grip(parts, "LONGSHOT / vertical precision grip", -0.06, -0.13, mats,
             width=0.15, length=0.23, height=0.30)
    add_trigger(parts, "LONGSHOT / match trigger", -0.04, 0.10, mats)
    add_magazine(parts, "LONGSHOT / 5-round magazine", 0.10, 0.02, mats, False, 0.12)
    add_rail(parts, "LONGSHOT / optic rail", -0.10, 0.52, 0.31, 0.13, mats["steel"], 0.04)
    add_scope(parts, "LONGSHOT / 4-16x optic", 0.12, 0.49, mats)
    parts.append(add_cylinder_x("LONGSHOT / bolt body", 0.025, 0.18,
                                (0.14, 0.03, 0.19), mats["steel"], 20))
    parts.append(add_box("LONGSHOT / bolt handle stem", (0.035, 0.035, 0.14),
                         (0.19, 0.00, 0.10), mats["steel"], 0.008,
                         (math.radians(-20), 0.0, 0.0)))
    parts.append(add_sphere("LONGSHOT / bolt knob", 0.045,
                            (0.20, -0.01, 0.025), mats["orange"]))
    parts.append(add_box("LONGSHOT / cheek riser", (0.18, 0.34, 0.07),
                         (0.0, -0.42, 0.32), mats["polymer"], 0.02))
    add_bipod(parts, "LONGSHOT / folding bipod", 0.91, 0.07, mats)
    for side in (-1, 1):
        for y in (-0.08, 0.15, 0.40, 0.72, 0.95):
            add_screw(parts, f"LONGSHOT / chassis bolt {side:+d}-{y:.2f}",
                      side * 0.125, y, 0.19, mats, 0.01)
    root = bpy.data.objects.new("SHOTCLASH_LONGSHOT_7", None)
    bpy.context.collection.objects.link(root)
    markers = [
        add_marker("SC_MUZZLE", (0.0, 2.13, 0.20), root),
        add_marker("SC_ADS", (0.0, 0.12, 0.49), root),
        add_marker("SC_EJECT", (0.15, 0.06, 0.20), root),
        add_marker("SC_GRIP", (0.0, -0.06, -0.13), root),
    ]
    return root, parts, markers


def build_shotgun(mats: dict):
    parts = []
    parts.append(add_box("BREACH / oversized receiver", (0.27, 0.54, 0.20),
                         (0.0, 0.10, 0.20), mats["graphite"], 0.03))
    parts.append(add_box("BREACH / receiver side plate", (0.015, 0.31, 0.13),
                         (0.145, 0.10, 0.20), mats["steel"], 0.012))
    parts.append(add_cylinder_y("BREACH / 12-gauge barrel", 0.046, 1.10,
                                (0.0, 0.91, 0.20), mats["steel"], 28))
    parts.append(add_cylinder_y("BREACH / tubular magazine", 0.036, 0.82,
                                (0.0, 0.80, 0.055), mats["graphite"], 24))
    parts.append(add_box("BREACH / pump fore-end", (0.22, 0.34, 0.17),
                         (0.0, 0.62, 0.12), mats["polymer"], 0.028))
    for index in range(7):
        parts.append(add_box(f"BREACH / pump grip rib {index + 1}",
                             (0.226, 0.018, 0.18), (0.0, 0.48 + index * 0.045, 0.12),
                             mats["graphite"], 0.004))
    add_stock(parts, "BREACH / recoil-damped stock", mats)
    add_grip(parts, "BREACH / angled pistol grip", -0.055, -0.14, mats,
             width=0.15, length=0.23, height=0.30)
    add_trigger(parts, "BREACH / oversized trigger guard", -0.06, 0.09, mats)
    add_rail(parts, "BREACH / receiver top rail", -0.12, 0.60, 0.325, 0.12, mats["steel"])
    parts.append(add_box("BREACH / ghost ring rear sight", (0.10, 0.035, 0.08),
                         (0.0, 0.06, 0.40), mats["graphite"], 0.01))
    parts.append(add_cylinder_z("BREACH / front bead sight", 0.018, 0.045,
                                (0.0, 1.39, 0.27), mats["orange"], 16))
    parts.append(add_box("BREACH / side saddle carrier", (0.025, 0.31, 0.14),
                         (0.16, 0.11, 0.17), mats["polymer"], 0.01))
    for index in range(3):
        add_shell(parts, f"BREACH / side-saddle shell {index + 1}",
                  0.185, -0.015 + index * 0.105, 0.18, mats)
    parts.append(add_box("BREACH / loading port", (0.018, 0.18, 0.08),
                         (-0.145, 0.12, 0.20), mats["steel"], 0.008))
    parts.append(add_box("BREACH / orange safety indicator", (0.018, 0.07, 0.03),
                         (0.16, -0.12, 0.20), mats["orange"], 0.005))
    parts.append(add_box("BREACH / bolt carrier", (0.09, 0.15, 0.05),
                         (0.10, 0.08, 0.22), mats["steel"], 0.009))
    parts.append(add_cylinder_x("BREACH / action release", 0.018, 0.035,
                                (0.17, 0.08, 0.18), mats["orange"], 16))
    parts.append(add_cylinder_y("BREACH / magazine follower",
                                0.024, 0.035, (0.0, 1.18, 0.055),
                                mats["steel"], 16))
    add_muzzle_brake(parts, "BREACH / cylinder crown", 1.52, 0.20, mats, 0.06)
    root = bpy.data.objects.new("SHOTCLASH_BREACH_12", None)
    bpy.context.collection.objects.link(root)
    markers = [
        add_marker("SC_MUZZLE", (0.0, 1.60, 0.20), root),
        add_marker("SC_ADS", (0.0, 0.10, 0.41), root),
        add_marker("SC_EJECT", (0.16, 0.10, 0.20), root),
        add_marker("SC_GRIP", (0.0, -0.055, -0.14), root),
    ]
    return root, parts, markers


def build_smg(mats: dict):
    parts = []
    parts.append(add_box("VECTOR / compact receiver", (0.20, 0.43, 0.16),
                         (0.0, 0.05, 0.20), mats["graphite"], 0.024))
    parts.append(add_box("VECTOR / upper dust cover", (0.18, 0.48, 0.065),
                         (0.0, 0.10, 0.29), mats["steel"], 0.012))
    parts.append(add_box("VECTOR / handguard", (0.18, 0.36, 0.14),
                         (0.0, 0.47, 0.18), mats["polymer"], 0.024))
    parts.append(add_cylinder_y("VECTOR / cold-hammer barrel", 0.029, 0.72,
                                (0.0, 0.65, 0.20), mats["steel"], 24))
    parts.append(add_cylinder_y("VECTOR / compact suppressor", 0.047, 0.22,
                                (0.0, 1.06, 0.20), mats["graphite"], 24))
    parts.append(add_cylinder_y("VECTOR / suppressor end ring", 0.052, 0.025,
                                (0.0, 1.18, 0.20), mats["steel"], 24))
    add_magazine(parts, "VECTOR / 36-round curved magazine", 0.08, -0.01, mats, True, 0.13)
    add_grip(parts, "VECTOR / compact pistol grip", -0.06, -0.13, mats,
             width=0.14, length=0.20, height=0.27)
    add_trigger(parts, "VECTOR / trigger group", -0.04, 0.10, mats)
    add_rail(parts, "VECTOR / monolithic top rail", -0.14, 0.54, 0.36, 0.12, mats["steel"], 0.04)
    add_reflex_sight(parts, "VECTOR / micro red-dot", 0.04, 0.49, mats, True)
    parts.append(add_box("VECTOR / vertical foregrip", (0.085, 0.14, 0.22),
                         (0.0, 0.56, -0.035), mats["polymer"], 0.018))
    for index in range(5):
        parts.append(add_box(f"VECTOR / foregrip texture {index + 1}",
                             (0.09, 0.012, 0.015), (0.0, 0.50 + index * 0.028, -0.035),
                             mats["graphite"], 0.003))
    parts.append(add_box("VECTOR / folding stock hinge", (0.17, 0.09, 0.11),
                         (0.0, -0.22, 0.20), mats["steel"], 0.012))
    parts.append(add_box("VECTOR / folded side stock", (0.035, 0.36, 0.09),
                         (0.15, -0.42, 0.16), mats["polymer"], 0.012,
                         (0.0, 0.0, math.radians(8))))
    parts.append(add_box("VECTOR / stock butt plate", (0.04, 0.10, 0.13),
                         (0.15, -0.59, 0.16), mats["graphite"], 0.008))
    parts.append(add_box("VECTOR / ejection port", (0.012, 0.14, 0.055),
                         (0.11, 0.04, 0.23), mats["steel"], 0.004))
    parts.append(add_box("VECTOR / bolt carrier", (0.08, 0.13, 0.04),
                         (0.10, 0.04, 0.235), mats["steel"], 0.007))
    parts.append(add_cylinder_x("VECTOR / charging tab", 0.018, 0.04,
                                (0.15, 0.04, 0.21), mats["orange"], 14))
    for side in (-1, 1):
        for y in (-0.12, 0.12, 0.42, 0.64):
            add_screw(parts, f"VECTOR / fastener {side:+d}-{y:.2f}",
                      side * 0.11, y, 0.20, mats, 0.009)
    root = bpy.data.objects.new("SHOTCLASH_VECTOR_9", None)
    bpy.context.collection.objects.link(root)
    markers = [
        add_marker("SC_MUZZLE", (0.0, 1.22, 0.20), root),
        add_marker("SC_ADS", (0.0, 0.04, 0.49), root),
        add_marker("SC_EJECT", (0.13, 0.04, 0.23), root),
        add_marker("SC_GRIP", (0.0, -0.06, -0.13), root),
    ]
    return root, parts, markers


def build_pistol(mats: dict):
    parts = []
    parts.append(add_box("SIDEKICK / machined slide", (0.17, 0.54, 0.115),
                         (0.0, 0.02, 0.22), mats["steel"], 0.018))
    parts.append(add_box("SIDEKICK / polymer frame", (0.16, 0.49, 0.10),
                         (0.0, -0.015, 0.12), mats["graphite"], 0.02))
    parts.append(add_cylinder_y("SIDEKICK / match barrel", 0.026, 0.53,
                                (0.0, 0.12, 0.225), mats["steel"], 24))
    parts.append(add_box("SIDEKICK / dust cover", (0.15, 0.24, 0.045),
                         (0.0, 0.17, 0.29), mats["graphite"], 0.008))
    parts.append(add_box("SIDEKICK / beavertail", (0.15, 0.12, 0.075),
                         (0.0, -0.23, 0.17), mats["polymer"], 0.012))
    add_grip(parts, "SIDEKICK / stippled grip", -0.10, -0.12, mats,
             width=0.14, length=0.24, height=0.31)
    add_trigger(parts, "SIDEKICK / trigger guard", -0.11, 0.095, mats)
    add_magazine(parts, "SIDEKICK / 12-round magazine", -0.09, -0.10, mats,
                 False, 0.115)
    add_rail(parts, "SIDEKICK / accessory rail", 0.06, 0.30, 0.075,
             0.085, mats["steel"], 0.04)
    parts.append(add_box("SIDEKICK / rear sight dovetail", (0.10, 0.045, 0.045),
                         (0.0, -0.23, 0.305), mats["graphite"], 0.006))
    parts.append(add_box("SIDEKICK / rear sight notch", (0.055, 0.018, 0.035),
                         (0.0, -0.23, 0.34), mats["orange"], 0.003))
    parts.append(add_box("SIDEKICK / front sight", (0.06, 0.035, 0.045),
                         (0.0, 0.27, 0.305), mats["graphite"], 0.006))
    parts.append(add_box("SIDEKICK / front sight insert", (0.018, 0.02, 0.025),
                         (0.0, 0.27, 0.34), mats["orange"], 0.003))
    for index in range(6):
        y = -0.20 + index * 0.045
        for side in (-1, 1):
            parts.append(add_box(f"SIDEKICK / slide serration {side:+d}-{index}",
                                 (0.008, 0.012, 0.07),
                                 (side * 0.088, y, 0.22), mats["graphite"], 0.002))
    parts.append(add_box("SIDEKICK / ejection port", (0.012, 0.15, 0.045),
                         (0.09, 0.08, 0.255), mats["graphite"], 0.005))
    parts.append(add_box("SIDEKICK / slide lock", (0.025, 0.08, 0.025),
                         (0.095, -0.05, 0.16), mats["orange"], 0.004))
    parts.append(add_box("SIDEKICK / magazine release", (0.025, 0.045, 0.04),
                         (0.09, -0.12, 0.11), mats["steel"], 0.004))
    for side in (-1, 1):
        for y in (-0.20, 0.22):
            add_screw(parts, f"SIDEKICK / frame pin {side:+d}-{y:.2f}",
                      side * 0.085, y, 0.12, mats, 0.008)
    root = bpy.data.objects.new("SHOTCLASH_SIDEKICK", None)
    bpy.context.collection.objects.link(root)
    markers = [
        add_marker("SC_MUZZLE", (0.0, 0.45, 0.225), root),
        add_marker("SC_ADS", (0.0, 0.02, 0.35), root),
        add_marker("SC_EJECT", (0.10, 0.08, 0.25), root),
        add_marker("SC_GRIP", (0.0, -0.10, -0.12), root),
    ]
    return root, parts, markers


BUILDERS = {
    "assaultRifle": build_assault_rifle,
    "sniper": build_sniper,
    "shotgun": build_shotgun,
    "smg": build_smg,
    "pistol": build_pistol,
}


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)


def join_weapon_meshes(root, parts, markers, origin_shift):
    meshes = [obj for obj in parts if obj and obj.type == "MESH"]
    if not meshes:
        raise RuntimeError(f"{root.name}: no weapon geometry was created")

    for obj in meshes:
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        for modifier in list(obj.modifiers):
            bpy.ops.object.modifier_apply(modifier=modifier.name)
        uv_unwrap_object(obj)

    groups = {"body": [], "magazine": [], "bolt": [], "pump": []}
    for obj in meshes:
        name = obj.name.lower()
        if "pump fore-end" in name or "pump grip rib" in name:
            groups["pump"].append(obj)
        elif "magazine" in name and "tubular magazine" not in name:
            groups["magazine"].append(obj)
        elif any(token in name for token in ("bolt", "charging handle", "charging tab", "slide")):
            groups["bolt"].append(obj)
        else:
            groups["body"].append(obj)

    fallback_pivots = {
        "magazine": Vector((0.0, 0.08, -0.15)) + origin_shift,
        "bolt": Vector((0.10, 0.04, 0.22)) + origin_shift,
        "pump": Vector((0.0, 0.62, 0.12)) + origin_shift,
    }
    pivots = {}
    for group_name in ("magazine", "bolt", "pump"):
        pivot = bpy.data.objects.new(f"SC_PIVOT_{group_name.upper()}", None)
        pivot.empty_display_type = "CIRCLE"
        pivot.empty_display_size = 0.075
        bpy.context.collection.objects.link(pivot)
        pivot.location = world_center(groups[group_name]) if groups[group_name] else fallback_pivots[group_name]
        pivot.parent = root
        pivots[group_name] = pivot

    body = join_mesh_group(groups["body"], f"{root.name}_BODY_MESH")
    if body is None:
        raise RuntimeError(f"{root.name}: static body mesh is missing")
    body.parent = root
    body.matrix_parent_inverse = root.matrix_world.inverted()

    for group_name in ("magazine", "bolt", "pump"):
        moving = join_mesh_group(groups[group_name], f"SC_{group_name.upper()}_MESH")
        if moving is not None:
            moving.parent = pivots[group_name]
            moving.matrix_parent_inverse = pivots[group_name].matrix_world.inverted()

    for marker in markers:
        marker.parent = root
    return body, pivots


def build_weapon(weapon_id: str, mats: dict):
    root, parts, markers = BUILDERS[weapon_id](mats)
    add_branding_and_wear(parts, weapon_id, mats)
    grip_marker = next(marker for marker in markers if marker.name == "SC_GRIP")
    origin_shift = -grip_marker.location.copy()
    for part in parts:
        part.location += origin_shift
    for marker in markers:
        marker.location += origin_shift
    geometry, pivots = join_weapon_meshes(root, parts, markers, origin_shift)
    return root, geometry, markers, pivots


def export_weapon(weapon_id: str, output: Path, mats: dict):
    clear_scene()
    root, geometry, markers, pivots = build_weapon(weapon_id, mats)
    bpy.ops.object.select_all(action="DESELECT")
    export_objects = [root]
    pending = list(root.children)
    while pending:
        obj = pending.pop()
        export_objects.append(obj)
        pending.extend(list(obj.children))
    for obj in export_objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = root

    filename = f"shotclash_{WEAPONS[weapon_id]['slug']}.glb"
    filepath = output / filename
    bpy.ops.export_scene.gltf(
        filepath=str(filepath),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_materials="EXPORT",
        export_cameras=False,
        export_lights=False,
    )
    if not filepath.is_file() or filepath.stat().st_size < 12000:
        raise RuntimeError(f"{weapon_id}: export is missing or unexpectedly small: {filepath}")
    if filepath.stat().st_size > 1_500_000:
        raise RuntimeError(f"{weapon_id}: GLB exceeds the 1.5 MB browser asset budget")
    return filepath


def world_bounds(mesh_objects):
    points = []
    for obj in mesh_objects:
        for corner in obj.bound_box:
            points.append(obj.matrix_world @ Vector(corner))
    if not points:
        raise RuntimeError("GLB contains no mesh geometry")
    minimum = [min(point[index] for point in points) for index in range(3)]
    maximum = [max(point[index] for point in points) for index in range(3)]
    return minimum, maximum


def look_at(obj, target):
    direction = Vector(target) - obj.location
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def render_inspection_preview(weapon_id: str, preview_dir: Path):
    settings = WEAPONS[weapon_id]
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 16
    scene.cycles.use_denoising = True
    scene.render.resolution_x = 960
    scene.render.resolution_y = 640
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "AgX"

    world = bpy.data.worlds.new("SHOTCLASH / inspection studio") if not bpy.data.worlds else bpy.data.worlds[0]
    scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.012, 0.018, 0.024, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.45

    floor_mat = bpy.data.materials.new("Inspection / charcoal floor")
    floor_mat.diffuse_color = (0.025, 0.035, 0.042, 1)
    floor_mat.use_nodes = True
    floor_mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.025, 0.035, 0.042, 1)
    floor_mat.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.78
    bpy.ops.mesh.primitive_plane_add(size=8.0, location=(0.0, 0.3, -0.42))
    floor = bpy.context.object
    floor.name = "Inspection only / floor"
    floor.data.materials.append(floor_mat)

    target = settings["camera_target"]
    bpy.ops.object.camera_add(location=(3.3, -3.8, 2.4))
    camera = bpy.context.object
    camera.name = "Inspection only / camera"
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = settings["preview_scale"]
    camera.data.lens = 55
    look_at(camera, target)
    scene.camera = camera

    light_specs = [
        ((-3.0, -1.8, 4.0), 850, 4.0, (0.78, 0.88, 1.0)),
        ((2.5, 2.2, 3.2), 1050, 3.0, (1.0, 0.58, 0.32)),
        ((-2.0, 3.0, 1.8), 650, 2.5, (0.30, 0.68, 0.82)),
    ]
    for index, (location, energy, size, color) in enumerate(light_specs):
        data = bpy.data.lights.new(f"Inspection / area {index + 1}", type="AREA")
        data.energy = energy
        data.shape = "DISK"
        data.size = size
        data.color = color
        light = bpy.data.objects.new(data.name, data)
        scene.collection.objects.link(light)
        light.location = location
        look_at(light, target)

    scene.render.filepath = str(preview_dir / f"{settings['slug']}.png")
    bpy.ops.render.render(write_still=True)


def validate_export(weapon_id: str, filepath: Path, preview_dir: Path | None):
    clear_scene()
    bpy.ops.import_scene.gltf(filepath=str(filepath))

    muzzle = bpy.data.objects.get("SC_MUZZLE")
    ads = bpy.data.objects.get("SC_ADS")
    eject = bpy.data.objects.get("SC_EJECT")
    grip = bpy.data.objects.get("SC_GRIP")
    if not all((muzzle, ads, eject, grip)):
        missing = [name for name, obj in (("SC_MUZZLE", muzzle), ("SC_ADS", ads),
                                           ("SC_EJECT", eject), ("SC_GRIP", grip)) if obj is None]
        raise RuntimeError(f"{weapon_id}: GLB is missing required nodes: {', '.join(missing)}")
    pivot_names = ("SC_PIVOT_MAGAZINE", "SC_PIVOT_BOLT", "SC_PIVOT_PUMP")
    missing_pivots = [name for name in pivot_names if bpy.data.objects.get(name) is None]
    if missing_pivots:
        raise RuntimeError(f"{weapon_id}: GLB is missing animation pivots: {', '.join(missing_pivots)}")
    expected_moving = ["SC_PIVOT_MAGAZINE", "SC_PIVOT_BOLT"]
    if weapon_id == "shotgun":
        expected_moving.append("SC_PIVOT_PUMP")
    for pivot_name in expected_moving:
        pivot = bpy.data.objects[pivot_name]
        if not any(child.type == "MESH" for child in pivot.children):
            raise RuntimeError(f"{weapon_id}: {pivot_name} has no animated mesh component")

    mesh_objects = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    minimum, maximum = world_bounds(mesh_objects)
    dimensions = [maximum[index] - minimum[index] for index in range(3)]
    width, length, height = dimensions
    if length < WEAPONS[weapon_id]["minimum_length"]:
        raise RuntimeError(f"{weapon_id}: muzzle/stock length is too small ({length:.3f}m)")
    if height < 0.22 or width < 0.10:
        raise RuntimeError(f"{weapon_id}: model bounds are implausibly small: {dimensions}")
    if muzzle.matrix_world.translation.y <= grip.matrix_world.translation.y + 0.4:
        raise RuntimeError(f"{weapon_id}: muzzle is not on the expected +Y Blender forward axis")
    if max(abs(float(value)) for value in grip.matrix_world.translation) > 0.001:
        raise RuntimeError(f"{weapon_id}: SC_GRIP is not at the shared model origin")
    if ads.matrix_world.translation.z <= grip.matrix_world.translation.z + 0.18:
        raise RuntimeError(f"{weapon_id}: ADS marker is not above the grip")
    if abs(ads.matrix_world.translation.x) > 0.08:
        raise RuntimeError(f"{weapon_id}: ADS marker is not centered laterally")

    triangles = sum(sum(max(1, len(poly.vertices) - 2) for poly in obj.data.polygons)
                    for obj in mesh_objects)
    materials = sorted({slot.material.name for obj in mesh_objects for slot in obj.material_slots
                        if slot.material})
    if triangles < 250 or triangles >= 15000:
        raise RuntimeError(f"{weapon_id}: triangle count must be between 250 and 14,999: {triangles}")
    if len(materials) < 3 or len(materials) > 8:
        raise RuntimeError(f"{weapon_id}: unexpected embedded material count: {len(materials)}")
    if weapon_id in ("assaultRifle", "sniper", "smg") and not any("Optic glass" in name for name in materials):
        raise RuntimeError(f"{weapon_id}: embedded optic material is missing")
    embedded_textures = sorted({
        node.image.name
        for obj in mesh_objects
        for slot in obj.material_slots if slot.material and slot.material.use_nodes
        for node in slot.material.node_tree.nodes
        if node.type == "TEX_IMAGE" and node.image is not None
    })
    if not embedded_textures:
        raise RuntimeError(f"{weapon_id}: no embedded PBR texture images were imported")

    if preview_dir:
        render_inspection_preview(weapon_id, preview_dir)

    return {
        "id": weapon_id,
        "name": WEAPONS[weapon_id]["label"],
        "file": filepath.name,
        "bytes": filepath.stat().st_size,
        "sha256": hashlib.sha256(filepath.read_bytes()).hexdigest(),
        "nodes": {
            "muzzle": "SC_MUZZLE",
            "ads": "SC_ADS",
            "eject": "SC_EJECT",
            "grip": "SC_GRIP",
            "magazinePivot": "SC_PIVOT_MAGAZINE",
            "boltPivot": "SC_PIVOT_BOLT",
            "pumpPivot": "SC_PIVOT_PUMP",
        },
        "meshNodes": sorted(obj.name for obj in mesh_objects),
        "embeddedTextures": embedded_textures,
        "boundsMeters": {
            "width": round(width, 4),
            "length": round(length, 4),
            "height": round(height, 4),
        },
        "markersBlenderZUp": {
            "muzzle": [round(float(v), 4) for v in muzzle.matrix_world.translation],
            "ads": [round(float(v), 4) for v in ads.matrix_world.translation],
            "eject": [round(float(v), 4) for v in eject.matrix_world.translation],
            "grip": [round(float(v), 4) for v in grip.matrix_world.translation],
        },
        "triangles": triangles,
        "embeddedMaterials": materials,
        "inspection": "re-imported in Blender; studio preview rendered; axis, bounds, attachment nodes, animation pivots, embedded textures, materials and <15,000-triangle budget passed",
    }


def main():
    addon_utils.enable("io_scene_gltf2", default_set=True, persistent=True)
    args = parse_args()
    if bpy.app.version < (4, 2, 0):
        raise RuntimeError(f"Blender 4.2+ is required; found {bpy.app.version_string}")

    output = Path(args.output).expanduser().resolve()
    output.mkdir(parents=True, exist_ok=True)
    preview_dir = Path(args.preview_dir).expanduser().resolve() if args.preview_dir else None
    if preview_dir:
        preview_dir.mkdir(parents=True, exist_ok=True)
    for settings in WEAPONS.values():
        previous_asset = output / f"shotclash_{settings['slug']}.glb"
        if previous_asset.exists():
            previous_asset.unlink()
    previous_manifest = output / "manifest.json"
    if previous_manifest.exists():
        previous_manifest.unlink()

    bpy.context.scene.unit_settings.system = "METRIC"
    mats = make_materials()
    reports = []
    for weapon_id in ("assaultRifle", "sniper", "shotgun", "smg", "pistol"):
        filepath = export_weapon(weapon_id, output, mats)
        report = validate_export(weapon_id, filepath, preview_dir)
        reports.append(report)
        print(f"[SHOTCLASH] verified {report['name']}: {report['triangles']} triangles, "
              f"{len(report['embeddedMaterials'])} materials, {report['bytes']} bytes")

    manifest = {
        "schemaVersion": 1,
        "generator": "tools/blender/generate_weapon_pack.py",
        "blenderVersion": bpy.app.version_string,
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(),
        "coordinateSystem": {
            "authoring": "Blender Z-up; weapon muzzle points along +Y",
            "glb": "glTF Y-up; weapon muzzle points along -Z",
            "origin": "SC_GRIP marker; shared first-person grip origin",
            "units": "meters",
        },
        "animationContract": {
            "magazine": "SC_PIVOT_MAGAZINE; detachable magazine or follower mesh is a child",
            "bolt": "SC_PIVOT_BOLT; bolt, charging handle or slide mesh is a child",
            "pump": "SC_PIVOT_PUMP; pump fore-end mesh is a child where applicable",
            "attachments": ["SC_MUZZLE", "SC_ADS", "SC_EJECT", "SC_GRIP"],
        },
        "materialLibrary": [
            "brushed gunmetal",
            "machined anodized steel",
            "matte reinforced polymer",
            "tactical rubber",
            "signal orange",
            "optic glass",
            "cartridge brass",
            "polymer shell casing",
        ],
        "assets": reports,
        "license": "Original procedural SHOTCLASH project geometry; no third-party meshes or textures.",
        "thirdPartyAssets": [],
    }
    manifest_path = output / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"[SHOTCLASH] generated and inspected five weapon GLBs in {output}")


if __name__ == "__main__":
    main()
