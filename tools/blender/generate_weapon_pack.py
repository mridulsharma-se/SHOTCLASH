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
import os
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import bpy
import addon_utils
from mathutils import Vector
from weapon_materials import build_weapon_materials
from weapon_pipeline import (add_bevel, add_weighted_normals, ensure_uv_map,
                             export_glb, reimport_and_validate, render_inspection_views,
                             validate_mesh_topology, validate_uvs, validate_weapon_scene,
                             save_editable_source)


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
    parser.add_argument("--overwrite", action="store_true",
                        help="replace generated GLBs and manifest after explicit review")
    return parser.parse_args(argv)


def make_materials():
    return build_weapon_materials("SC")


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
        add_bevel(obj, min(bevel, min(dimensions) * 0.22), 2, "CNC edge radii")
        add_weighted_normals(obj, "Machined weighted normals")
    return obj


def add_cylinder_y(name: str, radius: float, depth: float,
                   location: tuple[float, float, float], mat, vertices: int = 20):
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=vertices, radius=radius, depth=depth, location=location,
        rotation=(-math.pi / 2, 0.0, 0.0)
    )
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    for polygon in obj.data.polygons:
        polygon.use_smooth = len(polygon.vertices) == 4
    add_bevel(obj, min(0.004, radius * 0.16), 2, "Turned edge radii")
    add_weighted_normals(obj, "Turned weighted normals")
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
        major_radius=major, minor_radius=minor, major_segments=16,
        minor_segments=6, location=location,
        rotation=(0.0, math.pi / 2, 0.0)
    )
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    for polygon in obj.data.polygons:
        polygon.use_smooth = True
    return obj


def add_rail(parts: list, name: str, start_y: float, end_y: float,
             z: float, width: float, mat, pitch: float = 0.04):
    parts.append(add_box(f"{name} / rail spine", (width, end_y - start_y, 0.018),
                         (0.0, (start_y + end_y) / 2, z), mat, 0.003))
    count = max(2, int((end_y - start_y) / pitch))
    for index in range(count + 1):
        y = start_y + (end_y - start_y) * index / count
        parts.append(add_box(f"{name} / transverse tooth {index:02d}",
                             (width + 0.006, 0.012, 0.012), (0.0, y, z + 0.013),
                             mat, 0.002))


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
                         (0.0, y, z), mats["polymer"], 0.025,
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
    parts.append(add_box(f"{name} / rail mount", (0.12, 0.46, 0.05),
                         (0.0, y, z - 0.105), mats["graphite"], 0.01))
    parts.append(add_cylinder_y(f"{name} / 34mm optic tube", 0.068, 0.66,
                                (0.0, y, z), mats["graphite"], 40))
    for side, offset in (("objective", 0.30), ("ocular", -0.30)):
        parts.append(add_cylinder_y(f"{name} / {side} reinforced ring", 0.092, 0.065,
                                    (0.0, y + offset, z), mats["steel"], 24))
        parts.append(add_cylinder_y(f"{name} / {side} translucent lens", 0.076, 0.012,
                                    (0.0, y + offset * 1.08, z), mats["glass"], 24))
    for index, offset in enumerate((-0.12, 0.12)):
        parts.append(add_cylinder_y(f"{name} / knurled zoom ring {index + 1}", 0.073, 0.026,
                                    (0.0, y + offset, z), mats["steel"], 24))
    parts.append(add_cylinder_z(f"{name} / elevation turret", 0.055, 0.15,
                                (0.0, y, z + 0.115), mats["steel"], 20))
    parts.append(add_cylinder_x(f"{name} / windage turret", 0.05, 0.15,
                                (0.105, y, z), mats["steel"], 20))
    parts.append(add_cylinder_z(f"{name} / turret cap", 0.038, 0.014,
                                (0.0, y, z + 0.195), mats["orange"], 20))
    parts.append(add_box(f"{name} / turret witness mark", (0.018, 0.045, 0.012),
                         (0.0, y, z + 0.205), mats["graphite"], 0.002))


