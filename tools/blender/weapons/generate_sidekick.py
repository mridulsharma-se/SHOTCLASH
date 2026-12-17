#!/usr/bin/env python3
"""Generate the SHOTCLASH SIDEKICK production pistol viewmodel.

Original fictional sidearm with a faceted slide, machined controls, textured
polymer grip, removable magazine and animated slide/magazine assemblies.

Run from the repository root with Blender 4.2+:
  blender --background --factory-startup --python tools/blender/weapons/generate_sidekick.py -- --replace-existing

Authoring units are metres, Blender is Z-up and the muzzle points +Y.
SC_GRIP remains at the SC_ROOT origin. Existing outputs are staged and are
promoted only after strict clean-scene GLB re-import validation.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import random
import struct
import sys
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
    _make_camera,
    _render_camera,
    configure_studio_scene,
    render_inspection_views,
    render_material_closeup,
)
from weapon_validation import (
    ANIMATION_CLIPS,
    build_manifest_entry,
    parse_glb,
    reimport_and_validate,
    sha256_file,
    validate_glb_integrity,
    validate_weapon_scene,
    write_validation_report,
)

ROOT = Path.cwd()
DEFAULT_GLB = ROOT / "client/public/assets/weapons/shotclash_pistol.glb"
DEFAULT_SOURCE = ROOT / "art-source/weapons/sidekick/shotclash_sidekick.blend"
DEFAULT_PREVIEWS = ROOT / "art-source/weapons/sidekick/previews"
DEFAULT_REPORT = ROOT / "art-source/weapons/sidekick/sidekick-manifest.json"
PISTOL_BUDGETS = {"triangles": 45000, "file_bytes": 8 * 1024 * 1024}


def rounded_rect(width: float, height: float, chamfer: float = 0.006):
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


def box_profile(width: float, height: float, chamfer: float):
    # Tiny engraved inserts and sight dots should use a clean quad profile.
    # Eight-point chamfers at sub-4.5 mm scale can collapse to duplicate
    # float32 vertices during glTF triangulation.
    if min(width, height) < 0.0045:
        return [
            (-width / 2, -height / 2),
            (width / 2, -height / 2),
            (width / 2, height / 2),
            (-width / 2, height / 2),
        ]
    return rounded_rect(width, height, chamfer)


def create_empty(name: str, parent=None, location=(0.0, 0.0, 0.0)):
    obj = bpy.data.objects.new(name, None)
    obj.empty_display_type = "PLAIN_AXES"
    obj.empty_display_size = 0.028
    bpy.context.collection.objects.link(obj)
    obj.parent = parent
    obj.location = location
    return obj


def add_marker(name, root, location):
    marker = create_empty(name, root, location)
    marker.empty_display_size = 0.042
    return marker


class ComponentBuilder:
    """Accumulate disconnected hard-surface islands by shared PBR material."""

    def __init__(self, name: str, pivot, bevel: float = 0.0):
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
        bucket["faces"].extend(tuple(offset + index for index in face) for face in faces)

    def prism_y(self, profile, y0, y1, material):
        count = len(profile)
        vertices = (
            [(x, y0, z) for x, z in profile]
            + [(x, y1, z) for x, z in profile]
        )
        faces = [tuple(range(count)), tuple(range(2 * count - 1, count - 1, -1))]
        faces.extend(
            (i, (i + 1) % count, (i + 1) % count + count, i + count)
            for i in range(count)
        )
        self._append(material, vertices, faces)

    def prism_x(self, profile_yz, x0, x1, material):
        count = len(profile_yz)
        vertices = (
            [(x0, y, z) for y, z in profile_yz]
            + [(x1, y, z) for y, z in profile_yz]
        )
        faces = [tuple(range(count)), tuple(range(2 * count - 1, count - 1, -1))]
        faces.extend(
            (i, (i + 1) % count, (i + 1) % count + count, i + count)
            for i in range(count)
        )
        self._append(material, vertices, faces)

    def prism_z(self, profile_xy, z0, z1, material):
        count = len(profile_xy)
        vertices = (
            [(x, y, z0) for x, y in profile_xy]
            + [(x, y, z1) for x, y in profile_xy]
        )
        faces = [tuple(range(count)), tuple(range(2 * count - 1, count - 1, -1))]
        faces.extend(
            (i, (i + 1) % count, (i + 1) % count + count, i + count)
            for i in range(count)
        )
        self._append(material, vertices, faces)

    def box_y(self, width, length, height, center, material, chamfer=0.004):
        x, y, z = center
        profile = [(px + x, pz + z) for px, pz in box_profile(width, height, chamfer)]
        self.prism_y(profile, y - length / 2, y + length / 2, material)

    def box_x(self, thickness, length, height, center, material, chamfer=0.003):
        x, y, z = center
        profile = [(py + y, pz + z) for py, pz in box_profile(length, height, chamfer)]
        self.prism_x(profile, x - thickness / 2, x + thickness / 2, material)

    def box_z(self, width, length, depth, center, material, chamfer=0.003):
        x, y, z = center
        profile = [(px + x, py + y) for px, py in box_profile(width, length, chamfer)]
        self.prism_z(profile, z - depth / 2, z + depth / 2, material)

    def loft_y(self, sections, material):
        """Loft slide sections: (y, center_z, width, height)."""
        vertices = []
        faces = []
        for y, center_z, width, height in sections:
            for x, z in rounded_rect(width, height, min(width, height) * 0.15):
                vertices.append((x, y, center_z + z))
        ring_size = 8
        ring_count = len(sections)
        faces.append(tuple(range(ring_size - 1, -1, -1)))
        for ring in range(ring_count - 1):
            for index in range(ring_size):
                a = ring * ring_size + index
                b = ring * ring_size + (index + 1) % ring_size
                faces.append((a, b, b + ring_size, a + ring_size))
        start = (ring_count - 1) * ring_size
        faces.append(tuple(start + index for index in range(ring_size)))
        self._append(material, vertices, faces)

    def loft_z(self, sections, material):
        """Loft grip or magazine sections: (z, center_y, width, depth)."""
        vertices = []
        faces = []
        ring_size = 8
        for z, center_y, width, depth in sections:
            for x, y in rounded_rect(width, depth, min(width, depth) * 0.17):
                vertices.append((x, center_y + y, z))
        ring_count = len(sections)
        faces.append(tuple(range(ring_size - 1, -1, -1)))
        for ring in range(ring_count - 1):
            for index in range(ring_size):
                a = ring * ring_size + index
                b = ring * ring_size + (index + 1) % ring_size
                faces.append((a, b, b + ring_size, a + ring_size))
        start = (ring_count - 1) * ring_size
        faces.append(tuple(start + index for index in range(ring_size)))
        self._append(material, vertices, faces)

    def lathe_y(self, sections, center_x, center_z, material, segments=28):
        vertices = []
        faces = []
        for y, radius_x, radius_z in sections:
            for index in range(segments):
                angle = 2.0 * math.pi * index / segments
                vertices.append((
                    center_x + math.cos(angle) * radius_x,
                    y,
                    center_z + math.sin(angle) * radius_z,
                ))
        ring_count = len(sections)
        faces.append(tuple(range(segments - 1, -1, -1)))
        for ring in range(ring_count - 1):
            for index in range(segments):
                a = ring * segments + index
                b = ring * segments + (index + 1) % segments
                faces.append((a, b, b + segments, a + segments))
        start = (ring_count - 1) * segments
        faces.append(tuple(start + index for index in range(segments)))
        self._append(material, vertices, faces)

    def lathe_x(self, sections, center_y, center_z, material, segments=14):
        vertices = []
        faces = []
        for x, radius in sections:
            for index in range(segments):
                angle = 2.0 * math.pi * index / segments
                vertices.append((
                    x,
                    center_y + math.cos(angle) * radius,
                    center_z + math.sin(angle) * radius,
                ))
        ring_count = len(sections)
        faces.append(tuple(range(segments - 1, -1, -1)))
        for ring in range(ring_count - 1):
            for index in range(segments):
                a = ring * segments + index
                b = ring * segments + (index + 1) % segments
                faces.append((a, b, b + segments, a + segments))
        start = (ring_count - 1) * segments
        faces.append(tuple(start + index for index in range(segments)))
        self._append(material, vertices, faces)

    def ring_y(self, y0, y1, outer_radius, inner_radius, material, segments=40):
        vertices = []
        for y, radius in (
            (y0, outer_radius), (y1, outer_radius),
            (y0, inner_radius), (y1, inner_radius),
        ):
            for index in range(segments):
                angle = 2.0 * math.pi * index / segments
                vertices.append((math.cos(angle) * radius, y,
                                 0.135 + math.sin(angle) * radius))
        faces = []
        for index in range(segments):
            nxt = (index + 1) % segments
            faces.append((index, nxt, segments + nxt, segments + index))
            faces.append((2 * segments + nxt, 2 * segments + index,
                          3 * segments + index, 3 * segments + nxt))
            faces.append((index, nxt, 2 * segments + nxt, 2 * segments + index))
            faces.append((segments + nxt, segments + index,
                          3 * segments + index, 3 * segments + nxt))
        self._append(material, vertices, faces)

    def tube(self, points, radius, material, segments=10):
        points = [Vector(point) for point in points]
        if len(points) < 2:
            return
        vertices = []
        faces = []
        previous_axis_u = None
        for index, point in enumerate(points):
            if index == 0:
                tangent = (points[1] - point).normalized()
            elif index == len(points) - 1:
                tangent = (point - points[index - 1]).normalized()
            else:
                tangent = (points[index + 1] - points[index - 1]).normalized()
            if previous_axis_u is None:
                reference = Vector((0.0, 0.0, 1.0))
                if abs(tangent.dot(reference)) > 0.92:
                    reference = Vector((0.0, 1.0, 0.0))
                axis_u = tangent.cross(reference).normalized()
            else:
                # Parallel-transport the previous frame to prevent abrupt
                # 180-degree ring flips at curved trigger/guard transitions.
                axis_u = previous_axis_u - tangent * previous_axis_u.dot(tangent)
                if axis_u.length < 1e-6:
                    reference = Vector((1.0, 0.0, 0.0))
                    if abs(tangent.dot(reference)) > 0.92:
                        reference = Vector((0.0, 1.0, 0.0))
                    axis_u = tangent.cross(reference)
                axis_u.normalize()
            axis_v = tangent.cross(axis_u).normalized()
            previous_axis_u = axis_u.copy()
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
            mesh.validate(clean_customdata=True)
            mesh.update()
            bm = bmesh.new()
            bm.from_mesh(mesh)
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            bm.to_mesh(mesh)
            bm.free()
            obj = bpy.data.objects.new(f"{self.name} / {material_name}", mesh)
            bpy.context.collection.objects.link(obj)
            obj.parent = self.pivot
            obj.location = (0.0, 0.0, 0.0)
            mesh.materials.append(bucket["material"])
            for polygon in mesh.polygons:
                polygon.use_smooth = False
            if self.bevel > 0:
                add_bevel(obj, self.bevel, segments=2, name="SIDEKICK / machined edge radii")
            add_weighted_normals(obj, "SIDEKICK / weighted hard-surface normals")
            ensure_uv_map(obj, margin=0.012)
            created.append(obj)
        return created


def make_noise_roughness(name: str, size: int, base: float, amplitude: float, seed: int):
    rng = random.Random(seed)
    image = bpy.data.images.new(name, width=size, height=size, alpha=False, float_buffer=False)
    values = array("f")
    for y in range(size):
        for x in range(size):
            grain = rng.uniform(-amplitude, amplitude)
            broad = math.sin(x * 0.051 + math.sin(y * 0.023)) * amplitude * 0.14
            value = max(0.0, min(1.0, base + grain + broad))
            values.extend((value, value, value, 1.0))
    image.pixels.foreach_set(values)
    image.pack()
    return image


def create_materials():
    materials = build_weapon_materials("SC SIDEKICK")
    polymer_texture = make_noise_roughness(
        "SIDEKICK / molded polymer micrograin", 512, 0.77, 0.035, 6127
    )
    rubber_texture = make_noise_roughness(
        "SIDEKICK / stippled rubber roughness", 512, 0.92, 0.026, 6128
    )
    attach_pbr_texture(materials["reinforced_polymer"], polymer_texture, "roughness")
    attach_pbr_texture(materials["dark_rubber"], rubber_texture, "roughness")
    return materials


def add_text_marking(name, body, location, rotation, size, material, parent):
    curve = bpy.data.curves.new(f"{name} / curve", type="FONT")
    curve.body = body
    curve.size = size
    curve.extrude = 0.0
    curve.bevel_depth = 0.0
    curve.align_x = "CENTER"
    curve.align_y = "CENTER"
    obj = bpy.data.objects.new(name, curve)
    bpy.context.collection.objects.link(obj)
    obj.location = location
    obj.rotation_euler = rotation
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.convert(target="MESH")
    obj = bpy.context.object
    obj.name = name
    obj.parent = parent
    obj.data.materials.append(material)
    obj.data.validate(clean_customdata=True)
    add_weighted_normals(obj)
    ensure_uv_map(obj, margin=0.01)
    obj.select_set(False)
    return obj


def build_receiver(root, mats):
    receiver = create_empty("SC_RECEIVER", root)
    pivot = create_empty("SC_FRAME", receiver)
    b = ComponentBuilder("SC_FRAME / precision frame", pivot, bevel=0.0)
    graphite = mats["graphite"]
    steel = mats["brushed_steel"]
    alloy = mats["anodized_aluminium"]
    polymer = mats["reinforced_polymer"]
    rubber = mats["dark_rubber"]
    coated = mats["coated_metal"]
    orange = mats["signal_orange"]
    marks = mats["weapon_markings"]

    # The frame has a narrow upper rail, a sculpted dust cover and a pronounced
    # beavertail transition rather than a plain rectangular receiver block.
    frame_profile = [
        (-0.020, 0.114), (-0.024, 0.106), (-0.023, 0.092),
        (-0.019, 0.074), (-0.017, 0.060), (-0.014, 0.052),
        (0.014, 0.052), (0.017, 0.060), (0.019, 0.074),
        (0.023, 0.092), (0.024, 0.106), (0.020, 0.114),
    ]
    b.prism_y(frame_profile, -0.108, 0.145, graphite)

    # Distinctive forward dust cover with a stepped underside and accessory rail.
    dust_cover = [
        (-0.021, 0.092), (-0.023, 0.075), (-0.019, 0.052),
        (-0.016, 0.040), (0.016, 0.040), (0.019, 0.052),
        (0.023, 0.075), (0.021, 0.092),
    ]
    b.prism_y(dust_cover, 0.035, 0.15, polymer)
    b.box_y(0.040, 0.105, 0.009, (0.0, 0.092, 0.034), steel, 0.003)
    for index in range(5):
        y = 0.052 + index * 0.021
        b.box_y(0.044, 0.009, 0.007, (0.0, y, 0.027), alloy, 0.002)

    # Slide rail shoulders and frame-to-grip transition plates.
    for side in (-1, 1):
        b.box_x(0.004, 0.205, 0.012, (side * 0.022, 0.010, 0.106), steel, 0.002)
        b.box_x(0.003, 0.092, 0.018, (side * 0.021, -0.055, 0.072), coated, 0.003)
        b.box_x(0.003, 0.065, 0.010, (side * 0.021, -0.052, 0.044), graphite, 0.002)

    # Formed trigger guard loop and its reinforced forward shoulder.
    b.tube([
        (0.0, -0.070, 0.052), (0.0, -0.066, 0.020),
        (0.0, -0.055, -0.005), (0.0, -0.038, -0.018),
        (0.0, 0.010, -0.018), (0.0, 0.033, -0.010),
        (0.0, 0.048, 0.012), (0.0, 0.052, 0.052),
    ], 0.0048, alloy, 10)
    b.box_y(0.040, 0.028, 0.018, (0.0, 0.063, 0.046), steel, 0.004)

    # Takedown pins, slide-stop pin, frame fasteners and subtle side witness marks.
    for side in (-1, 1):
        for y, z, radius in (
            (-0.073, 0.073, 0.0055),
            (0.080, 0.073, 0.0050),
            (-0.012, 0.055, 0.0040),
        ):
            b.lathe_x([
                (side * 0.023, radius * 0.90),
                (side * 0.026, radius),
                (side * 0.028, radius * 0.72),
            ], y, z, alloy, 16)
            b.box_x(0.0014, radius * 1.5, 0.0012,
                    (side * 0.0284, y, z), graphite, 0.0004)
        b.box_x(0.004, 0.040, 0.008,
                (side * 0.025, -0.002, 0.094), coated, 0.002)
        b.box_x(0.003, 0.018, 0.004,
                (side * 0.027, 0.014, 0.095), orange, 0.001)

    # Front frame bevel strips and small moulded ribs.
    for side in (-1, 1):
        for index in range(4):
            y = 0.052 + index * 0.018
            b.tube([
                (side * 0.022, y, 0.064),
                (side * 0.024, y + 0.008, 0.059),
            ], 0.0017, steel, 6)

    b.finalize()
    add_text_marking(
        "SIDEKICK / frame mark", "SC  /  SIDEKICK",
        (0.0275, -0.025, 0.080), (math.pi / 2, 0.0, math.pi / 2),
        0.0062, marks, pivot,
    )
    return pivot


def build_grip(root, mats):
    pivot = create_empty("SC_GRIP_SHELL", root)
    b = ComponentBuilder("SIDEKICK / ergonomic grip", pivot, bevel=0.00035)
    polymer = mats["reinforced_polymer"]
    rubber = mats["dark_rubber"]
    graphite = mats["graphite"]
    steel = mats["brushed_steel"]
    orange = mats["signal_orange"]

    # A rearward-swept, tapered grip with a palm swell and flared heel.
    b.loft_z([
        (0.040, -0.030, 0.047, 0.036),
        (-0.018, -0.039, 0.048, 0.037),
        (-0.078, -0.053, 0.045, 0.035),
        (-0.132, -0.070, 0.041, 0.033),
        (-0.160, -0.074, 0.044, 0.036),
    ], polymer)

    side_profile = [
        (-0.102, -0.145), (-0.112, -0.119), (-0.100, -0.045),
        (-0.082, 0.018), (-0.020, 0.026), (0.002, -0.010),
        (-0.012, -0.095), (-0.043, -0.151),
    ]
    for side in (-1, 1):
        b.prism_x(side_profile, side * 0.024, side * 0.0265, rubber)
        # Dense, individually modelled stipple dots create a readable rubber
        # texture in close-up without relying on a noisy normal-map effect.
        for row in range(6):
            z = -0.105 + row * 0.020
            for column in range(4):
                y = -0.092 + column * 0.025 + (row % 2) * 0.010
                if -0.105 < y < -0.010:
                    b.lathe_x([
                        (side * 0.0263, 0.00125),
                        (side * 0.0275, 0.00125),
                    ], y, z, graphite, 6)
        # Raised palm swells and shallow transverse finger indexing ribs.
        b.box_x(0.0018, 0.055, 0.072,
                (side * 0.0268, -0.060, -0.052), polymer, 0.014)
        for index in range(4):
            z = -0.037 - index * 0.023
            b.tube([
                (side * 0.028, -0.094, z),
                (side * 0.028, -0.060, z - 0.004),
                (side * 0.028, -0.026, z),
            ], 0.0016, rubber, 6)

    # Textured rear backstrap, heel cap and a small flush base medallion.
    for index in range(7):
        z = 0.012 - index * 0.022
        b.box_y(0.035, 0.004, 0.0025,
                (0.0, -0.093 + index * 0.006, z), graphite, 0.001)
    b.box_z(0.048, 0.040, 0.009, (0.0, -0.074, -0.162), graphite, 0.004)
    b.box_z(0.026, 0.022, 0.002, (0.0, -0.074, -0.168), steel, 0.003)
    b.box_z(0.009, 0.010, 0.0015, (0.0, -0.074, -0.1695), orange, 0.001)
    b.finalize()
    return pivot


def build_slide(root, mats):
    pivot = create_empty("SC_SLIDE", root)
    b = ComponentBuilder("SIDEKICK / faceted slide", pivot, bevel=0.0)
    graphite = mats["graphite"]
    steel = mats["brushed_steel"]
    alloy = mats["anodized_aluminium"]
    coated = mats["coated_metal"]
    rubber = mats["dark_rubber"]
    polymer = mats["reinforced_polymer"]
    marks = mats["weapon_markings"]
    orange = mats["signal_orange"]

    # Tapered slide with a raised rear spine and angular nose transition.
    b.loft_y([
        (-0.108, 0.136, 0.040, 0.046),
        (-0.095, 0.137, 0.046, 0.054),
        (0.100, 0.137, 0.046, 0.054),
        (0.145, 0.135, 0.041, 0.050),
        (0.166, 0.132, 0.032, 0.040),
    ], graphite)

    # Machined side flats, lower bevel lines and forward slide shoulders.
    for side in (-1, 1):
        b.box_x(0.0018, 0.148, 0.012,
                (side * 0.0234, 0.020, 0.119), steel, 0.002)
        b.box_x(0.0014, 0.105, 0.004,
                (side * 0.0238, 0.048, 0.111), coated, 0.001)
        b.box_x(0.0018, 0.030, 0.024,
                (side * 0.0224, 0.132, 0.136), alloy, 0.004)

        # Rear and front serrations are recessed dark cuts with machined lips.
        for index in range(8):
            y = -0.086 + index * 0.008
            b.box_x(0.0011, 0.0032, 0.034,
                    (side * 0.0236, y, 0.139), rubber, 0.0008)
            b.box_x(0.0010, 0.0011, 0.034,
                    (side * 0.0242, y + 0.0020, 0.139), steel, 0.0005)
        for index in range(4):
            y = 0.118 + index * 0.008
            b.box_x(0.0011, 0.0030, 0.028,
                    (side * 0.0226, y, 0.136), rubber, 0.0007)

        # Two fine panel breaks and flush fasteners at the rear shoulder.
        b.tube([
            (side * 0.0234, -0.012, 0.151),
            (side * 0.0234, -0.004, 0.155),
            (side * 0.0234, 0.008, 0.155),
        ], 0.0011, alloy, 6)
        b.lathe_x([
            (side * 0.0230, 0.0038),
            (side * 0.0242, 0.0038),
        ], -0.096, 0.137, steel, 16)

    # Top flats and rear cocking serrations; the sight channel remains open.
    b.box_y(0.024, 0.165, 0.0022, (0.0, 0.022, 0.164), coated, 0.001)
    for index in range(8):
        y = -0.086 + index * 0.008
        b.box_y(0.032, 0.0028, 0.0012,
                (0.0, y, 0.1648), steel, 0.0007)
    for side in (-1, 1):
        b.box_y(0.003, 0.060, 0.002,
                (side * 0.015, 0.040, 0.165), graphite, 0.0007)

    # Ejection port: dark recessed well, machined lip, extractor and ejector face.
    b.box_x(0.0012, 0.060, 0.020,
            (0.0237, 0.015, 0.140), rubber, 0.003)
    b.box_x(0.0010, 0.052, 0.015,
            (0.0244, 0.016, 0.141), coated, 0.002)
    b.box_x(0.0010, 0.044, 0.010,
            (0.0249, 0.016, 0.141), graphite, 0.002)
    b.box_x(0.0015, 0.050, 0.0025,
            (0.0252, 0.016, 0.151), alloy, 0.001)
    b.box_x(0.0015, 0.050, 0.0025,
            (0.0252, 0.016, 0.131), alloy, 0.001)
    b.lathe_x([
        (0.0245, 0.0030), (0.0260, 0.0030),
    ], -0.010, 0.141, steel, 16)
    b.box_x(0.0012, 0.010, 0.005,
            (0.0255, 0.039, 0.138), alloy, 0.001)

    # Slide stop contact flats and a restrained witness mark.
    b.box_x(0.002, 0.026, 0.008,
            (0.0245, -0.048, 0.109), steel, 0.002)
    b.box_x(0.0014, 0.010, 0.003,
            (0.0258, -0.048, 0.115), orange, 0.001)
    b.finalize()

    add_text_marking(
        "SIDEKICK / slide engraving", "SIDEKICK",
        (0.0252, 0.065, 0.141), (math.pi / 2, 0.0, math.pi / 2),
        0.0070, marks, pivot,
    )
    add_text_marking(
        "SIDEKICK / slide serial", "SC  /  01",
        (0.0252, -0.050, 0.124), (math.pi / 2, 0.0, math.pi / 2),
        0.0048, orange, pivot,
    )
    return pivot


def build_barrel(root, mats):
    pivot = create_empty("SC_BARREL", root)
    b = ComponentBuilder("SIDEKICK / barrel assembly", pivot, bevel=0.00025)
    steel = mats["brushed_steel"]
    graphite = mats["graphite"]
    alloy = mats["anodized_aluminium"]
    coated = mats["coated_metal"]
    rubber = mats["dark_rubber"]

    # The barrel is a separate fixed assembly; only the muzzle and crown are
    # exposed beyond the slide nose in the normal first-person pose.
    b.lathe_y([
        (-0.015, 0.0080, 0.0080),
        (0.015, 0.0080, 0.0080),
        (0.115, 0.0080, 0.0080),
        (0.182, 0.0080, 0.0080),
        (0.211, 0.0085, 0.0085),
    ], 0.0, 0.135, steel, 32)
    b.lathe_y([
        (0.105, 0.0105, 0.0105),
        (0.118, 0.0105, 0.0105),
        (0.128, 0.0095, 0.0095),
    ], 0.0, 0.135, graphite, 28)
    b.lathe_y([
        (0.185, 0.0100, 0.0100),
        (0.194, 0.0110, 0.0110),
        (0.207, 0.0100, 0.0100),
    ], 0.0, 0.135, alloy, 32)
    b.ring_y(0.207, 0.214, 0.0100, 0.0047, graphite, 32)
    b.lathe_y([
        (0.205, 0.0048, 0.0048),
        (0.214, 0.0048, 0.0048),
    ], 0.0, 0.135, rubber, 28)

    # Chamber hood, lower locking lug and recoil spring guide are distinct
    # visual components inside the slide envelope.
    b.box_y(0.031, 0.075, 0.020, (0.0, 0.015, 0.136), coated, 0.005)
    b.box_y(0.026, 0.024, 0.008, (0.0, 0.092, 0.119), steel, 0.002)
    b.lathe_y([
        (-0.010, 0.0030, 0.0030),
        (0.055, 0.0030, 0.0030),
        (0.105, 0.0030, 0.0030),
    ], 0.0, 0.083, alloy, 16)
    for index in range(5):
        y = 0.030 + index * 0.012
        b.lathe_y([
            (y, 0.0042, 0.0042),
            (y + 0.002, 0.0042, 0.0042),
        ], 0.0, 0.083, steel, 16)
    b.finalize()
    return pivot


def build_magazine(root, mats):
    pivot = create_empty("SC_MAGAZINE", root, (0.0, -0.040, -0.080))
    b = ComponentBuilder("SIDEKICK / detachable magazine", pivot, bevel=0.00025)
    polymer = mats["reinforced_polymer"]
    graphite = mats["graphite"]
    rubber = mats["dark_rubber"]
    steel = mats["brushed_steel"]
    alloy = mats["anodized_aluminium"]
    orange = mats["signal_orange"]

    b.loft_z([
        (0.092, 0.000, 0.034, 0.027),
        (0.055, -0.001, 0.034, 0.027),
        (0.000, -0.002, 0.033, 0.026),
        (-0.060, -0.004, 0.032, 0.025),
        (-0.101, -0.006, 0.032, 0.025),
    ], polymer)

    # Feed lips and follower are visible through the top opening.
    b.box_y(0.009, 0.040, 0.005, (-0.013, 0.0, 0.091), alloy, 0.0015)
    b.box_y(0.009, 0.040, 0.005, (0.013, 0.0, 0.091), alloy, 0.0015)
    b.box_z(0.025, 0.028, 0.003, (0.0, -0.001, 0.086), steel, 0.001)

    # Longitudinal side ribs and three recessed witness windows on both faces.
    for side in (-1, 1):
        b.box_x(0.0015, 0.073, 0.016,
                (side * 0.0174, -0.002, 0.000), graphite, 0.003)
        for index in range(6):
            z = 0.038 - index * 0.022
            b.box_x(0.0014, 0.004, 0.013,
                    (side * 0.0185, -0.003, z), steel, 0.001)
        for index in range(3):
            z = 0.012 - index * 0.026
            b.box_x(0.0012, 0.018, 0.008,
                    (side * 0.0188, -0.002, z), rubber, 0.002)

    b.box_z(0.044, 0.036, 0.012, (0.0, -0.006, -0.105), rubber, 0.004)
    b.box_z(0.039, 0.031, 0.005, (0.0, -0.006, -0.113), graphite, 0.003)
    b.box_z(0.012, 0.010, 0.0015, (0.0, -0.006, -0.1165), orange, 0.001)
    b.finalize()
    return pivot


def build_trigger(root, mats):
    pivot = create_empty("SC_TRIGGER", root, (0.0, -0.012, 0.045))
    b = ComponentBuilder("SIDEKICK / curved trigger", pivot, bevel=0.0)
    steel = mats["brushed_steel"]
    graphite = mats["graphite"]
    rubber = mats["dark_rubber"]
    b.tube([
        (0.0, 0.002, 0.018),
        (0.0, 0.000, 0.000),
        (0.0, -0.008, -0.020),
        (0.0, -0.023, -0.034),
        (0.0, -0.040, -0.032),
    ], 0.0038, steel, 10)
    b.box_y(0.020, 0.018, 0.006,
            (0.0, -0.035, -0.030), graphite, 0.002)
    b.box_y(0.013, 0.008, 0.002,
            (0.0, -0.035, -0.026), rubber, 0.001)
    b.finalize()
    return pivot


def build_safety(root, mats):
    pivot = create_empty("SC_SAFETY", root, (0.0, -0.068, 0.092))
    b = ComponentBuilder("SIDEKICK / ambidextrous safety", pivot, bevel=0.0002)
    steel = mats["brushed_steel"]
    alloy = mats["anodized_aluminium"]
    graphite = mats["graphite"]
    orange = mats["signal_orange"]

    b.lathe_x([
        (-0.028, 0.0060), (-0.024, 0.0075), (0.024, 0.0075), (0.028, 0.0060)
    ], 0.0, 0.0, steel, 16)
    for side in (-1, 1):
        b.box_x(0.006, 0.036, 0.010,
                (side * 0.027, 0.006, 0.0), alloy, 0.003)
        b.box_x(0.004, 0.021, 0.005,
                (side * 0.030, 0.006, 0.003), graphite, 0.0015)
        b.box_x(0.002, 0.008, 0.002,
                (side * 0.032, -0.009, 0.0), orange, 0.0008)
    b.finalize()
    return pivot


def build_sights(root, mats):
    pivot = create_empty("SC_SIGHTS", root)
    b = ComponentBuilder("SIDEKICK / iron sights", pivot, bevel=0.00035)
    graphite = mats["graphite"]
    steel = mats["brushed_steel"]
    alloy = mats["anodized_aluminium"]
    rubber = mats["dark_rubber"]
    orange = mats["signal_orange"]

    # Rear U-notch sight: two separate ears leave a clean centre sight picture.
    b.box_y(0.031, 0.020, 0.008, (0.0, -0.078, 0.165), steel, 0.003)
    for side in (-1, 1):
        b.box_y(0.009, 0.018, 0.022,
                (side * 0.0105, -0.078, 0.178), graphite, 0.002)
        b.box_y(0.003, 0.010, 0.012,
                (side * 0.0105, -0.078, 0.185), alloy, 0.001)
        b.box_y(0.002, 0.006, 0.002,
                (side * 0.0105, -0.078, 0.190), rubber, 0.0008)

    # Front blade and a tiny orange reference dot, aligned to the rear notch.
    b.box_y(0.021, 0.018, 0.007, (0.0, 0.150, 0.164), steel, 0.002)
    b.prism_y([
        (-0.0045, 0.166), (-0.0035, 0.190),
        (0.0035, 0.190), (0.0045, 0.166),
    ], 0.143, 0.157, alloy)
    b.box_y(0.0035, 0.006, 0.002,
            (0.0, 0.150, 0.191), orange, 0.001)
    b.finalize()
    return pivot


def create_clip(obj, name, channels):
    """Create a real keyframed Action and an exactly named NLA strip.

    Existing strips on the same animated pivot are muted while a new Action is
    authored. This prevents an earlier clip from contaminating later keyframes
    and keeps SC_GRIP at the exact root origin after clean re-import.
    """
    obj.animation_data_create()
    existing_tracks = list(obj.animation_data.nla_tracks)
    previous_mutes = [(track, track.mute) for track in existing_tracks]
    for track, _ in previous_mutes:
        track.mute = True
    try:
        # Force Blender to reevaluate the object after muting old NLA strips;
        # otherwise a stale evaluated transform can become the new clip base.
        bpy.context.scene.frame_set(1)
        obj.animation_data.action = None
        if obj.name == "SC_ROOT":
            obj.location = (0.0, 0.0, 0.0)
            obj.rotation_euler = (0.0, 0.0, 0.0)
        bases = {path: getattr(obj, path).copy() for path in channels}
        all_frames = []
        for path, (axis, keys) in channels.items():
            for frame, offset in keys:
                all_frames.append(int(frame))
                bpy.context.scene.frame_set(frame)
                value = bases[path].copy()
                value[axis] += offset
                setattr(obj, path, value)
                obj.keyframe_insert(data_path=path, frame=frame, group=name)
        action = obj.animation_data.action
        if action is None:
            raise RuntimeError(f"{name}: failed to create keyframed Action on {obj.name}")
        action.name = name
        nla_track = obj.animation_data.nla_tracks.new()
        nla_track.name = name
        strip = nla_track.strips.new(name, min(all_frames), action)
        strip.name = name
        obj.animation_data.action = None
        for path, base in bases.items():
            setattr(obj, path, base)
        return action
    finally:
        for track, was_muted in previous_mutes:
            track.mute = was_muted


def build_weapon():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for action in list(bpy.data.actions):
        bpy.data.actions.remove(action)

    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    scene.render.fps = 24
    scene.frame_start = 1
    scene.frame_end = 48

    root = create_empty("SC_ROOT")
    root.location = (0.0, 0.0, 0.0)
    # Exported metre-scale sidearm dimensions: compact length and realistic
    # height, while preserving the grip marker as the zero origin.
    root.scale = (0.90, 0.80, 0.50)
    mats = create_materials()

    # Contract markers are direct SC_ROOT children; the grip marker is zero.
    add_marker("SC_MUZZLE", root, (0.0, 0.218, 0.135))
    add_marker("SC_ADS", root, (0.0, 0.035, 0.190))
    add_marker("SC_EJECT", root, (0.027, 0.015, 0.141))
    add_marker("SC_GRIP", root, (0.0, 0.0, 0.0))

    build_receiver(root, mats)
    build_grip(root, mats)
    slide = build_slide(root, mats)
    build_barrel(root, mats)
    magazine = build_magazine(root, mats)
    trigger = build_trigger(root, mats)
    safety = build_safety(root, mats)
    build_sights(root, mats)

    # The slide reciprocates rearward on fire. Reload extracts the magazine and
    # locks the slide back; inspection gives the sidearm a small hand-check tilt.
    create_clip(root, "SC_Idle", {
        "location": (2, ((1, 0.0), (24, 0.0012), (48, 0.0))),
        "rotation_euler": (0, ((1, 0.0), (24, 0.0025), (48, 0.0))),
    })
    create_clip(slide, "SC_Fire", {
        "location": (1, ((1, 0.0), (2, -0.026), (4, -0.026), (7, 0.0))),
    })
    create_clip(trigger, "SC_Fire", {
        "rotation_euler": (0, ((1, 0.0), (2, -0.105), (4, -0.105), (7, 0.0))),
    })
    create_clip(magazine, "SC_Reload", {
        "location": (2, ((1, 0.0), (10, -0.088), (20, -0.088), (30, 0.0))),
        "rotation_euler": (0, ((1, 0.0), (10, 0.055), (20, 0.055), (30, 0.0))),
    })
    create_clip(slide, "SC_Reload", {
        "location": (1, ((1, 0.0), (8, -0.035), (22, -0.035), (30, 0.0))),
    })
    create_clip(root, "SC_Inspect", {
        "rotation_euler": (1, ((1, 0.0), (18, 0.10), (30, 0.12), (48, 0.0))),
        "location": (0, ((1, 0.0), (18, 0.012), (30, 0.012), (48, 0.0))),
    })
    create_clip(safety, "SC_Inspect", {
        "rotation_euler": (0, ((1, 0.0), (18, 0.10), (30, 0.10), (48, 0.0))),
    })

    scene.frame_set(1)
    return root



def read_glb_chunks(path):
    data = Path(path).read_bytes()
    if len(data) < 20:
        raise RuntimeError(f"GLB is too small: {path}")
    magic, version, total_length = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF" or version != 2 or total_length != len(data):
        raise RuntimeError(f"Invalid GLB header: {path}")
    offset = 12
    document = None
    binary = b""
    while offset < len(data):
        chunk_length, chunk_type = struct.unpack_from("<II", data, offset)
        chunk = data[offset + 8:offset + 8 + chunk_length]
        if chunk_type == 0x4E4F534A:
            document = json.loads(chunk.decode("utf-8").rstrip(" \t\r\n\0"))
        elif chunk_type == 0x004E4942:
            binary = chunk
        offset += 8 + chunk_length
    if document is None:
        raise RuntimeError(f"GLB has no JSON chunk: {path}")
    return document, binary


def write_glb_chunks(path, document, binary):
    document["buffers"][0]["byteLength"] = len(binary)
    json_chunk = json.dumps(
        document, separators=(",", ":"), ensure_ascii=False, allow_nan=False
    ).encode("utf-8")
    json_chunk += b" " * ((4 - len(json_chunk) % 4) % 4)
    binary_chunk = binary + b"\0" * ((4 - len(binary) % 4) % 4)
    total_length = 12 + 8 + len(json_chunk) + 8 + len(binary_chunk)
    payload = (
        struct.pack("<4sII", b"glTF", 2, total_length)
        + struct.pack("<I4s", len(json_chunk), b"JSON")
        + json_chunk
        + struct.pack("<I4s", len(binary_chunk), b"BIN\0")
        + binary_chunk
    )
    Path(path).write_bytes(payload)


def merge_glb_animation_clips(base_path, clip_paths, output_path):
    """Merge same-named per-object NLA exports into one runtime glTF clip.

    Blender exports one NLA strip per animated object. Exporting each clip in
    isolation keeps the curves independent; this merger combines their channels
    while copying only animation accessors into the base GLB binary.
    """
    base_doc, base_binary = read_glb_chunks(base_path)
    base_doc["animations"] = []
    base_nodes = {
        node.get("name"): index
        for index, node in enumerate(base_doc.get("nodes", []))
        if node.get("name")
    }

    for clip_name, clip_path in clip_paths.items():
        clip_doc, clip_binary = read_glb_chunks(clip_path)
        clip_nodes = {
            node.get("name"): index
            for index, node in enumerate(clip_doc.get("nodes", []))
            if node.get("name")
        }
        source_animations = [
            animation for animation in clip_doc.get("animations", [])
            if animation.get("name") == clip_name
            or animation.get("name", "").startswith(clip_name + ".")
        ]
        if not source_animations:
            raise RuntimeError(f"Isolated export did not contain animation {clip_name}")

        merged = {"name": clip_name, "samplers": [], "channels": []}
        accessor_map = {}
        view_map = {}

        def copy_accessor(accessor_index):
            nonlocal base_binary
            if accessor_index in accessor_map:
                return accessor_map[accessor_index]
            source_accessor = clip_doc["accessors"][accessor_index]
            if "bufferView" not in source_accessor:
                raise RuntimeError(
                    f"{clip_name}: animation accessor {accessor_index} has no bufferView"
                )
            source_view_index = source_accessor["bufferView"]
            if source_view_index not in view_map:
                source_view = clip_doc["bufferViews"][source_view_index]
                source_start = source_view.get("byteOffset", 0)
                source_end = source_start + source_view["byteLength"]
                view_bytes = clip_binary[source_start:source_end]
                if len(base_binary) % 4:
                    base_binary += b"\0" * ((4 - len(base_binary) % 4) % 4)
                new_view = dict(source_view)
                new_view["buffer"] = 0
                new_view["byteOffset"] = len(base_binary)
                new_view["byteLength"] = len(view_bytes)
                new_view_index = len(base_doc.setdefault("bufferViews", []))
                base_doc["bufferViews"].append(new_view)
                base_binary += view_bytes
                view_map[source_view_index] = new_view_index
            new_accessor = dict(source_accessor)
            new_accessor["bufferView"] = view_map[source_view_index]
            new_accessor_index = len(base_doc.setdefault("accessors", []))
            base_doc["accessors"].append(new_accessor)
            accessor_map[accessor_index] = new_accessor_index
            return new_accessor_index

        for source_animation in source_animations:
            sampler_offset = len(merged["samplers"])
            for source_sampler in source_animation.get("samplers", []):
                merged["samplers"].append({
                    **source_sampler,
                    "input": copy_accessor(source_sampler["input"]),
                    "output": copy_accessor(source_sampler["output"]),
                })
            for source_channel in source_animation.get("channels", []):
                source_node_index = source_channel["target"]["node"]
                source_node_name = clip_doc["nodes"][source_node_index].get("name")
                if source_node_name not in base_nodes:
                    raise RuntimeError(
                        f"{clip_name}: target node {source_node_name!r} missing from base GLB"
                    )
                merged["channels"].append({
                    **source_channel,
                    "sampler": source_channel["sampler"] + sampler_offset,
                    "target": {
                        **source_channel["target"],
                        "node": base_nodes[source_node_name],
                    },
                })
        if not merged["channels"]:
            raise RuntimeError(f"{clip_name}: merged animation contains no channels")
        base_doc["animations"].append(merged)

    write_glb_chunks(output_path, base_doc, base_binary)
    return output_path


def export_animation_set(root, stage_dir, output_path):
    """Export geometry once, then isolate and merge each named animation clip."""
    stage_dir = Path(stage_dir)
    stage_dir.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    tracks = [
        (track, track.mute)
        for obj in bpy.context.scene.objects
        if obj.animation_data
        for track in obj.animation_data.nla_tracks
    ]
    base_path = stage_dir / "sidekick-base.glb"
    clip_paths = {}
    try:
        for track, _ in tracks:
            track.mute = True
        scene.frame_set(1)
        export_glb(root, base_path)

        for clip_name in ANIMATION_CLIPS:
            for track, _ in tracks:
                track.mute = track.name != clip_name
            scene.frame_set(1)
            clip_path = stage_dir / f"sidekick-{clip_name}.glb"
            export_glb(root, clip_path)
            clip_paths[clip_name] = clip_path

        merge_glb_animation_clips(base_path, clip_paths, output_path)
    finally:
        for track, was_muted in tracks:
            track.mute = was_muted
        scene.frame_set(1)
    return output_path


def render_custom_preview(output_dir, filename, camera_name, location, target,
                          resolution=(1280, 720), lens=55):
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    scene = configure_studio_scene(resolution=resolution)
    camera = _make_camera(
        scene, camera_name, location, target, ortho_scale=0.40, perspective=True
    )
    camera.data.lens = float(lens)
    return _render_camera(scene, camera, output_dir / filename, target)


def render_sidekick_previews(output_dir):
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    inspection = render_inspection_views(
        output_dir, "shotclash_sidekick",
        target=(0.0, 0.020, 0.005), scale=0.42,
        resolution=(1440, 960),
    )
    material = render_material_closeup(
        output_dir, "shotclash_sidekick",
        target=(0.022, 0.014, 0.0685), scale=0.075,
        resolution=(1440, 960),
    )
    first_person = render_custom_preview(
        output_dir, "shotclash_sidekick_first-person.png",
        "SIDEKICK / first-person preview camera",
        (0.380, -0.500, 0.180), (0.0, 0.040, 0.020),
        resolution=(1280, 720), lens=55,
    )
    ads = render_custom_preview(
        output_dir, "shotclash_sidekick_ads.png",
        "SIDEKICK / iron-sight alignment camera",
        (0.0, -0.200, 0.095), (0.0, 0.190, 0.095),
        resolution=(1280, 720), lens=90,
    )
    return {
        "front": inspection[0],
        "side": inspection[1],
        "top": inspection[2],
        "three-quarter": inspection[3],
        "material-closeup": material,
        "first-person": first_person,
        "ads": ads,
    }


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Generate the SHOTCLASH SIDEKICK pistol.")
    parser.add_argument("--output-glb", type=Path, default=DEFAULT_GLB)
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--preview-dir", type=Path, default=DEFAULT_PREVIEWS)
    parser.add_argument("--report", type=Path, default=DEFAULT_REPORT)
    parser.add_argument(
        "--replace-existing", action="store_true",
        help="explicitly replace the existing pistol GLB and Sidekick source after validation",
    )
    return parser.parse_args(argv)


def main():
    args = parse_args()
    if bpy.app.version < (4, 2, 0):
        raise RuntimeError(f"Blender 4.2+ is required; found {bpy.app.version_string}")

    output = args.output_glb.expanduser().resolve()
    source = args.source.expanduser().resolve()
    previews = args.preview_dir.expanduser().resolve()
    report_path = args.report.expanduser().resolve()
    if output.exists() and not args.replace_existing:
        raise RuntimeError(f"Refusing to replace existing pistol GLB without --replace-existing: {output}")
    if source.exists() and not args.replace_existing:
        raise RuntimeError(f"Refusing to overwrite Sidekick source without --replace-existing: {source}")

    output.parent.mkdir(parents=True, exist_ok=True)
    source.parent.mkdir(parents=True, exist_ok=True)
    previews.mkdir(parents=True, exist_ok=True)
    report_path.parent.mkdir(parents=True, exist_ok=True)

    stage = Path(tempfile.mkdtemp(prefix="shotclash-sidekick-stage-"))
    staged_glb = stage / output.name
    staged_source = stage / source.name
    staged_previews = stage / "previews"

    try:
        root = build_weapon()
        authored = validate_weapon_scene(root, PISTOL_BUDGETS)
        save_editable_source(staged_source)
        export_animation_set(root, stage, staged_glb)
        glb_integrity = validate_glb_integrity(staged_glb, PISTOL_BUDGETS)
        imported = reimport_and_validate(staged_glb, budgets=PISTOL_BUDGETS)

        document, _ = parse_glb(staged_glb)
        gltf_nodes = {
            node.get("name"): node
            for node in document.get("nodes", [])
            if node.get("name")
        }
        required_components = (
            "SC_RECEIVER", "SC_FRAME", "SC_GRIP_SHELL", "SC_SLIDE", "SC_BARREL",
            "SC_MAGAZINE", "SC_TRIGGER", "SC_SAFETY", "SC_SIGHTS",
        )
        missing_components = [name for name in required_components if name not in gltf_nodes]
        if missing_components:
            raise RuntimeError(
                "Exported GLB is missing Sidekick component nodes: "
                + ", ".join(missing_components)
            )
        for name in ANIMATION_CLIPS:
            animation = next(
                (item for item in document.get("animations", []) if item.get("name") == name),
                None,
            )
            if animation is None or not animation.get("channels") or not animation.get("samplers"):
                raise RuntimeError(f"Exported GLB clip {name} is empty or missing")

        review_warnings = []
        if imported["triangles"] < 18000:
            warning = (
                f"{imported['triangles']} triangles is below the pistol art-bible "
                "review target of 18,000-28,000; inspect silhouette and visible detail. "
                "Do not add geometry solely to reach the advisory range."
            )
            review_warnings.append(warning)
            print(f"[SHOTCLASH] REVIEW WARNING: {warning}")
        if imported["triangles"] > 28000:
            warning = (
                f"{imported['triangles']} triangles exceeds the preferred pistol "
                "quality range of 18,000-28,000 but remains below the hard ceiling."
            )
            review_warnings.append(warning)
            print(f"[SHOTCLASH] REVIEW WARNING: {warning}")

        # Renders are produced from the clean-scene imported GLB, not the source
        # scene, so previews reflect the exact geometry that ships in the game.
        bpy.context.scene.view_settings.exposure = -0.35
        preview_results = render_sidekick_previews(staged_previews)

        # Promote the GLB and editable source only after every strict check passes.
        os.replace(str(staged_glb), str(output))
        os.replace(str(staged_source), str(source))
        for preview_path in staged_previews.iterdir():
            destination = previews / preview_path.name
            os.replace(str(preview_path), str(destination))

        final_integrity = validate_glb_integrity(output, PISTOL_BUDGETS)
        final_entry = build_manifest_entry(output, imported, PISTOL_BUDGETS)
        preview_files = {
            key: str((previews / path.name).relative_to(ROOT)) if (previews / path.name).is_relative_to(ROOT) else str(previews / path.name)
            for key, path in preview_results.items()
        }
        payload = {
            "schemaVersion": 1,
            "asset": "SHOTCLASH SIDEKICK PISTOL",
            "generator": "tools/blender/weapons/generate_sidekick.py",
            "blenderVersion": bpy.app.version_string,
            "coordinateSystem": {
                "authoring": "Blender Z-up, metres, muzzle +Y",
                "glb": "glTF Y-up, muzzle -Z",
                "origin": "SC_GRIP at SC_ROOT local origin",
                "rootScale": [0.90, 0.80, 0.50],
            },
            "file": final_entry,
            "authoredValidation": authored,
            "cleanReimportValidation": imported,
            "glbIntegrity": final_integrity,
            "reviewWarnings": review_warnings,
            "previewFiles": preview_files,
            "designNotes": [
                "Original fictional compact tactical sidearm with a faceted, tapered slide and stepped frame.",
                "Separate frame, grip shell, slide, barrel, magazine, trigger, ambidextrous safety and iron sights.",
                "Independent slide and magazine pivots with actual rearward/extraction animation channels.",
                "Machined slide serrations, recessed ejection-port detailing, textured grip panels and restrained SHOTCLASH markings.",
                "Shared SHOTCLASH PBR palette with packed polymer and rubber roughness maps.",
            ],
        }
        write_validation_report(report_path, payload)

        print("[SHOTCLASH] SIDEKICK pistol generated and strictly validated")
        print(f"[SHOTCLASH] GLB: {output} ({output.stat().st_size} bytes)")
        print(f"[SHOTCLASH] SHA-256: {final_integrity['sha256']}")
        print(f"[SHOTCLASH] triangles: {imported['triangles']}; mesh objects: {imported['meshObjects']}")
        print(f"[SHOTCLASH] materials: {imported['materialCount']}; textures: {imported['textures']['textureCount']}")
        print(f"[SHOTCLASH] animations: {', '.join(imported['animations'])}")
        print(f"[SHOTCLASH] editable source: {source}")
        print(f"[SHOTCLASH] report: {report_path}")
        for name, path in preview_results.items():
            print(f"[SHOTCLASH] preview {name}: {previews / path.name}")
    finally:
        try:
            for path in stage.rglob("*"):
                if path.is_file():
                    path.unlink()
            for path in sorted(stage.rglob("*"), reverse=True):
                if path.is_dir():
                    path.rmdir()
            stage.rmdir()
        except OSError:
            pass


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"[SHOTCLASH] SIDEKICK generator FAILED: {error}", file=sys.stderr)
        raise SystemExit(1)
