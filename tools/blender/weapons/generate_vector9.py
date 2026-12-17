#!/usr/bin/env python3
"""Generate the SHOTCLASH VECTOR-9 compact SMG production viewmodel.

Original fictional design: monolithic clamshell receiver, short vented shroud,
compact side-folding stock, curved high-capacity magazine and micro reflex sight.
Author in metres, Blender Z-up, muzzle +Y; SC_GRIP is the root origin.

Run from the repository root with Blender 4.2+:
  blender --background --factory-startup --python tools/blender/weapons/generate_vector9.py -- --replace-existing
"""
from __future__ import annotations

import argparse
import copy
import json
import math
import struct
import os
import random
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
from weapon_pipeline import add_bevel, add_weighted_normals, ensure_uv_map, export_glb, save_editable_source
from weapon_render import render_all_previews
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
DEFAULT_GLB = ROOT / "client/public/assets/weapons/shotclash_smg.glb"
DEFAULT_SOURCE = ROOT / "art-source/weapons/vector9/shotclash_vector9.blend"
DEFAULT_PREVIEWS = ROOT / "art-source/weapons/vector9/previews"
DEFAULT_REPORT = ROOT / "art-source/weapons/vector9/vector9-manifest.json"
VECTOR9_ROOT_SCALE = 0.9
VECTOR9_TRIANGLE_BUDGET = 45000


def rounded_rect(width: float, height: float, chamfer: float = 0.012):
    c = min(chamfer, width * 0.24, height * 0.24)
    return [(-width / 2 + c, -height / 2), (width / 2 - c, -height / 2),
            (width / 2, -height / 2 + c), (width / 2, height / 2 - c),
            (width / 2 - c, height / 2), (-width / 2 + c, height / 2),
            (-width / 2, height / 2 - c), (-width / 2, -height / 2 + c)]


def create_empty(name: str, parent=None, location=(0.0, 0.0, 0.0)):
    obj = bpy.data.objects.new(name, None)
    obj.empty_display_type = "PLAIN_AXES"
    obj.empty_display_size = 0.035
    bpy.context.collection.objects.link(obj)
    obj.parent = parent
    obj.location = location
    return obj


class ComponentBuilder:
    """Accumulate disconnected hard-surface islands into material-specific meshes."""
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
        n = len(profile)
        vertices = [(x, y0, z) for x, z in profile] + [(x, y1, z) for x, z in profile]
        faces = [tuple(range(n)), tuple(range(2 * n - 1, n - 1, -1))]
        faces.extend((i, (i + 1) % n, (i + 1) % n + n, i + n) for i in range(n))
        self._append(material, vertices, faces)

    def hollow_prism_y(self, outer_profile, inner_profile, y0, y1, material):
        if len(outer_profile) != len(inner_profile):
            raise ValueError("Hollow prism profiles must have matching vertex counts")
        n = len(outer_profile)
        vertices = ([(x, y0, z) for x, z in outer_profile] +
                    [(x, y1, z) for x, z in outer_profile] +
                    [(x, y0, z) for x, z in inner_profile] +
                    [(x, y1, z) for x, z in inner_profile])
        faces = []
        for i in range(n):
            j = (i + 1) % n
            faces.append((i, j, n + j, n + i))
            faces.append((2 * n + j, 2 * n + i, 3 * n + i, 3 * n + j))
            faces.append((i, j, 2 * n + j, 2 * n + i))
            faces.append((n + j, n + i, 3 * n + i, 3 * n + j))
        self._append(material, vertices, faces)

    def prism_x(self, profile_yz, x0, x1, material):
        n = len(profile_yz)
        vertices = [(x0, y, z) for y, z in profile_yz] + [(x1, y, z) for y, z in profile_yz]
        faces = [tuple(range(n)), tuple(range(2 * n - 1, n - 1, -1))]
        faces.extend((i, (i + 1) % n, (i + 1) % n + n, i + n) for i in range(n))
        self._append(material, vertices, faces)

    def prism_z(self, profile_xy, z0, z1, material):
        n = len(profile_xy)
        vertices = [(x, y, z0) for x, y in profile_xy] + [(x, y, z1) for x, y in profile_xy]
        faces = [tuple(range(n)), tuple(range(2 * n - 1, n - 1, -1))]
        faces.extend((i, (i + 1) % n, (i + 1) % n + n, i + n) for i in range(n))
        self._append(material, vertices, faces)

    def box_y(self, *args):
        if isinstance(args[0], str):
            _, width, length, height, center, material, *tail = args
        else:
            width, length, height, center, material, *tail = args
        chamfer = tail[0] if tail else 0.006
        x, y, z = center
        self.prism_y([(px + x, pz + z) for px, pz in rounded_rect(width, height, chamfer)],
                     y - length / 2, y + length / 2, material)

    def box_x(self, *args):
        if isinstance(args[0], str):
            _, thickness, length, height, center, material, *tail = args
        else:
            thickness, length, height, center, material, *tail = args
        chamfer = tail[0] if tail else 0.005
        x, y, z = center
        self.prism_x([(py + y, pz + z) for py, pz in rounded_rect(length, height, chamfer)],
                     x - thickness / 2, x + thickness / 2, material)

    def box_z(self, *args):
        if isinstance(args[0], str):
            _, width, length, depth, center, material, *tail = args
        else:
            width, length, depth, center, material, *tail = args
        chamfer = tail[0] if tail else 0.005
        x, y, z = center
        self.prism_z([(px + x, py + y) for px, py in rounded_rect(width, length, chamfer)],
                     z - depth / 2, z + depth / 2, material)

    def lathe_y(self, sections, center_x, center_z, material, segments=32):
        vertices, faces = [], []
        for y, rx, rz in sections:
            for index in range(segments):
                angle = 2.0 * math.pi * index / segments
                vertices.append((center_x + math.cos(angle) * rx,
                                 y, center_z + math.sin(angle) * rz))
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

    def ring_y(self, y0, y1, outer_rx, outer_rz, inner_rx, inner_rz, material, segments=36):
        vertices = []
        for y, rx, rz in ((y0, outer_rx, outer_rz), (y1, outer_rx, outer_rz),
                          (y0, inner_rx, inner_rz), (y1, inner_rx, inner_rz)):
            for index in range(segments):
                angle = 2.0 * math.pi * index / segments
                vertices.append((math.cos(angle) * rx, y, math.sin(angle) * rz))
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

    def lathe_x(self, sections, center_y, center_z, material, segments=24):
        vertices, faces = [], []
        for x, radius in sections:
            for index in range(segments):
                angle = 2.0 * math.pi * index / segments
                vertices.append((x, center_y + math.cos(angle) * radius,
                                 center_z + math.sin(angle) * radius))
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

    def loft_z(self, sections, material):
        """Loft curved magazine/grip sections: (z, center_y, width, depth)."""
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

    def tube(self, points, radius, material, segments=10):
        points = [Vector(point) for point in points]
        if len(points) < 2:
            raise ValueError("Tube requires at least two path points")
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
                vertex = point + radius * (math.cos(angle) * axis_u + math.sin(angle) * axis_v)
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
            obj = bpy.data.objects.new(f"{self.name} / {material_name}", mesh)
            bpy.context.collection.objects.link(obj)
            obj.parent = self.pivot
            obj.location = (0.0, 0.0, 0.0)
            mesh.materials.append(bucket["material"])
            for polygon in mesh.polygons:
                polygon.use_smooth = False
            if self.bevel > 0:
                add_bevel(obj, self.bevel, segments=2, name="VECTOR-9 / precision edge bevel")
            add_weighted_normals(obj, "VECTOR-9 / weighted hard-surface normals")
            ensure_uv_map(obj, margin=0.015)
            created.append(obj)
        return created