def add_muzzle_brake(parts: list, name: str, y: float, z: float,
                     mats: dict, radius: float = 0.052):
    parts.append(add_cylinder_y(f"{name} / brake body", radius, 0.13,
                                (0.0, y, z), mats["graphite"], 28))
    parts.append(add_cylinder_y(f"{name} / crown ring", radius * 1.12, 0.025,
                                (0.0, y + 0.065, z), mats["steel"], 20))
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
                             (side * 0.09, y + 0.08, z - 0.48), mats["polymer"], 0.01))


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
                         mats["graphite"], 0.014))
    if not compact:
        parts.append(add_box(f"{name} / cheek riser", (0.17, 0.26, 0.055),
                             (0.0, -0.43, 0.255), mats["polymer"], 0.018))


def add_precision_stock(parts: list, name: str, mats: dict):
    parts.append(add_box(f"{name} / monolithic chassis spine", (0.17, 0.48, 0.085),
                         (0.0, -0.43, 0.15), mats["graphite"], 0.022))
    parts.append(add_box(f"{name} / adjustable cheek riser", (0.19, 0.30, 0.065),
                         (0.0, -0.39, 0.285), mats["polymer"], 0.018))
    parts.append(add_box(f"{name} / recoil butt pad", (0.22, 0.06, 0.23),
                         (0.0, -0.69, 0.12), mats["polymer"], 0.018))
    parts.append(add_box(f"{name} / steel butt plate", (0.23, 0.025, 0.22),
                         (0.0, -0.735, 0.12), mats["steel"], 0.006))
    parts.append(add_box(f"{name} / adjustable comb clamp", (0.12, 0.08, 0.035),
                         (0.0, -0.40, 0.235), mats["steel"], 0.006))
    for side in (-1, 1):
        parts.append(add_box(f"{name} / skeletonized stock strut {side:+d}",
                             (0.035, 0.42, 0.05), (side * 0.075, -0.45, 0.045),
                             mats["steel"], 0.01, (math.radians(-4), 0.0, 0.0)))
        parts.append(add_cylinder_x(f"{name} / cheek adjustment post {side:+d}",
                                    0.014, 0.04, (side * 0.105, -0.39, 0.25),
                                    mats["steel"], 16))
        add_screw(parts, f"{name} / stock fastener {side:+d}", side * 0.09, -0.50, 0.16,
                  mats, 0.01)
    parts.append(add_box(f"{name} / rear sling bridge", (0.20, 0.065, 0.05),
                         (0.0, -0.66, 0.25), mats["steel"], 0.008))


def add_magazine(parts: list, name: str, y: float, z: float, mats: dict,
                  curved: bool = True, width: float = 0.14):
    body_mat = mats["polymer"]
    if curved:
        segments = [
            (y, z, 0.17, 0.14),
            (y + 0.025, z - 0.11, 0.16, 0.13),
            (y + 0.075, z - 0.21, 0.14, 0.12),
        ]
        for index, (segment_y, segment_z, height, depth) in enumerate(segments):
            parts.append(add_box(f"{name} / curved polymer body segment {index + 1}",
                                 (width, depth, height), (0.0, segment_y, segment_z),
                                 body_mat, 0.016, (math.radians(4 + index * 7), 0.0, 0.0)))
        floor_z = z - 0.292
    else:
        parts.append(add_box(f"{name} / straight polymer body", (width, 0.18, 0.28),
                             (0.0, y, z - 0.12), body_mat, 0.016))
        floor_z = z - 0.275
    parts.append(add_box(f"{name} / steel feed-lip block", (width * 0.78, 0.07, 0.022),
                         (0.0, y - 0.015, z + 0.012), mats["steel"], 0.004))
    parts.append(add_box(f"{name} / reinforced floor plate", (width + 0.012, 0.055, 0.025),
                         (0.0, y + 0.045, floor_z), mats["graphite"], 0.006))
    for side in (-1, 1):
        for index in range(4):
            window_z = z - (0.035 + index * 0.045)
            parts.append(add_box(f"{name} / witness window {side:+d}-{index + 1}",
                                 (0.004, 0.024, 0.014),
                                 (side * (width / 2 + 0.002), y - 0.005, window_z),
                                 mats["graphite"], 0.001))
        parts.append(add_box(f"{name} / side reinforcement rib {side:+d}",
                             (0.006, 0.014, 0.18),
                             (side * (width / 2 + 0.004), y + 0.025, z - 0.11),
                             mats["steel"], 0.002))


