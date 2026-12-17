#!/usr/bin/env python3
"""Generate the SHOTCLASH LONGSHOT 7 precision sniper viewmodel.

Original fictional precision-rifle design. Authoring is metre-based, Blender
Z-up, with the muzzle on +Y. SC_GRIP remains at the SC_ROOT origin. The script
stages the editable source and GLB, validates a clean re-import, renders the
inspection set, and only then promotes the outputs.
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
from weapon_render import render_first_person_preview, render_inspection_views
import weapon_render as shared_render
from weapon_validation import (
    ANIMATION_CLIPS,
    DEFAULT_BUDGETS,
    build_manifest_entry,
    parse_glb,
    reimport_and_validate,
    validate_glb_integrity,
    validate_weapon_scene,
    write_validation_report,
)

ROOT = Path.cwd()
DEFAULT_GLB = ROOT / "client/public/assets/weapons/shotclash_sniper.glb"
DEFAULT_SOURCE = ROOT / "art-source/weapons/longshot7/shotclash_longshot7.blend"
DEFAULT_PREVIEWS = ROOT / "art-source/weapons/longshot7/previews"
DEFAULT_REPORT = ROOT / "art-source/weapons/longshot7/longshot7-manifest.json"
ROOT_SCALE = 0.42
WEAPON_BUDGETS = dict(DEFAULT_BUDGETS)


def rounded_rect(width: float, height: float, chamfer: float = 0.008):
    c = min(max(0.0, chamfer), width * 0.24, height * 0.24)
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


def add_marker(name: str, root, location):
    marker = create_empty(name, root, location)
    marker.empty_display_size = 0.045
    return marker


class ComponentBuilder:
    """Build closed hard-surface islands, grouped by shared PBR material."""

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
        bucket["faces"].extend(
            tuple(offset + index for index in face) for face in faces
        )

    def prism_y(self, profile, y0, y1, material):
        n = len(profile)
        vertices = (
            [(x, y0, z) for x, z in profile]
            + [(x, y1, z) for x, z in profile]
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

    def box_y(self, width, length, height, center, material, chamfer=0.006):
        x, y, z = center
        profile = [(px + x, pz + z) for px, pz in rounded_rect(width, height, chamfer)]
        self.prism_y(profile, y - length / 2, y + length / 2, material)

    def box_x(self, thickness, length, height, center, material, chamfer=0.006):
        x, y, z = center
        profile = [(py + y, pz + z) for py, pz in rounded_rect(length, height, chamfer)]
        self.prism_x(profile, x - thickness / 2, x + thickness / 2, material)

    def box_z(self, width, length, depth, center, material, chamfer=0.006):
        x, y, z = center
        profile = [(px + x, py + y) for px, py in rounded_rect(width, length, chamfer)]
        self.prism_z(profile, z - depth / 2, z + depth / 2, material)

    def hollow_prism_y(self, outer_profile, inner_profile, y0, y1, material):
        if len(outer_profile) != len(inner_profile):
            raise ValueError("Hollow prism profiles must have matching vertex counts")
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

    def lathe_y(self, sections, center_x, center_z, material, segments=40):
        vertices, faces = [], []
        for y, rx, rz in sections:
            for index in range(segments):
                angle = 2.0 * math.pi * index / segments
                vertices.append((
                    center_x + math.cos(angle) * rx,
                    y,
                    center_z + math.sin(angle) * rz,
                ))
        rings = len(sections)
        faces.append(tuple(range(segments - 1, -1, -1)))
        for ring in range(rings - 1):
            for index in range(segments):
                a = ring * segments + index
                b = ring * segments + (index + 1) % segments
                faces.append((a, b, b + segments, a + segments))
        start = (rings - 1) * segments
        faces.append(tuple(start + index for index in range(segments)))
        self._append(material, vertices, faces)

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
        rings = len(sections)
        faces.append(tuple(range(segments - 1, -1, -1)))
        for ring in range(rings - 1):
            for index in range(segments):
                a = ring * segments + index
                b = ring * segments + (index + 1) % segments
                faces.append((a, b, b + segments, a + segments))
        start = (rings - 1) * segments
        faces.append(tuple(start + index for index in range(segments)))
        self._append(material, vertices, faces)

    def ring_y(
        self, y0, y1, outer_rx, outer_rz, inner_rx, inner_rz, material,
        segments=48, center_x=0.0, center_z=0.0,
    ):
        vertices = []
        for y, rx, rz in (
            (y0, outer_rx, outer_rz),
            (y1, outer_rx, outer_rz),
            (y0, inner_rx, inner_rz),
            (y1, inner_rx, inner_rz),
        ):
            for index in range(segments):
                angle = 2.0 * math.pi * index / segments
                vertices.append((
                    center_x + math.cos(angle) * rx,
                    y,
                    center_z + math.sin(angle) * rz,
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

    def tube(self, points, radius, material, segments=12):
        points = [Vector(point) for point in points]
        if len(points) < 2:
            return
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

    def loft_z(self, sections, material):
        vertices, faces = [], []
        profile = rounded_rect(1.0, 1.0, 0.16)
        n = len(profile)
        for z, center_y, width, depth in sections:
            for x, y in profile:
                vertices.append((x * width, center_y + y * depth, z))
        faces.append(tuple(range(n - 1, -1, -1)))
        for ring in range(len(sections) - 1):
            for index in range(n):
                a = ring * n + index
                b = ring * n + (index + 1) % n
                faces.append((a, b, b + n, a + n))
        start = (len(sections) - 1) * n
        faces.append(tuple(start + index for index in range(n)))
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
            obj = bpy.data.objects.new(f"{self.name} / {material_name}", mesh)
            bpy.context.collection.objects.link(obj)
            obj.parent = self.pivot
            obj.location = (0.0, 0.0, 0.0)
            mesh.materials.append(bucket["material"])
            for polygon in mesh.polygons:
                polygon.use_smooth = False
            if self.bevel > 0.0:
                add_bevel(obj, self.bevel, segments=1, name="LONGSHOT 7 / machined edge radii")
            add_weighted_normals(obj, "LONGSHOT 7 / weighted hard-surface normals")
            ensure_uv_map(obj, margin=0.015)
            created.append(obj)
        return created


def make_roughness_image(name: str, size: int, base: float, amplitude: float, seed: int,
                         directional: bool = False):
    rng = random.Random(seed)
    image = bpy.data.images.new(
        name, width=size, height=size, alpha=False, float_buffer=False
    )
    values = array("f")
    for y in range(size):
        row = math.sin(y * 0.31) * amplitude * 0.16 if directional else 0.0
        for x in range(size):
            grain = rng.uniform(-amplitude, amplitude)
            streak = math.sin(x * 0.075 + y * 0.004) * amplitude * 0.22 if directional else 0.0
            value = max(0.0, min(1.0, base + grain + row + streak))
            values.extend((value, value, value, 1.0))
    image.pixels.foreach_set(values)
    image.pack()
    return image


def create_materials():
    mats = build_weapon_materials("SC LONGSHOT 7")
    polymer_map = make_roughness_image(
        "LONGSHOT 7 / molded chassis micrograin", 512, 0.76, 0.035, 7011
    )
    rubber_map = make_roughness_image(
        "LONGSHOT 7 / cheek and grip rubber grain", 256, 0.91, 0.025, 7012
    )
    steel_map = make_roughness_image(
        "LONGSHOT 7 / directional brushed steel", 512, 0.30, 0.035, 7013, True
    )
    attach_pbr_texture(mats["reinforced_polymer"], polymer_map, "roughness")
    attach_pbr_texture(mats["dark_rubber"], rubber_map, "roughness")
    attach_pbr_texture(mats["brushed_steel"], steel_map, "roughness")

    glass = mats["optic_glass"]
    glass.diffuse_color = (0.07, 0.19, 0.23, 0.10)
    shader = next(node for node in glass.node_tree.nodes if node.type == "BSDF_PRINCIPLED")
    shader.inputs["Base Color"].default_value = (0.07, 0.19, 0.23, 0.10)
    shader.inputs["Alpha"].default_value = 0.10
    shader.inputs["Roughness"].default_value = 0.045
    transmission = shader.inputs.get("Transmission Weight") or shader.inputs.get("Transmission")
    if transmission is not None:
        transmission.default_value = 0.94
    if hasattr(glass, "surface_render_method"):
        choices = {
            item.identifier
            for item in glass.bl_rna.properties["surface_render_method"].enum_items
        }
        glass.surface_render_method = "BLENDED" if "BLENDED" in choices else "DITHERED"
    elif hasattr(glass, "blend_method"):
        glass.blend_method = "BLEND"
        if hasattr(glass, "use_screen_refraction"):
            glass.use_screen_refraction = True

    reticle = mats["signal_orange"].copy()
    reticle.name = "SC LONGSHOT 7 / etched amber reticle"
    reticle_shader = next(node for node in reticle.node_tree.nodes if node.type == "BSDF_PRINCIPLED")
    reticle_shader.inputs["Base Color"].default_value = (0.92, 0.25, 0.055, 1.0)
    emission_color = reticle_shader.inputs.get("Emission Color") or reticle_shader.inputs.get("Emission")
    if emission_color is not None:
        emission_color.default_value = (0.85, 0.12, 0.02, 1.0)
    emission_strength = reticle_shader.inputs.get("Emission Strength")
    if emission_strength is not None:
        emission_strength.default_value = 0.55
    mats["reticle"] = reticle
    return mats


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
    pivot = create_empty("SC_RECEIVER", root)
    b = ComponentBuilder("LONGSHOT 7 / precision action receiver", pivot, bevel=0.0)
    graphite, steel, alloy = mats["graphite"], mats["brushed_steel"], mats["anodized_aluminium"]
    polymer, rubber = mats["reinforced_polymer"], mats["dark_rubber"]
    orange, marks = mats["signal_orange"], mats["weapon_markings"]

    upper = [
        (-0.115, 0.355), (-0.108, 0.525), (-0.082, 0.565),
        (-0.052, 0.582), (0.052, 0.582), (0.086, 0.560),
        (0.112, 0.520), (0.112, 0.365), (0.078, 0.335),
        (-0.078, 0.335),
    ]
    b.prism_y(upper, -0.055, 0.565, graphite)
    lower = [
        (-0.095, 0.225), (-0.085, 0.355), (-0.064, 0.385),
        (0.064, 0.385), (0.086, 0.355), (0.092, 0.235),
        (0.060, 0.195), (-0.060, 0.195),
    ]
    b.prism_y(lower, -0.105, 0.365, steel)
    b.prism_y(
        [(-0.085, 0.205), (-0.074, 0.285), (0.074, 0.285), (0.085, 0.205)],
        0.045, 0.355, graphite,
    )
    b.box_y(0.142, 0.47, 0.022, (0.0, 0.205, 0.586), alloy, 0.006)
    b.box_y(0.088, 0.34, 0.012, (0.0, 0.205, 0.601), graphite, 0.003)

    # Right-side bolt raceway and recessed ejection port.
    b.box_x(0.010, 0.245, 0.074, (0.116, 0.175, 0.492), rubber, 0.018)
    b.box_x(0.008, 0.214, 0.052, (0.122, 0.175, 0.492), steel, 0.014)
    b.box_x(0.006, 0.180, 0.032, (0.128, 0.175, 0.492), graphite, 0.010)
    b.box_x(0.010, 0.205, 0.012, (0.132, 0.175, 0.526), alloy, 0.004)
    b.box_x(0.010, 0.205, 0.012, (0.132, 0.175, 0.458), alloy, 0.004)
    b.box_x(0.008, 0.16, 0.050, (0.137, 0.175, 0.492), graphite, 0.012)

    # Machined receiver cheeks, action screws, recoil lug and side witness marks.
    for side in (-1, 1):
        x = side * 0.116
        b.box_x(0.012, 0.37, 0.105, (x, 0.185, 0.405), steel, 0.018)
        b.box_x(0.007, 0.29, 0.058, (side * 0.124, 0.19, 0.414), graphite, 0.014)
        for y, z in ((-0.005, 0.43), (0.34, 0.43), (0.05, 0.29), (0.28, 0.29)):
            b.lathe_x(
                [(side * 0.126, 0.009), (side * 0.133, 0.009), (side * 0.136, 0.006)],
                y, z, alloy, 20,
            )
            b.box_x(0.0015, 0.012, 0.002, (side * 0.137, y, z), graphite, 0.0005)
        # Side chassis ribs and small recessed fastener channels.
        for index in range(7):
            y = 0.02 + index * 0.048
            b.box_x(0.004, 0.025, 0.009, (side * 0.132, y, 0.365), alloy, 0.002)
    b.box_y(0.16, 0.075, 0.11, (0.0, 0.03, 0.285), alloy, 0.014)
    b.box_y(0.12, 0.035, 0.085, (0.0, 0.03, 0.225), graphite, 0.010)

    # Formed trigger guard and action-release controls.
    b.prism_x([
        (-0.100, 0.245), (-0.075, 0.170), (-0.010, 0.145),
        (0.085, 0.155), (0.115, 0.235), (0.095, 0.235),
        (0.070, 0.180), (-0.010, 0.169), (-0.057, 0.190),
        (-0.080, 0.245),
    ], -0.008, 0.008, alloy)
    for side in (-1, 1):
        b.lathe_x(
            [(side * 0.112, 0.013), (side * 0.125, 0.013), (side * 0.129, 0.009)],
            0.02, 0.255, graphite, 20,
        )
        b.box_x(0.012, 0.055, 0.020, (side * 0.132, -0.035, 0.255), orange, 0.004)
    b.box_y(0.055, 0.08, 0.026, (0.0, 0.255, 0.300), steel, 0.006)
    b.finalize()

    add_text_marking(
        "LONGSHOT 7 / receiver serial", "SC  /  LONGSHOT 7",
        (0.140, 0.19, 0.425), (math.pi / 2, 0.0, math.pi / 2),
        0.014, marks, pivot,
    )
    add_text_marking(
        "LONGSHOT 7 / action legend", "PRECISION  /  BOLT",
        (0.140, -0.005, 0.385), (math.pi / 2, 0.0, math.pi / 2),
        0.008, marks, pivot,
    )
    return pivot


def build_stock(root, mats):
    pivot = create_empty("SC_STOCK", root)
    b = ComponentBuilder("LONGSHOT 7 / adjustable chassis stock", pivot, bevel=0.0003)
    graphite, steel, alloy = mats["graphite"], mats["brushed_steel"], mats["anodized_aluminium"]
    polymer, rubber = mats["reinforced_polymer"], mats["dark_rubber"]

    chassis = [
        (-0.105, 0.315), (-0.092, 0.535), (-0.062, 0.565),
        (0.062, 0.565), (0.092, 0.535), (0.104, 0.335),
        (0.075, 0.285), (-0.075, 0.285),
    ]
    b.prism_y(chassis, -0.78, -0.075, graphite)
    b.prism_y(
        [(-0.078, 0.345), (-0.060, 0.485), (0.060, 0.485), (0.078, 0.345)],
        -0.72, -0.16, polymer,
    )
    # Skeletonized side rails and adjustable length-of-pull guide rods.
    for side in (-1, 1):
        b.tube([
            (side * 0.075, -0.16, 0.36), (side * 0.095, -0.36, 0.33),
            (side * 0.095, -0.62, 0.31), (side * 0.085, -0.79, 0.31),
        ], 0.015, steel, 12)
        b.tube([
            (side * 0.055, -0.18, 0.50), (side * 0.072, -0.40, 0.52),
            (side * 0.078, -0.67, 0.50),
        ], 0.012, alloy, 12)
        b.lathe_x(
            [(side * 0.087, 0.015), (side * 0.099, 0.015), (side * 0.104, 0.011)],
            -0.55, 0.36, graphite, 24,
        )
        b.box_x(0.012, 0.19, 0.035, (side * 0.103, -0.47, 0.37), polymer, 0.008)
        # Indexed stock-length slots and locking screws.
        for index in range(6):
            y = -0.28 - index * 0.075
            b.box_x(0.004, 0.030, 0.010, (side * 0.111, y, 0.405), rubber, 0.003)
        b.lathe_x(
            [(side * 0.106, 0.010), (side * 0.116, 0.010)],
            -0.20, 0.43, alloy, 18,
        )

    # Rear recoil bridge, buttplate and shoulder-contact pad.
    b.box_y(0.18, 0.11, 0.18, (0.0, -0.77, 0.405), steel, 0.018)
    butt_profile = [
        (-0.105, 0.255), (-0.095, 0.535), (-0.060, 0.565),
        (0.060, 0.565), (0.095, 0.535), (0.105, 0.255),
    ]
    b.prism_y(butt_profile, -0.965, -0.915, alloy)
    b.prism_y(
        [(-0.11, 0.26), (-0.10, 0.53), (0.10, 0.53), (0.11, 0.26)],
        -0.995, -0.965, rubber,
    )
    b.box_y(0.12, 0.08, 0.11, (0.0, -0.78, 0.405), graphite, 0.015)
    # Sling sockets and rear chassis hardware.
    for side in (-1, 1):
        b.lathe_x(
            [(side * 0.09, 0.020), (side * 0.108, 0.020), (side * 0.114, 0.014)],
            -0.70, 0.34, steel, 24,
        )
        b.lathe_x(
            [(side * 0.094, 0.011), (side * 0.108, 0.011)],
            -0.70, 0.34, rubber, 24,
        )
        b.box_x(0.010, 0.065, 0.030, (side * 0.11, -0.84, 0.40), graphite, 0.006)
    b.finalize()
    return pivot


def build_cheek_rest(root, mats):
    pivot = create_empty("SC_CHEEK_REST", root)
    b = ComponentBuilder("LONGSHOT 7 / adjustable cheek rest", pivot, bevel=0.0002)
    steel, alloy, graphite = mats["brushed_steel"], mats["anodized_aluminium"], mats["graphite"]
    polymer, rubber = mats["reinforced_polymer"], mats["dark_rubber"]

    # Two isolated riser posts make cheek height independently adjustable.
    for side in (-1, 1):
        b.box_x(0.018, 0.26, 0.115, (side * 0.060, -0.42, 0.615), steel, 0.010)
        b.lathe_x(
            [(side * 0.071, 0.011), (side * 0.082, 0.011)],
            -0.42, 0.615, alloy, 20,
        )
        b.box_x(0.012, 0.18, 0.025, (side * 0.075, -0.42, 0.67), graphite, 0.006)
    pad = [
        (-0.092, 0.655), (-0.080, 0.715), (-0.052, 0.733),
        (0.052, 0.733), (0.080, 0.715), (0.092, 0.655),
    ]
    b.prism_y(pad, -0.63, -0.18, polymer)
    b.prism_y(
        [(-0.085, 0.724), (-0.060, 0.744), (0.060, 0.744), (0.085, 0.724)],
        -0.60, -0.21, rubber,
    )
    for index in range(9):
        y = -0.57 + index * 0.043
        b.box_y(0.11, 0.010, 0.004, (0.0, y, 0.746), rubber, 0.001)
    b.finalize()
    return pivot


def build_grip(root, mats):
    pivot = create_empty("SC_GRIP_ASSEMBLY", root)
    b = ComponentBuilder("LONGSHOT 7 / ergonomic pistol grip", pivot)
    polymer, rubber, graphite = mats["reinforced_polymer"], mats["dark_rubber"], mats["graphite"]
    b.loft_z([
        (0.22, -0.04, 0.132, 0.122),
        (0.11, -0.065, 0.126, 0.118),
        (-0.045, -0.115, 0.112, 0.108),
        (-0.20, -0.17, 0.100, 0.100),
        (-0.285, -0.19, 0.105, 0.105),
    ], polymer)
    for side in (-1, 1):
        b.box_x(0.009, 0.18, 0.205, (side * 0.058, -0.15, -0.085), rubber, 0.018)
        for index in range(8):
            z = 0.015 - index * 0.034
            b.tube([
                (side * 0.064, -0.225, z),
                (side * 0.064, -0.155, z - 0.008),
                (side * 0.064, -0.09, z - 0.012),
            ], 0.0025, graphite, 8)
    b.box_y(0.112, 0.10, 0.018, (0.0, -0.19, -0.286), graphite, 0.005)
    b.finalize()
    return pivot


def build_trigger(root, mats):
    pivot = create_empty("SC_TRIGGER", root, (0.0, -0.015, 0.235))
    b = ComponentBuilder("LONGSHOT 7 / precision trigger", pivot)
    steel, graphite = mats["brushed_steel"], mats["graphite"]
    b.prism_x([
        (-0.010, 0.038), (0.018, 0.008), (0.014, -0.022),
        (-0.010, -0.050), (-0.040, -0.058), (-0.048, -0.045),
        (-0.025, -0.018), (-0.004, 0.008),
    ], -0.008, 0.008, steel)
    b.box_y(0.022, 0.034, 0.012, (0.0, -0.032, -0.057), graphite, 0.003)
    b.finalize()
    return pivot


def build_handguard(root, mats):
    pivot = create_empty("SC_HANDGUARD", root)
    b = ComponentBuilder("LONGSHOT 7 / free-float precision fore-end", pivot, bevel=0.0)
    graphite, steel, alloy = mats["graphite"], mats["brushed_steel"], mats["anodized_aluminium"]
    polymer, rubber = mats["reinforced_polymer"], mats["dark_rubber"]

    shell = [
        (-0.092, 0.315), (-0.076, 0.285), (0.076, 0.285),
        (0.094, 0.315), (0.094, 0.525), (0.065, 0.562),
        (-0.065, 0.562), (-0.094, 0.525),
    ]
    b.prism_y(shell, 0.42, 1.405, polymer)
    b.prism_y(
        [(-0.055, 0.548), (-0.043, 0.572), (0.043, 0.572), (0.055, 0.548)],
        0.39, 1.43, graphite,
    )
    # Tapered end ferrules and a floating barrel support collar.
    for y, radius in ((0.47, 0.091), (1.36, 0.096)):
        b.lathe_y([
            (y - 0.018, radius * 0.91, 0.080),
            (y, radius, 0.084),
            (y + 0.018, radius * 0.91, 0.080),
        ], 0.0, 0.425, steel, 40)
    b.box_y(0.15, 0.06, 0.020, (0.0, 1.30, 0.578), alloy, 0.004)

    # Paired recessed M-LOK slots with individual retaining bridges.
    for side in (-1, 1):
        x = side * 0.095
        for row_z in (0.485, 0.365):
            for index in range(9):
                y = 0.55 + index * 0.085
                b.box_x(0.004, 0.048, 0.016, (x, y, row_z), rubber, 0.007)
                b.box_x(0.003, 0.010, 0.020, (x + side * 0.003, y - 0.026, row_z), steel, 0.002)
                b.box_x(0.003, 0.010, 0.020, (x + side * 0.003, y + 0.026, row_z), steel, 0.002)
        # Long shallow side ribs and front indexing blocks.
        b.box_x(0.014, 0.60, 0.026, (side * 0.102, 0.92, 0.425), graphite, 0.005)
        for index in range(13):
            y = 0.62 + index * 0.046
            b.box_x(0.020, 0.016, 0.034, (side * 0.112, y, 0.425), steel, 0.003)
        for y in (0.50, 1.33):
            b.lathe_x(
                [(side * 0.095, 0.007), (side * 0.105, 0.007)],
                y, 0.425, alloy, 16,
            )
    # Lower bipod attachment dovetail.
    b.box_y(0.075, 0.42, 0.024, (0.0, 1.10, 0.270), graphite, 0.004)
    b.box_y(0.060, 0.36, 0.018, (0.0, 1.10, 0.250), steel, 0.003)
    b.finalize()
    return pivot


def build_rail_system(root, mats):
    pivot = create_empty("SC_RAIL_SYSTEM", root)
    b = ComponentBuilder("LONGSHOT 7 / 20 MOA rail system", pivot, bevel=0.0)
    graphite, steel, alloy = mats["graphite"], mats["brushed_steel"], mats["anodized_aluminium"]

    # Continuous canted optic rail over the receiver/action.
    b.prism_y([
        (-0.068, 0.585), (-0.054, 0.625), (0.054, 0.625),
        (0.068, 0.585), (0.058, 0.565), (-0.058, 0.565),
    ], -0.22, 0.67, graphite)
    b.box_y(0.105, 0.82, 0.014, (0.0, 0.22, 0.632), steel, 0.003)
    for index in range(25):
        y = -0.17 + index * 0.034
        b.box_y(0.112, 0.018, 0.018, (0.0, y, 0.647), alloy, 0.002)
        b.box_y(0.072, 0.009, 0.003, (0.0, y, 0.657), graphite, 0.001)
    # Forward accessory rail segments and a short lower datum rail.
    for side in (-1, 1):
        b.box_x(0.014, 0.56, 0.040, (side * 0.105, 0.98, 0.430), graphite, 0.004)
        for index in range(14):
            y = 0.72 + index * 0.040
            b.box_x(0.020, 0.016, 0.046, (side * 0.115, y, 0.430), steel, 0.002)
    b.box_y(0.068, 0.30, 0.018, (0.0, 1.10, 0.245), graphite, 0.003)
    for index in range(8):
        y = 0.98 + index * 0.034
        b.box_y(0.074, 0.014, 0.014, (0.0, y, 0.232), steel, 0.002)
    b.finalize()
    return pivot


def build_barrel(root, mats):
    pivot = create_empty("SC_BARREL", root)
    b = ComponentBuilder("LONGSHOT 7 / heavy fluted precision barrel", pivot)
    steel, graphite, alloy = mats["brushed_steel"], mats["graphite"], mats["anodized_aluminium"]

    b.lathe_y([
        (0.57, 0.052, 0.052), (0.66, 0.047, 0.047),
        (0.82, 0.041, 0.041), (1.12, 0.036, 0.036),
        (1.48, 0.033, 0.033), (1.82, 0.031, 0.031),
        (2.15, 0.030, 0.030), (2.22, 0.033, 0.033),
    ], 0.0, 0.445, steel, 64)
    b.lathe_y([
        (0.60, 0.055, 0.055), (0.625, 0.055, 0.055),
        (0.65, 0.049, 0.049),
    ], 0.0, 0.445, graphite, 48)
    b.lathe_y([
        (0.68, 0.046, 0.046), (0.70, 0.046, 0.046),
    ], 0.0, 0.445, alloy, 48)
    # Eight restrained longitudinal flutes, cut visually into the heavy barrel.
    for index in range(8):
        angle = (2.0 * math.pi * index) / 8.0
        x = math.cos(angle) * 0.0305
        z = 0.445 + math.sin(angle) * 0.0305
        points = [
            (x, 0.88 + step * 0.11, z)
            for step in range(12)
        ]
        b.tube(points, 0.0022, graphite, 8)
    # Precision shoulder and barrel indexing marks.
    for y in (0.78, 0.84, 2.08):
        b.lathe_y([
            (y - 0.004, 0.040, 0.040),
            (y + 0.004, 0.040, 0.040),
        ], 0.0, 0.445, alloy, 48)
    b.finalize()
    return pivot


def build_muzzle_assembly(root, mats):
    pivot = create_empty("SC_MUZZLE_ASSEMBLY", root)
    b = ComponentBuilder("LONGSHOT 7 / multi-port precision muzzle brake", pivot)
    steel, graphite, alloy = mats["brushed_steel"], mats["graphite"], mats["anodized_aluminium"]
    rubber, orange = mats["dark_rubber"], mats["signal_orange"]

    b.lathe_y([
        (2.12, 0.034, 0.034), (2.16, 0.046, 0.046),
        (2.21, 0.056, 0.056), (2.34, 0.054, 0.054),
        (2.39, 0.047, 0.047),
    ], 0.0, 0.445, graphite, 56)
    b.lathe_y([
        (2.18, 0.057, 0.057), (2.195, 0.057, 0.057),
    ], 0.0, 0.445, alloy, 48)
    b.ring_y(2.375, 2.392, 0.049, 0.049, 0.025, 0.025, steel, 48, center_z=0.445)
    b.lathe_y([
        (2.392, 0.024, 0.024), (2.398, 0.024, 0.024),
    ], 0.0, 0.445, rubber, 40)
    # Four pairs of lateral expansion ports with dark recessed liners.
    for side in (-1, 1):
        for y in (2.225, 2.265, 2.305, 2.345):
            b.box_x(0.010, 0.026, 0.018, (side * 0.053, y, 0.445), rubber, 0.005)
            b.box_x(0.004, 0.010, 0.020, (side * 0.057, y, 0.445), steel, 0.002)
    for zsign in (-1, 1):
        for y in (2.24, 2.30, 2.35):
            b.box_y(0.026, 0.024, 0.008, (0.0, y, 0.445 + zsign * 0.053), rubber, 0.003)
    b.lathe_y([
        (2.205, 0.058, 0.058), (2.215, 0.058, 0.058),
    ], 0.0, 0.445, orange, 48)
    b.finalize()
    return pivot


def build_optic(root, mats):
    pivot = create_empty("SC_OPTIC", root, (0.0, 0.045, 0.820))
    b = ComponentBuilder("LONGSHOT 7 / 5-25x50 optical scope", pivot)
    graphite, steel, alloy = mats["graphite"], mats["brushed_steel"], mats["anodized_aluminium"]
    rubber, glass = mats["dark_rubber"], mats["optic_glass"]

    # One-piece 34 mm main tube with stepped objective and ocular bells.
    # Hollow annular shells keep the optical path open from ocular to objective.
    b.ring_y(-0.445, 0.405, 0.034, 0.034, 0.027, 0.027, graphite, 64)
    # Ocular eyepiece and objective bell retaining shoulders are hollow too.
    b.ring_y(-0.505, -0.445, 0.050, 0.050, 0.038, 0.038, steel, 56)
    b.ring_y(0.405, 0.565, 0.068, 0.068, 0.054, 0.054, steel, 64)
    b.ring_y(-0.512, -0.497, 0.049, 0.049, 0.037, 0.037, alloy, 56, center_z=0.0)
    b.ring_y(0.548, 0.565, 0.067, 0.067, 0.052, 0.052, alloy, 64, center_z=0.0)
    # Recessed optical glass discs at both ends; the focal reticle stays unobstructed.
    b.lathe_y([
        (-0.494, 0.038, 0.038), (-0.490, 0.038, 0.038),
    ], 0.0, 0.0, glass, 56)
    b.lathe_y([
        (0.552, 0.053, 0.053), (0.557, 0.053, 0.053),
    ], 0.0, 0.0, glass, 64)
    # Etched crosshair and central ranging reference on the actual optical axis.
    b.prism_y(rounded_rect(0.0032, 0.066, 0.0008), -0.285, -0.283, mats["reticle"])
    b.prism_y(rounded_rect(0.066, 0.0032, 0.0008), -0.285, -0.283, mats["reticle"])
    b.ring_y(-0.287, -0.283, 0.015, 0.015, 0.011, 0.011, mats["reticle"], 32)
    b.lathe_y([
        (-0.289, 0.003, 0.003), (-0.282, 0.003, 0.003),
    ], 0.0, 0.0, mats["reticle"], 16)

    # Elevation, windage and parallax turrets with machined knurling.
    b.tube([(0.0, 0.055, 0.025), (0.0, 0.055, 0.118)], 0.037, graphite, 40)
    b.tube([(0.0, 0.055, 0.105), (0.0, 0.055, 0.133)], 0.039, steel, 40)
    b.tube([(0.0, 0.055, 0.133), (0.0, 0.055, 0.143)], 0.034, alloy, 40)
    for index in range(32):
        angle = (2.0 * math.pi * index) / 32.0
        x = math.cos(angle) * 0.038
        y = 0.055 + math.sin(angle) * 0.038
        b.box_y(0.005, 0.008, 0.013, (x, y, 0.116), steel, 0.001)
    b.tube([(0.055, 0.025, 0.0), (0.125, 0.025, 0.0)], 0.030, graphite, 36)
    b.tube([(0.115, 0.025, 0.0), (0.137, 0.025, 0.0)], 0.031, alloy, 36)
    b.tube([(-0.055, 0.28, 0.0), (-0.122, 0.28, 0.0)], 0.026, graphite, 32)
    b.tube([(-0.112, 0.28, 0.0), (-0.133, 0.28, 0.0)], 0.028, steel, 32)
    # Objective hood lip, ocular focus ring and restrained engraved markings.
    for y in (-0.405, -0.365, 0.39, 0.425):
        b.ring_y(y, y + 0.008, 0.035 if y < 0 else 0.050,
                 0.035 if y < 0 else 0.050, 0.030 if y < 0 else 0.045,
                 0.030 if y < 0 else 0.045, alloy, 48)
    b.finalize()

    zoom = create_empty("SC_SCOPE_ZOOM", root, (0.0, -0.105, 0.820))
    zb = ComponentBuilder("LONGSHOT 7 / variable magnification ring", zoom)
    zb.ring_y(-0.030, 0.030, 0.039, 0.039, 0.030, 0.030, rubber, 48)
    zb.ring_y(-0.022, 0.022, 0.041, 0.041, 0.038, 0.038, steel, 48)
    for index in range(36):
        angle = (2.0 * math.pi * index) / 36.0
        x = math.cos(angle) * 0.040
        z = math.sin(angle) * 0.040
        zb.box_y(0.006, 0.045, 0.006, (x, 0.0, z), alloy, 0.001)
    zb.finalize()
    add_text_marking(
        "LONGSHOT 7 / optic model mark", "LS7  /  5-25x50",
        (0.0, -0.18, 0.037), (math.pi / 2, 0.0, 0.0),
        0.010, mats["weapon_markings"], pivot,
    )
    return pivot, zoom


def build_scope_mounts(root, mats):
    pivot = create_empty("SC_SCOPE_MOUNTS", root)
    b = ComponentBuilder("LONGSHOT 7 / 20 MOA scope mounting assembly", pivot, bevel=0.0)
    graphite, steel, alloy = mats["graphite"], mats["brushed_steel"], mats["anodized_aluminium"]

    for y in (-0.135, 0.225):
        # Recoil-keyed feet bridge the scope rings to the canted top rail.
        foot = [
            (-0.050, 0.625), (-0.042, 0.745),
            (0.042, 0.745), (0.050, 0.625),
        ]
        b.prism_y(foot, y - 0.055, y + 0.055, graphite)
        b.box_y(0.105, 0.13, 0.020, (0.0, y, 0.626), steel, 0.004)
        b.box_y(0.070, 0.045, 0.022, (0.0, y, 0.752), alloy, 0.004)
        b.ring_y(y - 0.030, y + 0.030, 0.056, 0.056, 0.033, 0.033,
                 steel, 56, center_z=0.820)
        # Split upper clamp bridge and paired torque fasteners.
        b.box_y(0.112, 0.070, 0.020, (0.0, y, 0.872), graphite, 0.006)
        for side in (-1, 1):
            b.lathe_x(
                [(side * 0.053, 0.008), (side * 0.061, 0.008), (side * 0.064, 0.006)],
                y, 0.873, alloy, 20,
            )
            b.box_x(0.002, 0.014, 0.002, (side * 0.065, y, 0.873), graphite, 0.0005)
    b.box_y(0.12, 0.43, 0.018, (0.0, 0.045, 0.626), graphite, 0.004)
    b.finalize()
    return pivot


def build_bipod(root, mats):
    pivot = create_empty("SC_BIPOD", root)
    b = ComponentBuilder("LONGSHOT 7 / detachable precision bipod", pivot, bevel=0.0)
    graphite, steel, alloy = mats["graphite"], mats["brushed_steel"], mats["anodized_aluminium"]
    rubber = mats["dark_rubber"]

    b.box_y(0.14, 0.16, 0.055, (0.0, 1.105, 0.305), graphite, 0.010)
    b.box_y(0.18, 0.07, 0.035, (0.0, 1.105, 0.335), steel, 0.008)
    b.lathe_y([
        (1.055, 0.030, 0.030), (1.075, 0.035, 0.035),
        (1.135, 0.035, 0.035), (1.155, 0.030, 0.030),
    ], 0.0, 0.305, alloy, 32)
    b.finalize()

    for side, name in ((-1, "SC_BIPOD_LEFT"), (1, "SC_BIPOD_RIGHT")):
        leg = create_empty(name, pivot, (side * 0.065, 1.105, 0.295))
        lb = ComponentBuilder(f"LONGSHOT 7 / {name.lower()} telescoping leg", leg)
        lb.tube([
            (0.0, 0.0, 0.0), (side * 0.035, 0.055, -0.095),
            (side * 0.075, 0.14, -0.255),
        ], 0.014, graphite, 16)
        lb.tube([
            (side * 0.075, 0.14, -0.245),
            (side * 0.090, 0.17, -0.365),
        ], 0.009, steel, 16)
        lb.tube([
            (side * 0.070, 0.13, -0.255),
            (side * 0.096, 0.17, -0.365),
        ], 0.004, alloy, 10)
        lb.tube([
            (side * 0.090, 0.17, -0.365),
            (side * 0.100, 0.185, -0.390),
        ], 0.019, rubber, 16)
        lb.lathe_x(
            [(side * 0.065, 0.018), (side * 0.082, 0.018)],
            0.06, -0.10, alloy, 24,
        )
        for index in range(4):
            z = -0.28 - index * 0.020
            lb.box_x(0.004, 0.020, 0.004, (side * 0.087, 0.16, z), graphite, 0.001)
        lb.finalize()
    return pivot


def build_magazine(root, mats):
    pivot = create_empty("SC_MAGAZINE", root, (0.0, 0.165, 0.225))
    b = ComponentBuilder("LONGSHOT 7 / detachable 10-round magazine", pivot)
    polymer, graphite, rubber = mats["reinforced_polymer"], mats["graphite"], mats["dark_rubber"]
    steel, alloy = mats["brushed_steel"], mats["anodized_aluminium"]

    b.loft_z([
        (0.035, 0.0, 0.142, 0.104),
        (-0.075, -0.004, 0.138, 0.101),
        (-0.205, -0.012, 0.132, 0.097),
        (-0.325, -0.020, 0.126, 0.094),
        (-0.390, -0.025, 0.130, 0.096),
    ], polymer)
    b.box_z(0.014, 0.32, 0.012, (0.0, -0.012, -0.17), graphite, 0.003)
    for side in (-1, 1):
        b.box_x(0.008, 0.30, 0.245, (side * 0.070, -0.014, -0.165), graphite, 0.012)
        for index in range(7):
            z = -0.075 - index * 0.040
            b.box_x(0.004, 0.026, 0.008, (side * 0.076, -0.018, z), steel, 0.002)
        for index in range(4):
            z = -0.14 - index * 0.048
            b.box_x(0.003, 0.035, 0.018, (side * 0.076, -0.008, z), rubber, 0.005)
    b.box_z(0.135, 0.105, 0.028, (0.0, -0.025, -0.405), rubber, 0.007)
    b.box_z(0.122, 0.095, 0.014, (0.0, -0.025, -0.426), steel, 0.004)
    b.box_z(0.145, 0.09, 0.018, (0.0, 0.0, 0.025), graphite, 0.004)
    for side in (-1, 1):
        b.box_y(0.010, 0.075, 0.014, (side * 0.055, 0.0, 0.032), alloy, 0.003)
    b.finalize()
    return pivot


def build_bolt(root, mats):
    pivot = create_empty("SC_BOLT", root, (0.0, 0.175, 0.500))
    b = ComponentBuilder("LONGSHOT 7 / three-lug bolt body", pivot)
    steel, alloy, graphite = mats["brushed_steel"], mats["anodized_aluminium"], mats["graphite"]

    b.lathe_y([
        (-0.115, 0.026, 0.026), (-0.095, 0.031, 0.031),
        (-0.035, 0.030, 0.030), (0.055, 0.030, 0.030),
        (0.105, 0.028, 0.028),
    ], 0.0, 0.0, steel, 48)
    b.lathe_y([
        (-0.105, 0.036, 0.036), (-0.082, 0.036, 0.036),
    ], 0.0, 0.0, alloy, 48)
    for index in range(3):
        angle = (2.0 * math.pi * index) / 3.0
        x = math.cos(angle) * 0.031
        z = math.sin(angle) * 0.031
        b.box_y(0.020, 0.055, 0.018, (x, 0.080, z), graphite, 0.004)
    b.box_y(0.012, 0.10, 0.010, (0.0, -0.015, 0.034), alloy, 0.002)
    b.finalize()
    return pivot


def build_bolt_handle(root, mats):
    pivot = create_empty("SC_BOLT_HANDLE", root, (0.155, 0.175, 0.500))
    b = ComponentBuilder("LONGSHOT 7 / independent bolt handle", pivot)
    steel, graphite, rubber, alloy = (
        mats["brushed_steel"], mats["graphite"], mats["dark_rubber"], mats["anodized_aluminium"]
    )
    b.tube([
        (0.0, 0.0, 0.0), (0.035, -0.015, 0.005),
        (0.075, -0.035, -0.015), (0.105, -0.050, -0.055),
    ], 0.010, steel, 16)
    b.lathe_x([
        (0.095, 0.017), (0.115, 0.021), (0.145, 0.021),
        (0.165, 0.016), (0.172, 0.012),
    ], -0.052, -0.058, graphite, 32)
    b.lathe_x([
        (0.163, 0.014), (0.174, 0.014),
    ], -0.052, -0.058, rubber, 32)
    b.lathe_x([
        (0.145, 0.022), (0.150, 0.022),
    ], -0.052, -0.058, alloy, 32)
    b.finalize()
    return pivot


def create_clip(obj, name, channels, track_name=None):
    """Create a real NLA strip on one independently animated component.

    Per-object strip names are unique for export; merge_exported_animation_tracks
    later combines their glTF channels into one named clip.
    """
    obj.animation_data_create()
    obj.animation_data.action = None
    bases = {path: getattr(obj, path).copy() for path in channels}
    frames = []
    for path, (axis, keys) in channels.items():
        for frame, offset in keys:
            frames.append(frame)
            bpy.context.scene.frame_set(frame)
            value = bases[path].copy()
            value[axis] += offset
            setattr(obj, path, value)
            obj.keyframe_insert(data_path=path, frame=frame, group=name)
    action = obj.animation_data.action
    if action is None:
        raise RuntimeError(f"{name}: failed to create an action on {obj.name}")
    clip_track_name = track_name or name
    action.name = clip_track_name
    track = obj.animation_data.nla_tracks.new()
    track.name = clip_track_name
    strip = track.strips.new(clip_track_name, int(min(frames)), action)
    strip.name = clip_track_name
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

    root = create_empty("SC_ROOT")
    root.scale = (ROOT_SCALE, ROOT_SCALE, ROOT_SCALE)
    mats = create_materials()

    # Attachment transforms are direct children of SC_ROOT. ADS sits at the
    # ocular centre, exactly on the scope tube's optical axis.
    add_marker("SC_MUZZLE", root, (0.0, 2.425, 0.445))
    add_marker("SC_ADS", root, (0.0, -0.495, 0.820))
    add_marker("SC_EJECT", root, (0.145, 0.175, 0.492))
    add_marker("SC_GRIP", root, (0.0, 0.0, 0.0))

    components = {}
    components["receiver"] = build_receiver(root, mats)
    components["stock"] = build_stock(root, mats)
    components["cheekRest"] = build_cheek_rest(root, mats)
    components["grip"] = build_grip(root, mats)
    components["trigger"] = build_trigger(root, mats)
    components["handguard"] = build_handguard(root, mats)
    components["railSystem"] = build_rail_system(root, mats)
    components["barrel"] = build_barrel(root, mats)
    components["muzzleAssembly"] = build_muzzle_assembly(root, mats)
    optic, zoom = build_optic(root, mats)
    components["optic"] = optic
    components["scopeZoom"] = zoom
    components["scopeMounts"] = build_scope_mounts(root, mats)
    components["bipod"] = build_bipod(root, mats)
    magazine = build_magazine(root, mats)
    bolt = build_bolt(root, mats)
    bolt_handle = build_bolt_handle(root, mats)
    components["magazine"] = magazine
    components["bolt"] = bolt
    components["boltHandle"] = bolt_handle

    # Every clip has keyed channels. Reload animates bolt body, bolt handle and
    # magazine as three independent component pivots.
    create_clip(root, "SC_Idle", {
        "location": (2, ((1, 0.0), (24, 0.0018), (48, 0.0))),
        "rotation_euler": (1, ((1, 0.0), (24, 0.0025), (48, 0.0))),
    })
    create_clip(root, "SC_Fire", {
        "location": (2, ((1, 0.0), (2, -0.018), (4, -0.006), (9, 0.0))),
        "rotation_euler": (0, ((1, 0.0), (2, -0.026), (5, 0.006), (9, 0.0))),
    })
    create_clip(bolt, "SC_Fire", {
        "location": (1, ((1, 0.0), (2, -0.004), (5, 0.0))),
    }, track_name="SC_Fire__SC_BOLT")
    create_clip(bolt_handle, "SC_Fire", {
        "rotation_euler": (1, ((1, 0.0), (2, 0.025), (5, 0.0))),
    }, track_name="SC_Fire__SC_BOLT_HANDLE")

    create_clip(bolt, "SC_Reload", {
        "location": (1, ((1, 0.0), (6, -0.035), (16, -0.165), (27, -0.165),
                         (38, -0.025), (46, 0.0))),
    })
    create_clip(bolt_handle, "SC_Reload", {
        "rotation_euler": (1, ((1, 0.0), (5, 0.58), (16, 0.58), (24, 0.58),
                              (34, 0.0), (46, 0.0))),
        "location": (1, ((1, 0.0), (6, -0.035), (16, -0.165), (27, -0.165),
                         (38, -0.025), (46, 0.0))),
    }, track_name="SC_Reload__SC_BOLT_HANDLE")
    create_clip(magazine, "SC_Reload", {
        "location": (2, ((1, 0.0), (8, -0.055), (17, -0.185), (26, -0.185),
                         (36, -0.045), (44, 0.0))),
        "rotation_euler": (0, ((1, 0.0), (17, 0.075), (26, 0.075), (44, 0.0))),
    }, track_name="SC_Reload__SC_MAGAZINE")

    create_clip(root, "SC_Inspect", {
        "rotation_euler": (0, ((1, 0.0), (12, 0.028), (28, 0.028), (42, 0.0))),
        "location": (1, ((1, 0.0), (12, 0.012), (28, -0.008), (42, 0.0))),
    })
    create_clip(bolt, "SC_Inspect", {
        "location": (1, ((1, 0.0), (12, -0.075), (28, -0.075), (42, 0.0))),
    }, track_name="SC_Inspect__SC_BOLT")
    create_clip(bolt_handle, "SC_Inspect", {
        "rotation_euler": (1, ((1, 0.0), (12, 0.52), (28, 0.52), (42, 0.0))),
        "location": (1, ((1, 0.0), (12, -0.075), (28, -0.075), (42, 0.0))),
    }, track_name="SC_Inspect__SC_BOLT_HANDLE")
    create_clip(zoom, "SC_Inspect", {
        "rotation_euler": (1, ((1, 0.0), (12, 0.20), (28, -0.16), (42, 0.0))),
    }, track_name="SC_Inspect__SC_SCOPE_ZOOM")

    bpy.context.scene.frame_set(1)
    return root, components


def merge_exported_animation_tracks(filepath: Path | str):
    """Merge per-object NLA exports into the four runtime clip names.

    Blender's glTF exporter writes NLA strips from separate objects as separate
    animations. The glTF 2.0 format permits one animation to target many nodes,
    so concatenate their samplers/channels while preserving the shared accessors.
    """
    path = Path(filepath)
    data = path.read_bytes()
    if len(data) < 20:
        raise RuntimeError(f"{path.name}: truncated GLB before animation merge")
    magic, version, _total_length = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF" or version != 2:
        raise RuntimeError(f"{path.name}: invalid GLB header before animation merge")
    json_length, json_type = struct.unpack_from("<II", data, 12)
    if json_type != 0x4E4F534A:
        raise RuntimeError(f"{path.name}: GLB JSON chunk is missing")
    json_start = 20
    json_end = json_start + json_length
    document = json.loads(data[json_start:json_end].decode("utf-8"))
    bin_length, bin_type = struct.unpack_from("<II", data, json_end)
    bin_start = json_end + 8
    binary = data[bin_start:bin_start + bin_length]
    if len(binary) != bin_length or bin_type != 0x004E4942:
        raise RuntimeError(f"{path.name}: GLB binary chunk is truncated or invalid")

    original = document.get("animations", [])
    merged = []
    consumed = set()
    for clip_name in ANIMATION_CLIPS:
        group = [
            item for index, item in enumerate(original)
            if item.get("name") == clip_name
            or str(item.get("name", "")).startswith(clip_name + "__")
        ]
        if not group:
            raise RuntimeError(f"{path.name}: no exported NLA strips found for {clip_name}")
        base = next((item for item in group if item.get("name") == clip_name), group[0])
        combined = {key: value for key, value in base.items()
                    if key not in {"channels", "samplers", "name"}}
        combined["name"] = clip_name
        combined["channels"] = []
        combined["samplers"] = []
        for item in group:
            consumed.add(id(item))
            sampler_offset = len(combined["samplers"])
            combined["samplers"].extend(item.get("samplers", []))
            for channel in item.get("channels", []):
                channel_copy = dict(channel)
                channel_copy["sampler"] = int(channel_copy["sampler"]) + sampler_offset
                combined["channels"].append(channel_copy)
        if not combined["channels"] or not combined["samplers"]:
            raise RuntimeError(f"{clip_name}: merged animation has no channels or samplers")
        merged.append(combined)

    others = [item for item in original if id(item) not in consumed]
    document["animations"] = others + merged
    encoded = json.dumps(document, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    encoded += b" " * ((4 - len(encoded) % 4) % 4)
    total_length = 12 + 8 + len(encoded) + 8 + len(binary)
    rebuilt = (
        struct.pack("<4sII", magic, version, total_length)
        + struct.pack("<II", len(encoded), json_type)
        + encoded
        + struct.pack("<II", len(binary), bin_type)
        + binary
    )
    path.write_bytes(rebuilt)
    return {item["name"]: len(item["channels"]) for item in merged}


REQUIRED_COMPONENT_PIVOTS = (
    "SC_RECEIVER", "SC_BARREL", "SC_STOCK", "SC_CHEEK_REST",
    "SC_OPTIC", "SC_SCOPE_MOUNTS", "SC_BIPOD", "SC_BOLT",
    "SC_BOLT_HANDLE", "SC_MAGAZINE", "SC_TRIGGER",
    "SC_GRIP_ASSEMBLY", "SC_MUZZLE_ASSEMBLY", "SC_RAIL_SYSTEM",
    "SC_HANDGUARD", "SC_SCOPE_ZOOM",
)


def verify_component_contract(document):
    nodes = document.get("nodes", [])
    indices = {node.get("name"): index for index, node in enumerate(nodes) if node.get("name")}
    missing = [name for name in REQUIRED_COMPONENT_PIVOTS if name not in indices]
    if missing:
        raise RuntimeError("Exported GLB is missing Longshot component pivots: " + ", ".join(missing))
    root_index = indices.get("SC_ROOT")
    if root_index is None:
        raise RuntimeError("Exported GLB is missing SC_ROOT")
    root_children = set(nodes[root_index].get("children", []))
    not_direct = [
        name for name in REQUIRED_COMPONENT_PIVOTS
        if indices[name] not in root_children
    ]
    if not_direct:
        raise RuntimeError("Component pivots must be direct children of SC_ROOT: " + ", ".join(not_direct))

    imported = {obj.name: obj for obj in bpy.context.scene.objects}
    empty_components = []
    component_details = []
    for name in REQUIRED_COMPONENT_PIVOTS:
        obj = imported.get(name)
        if obj is None or obj.type != "EMPTY":
            raise RuntimeError(f"{name}: clean re-import did not produce an Empty component pivot")
        mesh_count = sum(child.type == "MESH" for child in obj.children_recursive)
        if mesh_count < 1:
            empty_components.append(name)
        component_details.append({"name": name, "meshDescendants": mesh_count})
    if empty_components:
        raise RuntimeError("Component pivots without independent mesh geometry: " + ", ".join(empty_components))
    return component_details


def verify_animation_channels(document):
    nodes = document.get("nodes", [])
    animations = document.get("animations", [])
    by_name = {}
    for animation in animations:
        by_name.setdefault(animation.get("name"), []).append(animation)
    missing = [name for name in ANIMATION_CLIPS if name not in by_name]
    if missing:
        raise RuntimeError("Exported GLB is missing clips: " + ", ".join(missing))
    if any(len(by_name[name]) != 1 for name in ANIMATION_CLIPS):
        duplicates = [name for name in ANIMATION_CLIPS if len(by_name[name]) != 1]
        raise RuntimeError("Expected one merged glTF animation per clip; duplicates: " + ", ".join(duplicates))

    details = []
    for name in ANIMATION_CLIPS:
        animation = by_name[name][0]
        channels = animation.get("channels", [])
        samplers = animation.get("samplers", [])
        if not channels or not samplers:
            raise RuntimeError(f"{name}: exported animation has no channels or samplers")
        targets = set()
        for channel in channels:
            target_index = channel.get("target", {}).get("node")
            if target_index is not None and 0 <= target_index < len(nodes):
                targets.add(nodes[target_index].get("name", f"node-{target_index}"))
        details.append({
            "name": name,
            "channels": len(channels),
            "samplers": len(samplers),
            "targets": sorted(targets),
        })

    reload_targets = set(next(item for item in details if item["name"] == "SC_Reload")["targets"])
    required_reload_targets = {"SC_BOLT", "SC_BOLT_HANDLE", "SC_MAGAZINE"}
    if not required_reload_targets.issubset(reload_targets):
        raise RuntimeError(
            "SC_Reload must animate independent bolt, bolt handle and magazine pivots; "
            f"found targets: {sorted(reload_targets)}"
        )
    return details


def verify_ads_alignment():
    objects = {obj.name: obj for obj in bpy.context.scene.objects}
    ads = objects.get("SC_ADS")
    optic = objects.get("SC_OPTIC")
    if ads is None or optic is None:
        raise RuntimeError("Clean re-import is missing SC_ADS or SC_OPTIC")
    delta = ads.matrix_world.translation - optic.matrix_world.translation
    if abs(float(delta.x)) > 1e-4 or abs(float(delta.z)) > 1e-4:
        raise RuntimeError("SC_ADS is not centred on the actual optical sighting axis")
    if abs(float(delta.y)) < 0.1:
        raise RuntimeError("SC_ADS must be located at the ocular sightline, not at the scope pivot")
    root = objects["SC_ROOT"]
    axis = root.matrix_world.to_3x3() @ Vector((0.0, 1.0, 0.0))
    axis.normalize()
    return {
        "marker": [float(v) for v in ads.matrix_world.translation],
        "opticPivot": [float(v) for v in optic.matrix_world.translation],
        "offsetFromOpticPivot": [float(v) for v in delta],
        "axis": [float(v) for v in axis],
        "alignment": "SC_ADS is centred on the scope's +Y optical axis at the ocular centre",
    }


def render_targeted_preview(output_path, camera_location, target, *,
                            ortho_scale=None, lens=55, resolution=(1440, 960)):
    scene = shared_render.configure_studio_scene(resolution=resolution, samples=32)
    camera = shared_render._make_camera(
        scene, "SC_LONGSHOT7_REVIEW_CAMERA", camera_location, target,
        ortho_scale=ortho_scale or 1.0, perspective=ortho_scale is None,
    )
    if ortho_scale is None:
        camera.data.lens = float(lens)
    return shared_render._render_camera(scene, camera, Path(output_path), target)


def render_scope_closeup(output_path):
    optic = bpy.data.objects["SC_OPTIC"]
    center = optic.matrix_world.translation.copy()
    offset = Vector((0.19, -0.31, 0.15))
    return render_targeted_preview(
        output_path, center + offset, center,
        ortho_scale=0.255, resolution=(1440, 960),
    )


def render_ads_preview(output_path):
    root = bpy.data.objects["SC_ROOT"]
    ads = bpy.data.objects["SC_ADS"]
    position = ads.matrix_world.translation.copy()
    axis = root.matrix_world.to_3x3() @ Vector((0.0, 1.0, 0.0))
    axis.normalize()
    camera_location = position - axis * 0.085
    target = position + axis * 0.85
    return render_targeted_preview(
        output_path, camera_location, target,
        lens=72, resolution=(1600, 900),
    )


def render_inspection_detail(output_path):
    receiver = bpy.data.objects["SC_RECEIVER"]
    center = receiver.matrix_world.translation.copy()
    offset = Vector((0.36, -0.32, 0.23))
    return render_targeted_preview(
        output_path, center + offset, center,
        ortho_scale=0.52, resolution=(1440, 960),
    )


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(
        description="Generate the definitive SHOTCLASH LONGSHOT 7 precision sniper rifle."
    )
    parser.add_argument("--output-glb", type=Path, default=DEFAULT_GLB)
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--preview-dir", type=Path, default=DEFAULT_PREVIEWS)
    parser.add_argument("--report", type=Path, default=DEFAULT_REPORT)
    parser.add_argument(
        "--replace-existing", action="store_true",
        help="replace the legacy sniper GLB only after staged validation succeeds",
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
        raise RuntimeError(f"Refusing to replace the existing sniper GLB without --replace-existing: {output}")
    if source.exists() and not args.replace_existing:
        raise RuntimeError(f"Refusing to overwrite editable Longshot source without --replace-existing: {source}")

    output.parent.mkdir(parents=True, exist_ok=True)
    source.parent.mkdir(parents=True, exist_ok=True)
    previews.parent.mkdir(parents=True, exist_ok=True)
    report_path.parent.mkdir(parents=True, exist_ok=True)

    stage = Path(tempfile.mkdtemp(prefix=".longshot7-stage-", dir=str(output.parent)))
    staged_glb = stage / output.name
    staged_source = stage / source.name
    staged_previews = stage / "previews"
    staged_previews.mkdir(parents=True, exist_ok=True)

    try:
        root, _components = build_weapon()
        authored = validate_weapon_scene(root, budgets=WEAPON_BUDGETS)
        save_editable_source(staged_source)
        export_glb(root, staged_glb)
        merged_clip_channels = merge_exported_animation_tracks(staged_glb)

        staged_integrity = validate_glb_integrity(staged_glb, WEAPON_BUDGETS)
        imported = reimport_and_validate(staged_glb, budgets=WEAPON_BUDGETS)
        document, _binary = parse_glb(staged_glb)
        component_details = verify_component_contract(document)
        animation_details = verify_animation_channels(document)
        ads_alignment = verify_ads_alignment()

        review_warnings = []
        if imported["triangles"] < 30000:
            warning = (
                f"{imported['triangles']} triangles is below the art-bible 30k rifle review target; "
                "inspect silhouette and visible detail before approval. Do not add meaningless geometry."
            )
            review_warnings.append(warning)
            print("[SHOTCLASH] REVIEW WARNING: " + warning)

        # Render from the cleanly re-imported GLB, never from the authoring scene.
        bpy.context.scene.view_settings.exposure = -0.45
        bounds = imported["bounds"]
        minimum, maximum = bounds["minimum"], bounds["maximum"]
        center = tuple((minimum[i] + maximum[i]) * 0.5 for i in range(3))
        scale = max(bounds["dimensions"]) * 1.12
        inspection = render_inspection_views(
            staged_previews, "shotclash_longshot7",
            target=center, scale=scale, resolution=(1440, 960),
        )
        first_person = render_first_person_preview(
            staged_previews, "shotclash_longshot7", resolution=(1600, 900),
        )
        scope_closeup = render_scope_closeup(
            staged_previews / "shotclash_longshot7_scope-closeup.png"
        )
        ads_preview = render_ads_preview(
            staged_previews / "shotclash_longshot7_ads.png"
        )
        inspection_detail = render_inspection_detail(
            staged_previews / "shotclash_longshot7_inspection.png"
        )
        preview_results = {
            "front": inspection[0],
            "side": inspection[1],
            "top": inspection[2],
            "three-quarter": inspection[3],
            "scope-closeup": scope_closeup,
            "first-person": first_person,
            "ads": ads_preview,
            "inspection": inspection_detail,
        }

        # Promote only after GLB integrity, strict re-import, hierarchy,
        # animation and sightline checks plus every requested preview succeed.
        os.replace(str(staged_glb), str(output))
        os.replace(str(staged_source), str(source))
        previews.mkdir(parents=True, exist_ok=True)
        for preview_file in staged_previews.iterdir():
            if preview_file.is_file():
                os.replace(str(preview_file), str(previews / preview_file.name))
        preview_results = {
            key: previews / Path(preview_path).name
            for key, preview_path in preview_results.items()
        }

        final_integrity = validate_glb_integrity(output, WEAPON_BUDGETS)
        final_entry = build_manifest_entry(output, imported, WEAPON_BUDGETS)
        payload = {
            "schemaVersion": 1,
            "asset": "SHOTCLASH LONGSHOT 7 precision sniper rifle",
            "generator": "tools/blender/weapons/generate_longshot7.py",
            "blenderVersion": bpy.app.version_string,
            "authoringRootScale": ROOT_SCALE,
            "coordinateSystem": {
                "authoring": "Blender Z-up, metres, muzzle +Y",
                "glb": "glTF Y-up, muzzle -Z",
                "origin": "SC_GRIP at SC_ROOT local origin",
            },
            "file": final_entry,
            "authoredValidation": authored,
            "cleanReimportValidation": imported,
            "glbIntegrityBeforePromotion": staged_integrity,
            "glbIntegrity": final_integrity,
            "componentHierarchy": component_details,
            "animationDetails": animation_details,
            "mergedAnimationChannels": merged_clip_channels,
            "adsAlignment": ads_alignment,
            "reviewWarnings": review_warnings,
            "previewFiles": {
                key: str(path.relative_to(ROOT)) if path.is_relative_to(ROOT) else str(path)
                for key, path in preview_results.items()
            },
            "designNotes": [
                "Original precision chassis and adjustable rear stock; not a stretched VX-4.",
                "Heavy fluted precision barrel with a multi-port muzzle brake.",
                "Long-range 5-25x50 optical scope, separate ring mounts and a 20 MOA rail.",
                "Independent bolt body, bolt handle and detachable magazine pivots.",
                "Adjustable cheek rest, ergonomic grip, detachable bipod and separate trigger.",
                "Shared SHOTCLASH PBR palette with packed polymer, rubber and brushed-steel roughness maps.",
            ],
        }
        write_validation_report(report_path, payload)

        print("[SHOTCLASH] LONGSHOT 7 generated and strictly validated")
        print(f"[SHOTCLASH] GLB: {output} ({output.stat().st_size} bytes)")
        print(f"[SHOTCLASH] SHA-256: {final_integrity['sha256']}")
        print(f"[SHOTCLASH] triangles: {imported['triangles']}; mesh objects: {imported['meshObjects']}")
        print(f"[SHOTCLASH] materials: {imported['materialCount']}; textures: {imported['textures']['textureCount']}")
        print("[SHOTCLASH] animations:")
        for clip in animation_details:
            print(f"  - {clip['name']}: {clip['channels']} channels -> {', '.join(clip['targets'])}")
        print(f"[SHOTCLASH] editable source: {source}")
        print(f"[SHOTCLASH] report: {report_path}")
        for name, preview_path in preview_results.items():
            print(f"[SHOTCLASH] preview {name}: {preview_path}")
    finally:
        try:
            for item in stage.iterdir():
                if item.is_file():
                    item.unlink()
                elif item.is_dir():
                    for nested in item.iterdir():
                        if nested.is_file():
                            nested.unlink()
                    item.rmdir()
            stage.rmdir()
        except OSError:
            pass


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"[SHOTCLASH] LONGSHOT 7 generator FAILED: {error}", file=sys.stderr)
        raise SystemExit(1)