def add_marker(name, root, location):
    marker = create_empty(name, root, location)
    marker.empty_display_size = 0.045
    return marker


def make_noise_roughness(name: str, size: int, base: float, amplitude: float, seed: int):
    rng = random.Random(seed)
    image = bpy.data.images.new(name, width=size, height=size, alpha=False, float_buffer=False)
    values = array("f")
    for y in range(size):
        for x in range(size):
            grain = rng.uniform(-amplitude, amplitude)
            broad = math.sin(x * 0.051 + math.sin(y * 0.023)) * amplitude * 0.18
            value = max(0.0, min(1.0, base + grain + broad))
            values.extend((value, value, value, 1.0))
    image.pixels.foreach_set(values)
    image.pack()
    return image


def create_materials():
    mats = build_weapon_materials("SC VECTOR-9")
    polymer_texture = make_noise_roughness(
        "VECTOR-9 / molded polymer micrograin", 256, 0.76, 0.045, 9029
    )
    rubber_texture = make_noise_roughness(
        "VECTOR-9 / pebbled grip rubber", 128, 0.91, 0.035, 9030
    )
    attach_pbr_texture(mats["reinforced_polymer"], polymer_texture, "roughness")
    attach_pbr_texture(mats["dark_rubber"], rubber_texture, "roughness")

    glass = mats["optic_glass"]
    glass.diffuse_color = (0.07, 0.18, 0.21, 0.08)
    shader = next(node for node in glass.node_tree.nodes if node.type == "BSDF_PRINCIPLED")
    shader.inputs["Base Color"].default_value = (0.07, 0.18, 0.21, 0.08)
    shader.inputs["Alpha"].default_value = 0.08
    shader.inputs["Roughness"].default_value = 0.08
    transmission = shader.inputs.get("Transmission Weight") or shader.inputs.get("Transmission")
    if transmission is not None:
        transmission.default_value = 0.92
    if hasattr(glass, "surface_render_method"):
        choices = {item.identifier for item in glass.bl_rna.properties["surface_render_method"].enum_items}
        glass.surface_render_method = "BLENDED" if "BLENDED" in choices else "DITHERED"
    elif hasattr(glass, "blend_method"):
        glass.blend_method = "BLEND"
        if hasattr(glass, "use_screen_refraction"):
            glass.use_screen_refraction = True

    reticle = mats["signal_orange"].copy()
    reticle.name = "SC VECTOR-9 / amber reflex reticle"
    reticle_shader = next(node for node in reticle.node_tree.nodes if node.type == "BSDF_PRINCIPLED")
    reticle_shader.inputs["Base Color"].default_value = (1.0, 0.20, 0.035, 1.0)
    emission_color = reticle_shader.inputs.get("Emission Color") or reticle_shader.inputs.get("Emission")
    if emission_color is not None:
        emission_color.default_value = (1.0, 0.12, 0.02, 1.0)
    emission_strength = reticle_shader.inputs.get("Emission Strength")
    if emission_strength is not None:
        emission_strength.default_value = 1.6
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
    b = ComponentBuilder("VECTOR-9 / monolithic receiver details", pivot, bevel=0.0)
    body = ComponentBuilder("VECTOR-9 / receiver bodywork", pivot, bevel=0.00035)
    graphite, steel, alloy = mats["graphite"], mats["brushed_steel"], mats["anodized_aluminium"]
    polymer, rubber = mats["reinforced_polymer"], mats["dark_rubber"]
    orange, marks = mats["signal_orange"], mats["weapon_markings"]

    # Compact clamshell upper with a stepped dorsal spine and a swept rear shoulder.
    upper = [(-0.096, 0.255), (-0.091, 0.407), (-0.073, 0.454),
             (-0.044, 0.474), (0.052, 0.474), (0.091, 0.438),
             (0.096, 0.302), (0.071, 0.257), (-0.070, 0.235)]
    body.prism_y(upper, -0.275, 0.435, graphite)
    dorsal = [(-0.061, 0.455), (-0.045, 0.482), (0.045, 0.482),
              (0.066, 0.457), (0.057, 0.447), (-0.054, 0.447)]
    body.prism_y(dorsal, -0.205, 0.395, steel)
    body.prism_y([(-0.048, 0.478), (-0.036, 0.493), (0.036, 0.493),
                  (0.048, 0.478)], -0.19, 0.405, graphite)

    # Lower receiver, magwell shoulders and a compact rear hinge block.
    lower = [(-0.087, 0.132), (-0.081, 0.260), (-0.062, 0.292),
             (0.062, 0.292), (0.084, 0.257), (0.082, 0.145),
             (0.055, 0.105), (-0.058, 0.105)]
    body.prism_y(lower, -0.205, 0.285, steel)
    magwell = [(-0.083, 0.115), (-0.076, 0.204), (-0.060, 0.226),
               (0.060, 0.226), (0.076, 0.204), (0.083, 0.115),
               (0.062, 0.086), (-0.062, 0.086)]
    body.prism_y(magwell, -0.305, -0.085, graphite)
    body.prism_y([(-0.10, 0.26), (-0.085, 0.30), (0.085, 0.30), (0.10, 0.26)],
                 -0.265, -0.19, alloy)
    b.box_y("Magazine catch bridge", 0.16, 0.11, 0.026, (0.0, -0.195, 0.084), steel, 0.006)

    # Layered side armor plates with a recessed clamshell seam.
    for side in (-1, 1):
        x = side * 0.096
        panel = [(-0.225, 0.295), (-0.205, 0.405), (-0.16, 0.431),
                 (0.295, 0.425), (0.345, 0.395), (0.345, 0.315),
                 (0.275, 0.282), (-0.16, 0.276)]
        body.prism_x(panel, x, x + side * 0.006, steel)
        body.prism_x([(-0.13, 0.298), (-0.10, 0.386), (0.24, 0.382),
                      (0.285, 0.352), (0.255, 0.314), (-0.10, 0.292)],
                     x + side * 0.007, x + side * 0.009, graphite)
        # Two recessed side cooling channels and their machined shoulders.
        for index in range(3):
            y = -0.015 + index * 0.085
            b.box_x(0.003, 0.052, 0.012, (side * 0.107, y, 0.407), rubber, 0.004)
            b.box_x(0.003, 0.008, 0.018, (side * 0.109, y - 0.03, 0.407), alloy, 0.002)
            b.box_x(0.003, 0.008, 0.018, (side * 0.109, y + 0.03, 0.407), alloy, 0.002)

    # Secondary shell fasteners follow the upper clamshell seam.
    for side in (-1, 1):
        for y, z in ((-0.19, 0.355), (-0.065, 0.355), (0.075, 0.355), (0.225, 0.355)):
            b.lathe_x([(side * 0.108, 0.0045), (side * 0.114, 0.006),
                       (side * 0.117, 0.0045)], y, z, alloy, 24)
            b.box_x(0.0015, 0.007, 0.0015, (side * 0.118, y, z), graphite, 0.0003)

    # Large circular rear bolt-cover gives the receiver a compact SMG-specific side silhouette.
    b.lathe_x([(-0.116, 0.040), (-0.123, 0.052), (-0.129, 0.049),
               (-0.132, 0.036)], -0.205, 0.365, steel, 48)
    b.lathe_x([(-0.132, 0.029), (-0.135, 0.029)], -0.205, 0.365, alloy, 48)
    b.lathe_x([(-0.136, 0.012), (-0.139, 0.012)], -0.205, 0.365, graphite, 32)
    for index in range(8):
        angle = index * 2 * math.pi / 8
        y = -0.205 + math.cos(angle) * 0.043
        z = 0.365 + math.sin(angle) * 0.043
        b.lathe_x([(-0.134, 0.0035), (-0.138, 0.0045)], y, z, alloy, 12)

    # Ejection port on the right side: recessed liner, dark opening and hinged cover.
    b.prism_x([(y + 0.185, z + 0.365) for y, z in rounded_rect(0.145, 0.052, 0.012)],
              0.103, 0.106, rubber)
    b.prism_x([(y + 0.185, z + 0.365) for y, z in rounded_rect(0.119, 0.035, 0.009)],
              0.107, 0.110, steel)
    b.prism_x([(y + 0.185, z + 0.365) for y, z in rounded_rect(0.098, 0.022, 0.006)],
              0.111, 0.114, graphite)
    b.box_x("Ejection port cover", 0.008, 0.15, 0.057, (0.118, 0.185, 0.365), graphite, 0.009)
    b.box_x("Ejection cover hinge", 0.012, 0.038, 0.020, (0.122, 0.105, 0.379), alloy, 0.004)
    b.box_x("Ejection deflector", 0.012, 0.075, 0.033, (0.12, 0.275, 0.326), steel, 0.006)

    # Opposite-side charging track, ambidextrous release controls and selector detents.
    b.prism_x([(y + 0.02, z + 0.405) for y, z in rounded_rect(0.17, 0.025, 0.006)],
              -0.113, -0.116, rubber)
    for side in (-1, 1):
        x = side * 0.111
        b.lathe_x([(x, 0.015), (x + side * 0.008, 0.018), (x + side * 0.014, 0.013)],
                  -0.045, 0.205, alloy, 20)
        b.box_x("Ambidextrous magazine release", 0.012, 0.052, 0.022,
                (side * 0.122, -0.045, 0.205), steel, 0.005)
        b.lathe_x([(side * 0.104, 0.013), (side * 0.116, 0.013), (side * 0.12, 0.010)],
                  -0.11, 0.29, graphite, 16)
        b.box_x("Selector paddle seat", 0.012, 0.050, 0.021,
                (side * 0.122, -0.11, 0.29), steel, 0.005)
        b.box_x("Selector orange witness", 0.003, 0.018, 0.004,
                (side * 0.13, -0.11, 0.29), orange, 0.0015)
        # Recessed fasteners on the receiver side plates.
        for y, z in ((-0.225, 0.31), (-0.16, 0.405), (-0.12, 0.31), (-0.035, 0.405),
                     (0.055, 0.31), (0.145, 0.405), (0.225, 0.31), (0.305, 0.405)):
            b.lathe_x([(side * 0.105, 0.007), (side * 0.112, 0.007),
                       (side * 0.115, 0.005)], y, z, alloy, 16)
            b.box_x(0.0015, 0.008, 0.0015, (side * 0.116, y, z), graphite, 0.0004)

    # Formed trigger guard and the independent ergonomic grip assembly.
    b.tube([(0.0, -0.105, 0.125), (0.0, -0.095, 0.065),
            (0.0, -0.015, 0.047), (0.0, 0.075, 0.055),
            (0.0, 0.105, 0.125)], 0.007, alloy, 12)
    b.box_y("Trigger guard forward lug", 0.028, 0.028, 0.022,
            (0.0, 0.092, 0.12), steel, 0.004)

    grip = ComponentBuilder("VECTOR-9 / swept pistol grip", pivot, bevel=0.0)
    grip.loft_z([(0.015, 0.040, 0.116, 0.105), (-0.075, 0.030, 0.108, 0.098),
                 (-0.185, 0.010, 0.098, 0.092), (-0.275, -0.010, 0.092, 0.088)], polymer)
    for side in (-1, 1):
        grip.box_x(0.008, 0.17, 0.19, (side * 0.054, 0.010, -0.125), rubber, 0.014)
        for index in range(7):
            z = -0.055 - index * 0.029
            grip.tube([(side * 0.060, -0.060, z),
                       (side * 0.060, 0.010, z - 0.012),
                       (side * 0.060, 0.065, z - 0.015)], 0.0025, graphite, 8)
    for side in (-1, 1):
        for index in range(6):
            z = -0.075 - index * 0.029
            grip.tube([(side * 0.061, -0.045, z), (side * 0.061, 0.015, z - 0.018),
                       (side * 0.061, 0.060, z - 0.022)], 0.0018, rubber, 8)
    grip.box_y("Grip heel cap", 0.10, 0.09, 0.018, (0.0, -0.010, -0.278), graphite, 0.004)
    grip.finalize()

    body.finalize()
    b.finalize()
    add_text_marking("VECTOR-9 receiver identity", "SHOTCLASH  /  VECTOR-9",
                     (0.117, 0.18, 0.335), (math.pi / 2, 0.0, math.pi / 2),
                     0.0105, marks, pivot)
    add_text_marking("VECTOR-9 selector legend", "SAFE  /  FIRE",
                     (0.117, -0.11, 0.255), (math.pi / 2, 0.0, math.pi / 2),
                     0.008, marks, pivot)
    return pivot