def add_shell(parts: list, name: str, x: float, y: float, z: float, mats: dict):
    parts.append(add_cylinder_x(f"{name} / polymer hull", 0.019, 0.095,
                                (x, y, z), mats["shell"], 20))
    parts.append(add_cylinder_x(f"{name} / brass rim", 0.022, 0.012,
                                (x - 0.052, y, z), mats["brass"], 20))
    parts.append(add_cylinder_x(f"{name} / brass head", 0.020, 0.018,
                                (x + 0.052, y, z), mats["brass"], 20))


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
    parts.append(add_box("VX4 / flared magazine well", (0.225, 0.22, 0.085),
                         (0.0, 0.045, 0.035), mats["graphite"], 0.018))
    parts.append(add_box("VX4 / magwell steel lip", (0.235, 0.17, 0.018),
                         (0.0, 0.045, -0.008), mats["steel"], 0.004))
    add_grip(parts, "VX4 / ergonomic pistol grip", -0.045, -0.13, mats)
    add_trigger(parts, "VX4 / trigger assembly", -0.04, 0.10, mats)
    add_rail(parts, "VX4 / full-length picatinny", -0.12, 0.82, 0.315, 0.12, mats["steel"])
    add_rail(parts, "VX4 / lower accessory rail", 0.34, 0.72, 0.105, 0.075, mats["graphite"], 0.055)
    add_reflex_sight(parts, "VX4 / prism reflex optic", 0.08, 0.48, mats)
    parts.append(add_box("VX4 / charging handle", (0.08, 0.10, 0.035),
                         (0.0, -0.12, 0.30), mats["steel"], 0.006))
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
        parts.append(add_box(f"VX4 / ambidextrous bolt catch {side:+d}",
                             (0.018, 0.075, 0.028), (side * 0.125, -0.02, 0.15),
                             mats["steel"], 0.005))
        parts.append(add_cylinder_x(f"VX4 / QD sling socket {side:+d}",
                                    0.024, 0.018, (side * 0.125, -0.30, 0.17),
                                    mats["steel"], 16))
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
                                (0.0, 1.12, 0.20), mats["steel"], 24))
    for index in range(5):
        parts.append(add_cylinder_y(f"LONGSHOT / barrel fluting band {index + 1}",
                                    0.032, 0.018, (0.0, 0.52 + index * 0.23, 0.20),
                                    mats["graphite"], 20))
    add_muzzle_brake(parts, "LONGSHOT / multi-port brake", 2.03, 0.20, mats, 0.052)
    add_precision_stock(parts, "LONGSHOT / adjustable precision chassis", mats)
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
    parts.append(add_box("BREACH / vented barrel heat shield", (0.13, 0.48, 0.065),
                         (0.0, 0.91, 0.285), mats["graphite"], 0.015))
    for index in range(5):
        parts.append(add_box(f"BREACH / heat shield vent {index + 1}",
                             (0.135, 0.018, 0.008), (0.0, 0.73 + index * 0.09, 0.321),
                             mats["steel"], 0.002))
    parts.append(add_cylinder_y("BREACH / 12-gauge barrel", 0.046, 1.10,
                                (0.0, 0.91, 0.20), mats["steel"], 20))
    parts.append(add_cylinder_y("BREACH / tubular magazine", 0.036, 0.82,
                                (0.0, 0.80, 0.055), mats["graphite"], 20))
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
        shell_y = -0.015 + index * 0.105
        add_shell(parts, f"BREACH / side-saddle shell {index + 1}",
                  0.185, shell_y, 0.18, mats)
        parts.append(add_torus(f"BREACH / shell retaining loop {index + 1}",
                               0.024, 0.0035, (0.225, shell_y, 0.18), mats["steel"]))
    parts.append(add_box("BREACH / loading port", (0.018, 0.18, 0.08),
                         (-0.145, 0.12, 0.20), mats["steel"], 0.008))
    parts.append(add_box("BREACH / orange safety indicator", (0.018, 0.07, 0.03),
                         (0.16, -0.12, 0.20), mats["orange"], 0.005))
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
                                (0.0, 1.06, 0.20), mats["graphite"], 20))
    parts.append(add_cylinder_y("VECTOR / suppressor end ring", 0.052, 0.025,
                                (0.0, 1.18, 0.20), mats["steel"], 24))
    add_magazine(parts, "VECTOR / 30-round straight magazine", 0.08, -0.01, mats, False, 0.13)
    parts.append(add_box("VECTOR / compact magazine well", (0.205, 0.20, 0.07),
                         (0.0, 0.075, 0.055), mats["graphite"], 0.016))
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
    for side in (-1, 1):
        parts.append(add_box(f"SIDEKICK / textured grip panel {side:+d}",
                             (0.012, 0.17, 0.22), (side * 0.075, -0.10, -0.12),
                             mats["graphite"], 0.012))
        for index in range(5):
            parts.append(add_box(f"SIDEKICK / grip panel groove {side:+d}-{index + 1}",
                                 (0.004, 0.12, 0.006),
                                 (side * 0.081, -0.16 + index * 0.03, -0.12),
                                 mats["steel"], 0.001))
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


