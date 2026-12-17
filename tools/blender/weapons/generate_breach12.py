#!/usr/bin/env python3
"""Generate the SHOTCLASH BREACH-12 pump-action shotgun production viewmodel.

Run from the repository root with Blender 4.2.23 or 5.3.1:
  blender --background --factory-startup --python tools/blender/weapons/generate_breach12.py -- --replace-existing

The design is an original fictional pump-action shotgun. All authoring uses
metres, Blender Z-up and muzzle +Y. SC_GRIP remains at the SC_ROOT origin.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import random
import sys
import struct
import tempfile
from array import array
from pathlib import Path

import bpy
import bmesh
from mathutils import Vector

BLENDER_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BLENDER_DIR))

from weapon_materials import attach_pbr_texture, build_weapon_materials
from weapon_pipeline import (
    add_bevel,
    add_weighted_normals,
    ensure_uv_map,
    export_glb,
    save_editable_source,
)
from weapon_render import (
    render_first_person_preview,
    render_inspection_views,
    render_material_closeup,
)
from weapon_validation import (
    ANIMATION_CLIPS,
    build_manifest_entry,
    parse_glb,
    reimport_and_validate,
    validate_glb_integrity,
    validate_weapon_scene,
    write_validation_report,
)
import weapon_render as shared_render

ROOT = Path.cwd()
DEFAULT_GLB = ROOT / "client/public/assets/weapons/shotclash_shotgun.glb"
DEFAULT_SOURCE = ROOT / "art-source/weapons/breach12/shotclash_breach12.blend"
DEFAULT_PREVIEWS = ROOT / "art-source/weapons/breach12/previews"
DEFAULT_REPORT = ROOT / "art-source/weapons/breach12/breach12-manifest.json"
BREACH12_ROOT_SCALE = 0.42
BREACH12_BUDGETS = {"triangles": 40000}


def rounded_rect(width: float, height: float, chamfer: float = 0.012):
    c = min(chamfer, width * 0.24, height * 0.24)
    return [
        (-width / 2 + c, -height / 2),
        (width / 2 - c, -height / 2),
        (width / 2, -height / 2 + c),
        (width / 2, height / 2 - c),
        (width / 2 - c, height / 2),
        (-width / 2 + c, height / 2),
        (-width / 2, height / 2 - c),
        (-width / 2, -height / 2 + c),
    ]


def create_empty(name: str, parent=None, location=(0.0, 0.0, 0.0)):
    obj = bpy.data.objects.new(name, None)
    obj.empty_display_type = "PLAIN_AXES"
    obj.empty_display_size = 0.035
    bpy.context.collection.objects.link(obj)
    obj.parent = parent
    obj.location = location
    return obj


def add_marker(name, root, location):
    marker = create_empty(name, root, location)
    marker.empty_display_size = 0.045
    return marker


class ComponentBuilder:
    """Build closed hard-surface mesh islands grouped by shared PBR material."""

    def __init__(self, name: str, pivot, bevel: float = 0.0008):
        self.name = name
        self.pivot = pivot
        self.bevel = bevel
        self.buffers = {}

    def _append(self, material, vertices, faces):
        key = material.name
        if key not in self.buffers:
            self.buffers[key] = {"material": material, "vertices": [], "faces": []}
        bucket = self.buffers[key]
        offset = len(bucket["vertices"])
        bucket["vertices"].extend(vertices)
        bucket["faces"].extend(
            tuple(offset + index for index in face) for face in faces
        )

    def prism_y(self, profile_xz, y0, y1, material):
        n = len(profile_xz)
        vertices = (
            [(x, y0, z) for x, z in profile_xz]
            + [(x, y1, z) for x, z in profile_xz]
        )
        faces = [tuple(range(n)), tuple(range(2 * n - 1, n - 1, -1))]
        faces.extend(
            (i, (i + 1) % n, (i + 1) % n + n, i + n)
            for i in range(n)
        )
        self._append(material, vertices, faces)

    def prism_x(self, profile_yz, x0, x1, material):
        n = len(profile_yz)
        vertices = (
            [(x0, y, z) for y, z in profile_yz]
            + [(x1, y, z) for y, z in profile_yz]
        )
        faces = [tuple(range(n)), tuple(range(2 * n - 1, n - 1, -1))]
        faces.extend(
            (i, (i + 1) % n, (i + 1) % n + n, i + n)
            for i in range(n)
        )
        self._append(material, vertices, faces)

    def prism_z(self, profile_xy, z0, z1, material):
        n = len(profile_xy)
        vertices = (
            [(x, y, z0) for x, y in profile_xy]
            + [(x, y, z1) for x, y in profile_xy]
        )
        faces = [tuple(range(n)), tuple(range(2 * n - 1, n - 1, -1))]
        faces.extend(
            (i, (i + 1) % n, (i + 1) % n + n, i + n)
            for i in range(n)
        )
        self._append(material, vertices, faces)

    def box_y(self, width, length, height, center, material, chamfer=0.008):
        x, y, z = center
        profile = [
            (px + x, pz + z)
            for px, pz in rounded_rect(width, height, chamfer)
        ]
        self.prism_y(profile, y - length / 2, y + length / 2, material)

    def box_x(self, thickness, length, height, center, material, chamfer=0.006):
        x, y, z = center
        profile = [
            (py + y, pz + z)
            for py, pz in rounded_rect(length, height, chamfer)
        ]
        self.prism_x(profile, x - thickness / 2, x + thickness / 2, material)

    def box_z(self, width, length, depth, center, material, chamfer=0.006):
        x, y, z = center
        profile = [
            (px + x, py + y)
            for px, py in rounded_rect(width, length, chamfer)
        ]
        self.prism_z(profile, z - depth / 2, z + depth / 2, material)

    def hollow_prism_y(self, outer_profile, inner_profile, y0, y1, material):
        if len(outer_profile) != len(inner_profile):
            raise ValueError("Hollow profiles must have matching vertex counts")
        n = len(outer_profile)
        vertices = (
            [(x, y0, z) for x, z in outer_profile]
            + [(x, y1, z) for x, z in outer_profile]
            + [(x, y0, z) for x, z in inner_profile]
            + [(x, y1, z) for x, z in inner_profile]
        )
        faces = []
        for i in range(n):
            j = (i + 1) % n
            faces.append((i, j, n + j, n + i))
            faces.append((2 * n + j, 2 * n + i, 3 * n + i, 3 * n + j))
            faces.append((i, j, 2 * n + j, 2 * n + i))
            faces.append((n + j, n + i, 3 * n + i, 3 * n + j))
        self._append(material, vertices, faces)

    def hollow_prism_x(self, outer_profile, inner_profile, x0, x1, material):
        if len(outer_profile) != len(inner_profile):
            raise ValueError("Hollow profiles must have matching vertex counts")
        n = len(outer_profile)
        vertices = (
            [(x0, y, z) for y, z in outer_profile]
            + [(x1, y, z) for y, z in outer_profile]
            + [(x0, y, z) for y, z in inner_profile]
            + [(x1, y, z) for y, z in inner_profile]
        )
        faces = []
        for i in range(n):
            j = (i + 1) % n
            faces.append((i, j, n + j, n + i))
            faces.append((2 * n + j, 2 * n + i, 3 * n + i, 3 * n + j))
            faces.append((i, j, 2 * n + j, 2 * n + i))
            faces.append((n + j, n + i, 3 * n + i, 3 * n + j))
        self._append(material, vertices, faces)

    def lathe_y(self, sections, center_x, center_z, material, segments=32):
        vertices, faces = [], []
        for y, rx, rz in sections:
            for index in range(segments):
                angle = 2.0 * math.pi * index / segments
                vertices.append((
                    center_x + math.cos(angle) * rx,
                    y,
                    center_z + math.sin(angle) * rz,
                ))
        faces.append(tuple(range(segments - 1, -1, -1)))
        for ring in range(len(sections) - 1):
            for index in range(segments):
                a = ring * segments + index
                b = ring * segments + (index + 1) % segments
                faces.append((a, b, b + segments, a + segments))
        start = (len(sections) - 1) * segments
        faces.append(tuple(start + index for index in range(segments)))
        self._append(material, vertices, faces)

    def tube_y(self, y0, y1, center_x, center_z, outer, inner,
               material, segments=48):
        """Create a closed hollow tube with real annular end faces."""
        vertices = []
        for y, radius in (
            (y0, outer), (y1, outer), (y0, inner), (y1, inner)
        ):
            for index in range(segments):
                angle = 2.0 * math.pi * index / segments
                vertices.append((
                    center_x + math.cos(angle) * radius,
                    y,
                    center_z + math.sin(angle) * radius,
                ))
        faces = []
        for index in range(segments):
            nxt = (index + 1) % segments
            faces.append((index, nxt, segments + nxt, segments + index))
            faces.append((
                2 * segments + nxt, 2 * segments + index,
                3 * segments + index, 3 * segments + nxt,
            ))
            faces.append((
                index, nxt, 2 * segments + nxt, 2 * segments + index,
            ))
            faces.append((
                segments + nxt, segments + index,
                3 * segments + index, 3 * segments + nxt,
            ))
        self._append(material, vertices, faces)

    def ring_y(self, y0, y1, center_x, center_z, outer, inner,
               material, segments=40):
        self.tube_y(
            y0, y1, center_x, center_z, outer, inner,
            material, segments=segments,
        )

    def lathe_x(self, sections, center_y, center_z, material, segments=24):
        vertices, faces = [], []
        for x, radius in sections:
            for index in range(segments):
                angle = 2.0 * math.pi * index / segments
                vertices.append((
                    x,
                    center_y + math.cos(angle) * radius,
                    center_z + math.sin(angle) * radius,
                ))
        faces.append(tuple(range(segments - 1, -1, -1)))
        for ring in range(len(sections) - 1):
            for index in range(segments):
                a = ring * segments + index
                b = ring * segments + (index + 1) % segments
                faces.append((a, b, b + segments, a + segments))
        start = (len(sections) - 1) * segments
        faces.append(tuple(start + index for index in range(segments)))
        self._append(material, vertices, faces)

    def tube_path(self, points, radius, material, segments=10):
        points = [Vector(point) for point in points]
        if len(points) < 2:
            raise ValueError("A tube path needs at least two points")
        vertices, faces = [], []
        for index, point in enumerate(points):
            if index == 0:
                tangent = (points[1] - point).normalized()
            elif index == len(points) - 1:
                tangent = (point - points[index - 1]).normalized()
            else:
                tangent = (points[index + 1] - points[index - 1]).normalized()
            reference = Vector((0.0, 0.0, 1.0))
            if abs(tangent.dot(reference)) > 0.92:
                reference = Vector((0.0, 1.0, 0.0))
            axis_u = tangent.cross(reference).normalized()
            axis_v = tangent.cross(axis_u).normalized()
            for side in range(segments):
                angle = 2.0 * math.pi * side / segments
                vertex = point + radius * (
                    math.cos(angle) * axis_u + math.sin(angle) * axis_v
                )
                vertices.append(tuple(vertex))
        faces.append(tuple(range(segments - 1, -1, -1)))
        for ring in range(len(points) - 1):
            for side in range(segments):
                a = ring * segments + side
                b = ring * segments + (side + 1) % segments
                faces.append((a, b, b + segments, a + segments))
        start = (len(points) - 1) * segments
        faces.append(tuple(start + side for side in range(segments)))
        self._append(material, vertices, faces)

    def finalize(self):
        created = []
        for material_name, bucket in sorted(self.buffers.items()):
            mesh = bpy.data.meshes.new(f"{self.name} / {material_name} mesh")
            mesh.from_pydata(bucket["vertices"], [], bucket["faces"])
            mesh.update()
            bm = bmesh.new()
            bm.from_mesh(mesh)
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            bm.to_mesh(mesh)
            bm.free()
            mesh.validate(clean_customdata=True)
            obj = bpy.data.objects.new(
                f"{self.name} / {material_name}", mesh
            )
            bpy.context.collection.objects.link(obj)
            obj.parent = self.pivot
            obj.location = (0.0, 0.0, 0.0)
            mesh.materials.append(bucket["material"])
            for polygon in mesh.polygons:
                polygon.use_smooth = False
            if self.bevel > 0:
                add_bevel(
                    obj, self.bevel, segments=1,
                    name="BREACH-12 / precision edge chamfer",
                )
            add_weighted_normals(obj, "BREACH-12 / weighted hard-surface normals")
            ensure_uv_map(obj, margin=0.015)
            created.append(obj)
        return created


def add_primitive_mesh(name, parent, location, material, kind="cube",
                       dimensions=(0.02, 0.02, 0.02), radius=0.01,
                       depth=0.02, axis="Z", segments=24):
    """Create an individually addressable UV-mapped detail mesh."""
    if kind == "sphere":
        bpy.ops.mesh.primitive_uv_sphere_add(
            segments=segments, ring_count=max(12, segments // 2),
            radius=radius, location=(0.0, 0.0, 0.0),
        )
    elif kind == "cylinder":
        bpy.ops.mesh.primitive_cylinder_add(
            vertices=segments, radius=radius, depth=depth,
            location=(0.0, 0.0, 0.0),
        )
        obj = bpy.context.object
        if axis == "Y":
            obj.rotation_euler[0] = math.pi / 2
        elif axis == "X":
            obj.rotation_euler[1] = math.pi / 2
        bpy.ops.object.transform_apply(
            location=False, rotation=True, scale=True,
        )
    else:
        bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 0.0, 0.0))
        obj = bpy.context.object
        obj.dimensions = dimensions
        bpy.ops.object.transform_apply(
            location=False, rotation=False, scale=True,
        )
    obj = bpy.context.object
    obj.name = name
    obj.parent = parent
    obj.location = location
    obj.data.materials.append(material)
    for polygon in obj.data.polygons:
        polygon.use_smooth = kind in ("sphere", "cylinder")
    add_bevel(obj, min(0.0012, min(obj.dimensions) * 0.08), segments=1)
    add_weighted_normals(obj)
    ensure_uv_map(obj, margin=0.015)
    return obj


def make_noise_roughness(name: str, size: int, base: float,
                         amplitude: float, seed: int):
    rng = random.Random(seed)
    image = bpy.data.images.new(
        name, width=size, height=size, alpha=False, float_buffer=False,
    )
    values = array("f")
    for y in range(size):
        for x in range(size):
            grain = rng.uniform(-amplitude, amplitude)
            broad = math.sin(x * 0.047 + math.sin(y * 0.021)) * amplitude * 0.16
            value = max(0.0, min(1.0, base + grain + broad))
            values.extend((value, value, value, 1.0))
    image.pixels.foreach_set(values)
    image.pack()
    return image


def create_materials():
    mats = build_weapon_materials("SC BREACH-12")
    polymer_texture = make_noise_roughness(
        "BREACH-12 / molded polymer micrograin", 512, 0.75, 0.035, 1212,
    )
    rubber_texture = make_noise_roughness(
        "BREACH-12 / stippled rubber roughness", 256, 0.92, 0.025, 1213,
    )
    attach_pbr_texture(mats["reinforced_polymer"], polymer_texture, "roughness")
    attach_pbr_texture(mats["dark_rubber"], rubber_texture, "roughness")
    return mats


def add_text_marking(name, body, location, size, material, parent):
    curve = bpy.data.curves.new(f"{name} / curve", type="FONT")
    curve.body = body
    curve.size = size
    curve.extrude = 0.00025
    curve.align_x = "CENTER"
    curve.align_y = "CENTER"
    obj = bpy.data.objects.new(name, curve)
    bpy.context.collection.objects.link(obj)
    obj.location = location
    obj.rotation_euler = (math.pi / 2, 0.0, math.pi / 2)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.convert(target="MESH")
    obj = bpy.context.object
    obj.name = name
    obj.parent = parent
    obj.data.materials.append(material)
    add_weighted_normals(obj)
    ensure_uv_map(obj, margin=0.01)
    obj.select_set(False)
    return obj


def build_receiver(root, mats):
    pivot = create_empty("SC_RECEIVER", root)
    b = ComponentBuilder("BREACH-12 / receiver", pivot, bevel=0.0010)
    graphite = mats["graphite"]
    steel = mats["brushed_steel"]
    alloy = mats["anodized_aluminium"]
    polymer = mats["reinforced_polymer"]
    rubber = mats["dark_rubber"]
    orange = mats["signal_orange"]

    upper = [
        (-0.118, 0.285), (-0.126, 0.335), (-0.108, 0.475),
        (-0.086, 0.512), (-0.055, 0.526), (0.070, 0.526),
        (0.111, 0.498), (0.122, 0.458), (0.116, 0.320),
        (0.090, 0.278), (-0.082, 0.278),
    ]
    b.prism_y(upper, -0.165, 0.365, graphite)

    lower = [
        (-0.100, 0.155), (-0.090, 0.264), (-0.067, 0.302),
        (0.067, 0.302), (0.095, 0.274), (0.090, 0.170),
        (0.060, 0.137), (-0.065, 0.137),
    ]
    b.prism_y(lower, -0.090, 0.285, steel)

    # Distinctive stepped receiver shoulder and reinforced rear bridge.
    b.prism_y([
        (-0.108, 0.448), (-0.095, 0.493), (-0.066, 0.515),
        (0.066, 0.515), (0.098, 0.492), (0.108, 0.448),
        (0.080, 0.431), (-0.080, 0.431),
    ], -0.135, 0.345, alloy)
    b.box_y(0.205, 0.12, 0.024, (0.0, -0.115, 0.300), steel)
    b.box_y(0.175, 0.11, 0.016, (0.0, 0.315, 0.305), graphite)

    # Recessed starboard ejection port, dark liner and visible action face.
    b.box_x(0.010, 0.166, 0.080, (0.126, 0.145, 0.405), rubber)
    b.box_x(0.006, 0.142, 0.060, (0.134, 0.145, 0.405), steel)
    b.box_x(0.003, 0.116, 0.036, (0.139, 0.145, 0.405), graphite)
    b.box_x(0.008, 0.032, 0.012, (0.143, 0.064, 0.439), alloy)
    b.box_x(0.008, 0.032, 0.012, (0.143, 0.226, 0.439), alloy)

    # Shell loading gate and machined underside lip.
    b.box_z(0.118, 0.172, 0.008, (0.0, 0.115, 0.137), rubber)
    b.box_z(0.096, 0.142, 0.006, (0.0, 0.115, 0.132), steel)
    b.box_y(0.105, 0.018, 0.014, (0.0, 0.115, 0.125), graphite)

    # Receiver side panels and small stamped control recesses.
    b.box_x(0.008, 0.168, 0.112, (0.126, -0.045, 0.365), steel)
    b.box_x(0.004, 0.140, 0.086, (0.132, -0.045, 0.365), graphite)
    b.box_x(0.006, 0.105, 0.018, (0.139, -0.042, 0.414), alloy)
    b.box_x(0.006, 0.105, 0.018, (0.139, -0.042, 0.316), alloy)
    b.box_x(0.004, 0.038, 0.010, (0.143, 0.255, 0.350), orange)

    # Opposite-side inspection plate and restrained fastener seats.
    b.box_x(0.008, 0.145, 0.098, (-0.126, -0.045, 0.365), steel)
    b.box_x(0.004, 0.118, 0.072, (-0.132, -0.045, 0.365), graphite)

    # Trigger guard is a true hollow frame with an open trigger aperture.
    outer_guard = [
        (y - 0.002, z + 0.115)
        for y, z in rounded_rect(0.292, 0.174, 0.045)
    ]
    inner_guard = [
        (y - 0.002, z + 0.115)
        for y, z in rounded_rect(0.238, 0.112, 0.030)
    ]
    b.hollow_prism_x(outer_guard, inner_guard, -0.012, 0.012, alloy)

    # Receiver-side fasteners and anti-rotation pins.
    for x in (-0.137, 0.137):
        for y in (-0.105, 0.285):
            b.lathe_x([
                (x - 0.003, 0.007), (x + 0.003, 0.007),
            ], y, 0.345, steel, segments=20)
        for y in (-0.075, 0.265):
            b.lathe_x([
                (x - 0.002, 0.0045), (x + 0.002, 0.0045),
            ], y, 0.472, alloy, segments=16)

    b.finalize()
    add_text_marking(
        "BREACH-12 receiver marking", "BREACH-12",
        (0.145, 0.015, 0.365), 0.026, mats["weapon_markings"], pivot,
    )
    add_text_marking(
        "BREACH-12 receiver specification", "12 GA / PUMP",
        (0.145, 0.015, 0.332), 0.012, mats["weapon_markings"], pivot,
    )
    return pivot


def build_barrel(root, mats):
    pivot = create_empty("SC_BARREL", root)
    b = ComponentBuilder("BREACH-12 / heavy barrel", pivot, bevel=0.00035)
    steel = mats["brushed_steel"]
    graphite = mats["graphite"]
    alloy = mats["anodized_aluminium"]

    # Single large-bore barrel with a genuine open bore and stepped chamber end.
    b.tube_y(0.285, 1.535, 0.0, 0.390, 0.044, 0.026, steel, segments=64)
    b.ring_y(0.315, 0.355, 0.0, 0.390, 0.048, 0.026, graphite)
    b.ring_y(1.410, 1.438, 0.0, 0.390, 0.047, 0.026, alloy)
    b.ring_y(1.455, 1.478, 0.0, 0.390, 0.046, 0.026, graphite)

    # Barrel flats and low-profile reinforcing ribs.
    b.box_y(0.104, 0.085, 0.014, (0.0, 0.405, 0.440), graphite)
    b.box_y(0.098, 0.050, 0.012, (0.0, 1.020, 0.438), alloy)
    b.finalize()
    return pivot


def build_muzzle_assembly(root, mats):
    pivot = create_empty("SC_MUZZLE_ASSEMBLY", root)
    b = ComponentBuilder("BREACH-12 / muzzle crown", pivot, bevel=0.00025)
    graphite = mats["graphite"]
    b.tube_y(1.500, 1.585, 0.0, 0.390, 0.051, 0.026, graphite, segments=64)
    b.ring_y(1.545, 1.580, 0.0, 0.390, 0.053, 0.026, mats["brushed_steel"])
    b.ring_y(1.505, 1.522, 0.0, 0.390, 0.052, 0.043, mats["anodized_aluminium"])
    b.finalize()
    # Small front crown witness marks are intentionally subtle.
    for index in range(8):
        angle = 2.0 * math.pi * index / 8
        x = math.cos(angle) * 0.052
        z = 0.390 + math.sin(angle) * 0.052
        add_primitive_mesh(
            f"BREACH-12 muzzle index {index + 1}", pivot,
            (x, 1.575, z), mats["weapon_markings"],
            kind="cube", dimensions=(0.004, 0.008, 0.002),
        )
    return pivot


def build_magazine(root, mats):
    pivot = create_empty("SC_MAGAZINE", root)
    b = ComponentBuilder("BREACH-12 / tubular magazine", pivot, bevel=0.00025)
    graphite = mats["graphite"]
    steel = mats["brushed_steel"]
    alloy = mats["anodized_aluminium"]

    # Fixed under-barrel tube, parallel to the bore; this is not a box magazine.
    b.tube_y(0.175, 1.355, 0.0, 0.222, 0.034, 0.025, graphite, segments=48)
    b.ring_y(0.345, 0.370, 0.0, 0.222, 0.039, 0.033, steel)
    b.ring_y(1.035, 1.060, 0.0, 0.222, 0.039, 0.033, steel)
    b.ring_y(1.275, 1.296, 0.0, 0.222, 0.038, 0.033, alloy)
    b.finalize()

    add_primitive_mesh(
        "BREACH-12 tubular magazine cap", pivot,
        (0.0, 1.374, 0.222), steel,
        kind="cylinder", radius=0.034, depth=0.048, axis="Y", segments=40,
    )
    add_primitive_mesh(
        "BREACH-12 magazine cap end plate", pivot,
        (0.0, 1.401, 0.222), alloy,
        kind="cylinder", radius=0.027, depth=0.006, axis="Y", segments=40,
    )
    # Cap knurling remains broad enough to read at first-person scale.
    for index in range(12):
        angle = 2.0 * math.pi * index / 12
        x = math.cos(angle) * 0.034
        z = 0.222 + math.sin(angle) * 0.034
        add_primitive_mesh(
            f"BREACH-12 magazine cap flute {index + 1}", pivot,
            (x, 1.378, z), mats["dark_rubber"],
            kind="cube", dimensions=(0.004, 0.022, 0.004),
        )
    return pivot


def build_pump(root, mats):
    pivot = create_empty("SC_PUMP", root, (0.0, 0.710, 0.222))
    b = ComponentBuilder("BREACH-12 / sliding pump fore-end", pivot, bevel=0.0010)
    polymer = mats["reinforced_polymer"]
    rubber = mats["dark_rubber"]
    steel = mats["brushed_steel"]
    alloy = mats["anodized_aluminium"]

    outer = rounded_rect(0.178, 0.154, 0.026)
    inner = rounded_rect(0.078, 0.074, 0.014)
    b.hollow_prism_y(outer, inner, -0.190, 0.190, polymer)

    # Side grip panels and raised transverse ribs.
    b.box_x(0.009, 0.292, 0.096, (0.089, 0.0, 0.0), rubber)
    b.box_x(0.009, 0.292, 0.096, (-0.089, 0.0, 0.0), rubber)
    for side in (-1, 1):
        for index in range(13):
            y = -0.150 + index * 0.025
            b.box_x(
                0.004, 0.009, 0.080,
                (side * 0.096, y, 0.0), alloy, 0.002,
            )
        b.box_x(
            0.004, 0.235, 0.018,
            (side * 0.095, 0.0, 0.050), steel,
        )

    # The twin action bars are attached to the moving fore-end and travel with it.
    for x in (-0.060, 0.060):
        b.lathe_y([
            (-0.435, 0.007, 0.007),
            (-0.420, 0.008, 0.008),
            (-0.150, 0.008, 0.008),
            (-0.125, 0.010, 0.010),
        ], x, 0.0, steel, segments=20)
        b.ring_y(-0.145, -0.125, x, 0.0, 0.012, 0.008, alloy, segments=20)

    # Front and rear pump collars.
    b.ring_y(-0.190, -0.165, 0.0, 0.0, 0.091, 0.039, alloy)
    b.ring_y(0.165, 0.190, 0.0, 0.0, 0.091, 0.039, steel)
    b.finalize()

    for side in (-1, 1):
        for y in (-0.145, 0.145):
            add_primitive_mesh(
                f"BREACH-12 pump fastener {side} {y}", pivot,
                (side * 0.101, y, 0.0), alloy,
                kind="cylinder", radius=0.006, depth=0.006,
                axis="X", segments=16,
            )
    return pivot


def build_bolt(root, mats):
    pivot = create_empty("SC_BOLT", root, (0.0, 0.155, 0.405))
    b = ComponentBuilder("BREACH-12 / bolt and action", pivot, bevel=0.0007)
    steel = mats["brushed_steel"]
    graphite = mats["graphite"]
    alloy = mats["anodized_aluminium"]
    rubber = mats["dark_rubber"]

    b.box_y(0.102, 0.176, 0.066, (0.0, 0.0, 0.0), steel, 0.014)
    b.box_y(0.074, 0.115, 0.022, (0.0, 0.008, 0.035), alloy, 0.008)
    b.box_x(0.012, 0.090, 0.030, (0.056, -0.005, -0.004), graphite)
    b.box_x(0.012, 0.090, 0.030, (-0.056, -0.005, -0.004), graphite)
    b.box_y(0.040, 0.052, 0.012, (0.0, -0.050, -0.039), graphite)
    b.finalize()

    # The bolt handle is a separate mesh island on the independently addressable bolt pivot.
    add_primitive_mesh(
        "BREACH-12 bolt handle stem", pivot,
        (0.112, -0.012, 0.0), steel,
        kind="cylinder", radius=0.010, depth=0.052,
        axis="X", segments=24,
    )
    add_primitive_mesh(
        "BREACH-12 bolt handle knurled knob", pivot,
        (0.145, -0.012, 0.0), rubber,
        kind="sphere", radius=0.018, segments=20,
    )
    add_primitive_mesh(
        "BREACH-12 bolt handle collar", pivot,
        (0.118, -0.012, 0.0), alloy,
        kind="cylinder", radius=0.014, depth=0.009,
        axis="X", segments=20,
    )
    return pivot


def build_stock(root, mats):
    pivot = create_empty("SC_STOCK", root)
    b = ComponentBuilder("BREACH-12 / adjustable skeleton stock", pivot, bevel=0.0010)
    graphite = mats["graphite"]
    polymer = mats["reinforced_polymer"]
    rubber = mats["dark_rubber"]
    steel = mats["brushed_steel"]
    alloy = mats["anodized_aluminium"]

    # Open-sided adjustable stock frame with a clear central cutout.
    for side in (-1, 1):
        x = side * 0.046
        b.tube_path([
            (x, -0.255, 0.350), (x, -0.395, 0.372),
            (x, -0.635, 0.370),
        ], 0.018, graphite, segments=12)
        b.tube_path([
            (x, -0.270, 0.190), (x, -0.470, 0.180),
            (x, -0.635, 0.195),
        ], 0.017, polymer, segments=12)
        b.tube_path([
            (x, -0.420, 0.180), (x, -0.505, 0.278),
            (x, -0.635, 0.370),
        ], 0.014, steel, segments=10)

    # Adjustable cheek comb and broad, cushioned shoulder pad.
    b.box_y(0.155, 0.292, 0.048, (0.0, -0.430, 0.405), polymer, 0.025)
    b.box_y(0.145, 0.255, 0.016, (0.0, -0.430, 0.437), rubber, 0.012)
    b.box_y(0.145, 0.052, 0.190, (0.0, -0.687, 0.282), rubber, 0.018)
    b.box_y(0.126, 0.018, 0.152, (0.0, -0.719, 0.282), graphite, 0.010)

    # Length-of-pull adjustment rail and locking hardware.
    b.box_y(0.105, 0.245, 0.030, (0.0, -0.275, 0.275), alloy, 0.010)
    for index in range(4):
        y = -0.305 - index * 0.046
        b.box_y(0.082, 0.010, 0.006, (0.0, y, 0.292), steel, 0.002)
    b.box_x(0.010, 0.075, 0.030, (0.082, -0.475, 0.300), steel)
    b.box_x(0.010, 0.075, 0.030, (-0.082, -0.475, 0.300), steel)
    b.finalize()

    for side in (-1, 1):
        for y in (-0.365, -0.565):
            add_primitive_mesh(
                f"BREACH-12 stock adjustment pin {side} {y}", pivot,
                (side * 0.062, y, 0.372), alloy,
                kind="cylinder", radius=0.008, depth=0.010,
                axis="X", segments=18,
            )
    return pivot


def build_grip(root, mats):
    pivot = create_empty("SC_GRIP_BODY", root)
    b = ComponentBuilder("BREACH-12 / ergonomic grip", pivot, bevel=0.0010)
    polymer = mats["reinforced_polymer"]
    rubber = mats["dark_rubber"]
    steel = mats["brushed_steel"]
    alloy = mats["anodized_aluminium"]

    grip_profile = [
        (-0.145, 0.178), (-0.025, 0.182), (0.040, 0.130),
        (0.035, -0.115), (-0.020, -0.280), (-0.102, -0.322),
        (-0.190, -0.276), (-0.205, -0.205), (-0.168, -0.035),
    ]
    b.prism_x(grip_profile, -0.050, 0.050, polymer)

    inset = [
        (-0.139, 0.118), (-0.048, 0.142), (0.002, 0.102),
        (-0.002, -0.110), (-0.052, -0.254), (-0.112, -0.278),
        (-0.162, -0.240), (-0.173, -0.190), (-0.147, -0.035),
    ]
    b.prism_x(inset, 0.050, 0.055, rubber)
    b.prism_x(inset, -0.055, -0.050, rubber)

    # Deep, widely spaced finger indexing grooves and heel reinforcement.
    for side in (-1, 1):
        for index in range(5):
            z = 0.055 - index * 0.047
            b.box_x(
                0.003, 0.105, 0.006,
                (side * 0.057, -0.078, z), steel, 0.002,
            )
    b.box_y(0.094, 0.040, 0.022, (0.0, -0.118, -0.294), alloy, 0.008)
    b.finalize()
    return pivot


def build_trigger(root, mats):
    pivot = create_empty("SC_TRIGGER", root, (0.0, 0.025, 0.110))
    b = ComponentBuilder("BREACH-12 / curved trigger", pivot, bevel=0.0003)
    b.tube_path([
        (0.0, 0.0, 0.030), (0.0, 0.016, 0.002),
        (0.0, 0.010, -0.050), (0.0, -0.014, -0.075),
    ], 0.0075, mats["brushed_steel"], segments=12)
    b.box_y(0.028, 0.018, 0.012, (0.0, -0.006, -0.074),
            mats["anodized_aluminium"], 0.004)
    b.finalize()
    return pivot


def build_safety(root, mats):
    pivot = create_empty("SC_SAFETY", root, (0.145, -0.050, 0.425))
    b = ComponentBuilder("BREACH-12 / cross-bolt safety", pivot, bevel=0.00025)
    b.lathe_x([
        (-0.008, 0.018), (-0.004, 0.021),
        (0.004, 0.021), (0.008, 0.018),
    ], 0.0, 0.0, mats["brushed_steel"], segments=32)
    b.box_x(0.008, 0.050, 0.012, (0.010, 0.0, 0.0),
            mats["graphite"], 0.004)
    b.box_x(0.004, 0.018, 0.004, (0.016, 0.0, 0.008),
            mats["signal_orange"], 0.001)
    b.finalize()
    return pivot


def build_sights(root, mats):
    pivot = create_empty("SC_SIGHTS", root)
    b = ComponentBuilder("BREACH-12 / ghost ring and bead sights", pivot, bevel=0.0003)
    steel = mats["brushed_steel"]
    graphite = mats["graphite"]
    alloy = mats["anodized_aluminium"]

    # Protected rear ghost ring and low-profile front bead.
    b.tube_y(-0.088, -0.074, 0.0, 0.565, 0.043, 0.032, steel, segments=40)
    b.box_y(0.115, 0.060, 0.020, (0.0, -0.070, 0.535), graphite)
    b.box_z(0.032, 0.060, 0.108, (0.0, 1.325, 0.480), steel, 0.006)
    b.box_y(0.042, 0.052, 0.045, (0.0, 1.325, 0.535), steel)
    b.box_y(0.020, 0.032, 0.012, (0.0, 1.325, 0.559), alloy, 0.004)
    b.finalize()

    add_primitive_mesh(
        "BREACH-12 front sight bead", pivot,
        (0.0, 1.365, 0.568), mats["signal_orange"],
        kind="sphere", radius=0.0065, segments=20,
    )
    for side in (-1, 1):
        add_primitive_mesh(
            f"BREACH-12 rear sight protective wing {side}", pivot,
            (side * 0.050, -0.070, 0.565), steel,
            kind="cube", dimensions=(0.014, 0.052, 0.072),
        )
    return pivot


def build_rails(root, mats):
    pivot = create_empty("SC_RAILS", root)
    b = ComponentBuilder("BREACH-12 / modular rail system", pivot, bevel=0.0004)
    graphite = mats["graphite"]
    steel = mats["brushed_steel"]
    alloy = mats["anodized_aluminium"]

    # Continuous top spine with individually readable transverse rail lugs.
    b.box_y(0.132, 0.525, 0.018, (0.0, 0.085, 0.530), graphite, 0.006)
    for index in range(17):
        y = -0.165 + index * 0.030
        b.box_y(0.126, 0.014, 0.010, (0.0, y, 0.545), alloy, 0.003)

    # Short side accessory rails and recessed slot spacers.
    for side in (-1, 1):
        b.box_x(0.014, 0.245, 0.055, (side * 0.132, 0.055, 0.390),
                graphite, 0.006)
        for index in range(8):
            y = -0.055 + index * 0.031
            b.box_x(
                0.004, 0.012, 0.035,
                (side * 0.141, y, 0.390), steel, 0.002,
            )
    b.finalize()
    return pivot


def create_clip(obj, name, channels):
    """Create an actual keyframed Action and an NLA strip named after the clip."""
    obj.animation_data_create()
    obj.animation_data.action = None
    bases = {path: getattr(obj, path).copy() for path in channels}
    for path, (axis, keys) in channels.items():
        for frame, offset in keys:
            bpy.context.scene.frame_set(frame)
            value = bases[path].copy()
            value[axis] += offset
            setattr(obj, path, value)
            obj.keyframe_insert(data_path=path, frame=frame, group=name)
    action = obj.animation_data.action
    if action is None:
        raise RuntimeError(f"{name}: failed to create real animation channels")
    action.name = name
    track = obj.animation_data.nla_tracks.new()
    track.name = name
    start = int(min(frame for _, keys in channels.values() for frame, _ in keys))
    strip = track.strips.new(name, start, action)
    strip.name = name
    obj.animation_data.action = None
    for path, base in bases.items():
        setattr(obj, path, base)
    return action


def build_weapon():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for action in list(bpy.data.actions):
        bpy.data.actions.remove(action)
    bpy.context.scene.unit_settings.system = "METRIC"
    bpy.context.scene.unit_settings.scale_length = 1.0
    bpy.context.scene.frame_start = 1
    bpy.context.scene.frame_end = 48
    bpy.context.scene.render.fps = 24

    root = create_empty("SC_ROOT")
    root.location = (0.0, 0.0, 0.0)
    root.scale = (
        BREACH12_ROOT_SCALE, BREACH12_ROOT_SCALE, BREACH12_ROOT_SCALE,
    )
    mats = create_materials()

    # Required attachment transforms are direct SC_ROOT children.
    add_marker("SC_MUZZLE", root, (0.0, 1.585, 0.390))
    add_marker("SC_ADS", root, (0.0, -0.070, 0.565))
    add_marker("SC_EJECT", root, (0.145, 0.145, 0.405))
    add_marker("SC_GRIP", root, (0.0, 0.0, 0.0))

    build_receiver(root, mats)
    build_stock(root, mats)
    build_grip(root, mats)
    build_barrel(root, mats)
    build_muzzle_assembly(root, mats)
    magazine = build_magazine(root, mats)
    pump = build_pump(root, mats)
    bolt = build_bolt(root, mats)
    build_trigger(root, mats)
    build_safety(root, mats)
    build_sights(root, mats)
    build_rails(root, mats)

    # Each clip contains real keyframes; the pump visibly reciprocates on reload.
    create_clip(root, "SC_Idle", {
        "location": (2, ((1, 0.0), (24, 0.0025), (48, 0.0))),
        "rotation_euler": (0, ((1, 0.0), (24, 0.0035), (48, 0.0))),
    })
    create_clip(bolt, "SC_Fire", {
        "location": (1, ((1, 0.0), (2, -0.036), (4, -0.036), (8, 0.0))),
    })
    create_clip(pump, "SC_Reload", {
        "location": (1, (
            (1, 0.0), (8, -0.155), (14, -0.155),
            (22, 0.0), (30, 0.0),
        )),
    })
    create_clip(root, "SC_Inspect", {
        "rotation_euler": (2, (
            (1, 0.0), (16, 0.065), (30, 0.065), (44, 0.0),
        )),
        "location": (2, (
            (1, 0.0), (16, 0.018), (30, 0.018), (44, 0.0),
        )),
    })
    bpy.context.scene.frame_set(1)
    return root


def render_first_person_breach12(output_dir: Path, basename: str):
    """Render a shoulder-aligned first-person view, not an external side view."""
    scene = shared_render.configure_studio_scene(
        resolution=(1440, 810), samples=32,
    )
    grip = bpy.data.objects.get("SC_GRIP")
    muzzle = bpy.data.objects.get("SC_MUZZLE")
    if grip is None or muzzle is None:
        raise RuntimeError("First-person preview requires SC_GRIP and SC_MUZZLE")
    grip_position = grip.matrix_world.translation.copy()
    muzzle_position = muzzle.matrix_world.translation.copy()
    camera_location = grip_position + Vector((0.140, -0.300, 0.200))
    target = muzzle_position + Vector((0.0, -0.040, 0.015))
    camera = shared_render._make_camera(
        scene, "SC_BREACH12_FIRST_PERSON_CAMERA", camera_location,
        target, ortho_scale=0.9, perspective=True,
    )
    camera.data.lens = 48
    camera.data.dof.use_dof = False
    return shared_render._render_camera(
        scene, camera, output_dir / f"{basename}_first-person.png", target,
    )


def render_ads_preview(output_dir: Path, basename: str):
    """Render a dedicated sightline-aligned ADS study from the clean GLB import."""
    scene = shared_render.configure_studio_scene(
        resolution=(1440, 810), samples=32,
    )
    ads = bpy.data.objects.get("SC_ADS")
    muzzle = bpy.data.objects.get("SC_MUZZLE")
    if ads is None or muzzle is None:
        raise RuntimeError("ADS preview requires SC_ADS and SC_MUZZLE")
    ads_position = ads.matrix_world.translation.copy()
    muzzle_position = muzzle.matrix_world.translation.copy()
    # The rear sight sits ahead of the open stock's central cutout. Move the
    # camera behind it so the ghost ring frames the front bead instead of
    # filling the entire image.
    camera_location = ads_position + Vector((0.0, -0.420, 0.0))
    target = Vector((ads_position.x, muzzle_position.y - 0.055, ads_position.z))
    camera = shared_render._make_camera(
        scene, "SC_BREACH12_ADS_CAMERA", camera_location,
        target, ortho_scale=1.05, perspective=True,
    )
    camera.data.lens = 52
    camera.data.dof.use_dof = False
    return shared_render._render_camera(
        scene, camera, output_dir / f"{basename}_ads.png", target,
    )


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(
        description="Generate the SHOTCLASH BREACH-12 pump-action shotgun."
    )
    parser.add_argument("--output-glb", type=Path, default=DEFAULT_GLB)
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--preview-dir", type=Path, default=DEFAULT_PREVIEWS)
    parser.add_argument("--report", type=Path, default=DEFAULT_REPORT)
    parser.add_argument(
        "--replace-existing", action="store_true",
        help="replace the inherited legacy shotgun GLB after staged validation",
    )
    return parser.parse_args(argv)


def main():
    args = parse_args()
    if bpy.app.version < (4, 2, 0):
        raise RuntimeError(
            f"Blender 4.2+ is required; found {bpy.app.version_string}"
        )

    output = args.output_glb.expanduser().resolve()
    source = args.source.expanduser().resolve()
    previews = args.preview_dir.expanduser().resolve()
    report_path = args.report.expanduser().resolve()

    if output.exists() and not args.replace_existing:
        raise RuntimeError(
            f"Refusing to replace existing shotgun GLB without --replace-existing: {output}"
        )
    if source.exists() and not args.replace_existing:
        raise RuntimeError(
            f"Refusing to overwrite editable Breach-12 source without --replace-existing: {source}"
        )

    output.parent.mkdir(parents=True, exist_ok=True)
    source.parent.mkdir(parents=True, exist_ok=True)
    previews.mkdir(parents=True, exist_ok=True)
    report_path.parent.mkdir(parents=True, exist_ok=True)

    stage = Path(tempfile.mkdtemp(prefix="shotclash-breach12-stage-"))
    staged_glb = stage / output.name
    staged_source = stage / source.name
    budgets = dict(BREACH12_BUDGETS)

    try:
        root = build_weapon()
        authored = validate_weapon_scene(root, budgets=budgets)
        save_editable_source(staged_source)
        export_glb(root, staged_glb)
        glb_integrity = validate_glb_integrity(staged_glb, budgets=budgets)
        imported = reimport_and_validate(staged_glb, budgets=budgets)

        document, binary_data = parse_glb(staged_glb)
        gltf_nodes = {
            node.get("name"): node
            for node in document.get("nodes", [])
            if node.get("name")
        }
        required_components = (
            "SC_RECEIVER", "SC_BARREL", "SC_MUZZLE_ASSEMBLY",
            "SC_MAGAZINE", "SC_PUMP", "SC_STOCK", "SC_GRIP_BODY",
            "SC_BOLT", "SC_TRIGGER", "SC_SAFETY", "SC_SIGHTS", "SC_RAILS",
        )
        missing_components = [
            name for name in required_components if name not in gltf_nodes
        ]
        if missing_components:
            raise RuntimeError(
                "Exported GLB missing component pivots: "
                + ", ".join(missing_components)
            )

        exported_animations = {
            animation.get("name"): animation
            for animation in document.get("animations", [])
        }
        for name in ANIMATION_CLIPS:
            animation = exported_animations.get(name)
            if (
                animation is None
                or not animation.get("channels")
                or not animation.get("samplers")
            ):
                raise RuntimeError(
                    f"Exported GLB clip {name} is empty or missing"
                )

        # Prove the pump clip has a non-zero range and a channel targeting SC_PUMP.
        pump_node_index = next(
            index for index, node in enumerate(document.get("nodes", []))
            if node.get("name") == "SC_PUMP"
        )
        reload_channels = [
            channel for channel in exported_animations["SC_Reload"].get("channels", [])
            if channel.get("target", {}).get("node") == pump_node_index
            and channel.get("target", {}).get("path") == "translation"
        ]
        if not reload_channels:
            raise RuntimeError(
                "SC_Reload does not animate the SC_PUMP translation"
            )
        reload_sampler = exported_animations["SC_Reload"]["samplers"][
            reload_channels[0]["sampler"]
        ]
        pump_accessor = document["accessors"][reload_sampler["output"]]
        if pump_accessor.get("componentType") != 5126 or pump_accessor.get("type") != "VEC3":
            raise RuntimeError("SC_Reload pump translation is not a float VEC3 accessor")
        pump_view = document["bufferViews"][pump_accessor["bufferView"]]
        pump_offset = pump_view.get("byteOffset", 0) + pump_accessor.get("byteOffset", 0)
        pump_stride = pump_view.get("byteStride", 12)
        pump_samples = [
            struct.unpack_from("<fff", binary_data, pump_offset + index * pump_stride)
            for index in range(pump_accessor["count"])
        ]
        pump_axis_ranges = [
            max(sample[axis] for sample in pump_samples)
            - min(sample[axis] for sample in pump_samples)
            for axis in range(3)
        ]
        pump_travel_source_units = math.sqrt(
            sum(value * value for value in pump_axis_ranges)
        )
        pump_travel_metres = pump_travel_source_units * BREACH12_ROOT_SCALE
        if pump_travel_metres < 0.040:
            raise RuntimeError(
                f"SC_Reload pump travel is not visibly large enough: {pump_travel_metres:.4f} m"
            )

        review_warnings = []
        if imported["triangles"] < 25000:
            warning = (
                f"{imported['triangles']} triangles is below the advisory "
                "25k shotgun art target. Review the silhouette and visible "
                "surface detail; do not add meaningless geometry."
            )
            review_warnings.append(warning)
            print(f"[SHOTCLASH] REVIEW WARNING: {warning}")

        # Render every preview from the clean-scene GLB re-import.
        bpy.context.scene.view_settings.exposure = -0.45
        inspection = render_inspection_views(
            previews, "shotclash_breach12",
            target=(0.0, 0.175, 0.135), scale=1.16,
            resolution=(1440, 960),
        )
        material_closeup = render_material_closeup(
            previews, "shotclash_breach12",
            target=(0.0, 0.285, 0.150), scale=0.42,
            resolution=(1440, 960),
        )
        first_person = render_first_person_breach12(
            previews, "shotclash_breach12",
        )
        ads_preview = render_ads_preview(previews, "shotclash_breach12")

        preview_results = {
            "front": inspection[0],
            "side": inspection[1],
            "top": inspection[2],
            "three-quarter": inspection[3],
            "material-closeup": material_closeup,
            "first-person": first_person,
            "ads": ads_preview,
        }
        for preview_name, preview_path in preview_results.items():
            if not preview_path.exists() or preview_path.stat().st_size < 1000:
                raise RuntimeError(f"Missing or invalid {preview_name} preview: {preview_path}")

        # Promote only after export, clean re-import, animation and preview checks.
        os.replace(str(staged_glb), str(output))
        os.replace(str(staged_source), str(source))
        final_integrity = validate_glb_integrity(output, budgets=budgets)
        final_entry = build_manifest_entry(output, imported, budgets=budgets)

        payload = {
            "schemaVersion": 1,
            "asset": "SHOTCLASH BREACH-12",
            "generator": "tools/blender/weapons/generate_breach12.py",
            "blenderVersion": bpy.app.version_string,
            "coordinateSystem": {
                "authoring": "Blender Z-up, metres, muzzle +Y",
                "glb": "glTF Y-up, muzzle -Z",
                "origin": "SC_GRIP at SC_ROOT local origin",
            },
            "file": final_entry,
            "authoredValidation": authored,
            "cleanReimportValidation": imported,
            "glbIntegrity": final_integrity,
            "reviewWarnings": review_warnings,
            "authoringRootScale": BREACH12_ROOT_SCALE,
            "triangleBudget": budgets["triangles"],
            "pumpReloadTravel": {
                "sourceUnits": round(pump_travel_source_units, 5),
                "metres": round(pump_travel_metres, 5),
                "validation": "PASS",
            },
            "previewFiles": {
                key: str(path.relative_to(ROOT))
                if path.is_relative_to(ROOT) else str(path)
                for key, path in preview_results.items()
            },
            "designNotes": [
                "Original fictional pump-action shotgun with a compact stepped receiver.",
                "Large-bore barrel and parallel tubular magazine with a knurled end cap.",
                "Independent sliding pump fore-end and twin action bars; SC_Reload visibly reciprocates the pump.",
                "Open-sided adjustable stock, raised cheek comb and textured ergonomic grip.",
                "Protected ghost-ring rear sight, front bead, modular top and side rail sections.",
                "Separate bolt, bolt handle geometry, trigger, cross-bolt safety and ejection-port detail.",
                "Shared SHOTCLASH PBR palette with packed polymer and rubber roughness maps.",
            ],
        }
        write_validation_report(report_path, payload)

        print("[SHOTCLASH] BREACH-12 generated and validated")
        print(f"[SHOTCLASH] GLB: {output} ({output.stat().st_size} bytes)")
        print(f"[SHOTCLASH] SHA-256: {final_integrity['sha256']}")
        print(
            f"[SHOTCLASH] triangles: {imported['triangles']}; "
            f"mesh objects: {imported['meshObjects']}"
        )
        print(
            f"[SHOTCLASH] materials: {imported['materialCount']}; "
            f"textures: {imported['textures']['textureCount']}"
        )
        print(
            "[SHOTCLASH] animations: "
            + ", ".join(imported["animations"])
        )
        print(
            f"[SHOTCLASH] SC_Reload pump travel: {pump_travel_metres:.4f} m "
            "(verified from exported glTF animation samples)"
        )
        for detail in imported["animationDetails"]:
            print(
                f"[SHOTCLASH] clip {detail['name']}: "
                f"{detail['channels']} channels, frames {detail['frameRange']}"
            )
        print(f"[SHOTCLASH] editable source: {source}")
        print(f"[SHOTCLASH] report: {report_path}")
        for name, path in preview_results.items():
            print(f"[SHOTCLASH] preview {name}: {path}")
    finally:
        try:
            for path in stage.iterdir():
                if path.is_file():
                    path.unlink()
            stage.rmdir()
        except OSError:
            pass


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"[SHOTCLASH] BREACH-12 generator FAILED: {error}", file=sys.stderr)
        raise SystemExit(1)