def build_stock(root, mats):
    pivot = create_empty("SC_STOCK", root, (0.0, -0.19, 0.34))
    b = ComponentBuilder("VECTOR-9 / compact side-folding stock", pivot, bevel=0.0)
    steel, graphite, polymer, rubber, alloy = (mats[k] for k in
        ("brushed_steel", "graphite", "reinforced_polymer", "dark_rubber", "anodized_aluminium"))
    orange = mats["signal_orange"]

    # Short folding hinge, locking collar and two compact skeletal arms.
    b.lathe_x([(-0.105, 0.038), (-0.09, 0.043), (0.09, 0.043), (0.105, 0.038)],
              0.0, 0.0, steel, 32)
    b.lathe_x([(-0.112, 0.026), (-0.105, 0.026)], 0.0, 0.0, alloy, 28)
    b.lathe_x([(0.105, 0.026), (0.112, 0.026)], 0.0, 0.0, alloy, 28)
    for side in (-1, 1):
        b.tube([(side * 0.055, -0.008, 0.0), (side * 0.070, -0.065, 0.035),
                (side * 0.070, -0.135, 0.025)], 0.012, graphite, 10)
        b.tube([(side * 0.055, -0.008, -0.025), (side * 0.066, -0.075, -0.055),
                (side * 0.066, -0.135, -0.045)], 0.010, steel, 10)
        b.lathe_x([(side * 0.065, 0.010), (side * 0.078, 0.010)],
                  -0.075, 0.0, alloy, 16)
        b.box_x(0.010, 0.12, 0.020, (side * 0.072, -0.075, 0.0), polymer, 0.004)

    # Rear bridge and a rubberized recoil pad; compact rather than a long rifle stock.
    b.prism_y([(-0.095, -0.105), (-0.082, 0.075), (-0.055, 0.095),
               (0.055, 0.095), (0.082, 0.075), (0.095, -0.105)], -0.155, -0.13, polymer)
    b.prism_y([(-0.09, -0.10), (-0.075, 0.06), (0.075, 0.06), (0.09, -0.10)],
              -0.178, -0.157, rubber)
    b.box_y("Stock cheek pad", 0.105, 0.13, 0.022, (0.0, -0.075, 0.09), rubber, 0.009)
    b.box_y("Stock cheek pad spine", 0.065, 0.12, 0.008, (0.0, -0.075, 0.105), graphite, 0.003)
    b.box_x("Stock folding latch", 0.018, 0.055, 0.025, (0.12, -0.01, 0.0), alloy, 0.005)
    for side in (-1, 1):
        for y, z in ((-0.02, 0.02), (-0.075, 0.035), (-0.14, 0.015)):
            b.lathe_x([(side * 0.076, 0.004), (side * 0.083, 0.0055),
                       (side * 0.086, 0.004)], y, z, alloy, 20)
    b.lathe_x([(0.112, 0.009), (0.125, 0.009)], -0.01, 0.0, orange, 16)
    for index in range(5):
        y = -0.15 + index * 0.022
        b.box_y("Stock pad traction flute", 0.12, 0.009, 0.003, (0.0, y, -0.06), graphite, 0.001)
    b.finalize()
    return pivot