def join_weapon_meshes(root, parts, markers):
    """Legacy name retained; meshes intentionally remain separate for animation."""
    meshes = [obj for obj in parts if obj and obj.type == "MESH"]
    if not meshes:
        raise RuntimeError(f"{root.name}: no weapon geometry was created")
    for obj in meshes:
        for modifier in list(obj.modifiers):
            bpy.context.view_layer.objects.active = obj
            try:
                bpy.ops.object.modifier_apply(modifier=modifier.name)
            except RuntimeError:
                # Keep unsupported modifiers non-destructive in the source file.
                pass
        ensure_uv_map(obj)
        validate_mesh_topology(obj)
        validate_uvs(obj)
        world_matrix = obj.matrix_world.copy()
        obj.parent = root
        obj.matrix_world = world_matrix
    for marker in markers:
        marker.parent = root
    # Optional animated subassemblies are stable named pivots. Weapon-specific
    # generators can parent their own meshes beneath these without changing the contract.
    for name in ("SC_MAGAZINE", "SC_BOLT", "SC_SLIDE", "SC_PUMP",
                 "SC_CHARGING_HANDLE", "SC_STOCK", "SC_TRIGGER", "SC_SAFETY"):
        if bpy.data.objects.get(name) is None:
            node = bpy.data.objects.new(name, None)
            bpy.context.collection.objects.link(node)
            node.parent = root
    return meshes


def create_weapon_animation_clips(root):
    """Create four independently addressable, lightweight viewmodel animation actions."""
    root.animation_data_create()
    clips = {
        "SC_Idle": ((1, 0.0), (24, 0.002), (48, 0.0)),
        "SC_Fire": ((1, 0.0), (3, -0.018), (7, 0.0)),
        "SC_Reload": ((1, 0.0), (12, 0.025), (24, -0.012), (36, 0.0)),
        "SC_Inspect": ((1, 0.0), (18, 0.08), (36, 0.0)),
    }
    for name, keys in clips.items():
        action = bpy.data.actions.new(name)
        root.animation_data.action = action
        for frame, amount in keys:
            root.location.z = amount
            root.rotation_euler.y = amount * 0.35
            root.keyframe_insert(data_path="location", frame=frame, group="SC_ROOT")
            root.keyframe_insert(data_path="rotation_euler", frame=frame, group="SC_ROOT")
        track = root.animation_data.nla_tracks.new()
        track.name = name
        strip = track.strips.new(name, int(keys[0][0]), action)
        strip.name = name
        root.animation_data.action = None
    root.location = (0.0, 0.0, 0.0)
    root.rotation_euler = (0.0, 0.0, 0.0)