def build_handguard(root, mats):
    pivot = create_empty("SC_HANDGUARD", root)
    b = ComponentBuilder("VECTOR-9 / forward shroud details", pivot, bevel=0.0)
    body = ComponentBuilder("VECTOR-9 / vented shroud shell", pivot, bevel=0.00035)
    graphite, polymer, steel, alloy, rubber = (mats[k] for k in
        ("graphite", "reinforced_polymer", "brushed_steel", "anodized_aluminium", "dark_rubber"))

    # Short faceted clamshell shroud with a slanted front shoulder.
    shell = [(-0.081, 0.245), (-0.070, 0.214), (0.057, 0.214),
             (0.082, 0.245), (0.082, 0.375), (0.058, 0.402),
             (-0.058, 0.402), (-0.082, 0.375)]
    body.prism_y(shell, 0.355, 0.765, polymer)
    body.prism_y([(-0.050, 0.397), (-0.040, 0.416), (0.040, 0.416),
                  (0.050, 0.397)], 0.33, 0.78, graphite)
    for y, radius in ((0.375, 0.078), (0.745, 0.084)):
        body.lathe_y([(y - 0.012, radius * 0.95, 0.070),
                      (y, radius, 0.073), (y + 0.012, radius * 0.95, 0.070)],
                     0.0, 0.31, steel, 32)

    # Angled recessed cooling windows, framed with slim metal shoulders.
    for side in (-1, 1):
        x = side * 0.083
        for row_z in (0.355, 0.275):
            for index in range(5):
                y = 0.425 + index * 0.062
                tilt = 0.018 if side > 0 else -0.018
                b.box_x(0.003, 0.038, 0.014,
                        (x + side * 0.002, y, row_z + tilt), rubber, 0.005)
                b.box_x(0.003, 0.006, 0.018,
                        (x + side * 0.004, y - 0.022, row_z + tilt), alloy, 0.0015)
                b.box_x(0.003, 0.006, 0.018,
                        (x + side * 0.004, y + 0.022, row_z + tilt), alloy, 0.0015)
                b.box_x(0.003, 0.030, 0.004,
                        (x + side * 0.006, y, row_z + tilt), graphite, 0.001)

        # Short modular side rails, not a full-length rifle handguard.
        b.box_x("Short side accessory bed", 0.014, 0.155, 0.030, (side * 0.094, 0.565, 0.31), graphite, 0.005)
        for index in range(5):
            y = 0.495 + index * 0.034
            b.box_x("Side rail tooth", 0.020, 0.014, 0.038,
                    (side * 0.103, y, 0.31), steel, 0.0025)
        for y in (0.405, 0.49, 0.635, 0.72):
            b.lathe_x([(side * 0.084, 0.007), (side * 0.092, 0.007)],
                      y, 0.31, alloy, 16)

    # Low-profile dorsal rail with individually machined short lugs.
    b.box_y("Short dorsal accessory spine", 0.070, 0.18, 0.014, (0.0, 0.61, 0.421), steel, 0.004)
    for index in range(5):
        y = 0.545 + index * 0.032
        b.box_y("Dorsal accessory lug", 0.074, 0.012, 0.009, (0.0, y, 0.433), steel, 0.002)
    # Compact lower hand-stop and a small front sight tower.
    b.box_y("Integrated hand stop", 0.095, 0.07, 0.040, (0.0, 0.63, 0.187), graphite, 0.008)
    b.box_y("Hand stop grip insert", 0.070, 0.055, 0.012, (0.0, 0.63, 0.162), rubber, 0.004)
    b.prism_y([(-0.027, 0.385), (-0.021, 0.452), (-0.010, 0.465),
               (0.010, 0.465), (0.021, 0.452), (0.027, 0.385)], 0.72, 0.75, steel)
    b.box_y("Protected front sight post", 0.008, 0.016, 0.040, (0.0, 0.735, 0.484), alloy, 0.0015)
    b.box_y("Front sight hood bridge", 0.052, 0.018, 0.009, (0.0, 0.735, 0.505), graphite, 0.002)
    body.finalize()
    b.finalize()
    return pivot


def build_barrel(root, mats):
    pivot = create_empty("SC_BARREL", root)
    b = ComponentBuilder("VECTOR-9 / compact barrel and muzzle", pivot, bevel=0.0)
    steel, graphite, alloy, rubber = (mats[k] for k in
        ("brushed_steel", "graphite", "anodized_aluminium", "dark_rubber"))

    # Short barrel emerging from the shroud, with a visible trunnion and crown.
    b.lathe_y([(0.66, 0.030, 0.030), (0.70, 0.025, 0.025),
               (0.94, 0.021, 0.021), (1.005, 0.022, 0.022)], 0.0, 0.31, steel, 40)
    b.lathe_y([(0.67, 0.039, 0.039), (0.69, 0.040, 0.040),
               (0.72, 0.034, 0.034)], 0.0, 0.31, graphite, 32)
    b.lathe_y([(0.685, 0.043, 0.043), (0.697, 0.043, 0.043)], 0.0, 0.31, alloy, 32)
    # Compact three-stage muzzle sleeve with machined witness rings.
    b.lathe_y([(0.98, 0.028, 0.028), (1.005, 0.035, 0.035),
               (1.065, 0.034, 0.034), (1.082, 0.029, 0.029)], 0.0, 0.31, graphite, 40)
    b.lathe_y([(1.015, 0.036, 0.036), (1.024, 0.036, 0.036)], 0.0, 0.31, alloy, 40)
    b.lathe_y([(1.065, 0.035, 0.035), (1.074, 0.035, 0.035)], 0.0, 0.31, steel, 40)
    # Recessed side and crown ports, with a dark interior and crisp lips.
    for side in (-1, 1):
        for y in (1.025, 1.052):
            b.box_x("Muzzle side relief", 0.008, 0.016, 0.010,
                    (side * 0.032, y, 0.31), rubber, 0.0025)
            b.box_x("Muzzle relief lip", 0.003, 0.019, 0.013,
                    (side * 0.036, y, 0.31), alloy, 0.0015)
    b.box_y("Muzzle top relief", 0.018, 0.020, 0.008, (0.0, 1.043, 0.344), rubber, 0.002)
    b.box_y("Muzzle lower relief", 0.018, 0.020, 0.008, (0.0, 1.043, 0.276), rubber, 0.002)
    # Barrel indexing collar and fine machined witness grooves.
    for y in (0.755, 0.775, 0.795, 0.815):
        b.lathe_y([(y, 0.0225, 0.0225), (y + 0.004, 0.0225, 0.0225)],
                  0.0, 0.31, alloy, 40)
    for y in (0.715, 0.735):
        b.lathe_y([(y, 0.032, 0.032), (y + 0.006, 0.032, 0.032)], 0.0, 0.31, alloy, 32)
    b.finalize()
    return pivot


def build_magazine(root, mats):
    pivot = create_empty("SC_MAGAZINE", root, (0.0, -0.19, 0.18))
    b = ComponentBuilder("VECTOR-9 / curved detachable magazine", pivot, bevel=0.0)
    polymer, graphite, rubber, steel, alloy = (mats[k] for k in
        ("reinforced_polymer", "graphite", "dark_rubber", "brushed_steel", "anodized_aluminium"))

    # Distinctive curved body: the lower half sweeps forward while the top stays compact.
    b.loft_z([(0.015, -0.010, 0.126, 0.096), (-0.075, 0.010, 0.122, 0.093),
              (-0.17, 0.050, 0.116, 0.090), (-0.275, 0.095, 0.108, 0.086),
              (-0.36, 0.135, 0.103, 0.082)], polymer)
    b.box_z("Magazine central spine", 0.012, 0.34, 0.010, (0.0, 0.060, -0.16), graphite, 0.0025)
    for side in (-1, 1):
        b.box_x(0.006, 0.31, 0.25, (side * 0.060, 0.060, -0.16), graphite, 0.012)
        for index in range(7):
            z = -0.070 - index * 0.041
            y = 0.010 + index * 0.012
            b.box_x("Magazine traction rib", 0.008, 0.22, 0.009,
                    (side * 0.066, y, z), rubber, 0.003)
        # Three small recessed witness windows, kept dark and understated.
        for index in range(3):
            z = -0.12 - index * 0.060
            b.box_x("Magazine witness window", 0.003, 0.034, 0.014,
                    (side * 0.067, 0.02 + index * 0.006, z), rubber, 0.004)
        b.lathe_x([(side * 0.055, 0.006), (side * 0.061, 0.006)],
                  0.13, -0.31, alloy, 12)
        for y, z in ((0.005, -0.07), (0.04, -0.18), (0.085, -0.30),
                     (0.09, -0.11), (0.13, -0.23), (0.17, -0.34)):
            b.lathe_x([(side * 0.057, 0.0045), (side * 0.063, 0.006),
                       (side * 0.066, 0.004)], y, z, alloy, 20)
            b.box_x(0.0015, 0.006, 0.0015, (side * 0.067, y, z), graphite, 0.0003)
    b.box_z("Magazine rubber floorplate", 0.116, 0.09, 0.028, (0.0, 0.135, -0.38), rubber, 0.007)
    b.box_z("Magazine floorplate insert", 0.102, 0.08, 0.014, (0.0, 0.135, -0.399), steel, 0.003)
    # Feed lips and locking shoulders remain separate from the receiver.
    for side in (-1, 1):
        b.box_y("Magazine feed lip", 0.009, 0.078, 0.012, (side * 0.050, 0.0, 0.012), alloy, 0.002)
    b.box_z("Magazine top shoulder", 0.132, 0.09, 0.022, (0.0, 0.0, 0.016), graphite, 0.004)
    b.finalize()
    add_text_marking("VECTOR-9 magazine identity", "V9  /  VECTOR",
                     (-0.078, 0.065, -0.19), (math.pi / 2, 0.0, -math.pi / 2),
                     0.010, mats["weapon_markings"], pivot)
    return pivot


def build_bolt(root, mats):
    pivot = create_empty("SC_BOLT", root, (0.0, 0.12, 0.385))
    b = ComponentBuilder("VECTOR-9 / independent bolt carrier", pivot, bevel=0.0)
    steel, alloy, graphite = mats["brushed_steel"], mats["anodized_aluminium"], mats["graphite"]
    b.prism_y([(-0.044, -0.026), (-0.037, 0.028), (0.037, 0.028), (0.044, -0.026)],
              -0.14, 0.14, steel)
    b.box_y("Bolt carrier relief spine", 0.034, 0.18, 0.010, (0.0, 0.0, 0.034), alloy, 0.002)
    for index in range(7):
        y = -0.115 + index * 0.037
        b.box_y("Bolt carrier flute", 0.076, 0.007, 0.005, (0.0, y, 0.030), graphite, 0.001)
    b.lathe_y([(-0.145, 0.018, 0.018), (-0.158, 0.017, 0.017)], 0.0, 0.0, alloy, 24)
    b.finalize()
    return pivot