def build_weapon(weapon_id: str, mats: dict):
    root, parts, markers = BUILDERS[weapon_id](mats)
    grip_marker = next(marker for marker in markers if marker.name == "SC_GRIP")
    origin_shift = -grip_marker.location.copy()
    for part in parts:
        part.location += origin_shift
    for marker in markers:
        marker.location += origin_shift
    root.name = "SC_ROOT"
    geometry = join_weapon_meshes(root, parts, markers)
    create_weapon_animation_clips(root)
    return root, geometry, markers


SOURCE_STAGING = Path("tools/blender/.weapon-source-staging")


def export_weapon(weapon_id: str, output: Path, mats: dict):
    clear_scene()
    root, geometry, markers = build_weapon(weapon_id, mats)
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

    filename = f"shotclash_{WEAPONS[weapon_id]['slug']}.glb"
    filepath = output / filename
    if filepath.exists():
        raise RuntimeError(f"Refusing to overwrite existing weapon asset: {filepath}; pass --overwrite")
    source_path = SOURCE_STAGING / f"{WEAPONS[weapon_id]['slug']}.blend"
    save_editable_source(source_path.resolve(), overwrite=True)
    # Route through the shared version-tolerant exporter so NLA animation clips
    # are explicitly embedded under Blender 4.2.23 and 5.3.1.
    export_glb(root, filepath)
    if not filepath.is_file() or filepath.stat().st_size < 12000:
        raise RuntimeError(f"{weapon_id}: export is missing or unexpectedly small: {filepath}")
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
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.24

    floor_mat = bpy.data.materials.new("Inspection / charcoal floor")
    floor_mat.diffuse_color = (0.012, 0.018, 0.024, 1)
    floor_mat.use_nodes = True
    floor_mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.012, 0.018, 0.024, 1)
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
        ((-3.0, -1.8, 4.0), 560, 4.0, (0.78, 0.88, 1.0)),
        ((2.5, 2.2, 3.2), 720, 3.0, (1.0, 0.62, 0.38)),
        ((-2.0, 3.0, 1.8), 420, 2.5, (0.30, 0.68, 0.82)),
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
    # This helper clears scene objects and stale Actions before import; validation
    # therefore proves that the exported GLB itself contains the required clips.
    pipeline_report = reimport_and_validate(filepath)
    root = bpy.data.objects.get("SC_ROOT")
    if root is None:
        raise RuntimeError(f"{weapon_id}: GLB is missing SC_ROOT")
    if filepath.stat().st_size > 8 * 1024 * 1024:
        raise RuntimeError(f"{weapon_id}: GLB exceeds 8 MiB file-size budget")

    muzzle = bpy.data.objects.get("SC_MUZZLE")
    ads = bpy.data.objects.get("SC_ADS")
    eject = bpy.data.objects.get("SC_EJECT")
    grip = bpy.data.objects.get("SC_GRIP")
    if not all((muzzle, ads, eject, grip)):
        missing = [name for name, obj in (("SC_MUZZLE", muzzle), ("SC_ADS", ads),
                                           ("SC_EJECT", eject), ("SC_GRIP", grip)) if obj is None]
        raise RuntimeError(f"{weapon_id}: GLB is missing required nodes: {', '.join(missing)}")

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
    if ads.matrix_world.translation.z <= grip.matrix_world.translation.z + 0.18:
        raise RuntimeError(f"{weapon_id}: ADS marker is not above the grip")
    if abs(ads.matrix_world.translation.x) > 0.08:
        raise RuntimeError(f"{weapon_id}: ADS marker is not centered laterally")

    triangles = sum(sum(max(1, len(poly.vertices) - 2) for poly in obj.data.polygons)
                    for obj in mesh_objects)
    materials = sorted({slot.material.name for obj in mesh_objects for slot in obj.material_slots
                        if slot.material})
    if triangles < 250 or triangles > 18000:
        raise RuntimeError(f"{weapon_id}: triangle count outside budget: {triangles}")
    if len(materials) < 3 or len(materials) > 8:
        raise RuntimeError(f"{weapon_id}: unexpected embedded material count: {len(materials)}")
    if weapon_id in ("assaultRifle", "sniper", "smg") and not any("Optic glass" in name for name in materials):
        raise RuntimeError(f"{weapon_id}: embedded optic material is missing")

    if preview_dir:
        render_inspection_views(preview_dir, WEAPONS[weapon_id]["slug"],
                                target=WEAPONS[weapon_id]["camera_target"],
                                scale=WEAPONS[weapon_id]["preview_scale"])

    return {
        "id": weapon_id,
        "name": WEAPONS[weapon_id]["label"],
        "file": filepath.name,
        "bytes": filepath.stat().st_size,
        "sha256": hashlib.sha256(filepath.read_bytes()).hexdigest(),
        "nodes": {"root": "SC_ROOT", "muzzle": "SC_MUZZLE", "ads": "SC_ADS", "eject": "SC_EJECT", "grip": "SC_GRIP"},
        "hierarchyNodes": pipeline_report["nodes"],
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
        "meshObjects": pipeline_report["meshObjects"],
        "animations": pipeline_report["animations"],
        "embeddedMaterials": materials,
        "inspection": "clean-scene GLB re-import passed; UVs, topology, axes, markers, clips, materials and budgets validated",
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
    existing_outputs = [output / f"shotclash_{settings['slug']}.glb" for settings in WEAPONS.values()]
    existing_outputs = [path for path in existing_outputs if path.exists()]
    existing_manifest = output / "manifest.json"
    source_dir = Path("tools/blender/weapons").resolve()
    existing_sources = [source_dir / f"{settings['slug']}.blend" for settings in WEAPONS.values() if (source_dir / f"{settings['slug']}.blend").exists()]
    if (existing_outputs or existing_manifest.exists() or existing_sources) and not args.overwrite:
        raise RuntimeError("Existing weapon outputs or editable sources detected. Nothing was changed. Pass --overwrite only after review and backup.")

    # Build and validate the complete pack away from production paths. Existing assets
    # are replaced only after every GLB and the manifest have passed re-import checks.
    staging_output = output.parent / f".{output.name}.weapon-staging"
    if staging_output.exists():
        shutil.rmtree(staging_output)
    staging_output.mkdir(parents=True)
    global SOURCE_STAGING
    SOURCE_STAGING = Path("tools/blender/.weapon-source-staging").resolve()
    if SOURCE_STAGING.exists():
        shutil.rmtree(SOURCE_STAGING)
    SOURCE_STAGING.mkdir(parents=True)

    bpy.context.scene.unit_settings.system = "METRIC"
    mats = make_materials()
    reports = []
    for weapon_id in ("assaultRifle", "sniper", "shotgun", "smg", "pistol"):
        filepath = export_weapon(weapon_id, staging_output, mats)
        report = validate_export(weapon_id, filepath, preview_dir)
        reports.append(report)
        print(f"[SHOTCLASH] verified {report['name']}: {report['triangles']} triangles, "
              f"{len(report['embeddedMaterials'])} materials, {report['bytes']} bytes")

    manifest = {
        "schemaVersion": 1,
        "generatorVersion": 2,
        "assetPack": "SHOTCLASH first-person weapon viewmodels",
        "generator": "tools/blender/generate_weapon_pack.py",
        "blenderVersion": bpy.app.version_string,
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(),
        "coordinateSystem": {
            "authoring": "Blender Z-up; weapon muzzle points along +Y",
            "glb": "glTF Y-up; weapon muzzle points along -Z",
            "origin": "SC_GRIP marker; intended first-person support-hand pivot",
            "units": "meters",
        },
        "assets": reports,
        "license": "Original procedural SHOTCLASH project geometry; no third-party meshes or textures.",
        "thirdPartyAssets": [],
    }
    manifest_path = staging_output / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8")

    # Atomic per-file promotion after the complete staged pack has passed validation.
    for staged in sorted(staging_output.iterdir()):
        os.replace(str(staged), str(output / staged.name))
    source_dir.mkdir(parents=True, exist_ok=True)
    for staged in sorted(SOURCE_STAGING.glob("*.blend")):
        os.replace(str(staged), str(source_dir / staged.name))
    shutil.rmtree(staging_output, ignore_errors=True)
    shutil.rmtree(SOURCE_STAGING, ignore_errors=True)
    print(f"[SHOTCLASH] generated and inspected five weapon GLBs in {output}")


if __name__ == "__main__":
    main()