def build_charging_handle(root, mats):
    pivot = create_empty("SC_CHARGING_HANDLE", root, (-0.105, 0.025, 0.405))
    b = ComponentBuilder("VECTOR-9 / side charging handle", pivot, bevel=0.0)
    steel, graphite, rubber = mats["brushed_steel"], mats["graphite"], mats["dark_rubber"]
    b.box_x("Charging handle stem", 0.018, 0.085, 0.022, (0.025, 0.0, 0.0), steel, 0.004)
    b.box_x("Charging handle wing", 0.022, 0.095, 0.034, (0.074, -0.005, 0.0), graphite, 0.007)
    b.box_x("Charging handle grip pad", 0.014, 0.060, 0.027, (0.087, -0.005, 0.0), rubber, 0.005)
    for index in range(5):
        y = -0.029 + index * 0.012
        b.box_x("Charging handle serration", 0.003, 0.004, 0.019,
                (0.095, y, 0.0), steel, 0.0008)
    b.finalize()
    return pivot


def build_trigger(root, mats):
    pivot = create_empty("SC_TRIGGER", root, (0.0, 0.045, 0.125))
    b = ComponentBuilder("VECTOR-9 / curved trigger", pivot, bevel=0.0)
    steel, graphite = mats["brushed_steel"], mats["graphite"]
    b.tube([(0.0, 0.0, 0.025), (0.0, 0.010, 0.006),
            (0.0, 0.005, -0.022), (0.0, -0.018, -0.044)], 0.007, steel, 12)
    b.box_y("Trigger shoe", 0.021, 0.028, 0.010, (0.0, -0.014, -0.043), graphite, 0.002)
    b.finalize()
    return pivot


def build_safety(root, mats):
    pivot = create_empty("SC_SAFETY", root, (0.12, -0.11, 0.29))
    b = ComponentBuilder("VECTOR-9 / ambidextrous safety selector", pivot, bevel=0.0)
    steel, graphite, orange = mats["brushed_steel"], mats["graphite"], mats["signal_orange"]
    b.lathe_x([(-0.018, 0.014), (0.018, 0.014)], 0.0, 0.0, steel, 20)
    b.box_x("Safety selector paddle", 0.014, 0.055, 0.020, (0.027, 0.0, 0.0), graphite, 0.004)
    b.box_x("Safety orange witness", 0.003, 0.018, 0.004, (0.036, 0.0, 0.0), orange, 0.001)
    b.finalize()
    return pivot


def build_optic(root, mats):
    pivot = create_empty("SC_OPTIC", root, (0.0, 0.12, 0.52))
    b = ComponentBuilder("VECTOR-9 / micro reflex optic", pivot, bevel=0.0)
    graphite, steel, alloy, glass, rubber = (mats[k] for k in
        ("graphite", "brushed_steel", "anodized_aluminium", "optic_glass", "dark_rubber"))

    # Compact dovetail shoe and open rectangular hood: a reflex sight, not a prism scope.
    b.box_y("Reflex optic mounting shoe", 0.105, 0.17, 0.028, (0.0, 0.0, -0.075), steel, 0.006)
    b.box_y("Optic recoil lug", 0.085, 0.035, 0.020, (0.0, -0.01, -0.052), alloy, 0.004)
    hood = [(-0.045, -0.038), (-0.036, -0.050), (0.036, -0.050),
            (0.045, -0.038), (0.045, 0.038), (0.036, 0.050),
            (-0.036, 0.050), (-0.045, 0.038)]
    aperture = [(x * 0.76, z * 0.76) for x, z in hood]
    b.hollow_prism_y(hood, aperture, -0.070, 0.075, graphite)
    for y in (-0.073, 0.076):
        b.ring_y(y - 0.004, y + 0.004, 0.042, 0.046, 0.036, 0.040, alloy, 36)
        b.ring_y(y + 0.005, y + 0.008, 0.036, 0.040, 0.033, 0.037, rubber, 36)
    b.lathe_y([(0.073, 0.034, 0.038), (0.075, 0.034, 0.038)], 0.0, 0.0, glass, 36)

    # Fine reticle and emitter point stay clear of the sight picture.
    b.prism_y(rounded_rect(0.030, 0.0015, 0.0004), -0.018, -0.016, mats["reticle"])
    b.prism_y(rounded_rect(0.0015, 0.030, 0.0004), -0.018, -0.016, mats["reticle"])
    b.lathe_y([(-0.020, 0.0035, 0.0035), (-0.016, 0.0035, 0.0035)],
              0.0, 0.0, mats["reticle"], 16)

    # Small elevation and brightness controls, with knurled dial edges.
    b.lathe_y([(-0.005, 0.060, 0.012), (0.005, 0.060, 0.012)], 0.0, 0.066, steel, 28)
    b.box_y("Optic brightness button", 0.030, 0.020, 0.012, (0.0, 0.0, 0.082), alloy, 0.003)
    b.lathe_x([(-0.071, 0.020), (-0.064, 0.022), (-0.058, 0.018)],
              0.0, 0.0, steel, 24)
    for index in range(10):
        angle = index * 2 * math.pi / 10
        y = math.cos(angle) * 0.024
        z = math.sin(angle) * 0.024
        b.box_x("Optic windage knurl", 0.003, 0.006, 0.006, (-0.072, y, z), graphite, 0.001)
    b.finalize()
    return pivot


def create_clip(obj, name, channels):
    """Create an actual named Action/NLA strip on one independent component pivot."""
    obj.animation_data_create()
    obj.animation_data.action = None
    bases = {path: getattr(obj, path).copy() for path in channels}
    all_frames = []
    for path, (axis, keys) in channels.items():
        for frame, offset in keys:
            all_frames.append(frame)
            bpy.context.scene.frame_set(frame)
            value = bases[path].copy()
            value[axis] += offset
            setattr(obj, path, value)
            obj.keyframe_insert(data_path=path, frame=frame, group=name)
    action = obj.animation_data.action
    if action is None:
        raise RuntimeError(f"{name}: failed to create an Action for {obj.name}")
    action.name = name
    track = obj.animation_data.nla_tracks.new()
    track.name = name
    strip = track.strips.new(name, int(min(all_frames)), action)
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

    root = create_empty("SC_ROOT")
    root.location = (0.0, 0.0, 0.0)
    root.scale = (VECTOR9_ROOT_SCALE, VECTOR9_ROOT_SCALE, VECTOR9_ROOT_SCALE)
    mats = create_materials()

    # Contract markers are independent direct children; SC_GRIP remains exactly zero.
    add_marker("SC_MUZZLE", root, (0.0, 1.07, 0.31))
    add_marker("SC_ADS", root, (0.0, 0.12, 0.52))
    add_marker("SC_EJECT", root, (0.125, 0.185, 0.365))
    add_marker("SC_GRIP", root, (0.0, 0.0, 0.0))

    build_receiver(root, mats)
    stock = build_stock(root, mats)
    build_handguard(root, mats)
    build_barrel(root, mats)
    magazine = build_magazine(root, mats)
    bolt = build_bolt(root, mats)
    charging_handle = build_charging_handle(root, mats)
    trigger = build_trigger(root, mats)
    safety = build_safety(root, mats)
    build_optic(root, mats)

    # Each clip contains real keyframes. Magazine and bolt remain separate pivots.
    create_clip(root, "SC_Idle", {
        "location": (2, ((1, 0.0), (24, 0.0022), (48, 0.0))),
        "rotation_euler": (0, ((1, 0.0), (24, 0.0035), (48, 0.0))),
    })
    create_clip(root, "SC_Fire", {
        "rotation_euler": (0, ((1, 0.0), (2, 0.012), (4, 0.012), (8, 0.0))),
    })
    create_clip(bolt, "SC_Fire", {
        "location": (1, ((1, 0.0), (2, -0.032), (4, -0.032), (8, 0.0))),
    })
    create_clip(trigger, "SC_Fire", {
        "rotation_euler": (0, ((1, 0.0), (2, -0.10), (4, -0.10), (8, 0.0))),
    })
    create_clip(magazine, "SC_Reload", {
        "location": (2, ((1, 0.0), (10, -0.095), (22, -0.105), (34, 0.0))),
        "rotation_euler": (0, ((1, 0.0), (10, 0.08), (22, 0.08), (34, 0.0))),
    })
    create_clip(bolt, "SC_Reload", {
        "location": (1, ((1, 0.0), (8, -0.095), (24, -0.095), (32, 0.0))),
    })
    create_clip(charging_handle, "SC_Inspect", {
        "location": (1, ((1, 0.0), (12, -0.045), (24, -0.045), (36, 0.0))),
    })
    create_clip(safety, "SC_Inspect", {
        "rotation_euler": (1, ((1, 0.0), (12, 0.28), (24, 0.28), (36, 0.0))),
    })
    create_clip(stock, "SC_Inspect", {
        "rotation_euler": (2, ((1, 0.0), (12, 0.04), (24, 0.04), (36, 0.0))),
    })

    bpy.context.scene.frame_set(1)
    return root


def consolidate_named_animations(filepath: Path):
    """Merge Blender's per-object NLA exports into the four contract clip names.

    Blender's glTF exporter suffixes duplicate NLA strip names (.001, .002)
    instead of merging tracks from separate component pivots. A glTF animation
    may legally target multiple nodes, so merge samplers/channels while keeping
    each independently animated node and its accessor references intact.
    """
    data = Path(filepath).read_bytes()
    if len(data) < 20 or data[:4] != b"glTF":
        raise RuntimeError("Cannot consolidate animations in an invalid GLB")
    _, version, declared_length = struct.unpack_from("<4sII", data, 0)
    if version != 2 or declared_length != len(data):
        raise RuntimeError("Cannot consolidate animations: invalid GLB header")
    chunks = []
    offset = 12
    document = None
    for _ in range(2):
        if offset + 8 > len(data):
            raise RuntimeError("Cannot consolidate animations: incomplete GLB chunk")
        length, chunk_type = struct.unpack_from("<II", data, offset)
        offset += 8
        chunk = data[offset:offset + length]
        if len(chunk) != length:
            raise RuntimeError("Cannot consolidate animations: truncated GLB chunk")
        offset += length
        if chunk_type == 0x4E4F534A:
            document = json.loads(chunk.decode("utf-8").rstrip(" \t\r\n\0"))
        chunks.append((chunk_type, chunk))
    if offset != len(data) or document is None:
        raise RuntimeError("Cannot consolidate animations: unsupported GLB chunk layout")

    animations = list(document.get("animations", []))
    merged_counts = {}
    for base_name in ANIMATION_CLIPS:
        indexes = [index for index, animation in enumerate(animations)
                   if animation.get("name") == base_name or
                   str(animation.get("name", "")).startswith(base_name + ".")]
        if not indexes:
            raise RuntimeError(f"Blender export did not produce animation {base_name}")
        merged = {"name": base_name, "samplers": [], "channels": []}
        for index in indexes:
            animation = animations[index]
            sampler_offset = len(merged["samplers"])
            merged["samplers"].extend(copy.deepcopy(animation.get("samplers", [])))
            for channel in animation.get("channels", []):
                copied = copy.deepcopy(channel)
                copied["sampler"] = int(copied["sampler"]) + sampler_offset
                merged["channels"].append(copied)
        first_index = indexes[0]
        animations = [animation for index, animation in enumerate(animations) if index not in indexes]
        animations.insert(first_index, merged)
        merged_counts[base_name] = {"sourceTracks": len(indexes), "channels": len(merged["channels"])}

    document["animations"] = animations
    json_bytes = json.dumps(document, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    json_bytes += b" " * ((4 - len(json_bytes) % 4) % 4)
    rebuilt = []
    for chunk_type, chunk in chunks:
        if chunk_type == 0x4E4F534A:
            chunk = json_bytes
        rebuilt.append(struct.pack("<II", len(chunk), chunk_type) + chunk)
    body = b"".join(rebuilt)
    output = struct.pack("<4sII", b"glTF", 2, 12 + len(body)) + body
    Path(filepath).write_bytes(output)
    return merged_counts


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Generate the SHOTCLASH VECTOR-9 SMG.")
    parser.add_argument("--output-glb", type=Path, default=DEFAULT_GLB)
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--preview-dir", type=Path, default=DEFAULT_PREVIEWS)
    parser.add_argument("--report", type=Path, default=DEFAULT_REPORT)
    parser.add_argument("--replace-existing", action="store_true",
                        help="replace the existing SMG GLB/source/previews after staged validation")
    return parser.parse_args(argv)


def main():
    args = parse_args()
    if bpy.app.version < (4, 2, 0):
        raise RuntimeError(f"Blender 4.2+ is required; found {bpy.app.version_string}")

    output = args.output_glb.expanduser().resolve()
    source = args.source.expanduser().resolve()
    previews = args.preview_dir.expanduser().resolve()
    report_path = args.report.expanduser().resolve()
    if not args.replace_existing:
        protected = [path for path in (output, source, report_path) if path.exists()]
        protected.extend(path for path in previews.glob("*.png") if path.exists())
        if protected:
            raise RuntimeError("Refusing to overwrite existing Vector-9 outputs without --replace-existing: " +
                               ", ".join(str(path) for path in protected))

    output.parent.mkdir(parents=True, exist_ok=True)
    source.parent.mkdir(parents=True, exist_ok=True)
    previews.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix="shotclash-vector9-stage-"))
    staged_glb = stage / output.name
    staged_source = stage / source.name
    staged_previews = stage / "previews"
    staged_report = stage / report_path.name
    staged_previews.mkdir(parents=True, exist_ok=True)

    try:
        root = build_weapon()
        authored = validate_weapon_scene(root, budgets={"triangles": VECTOR9_TRIANGLE_BUDGET})
        save_editable_source(staged_source)
        export_glb(root, staged_glb)
        merged_animation_tracks = consolidate_named_animations(staged_glb)
        integrity = validate_glb_integrity(staged_glb, budgets={"triangles": VECTOR9_TRIANGLE_BUDGET})
        imported = reimport_and_validate(staged_glb, budgets={"triangles": VECTOR9_TRIANGLE_BUDGET})
        document, _ = parse_glb(staged_glb)

        gltf_nodes = {node.get("name"): node for node in document.get("nodes", []) if node.get("name")}
        required_components = (
            "SC_RECEIVER", "SC_BARREL", "SC_HANDGUARD", "SC_STOCK", "SC_MAGAZINE",
            "SC_BOLT", "SC_CHARGING_HANDLE", "SC_TRIGGER", "SC_SAFETY", "SC_OPTIC",
        )
        missing = [name for name in required_components if name not in gltf_nodes]
        if missing:
            raise RuntimeError("Exported GLB is missing component pivots: " + ", ".join(missing))

        animations = {item.get("name"): item for item in document.get("animations", [])}
        for name in ANIMATION_CLIPS:
            animation = animations.get(name)
            if not animation or not animation.get("channels") or not animation.get("samplers"):
                raise RuntimeError(f"Exported GLB clip {name} is empty or missing")

        node_names = [node.get("name") for node in document.get("nodes", [])]
        def clip_targets(name):
            animation = animations[name]
            return {node_names[channel.get("target", {}).get("node", -1)]
                    for channel in animation.get("channels", [])}
        expected_targets = {
            "SC_Idle": {"SC_ROOT"},
            "SC_Fire": {"SC_BOLT", "SC_TRIGGER"},
            "SC_Reload": {"SC_MAGAZINE", "SC_BOLT"},
            "SC_Inspect": {"SC_CHARGING_HANDLE", "SC_SAFETY", "SC_STOCK"},
        }
        for clip_name, required_targets in expected_targets.items():
            missing_targets = required_targets - clip_targets(clip_name)
            if missing_targets:
                raise RuntimeError(f"{clip_name} is missing independent animation targets: " +
                                   ", ".join(sorted(missing_targets)))

        triangles = imported["triangles"]
        review_warnings = []
        if triangles < 25000:
            warning = (f"{triangles} triangles is below the art-bible 25k SMG guidance; "
                       "inspect silhouette and visible detail before approval. Do not add filler geometry.")
            review_warnings.append(warning)
            print(f"[SHOTCLASH] REVIEW WARNING: {warning}")

        # Standardized previews render the clean-scene imported GLB, not the source scene.
        bpy.context.scene.view_settings.exposure = -0.40
        original_make_lights = shared_render._make_lights
        def make_vector9_studio_lights(scene, target, prefix="SC_STUDIO"):
            lights = original_make_lights(scene, target, prefix)
            for light in lights:
                light.data.energy *= 0.74
            return lights
        shared_render._make_lights = make_vector9_studio_lights
        try:
            preview_results = render_all_previews(
                staged_previews, "shotclash_vector9",
                target=(0.0, 0.30, 0.24), scale=1.58, resolution=(1440, 960),
            )
        finally:
            shared_render._make_lights = original_make_lights

        missing_previews = [str(path) for path in preview_results.values()
                            if not path.is_file() or path.stat().st_size < 10000]
        if missing_previews:
            raise RuntimeError("Missing or unexpectedly small standardized previews: " +
                               ", ".join(missing_previews))

        file_entry = build_manifest_entry(staged_glb, imported,
                                          budgets={"triangles": VECTOR9_TRIANGLE_BUDGET})
        payload = {
            "schemaVersion": 1,
            "asset": "SHOTCLASH VECTOR-9 SMG",
            "generator": "tools/blender/weapons/generate_vector9.py",
            "blenderVersion": bpy.app.version_string,
            "coordinateSystem": {
                "authoring": "Blender Z-up, metres, muzzle +Y",
                "glb": "glTF Y-up, muzzle -Z",
                "origin": "SC_GRIP at SC_ROOT local origin",
            },
            "authoringRootScale": VECTOR9_ROOT_SCALE,
            "file": file_entry,
            "authoredValidation": authored,
            "cleanReimportValidation": imported,
            "glbIntegrity": integrity,
            "mergedAnimationTracks": merged_animation_tracks,
            "reviewWarnings": review_warnings,
            "previewFiles": {
                key: str((previews / path.name).relative_to(ROOT)) if (previews / path.name).is_relative_to(ROOT) else str(previews / path.name)
                for key, path in preview_results.items()
            },
            "designNotes": [
                "Original compact monolithic clamshell receiver with swept rear shoulder and side ejection port.",
                "Short vented forward shroud, compact barrel and restrained multi-stage muzzle sleeve.",
                "Curved detachable magazine, side-folding skeletal stock and micro reflex sight.",
                "Independent magazine, bolt, charging handle, trigger and safety pivots.",
                "Shared SHOTCLASH PBR palette with packed polymer and rubber roughness maps.",
            ],
        }
        write_validation_report(staged_report, payload)

        # Promote only after GLB, clean re-import, clips and all previews have passed.
        os.replace(str(staged_glb), str(output))
        os.replace(str(staged_source), str(source))
        for path in preview_results.values():
            os.replace(str(path), str(previews / path.name))
        os.replace(str(staged_report), str(report_path))

        final_integrity = validate_glb_integrity(output, budgets={"triangles": VECTOR9_TRIANGLE_BUDGET})
        if final_integrity["sha256"] != file_entry["sha256"]:
            raise RuntimeError("Promoted GLB SHA-256 does not match staged validation")
        print("[SHOTCLASH] VECTOR-9 SMG generated and strictly validated")
        print(f"[SHOTCLASH] GLB: {output} ({output.stat().st_size} bytes)")
        print(f"[SHOTCLASH] SHA-256: {final_integrity['sha256']}")
        print(f"[SHOTCLASH] triangles: {imported['triangles']}; mesh objects: {imported['meshObjects']}")
        print(f"[SHOTCLASH] materials: {imported['materialCount']}; textures: {imported['textures']['textureCount']}")
        print(f"[SHOTCLASH] animations: {', '.join(imported['animations'])}")
        print(f"[SHOTCLASH] editable source: {source}")
        print(f"[SHOTCLASH] report: {report_path}")
        for name, path in sorted(preview_results.items()):
            final_path = previews / path.name
            print(f"[SHOTCLASH] preview {name}: {final_path}")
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
        print(f"[SHOTCLASH] VECTOR-9 generator FAILED: {error}", file=sys.stderr)
        raise SystemExit(1)
