#!/usr/bin/env python3
"""Generate the SHOTCLASH VX-4 CARBINE production viewmodel.

Original fictional weapon design: offset-spine receiver, faceted free-float
handguard, skeletonized adjustable stock and compact prism optic.

Run from the repository root with Blender 4.2.23 or 5.3.1:
  blender --background --factory-startup --python tools/blender/weapons/generate_vx4.py -- \
    --replace-existing

All authored dimensions are metres, Blender Z-up, muzzle +Y. The SC_GRIP
attachment remains at the SC_ROOT origin. Existing outputs are staged, exported,
clean-scene re-imported and strictly validated before atomic promotion.
"""
from __future__ import annotations

import argparse
import json
import math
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
from weapon_render import render_inspection_views, render_material_closeup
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
DEFAULT_GLB = ROOT / "client/public/assets/weapons/shotclash_assault_rifle.glb"
DEFAULT_SOURCE = ROOT / "art-source/weapons/vx4/shotclash_vx4.blend"
DEFAULT_PREVIEWS = ROOT / "art-source/weapons/vx4/previews"
DEFAULT_REPORT = ROOT / "art-source/weapons/vx4/vx4-manifest.json"
# Root scale keeps the exported GLB in real metre dimensions while preserving
# the SC_GRIP origin and all authored axes. At the existing 0.82 runtime scale,
# the muzzle lands at ~1.16 m from the viewmodel origin, matching its fallback.
VX4_ROOT_SCALE = 0.42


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
    """Accumulate detailed disconnected hard-surface islands by PBR material."""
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
        """Extrude a hollow polygonal housing with real inner and outer walls."""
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
            # Outside skin, inner aperture wall, and front/rear annular lips.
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
        chamfer = tail[0] if tail else 0.008
        x, y, z = center
        self.prism_y([(px + x, pz + z) for px, pz in rounded_rect(width, height, chamfer)],
                     y - length / 2, y + length / 2, material)

    def box_x(self, *args):
        if isinstance(args[0], str):
            _, thickness, length, height, center, material, *tail = args
        else:
            thickness, length, height, center, material, *tail = args
        chamfer = tail[0] if tail else 0.006
        x, y, z = center
        self.prism_x([(py + y, pz + z) for py, pz in rounded_rect(length, height, chamfer)],
                     x - thickness / 2, x + thickness / 2, material)

    def box_z(self, *args):
        if isinstance(args[0], str):
            _, width, length, depth, center, material, *tail = args
        else:
            width, length, depth, center, material, *tail = args
        chamfer = tail[0] if tail else 0.006
        x, y, z = center
        self.prism_z([(px + x, py + y) for px, py in rounded_rect(width, length, chamfer)],
                     z - depth / 2, z + depth / 2, material)

    def lathe_y(self, sections, center_x, center_z, material, segments=32):
        vertices, faces = [], []
        for y, rx, rz in sections:
            for index in range(segments):
                angle = 2.0 * math.pi * index / segments
                vertices.append((center_x + math.cos(angle) * rx,
                                 y,
                                 center_z + math.sin(angle) * rz))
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

    def ring_y(self, y0, y1, outer_rx, outer_rz, inner_rx, inner_rz, material, segments=40):
        """Create a real annular lens seat; the centre aperture stays open."""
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

    def loft_z(self, sections, material, segments=10):
        """Loft magazine/grip sections: (z, center_y, width, depth)."""
        vertices, faces = [], []
        for z, center_y, width, depth in sections:
            profile = rounded_rect(width, depth, min(width, depth) * 0.16)
            for x, y in profile:
                vertices.append((x, center_y + y, z))
        rings = len(sections)
        n = len(rounded_rect(1.0, 1.0, 0.16))
        faces.append(tuple(range(n - 1, -1, -1)))
        for ring in range(rings - 1):
            for index in range(n):
                a = ring * n + index
                b = ring * n + (index + 1) % n
                faces.append((a, b, b + n, a + n))
        start = (rings - 1) * n
        faces.append(tuple(start + index for index in range(n)))
        self._append(material, vertices, faces)

    def tube(self, points, radius, material, segments=10):
        points = [Vector(point) for point in points]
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
                add_bevel(obj, self.bevel, segments=2, name="VX-4 / machined edge radii")
            add_weighted_normals(obj, "VX-4 / weighted hard-surface normals")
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
            broad = math.sin(x * 0.047 + math.sin(y * 0.021)) * amplitude * 0.16
            value = max(0.0, min(1.0, base + grain + broad))
            values.extend((value, value, value, 1.0))
    image.pixels.foreach_set(values)
    image.pack()
    return image


def create_materials():
    materials = build_weapon_materials("SC VX-4")
    polymer_texture = make_noise_roughness("VX-4 / molded polymer micrograin roughness", 512, 0.76, 0.035, 4024)
    rubber_texture = make_noise_roughness("VX-4 / pebbled rubber roughness", 256, 0.91, 0.025, 4025)
    attach_pbr_texture(materials["reinforced_polymer"], polymer_texture, "roughness")
    attach_pbr_texture(materials["dark_rubber"], rubber_texture, "roughness")
    glass = materials["optic_glass"]
    glass.diffuse_color = (0.08, 0.20, 0.23, 0.065)
    shader = next(node for node in glass.node_tree.nodes if node.type == "BSDF_PRINCIPLED")
    shader.inputs["Base Color"].default_value = (0.08, 0.20, 0.23, 0.065)
    shader.inputs["Alpha"].default_value = 0.065
    shader.inputs["Roughness"].default_value = 0.075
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
    reticle = materials["signal_orange"].copy()
    reticle.name = "SC VX-4 / amber etched reticle"
    reticle_shader = next(node for node in reticle.node_tree.nodes if node.type == "BSDF_PRINCIPLED")
    reticle_shader.inputs["Base Color"].default_value = (1.0, 0.19, 0.035, 1.0)
    emission_color = reticle_shader.inputs.get("Emission Color") or reticle_shader.inputs.get("Emission")
    if emission_color is not None:
        emission_color.default_value = (1.0, 0.11, 0.015, 1.0)
    emission_strength = reticle_shader.inputs.get("Emission Strength")
    if emission_strength is not None:
        emission_strength.default_value = 2.0
    materials["reticle"] = reticle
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
    pivot = create_empty("SC_RECEIVER", root)
    b = ComponentBuilder("VX-4 / receiver", pivot, bevel=0.00025)
    graphite, steel, alloy = mats["graphite"], mats["brushed_steel"], mats["anodized_aluminium"]
    polymer, rubber, orange, marks = mats["reinforced_polymer"], mats["dark_rubber"], mats["signal_orange"], mats["weapon_markings"]

    # Faceted upper: raised dorsal spine and a stepped, asymmetric receiver shoulder.
    upper = [(-0.105, 0.235), (-0.098, 0.337), (-0.074, 0.378),
             (-0.040, 0.392), (0.073, 0.392), (0.105, 0.355),
             (0.105, 0.252), (0.082, 0.225), (-0.078, 0.225)]
    b.prism_y(upper, -0.115, 0.405, graphite)
    dorsal = [(-0.068, 0.374), (-0.052, 0.401), (0.052, 0.401),
              (0.073, 0.378), (0.066, 0.367), (-0.060, 0.367)]
    b.prism_y(dorsal, -0.065, 0.39, alloy)

    # Lower receiver and flared magwell are separate machined silhouettes.
    lower = [(-0.092, 0.105), (-0.082, 0.232), (-0.060, 0.258),
             (0.060, 0.258), (0.092, 0.224), (0.088, 0.112),
             (0.058, 0.078), (-0.058, 0.078)]
    b.prism_y(lower, -0.105, 0.285, steel)
    magwell = [(-0.096, 0.102), (-0.086, 0.158), (-0.067, 0.176),
               (0.067, 0.176), (0.086, 0.158), (0.096, 0.102),
               (0.075, 0.055), (-0.075, 0.055)]
    b.prism_y(magwell, 0.075, 0.285, graphite)
    b.prism_y([(x, z + 0.09) for x, z in rounded_rect(0.205, 0.018, 0.005)], 0.09, 0.27, alloy)

    # Ejection port, recessed liner and separate cover on the starboard side.
    b.prism_x([(y + 0.17, z + 0.335) for y, z in rounded_rect(0.175, 0.055, 0.018)], 0.104, 0.111, rubber)
    b.prism_x([(y + 0.17, z + 0.335) for y, z in rounded_rect(0.135, 0.034, 0.012)], 0.112, 0.116, steel)
    b.prism_x([(y + 0.17, z + 0.335) for y, z in rounded_rect(0.148, 0.014, 0.006)], 0.117, 0.120, graphite)
    b.box_x("Ejection port cover", 0.008, 0.17, 0.062, (0.122, 0.17, 0.335), graphite, 0.01)
    b.box_x("Ejection cover hinge", 0.012, 0.045, 0.025, (0.124, 0.075, 0.34), alloy, 0.005)
    b.box_x("Ejection port deflector", 0.018, 0.10, 0.045, (0.12, 0.255, 0.285), steel, 0.008)

    # Ambidextrous controls, selector detents, bolt catch and magazine release.
    for side in (-1, 1):
        x = side * 0.108
        b.lathe_x([(x - side * 0.008, 0.018), (x, 0.020), (x + side * 0.008, 0.016)],
                  0.005, 0.175, alloy, 20)
        b.box_x( "Ambi bolt catch", 0.012, 0.072, 0.022,
                 (side * 0.122, -0.012, 0.17), steel, 0.005)
        b.lathe_x([(side * 0.105, 0.014), (side * 0.116, 0.014), (side * 0.12, 0.011)],
                  -0.055, 0.155, graphite, 16)
        b.box_x("Selector paddle", 0.016, 0.058, 0.022,
                 (side * 0.12, -0.075, 0.145), steel, 0.006)
        b.lathe_x([(side * 0.121, 0.004), (side * 0.125, 0.004)],
                  -0.075, 0.145, orange, 12)
        # Receiver screws: turned heads with recessed drive slots.
        for y, z in ((-0.075, 0.285), (0.30, 0.285), (-0.055, 0.12), (0.225, 0.13)):
            b.lathe_x([(side * 0.105, 0.009), (side * 0.113, 0.009), (side * 0.116, 0.006)],
                      y, z, alloy, 16)
            b.box_x(0.0018, 0.011, 0.0018, (side * 0.117, y, z), graphite, 0.0005)

    # Trigger guard is a formed steel loop, not a rectangular primitive.
    b.tube([(0.0, -0.105, 0.105), (0.0, -0.085, 0.052), (0.0, -0.015, 0.038),
            (0.0, 0.085, 0.046), (0.0, 0.12, 0.105)], 0.008, alloy, 12)
    b.box_y("Trigger guard forward lug", 0.035, 0.035, 0.025, (0.0, 0.105, 0.105), steel, 0.006)

    # Ergonomic grip: swept, tapered core with replaceable rubber side panels.
    grip = ComponentBuilder("VX-4 / ergonomic grip", pivot, bevel=0.0)
    grip.loft_z([(0.02, -0.085, 0.125, 0.12), (-0.075, -0.105, 0.116, 0.115),
                 (-0.19, -0.145, 0.104, 0.105), (-0.275, -0.17, 0.095, 0.10)], polymer)
    for side in (-1, 1):
        grip.box_x(0.009, 0.19, 0.20, (side * 0.058, -0.145, -0.145), rubber, 0.018)
        for index in range(6):
            z = -0.075 - index * 0.031
            grip.tube([(side * 0.063, -0.205, z), (side * 0.063, -0.12, z - 0.01),
                       (side * 0.063, -0.07, z - 0.014)], 0.0028, graphite, 8)
    grip.box_y("Grip heel cap", 0.108, 0.11, 0.018, (0.0, -0.16, -0.275), graphite, 0.005)
    grip.finalize()

    # Small restrained identifiers and molded selector pictograms.
    b.finalize()
    add_text_marking("VX-4 receiver serial", "SHOTCLASH  /  VX-4", (0.121, 0.145, 0.285),
                     (math.pi / 2, 0.0, math.pi / 2), 0.015, marks, pivot)
    add_text_marking("VX-4 fire control legend", "SAFE  /  SEMI", (0.118, -0.075, 0.105),
                     (math.pi / 2, 0.0, math.pi / 2), 0.009, marks, pivot)
    return pivot


def build_stock(root, mats):
    pivot = create_empty("SC_STOCK", root)
    b = ComponentBuilder("VX-4 / adjustable stock", pivot, bevel=0.0)
    steel, graphite, polymer, rubber, alloy = (mats[k] for k in
        ("brushed_steel", "graphite", "reinforced_polymer", "dark_rubber", "anodized_aluminium"))

    # Buffer tube and indexed adjustment collar.
    b.lathe_y([(-0.13, 0.038, 0.038), (-0.20, 0.034, 0.034),
               (-0.50, 0.034, 0.034), (-0.56, 0.039, 0.039)], 0.0, 0.285, steel, 32)
    for y in (-0.19, -0.24, -0.29, -0.34, -0.39, -0.44):
        b.lathe_y([(y - 0.004, 0.039, 0.039), (y + 0.004, 0.039, 0.039)], 0.0, 0.285, alloy, 32)

    # Twin skeletal side rails create a distinctive open stock silhouette.
    for side in (-1, 1):
        b.tube([(side * 0.055, -0.23, 0.285), (side * 0.075, -0.38, 0.23),
                (side * 0.082, -0.59, 0.19), (side * 0.078, -0.68, 0.18)], 0.018, graphite, 10)
        b.tube([(side * 0.055, -0.22, 0.31), (side * 0.073, -0.37, 0.345),
                (side * 0.08, -0.56, 0.33)], 0.014, steel, 10)
        b.box_x(0.018, 0.30, 0.045, (side * 0.082, -0.46, 0.26), polymer, 0.012)
        b.lathe_x([(side * 0.078, 0.012), (side * 0.091, 0.012), (side * 0.096, 0.009)],
                  -0.47, 0.255, alloy, 16)
        b.box_x(0.012, 0.08, 0.012, (side * 0.094, -0.46, 0.255), graphite, 0.003)

    # Sculpted cheek riser, recoil pad and rear sling bridge.
    b.prism_y([(-0.09, 0.33), (-0.075, 0.395), (-0.052, 0.414),
               (0.052, 0.414), (0.075, 0.395), (0.09, 0.33)], -0.52, -0.28, polymer)
    b.prism_y([(-0.10, 0.095), (-0.088, 0.28), (-0.07, 0.30),
               (0.07, 0.30), (0.088, 0.28), (0.10, 0.095)], -0.735, -0.69, rubber)
    b.prism_y([(-0.105, 0.10), (-0.094, 0.28), (0.094, 0.28), (0.105, 0.10)], -0.70, -0.685, alloy)
    b.box_y("Stock recoil bridge", 0.16, 0.055, 0.07, (0.0, -0.61, 0.245), graphite, 0.018)
    b.box_y("Cheek riser adjustment rail", 0.12, 0.25, 0.014, (0.0, -0.40, 0.421), steel, 0.004)
    for index in range(5):
        y = -0.49 + index * 0.045
        b.box_y("Cheek riser grip flute", 0.145, 0.012, 0.004, (0.0, y, 0.426), rubber, 0.002)
    for side in (-1, 1):
        b.lathe_x([(side * 0.092, 0.012), (side * 0.103, 0.012)], -0.69, 0.20, steel, 16)
        b.lathe_x([(side * 0.088, 0.010), (side * 0.10, 0.010)], -0.26, 0.285, alloy, 16)
    # QD sling sockets at both rear shoulders.
    for side in (-1, 1):
        b.lathe_x([(side * 0.08, 0.024), (side * 0.095, 0.024), (side * 0.101, 0.018)],
                  -0.58, 0.17, steel, 24)
        b.lathe_x([(side * 0.102, 0.014), (side * 0.106, 0.014)], -0.58, 0.17, rubber, 24)
    b.finalize()
    add_text_marking("VX-4 stock mark", "SC  /  ADAPT", (0.094, -0.45, 0.27),
                     (math.pi / 2, 0.0, math.pi / 2), 0.010, mats["weapon_markings"], pivot)
    return pivot


def build_handguard(root, mats):
    pivot = create_empty("SC_HANDGUARD", root)
    b = ComponentBuilder("VX-4 / faceted handguard", pivot, bevel=0.0)
    graphite, polymer, steel, alloy, rubber = (mats[k] for k in
        ("graphite", "reinforced_polymer", "brushed_steel", "anodized_aluminium", "dark_rubber"))

    # Eight-sided free-float shell with tapered shoulders and a raised dorsal spine.
    shell = [(-0.082, 0.235), (-0.067, 0.207), (0.055, 0.207),
             (0.083, 0.236), (0.083, 0.355), (0.060, 0.391),
             (-0.060, 0.391), (-0.083, 0.355)]
    b.prism_y(shell, 0.345, 1.015, polymer)
    b.prism_y([(-0.047, 0.385), (-0.038, 0.403), (0.038, 0.403),
               (0.047, 0.385)], 0.31, 1.035, graphite)
    # End collars and tapered transition ferrules.
    for y, radius in ((0.36, 0.085), (0.985, 0.086)):
        b.lathe_y([(y - 0.014, radius * 0.95, 0.074), (y, radius, 0.077),
                   (y + 0.014, radius * 0.95, 0.074)], 0.0, 0.30, steel, 32)
    b.box_y("Handguard forward index plate", 0.15, 0.045, 0.018, (0.0, 0.90, 0.405), alloy, 0.005)

    # Deep-looking paired cooling slots with raised protective ribs.
    for side in (-1, 1):
        x = side * 0.0835
        for row_z in (0.352, 0.248):
            for index in range(7):
                y = 0.45 + index * 0.078
                b.prism_x([(py + y, pz + row_z) for py, pz in rounded_rect(0.046, 0.014, 0.006)],
                          x - side * 0.002, x + side * 0.002, rubber)
                # Steel end shoulders frame each recessed heat vent without
                # covering the slot with the separate midline accessory rail.
                b.box_x("Vent slot end lip", 0.003, 0.007, 0.017,
                        (x + side * 0.003, y - 0.023, row_z), steel, 0.0015)
                b.box_x("Vent slot end lip", 0.003, 0.007, 0.017,
                        (x + side * 0.003, y + 0.023, row_z), steel, 0.0015)
        # Side accessory rails and their tooth blocks.
        b.box_x("Side rail spine", 0.016, 0.43, 0.044, (side * 0.094, 0.68, 0.30), graphite, 0.006)
        for index in range(11):
            y = 0.475 + index * 0.039
            b.box_x("Side rail tooth", 0.022, 0.018, 0.052, (side * 0.103, y, 0.30), steel, 0.003)
        # Slender angled handguard reliefs above the vents.
        for index in range(5):
            y = 0.47 + index * 0.105
            b.tube([(side * 0.084, y, 0.365), (side * 0.088, y + 0.032, 0.35)], 0.0025, steel, 8)

    # Continuous top and lower rails with individually machined transverse lugs.
    b.box_y("Dorsal rail bed", 0.108, 0.72, 0.022, (0.0, 0.68, 0.413), steel, 0.005)
    for index in range(19):
        y = 0.335 + index * 0.038
        b.box_y("Dorsal rail lug", 0.112, 0.018, 0.016, (0.0, y, 0.431), steel, 0.003)
        b.box_y("Dorsal lug crown", 0.072, 0.009, 0.003, (0.0, y, 0.440), graphite, 0.001)
    b.box_y("Lower accessory rail bed", 0.074, 0.43, 0.018, (0.0, 0.70, 0.195), graphite, 0.004)
    for index in range(12):
        y = 0.49 + index * 0.036
        b.box_y("Lower rail lug", 0.082, 0.015, 0.014, (0.0, y, 0.179), steel, 0.002)
    # Handguard fasteners and indexing marks.
    for side in (-1, 1):
        for y in (0.39, 0.96):
            b.lathe_x([(side * 0.084, 0.008), (side * 0.093, 0.008)], y, 0.30, alloy, 16)
            b.box_x(0.0015, 0.009, 0.0015, (side * 0.094, y, 0.30), graphite, 0.0004)
    b.finalize()
    return pivot


def build_barrel(root, mats):
    pivot = create_empty("SC_BARREL", root)
    b = ComponentBuilder("VX-4 / barrel and muzzle", pivot, bevel=0.0)
    steel, graphite, alloy, rubber = (mats[k] for k in
        ("brushed_steel", "graphite", "anodized_aluminium", "dark_rubber"))
    # Free-floating precision barrel, gas block, piston tube and concentric collars.
    b.lathe_y([(0.68, 0.033, 0.033), (0.74, 0.028, 0.028),
               (1.18, 0.024, 0.024), (1.34, 0.023, 0.023),
               (1.405, 0.029, 0.029)], 0.0, 0.30, steel, 40)
    b.lathe_y([(0.79, 0.039, 0.039), (0.82, 0.041, 0.041),
               (0.87, 0.036, 0.036)], 0.0, 0.30, graphite, 32)
    b.lathe_y([(0.82, 0.044, 0.044), (0.835, 0.044, 0.044)], 0.0, 0.30, alloy, 32)
    b.lathe_y([(0.85, 0.014, 0.014), (1.10, 0.012, 0.012)], 0.0, 0.357, steel, 24)
    # Low-profile gas block with a faceted cap and two clamp screws.
    gas_profile = [(-0.045, 0.26), (-0.038, 0.34), (-0.024, 0.365),
                   (0.024, 0.365), (0.038, 0.34), (0.045, 0.26)]
    b.prism_y(gas_profile, 0.79, 0.88, graphite)
    b.lathe_y([(0.79, 0.048, 0.048), (0.805, 0.048, 0.048)], 0.0, 0.30, alloy, 28)
    b.lathe_y([(0.865, 0.047, 0.047), (0.88, 0.047, 0.047)], 0.0, 0.30, alloy, 28)
    for side in (-1, 1):
        b.lathe_x([(side * 0.038, 0.009), (side * 0.047, 0.009)], 0.835, 0.30, steel, 16)
    # Crowned multi-port muzzle device: concentric nose and angled side reliefs.
    b.lathe_y([(1.385, 0.031, 0.031), (1.415, 0.043, 0.043),
               (1.515, 0.041, 0.041), (1.545, 0.034, 0.034)], 0.0, 0.30, graphite, 40)
    b.lathe_y([(1.515, 0.043, 0.043), (1.535, 0.043, 0.043)], 0.0, 0.30, alloy, 40)
    b.lathe_y([(1.535, 0.027, 0.027), (1.548, 0.027, 0.027)], 0.0, 0.30, rubber, 32)
    for side in (-1, 1):
        for y in (1.445, 1.485):
            b.box_x("Muzzle side expansion port", 0.012, 0.024, 0.012,
                    (side * 0.037, y, 0.30), rubber, 0.004)
    for zsign in (-1, 1):
        b.box_y("Muzzle top/bottom port", 0.026, 0.035, 0.010,
                (0.0, 1.47, 0.30 + zsign * 0.039), rubber, 0.003)
    # Front sight ears and protected post are kept independent of the optic.
    b.prism_y([(-0.034, 0.355), (-0.026, 0.425), (-0.014, 0.44),
               (0.014, 0.44), (0.026, 0.425), (0.034, 0.355)], 0.91, 0.945, steel)
    b.box_y("Front sight post", 0.009, 0.018, 0.065, (0.0, 0.927, 0.465), alloy, 0.002)
    b.box_y("Front sight hood bridge", 0.065, 0.02, 0.012, (0.0, 0.927, 0.505), graphite, 0.004)
    b.finalize()
    return pivot


def build_magazine(root, mats):
    pivot = create_empty("SC_MAGAZINE", root, (0.0, 0.175, 0.115))
    b = ComponentBuilder("VX-4 / curved magazine", pivot, bevel=0.0)
    polymer, graphite, rubber, steel, alloy = (mats[k] for k in
        ("reinforced_polymer", "graphite", "dark_rubber", "brushed_steel", "anodized_aluminium"))
    b.loft_z([(0.025, 0.0, 0.142, 0.105), (-0.075, -0.004, 0.137, 0.101),
              (-0.19, -0.020, 0.128, 0.096), (-0.31, -0.041, 0.119, 0.091),
              (-0.405, -0.052, 0.122, 0.094)], polymer)
    # Raised spine and side panels follow the magazine's gentle rearward curve.
    b.box_z("Magazine molded spine", 0.012, 0.34, 0.012, (0.0, -0.024, -0.18), graphite, 0.003)
    for side in (-1, 1):
        b.box_x(0.008, 0.30, 0.23, (side * 0.068, -0.025, -0.18), graphite, 0.014)
        for index in range(6):
            z = -0.075 - index * 0.049
            b.box_x(0.006, 0.018, 0.014, (side * 0.073, -0.03 - index * 0.006, z), steel, 0.003)
        # Three recessed witness windows, deliberately dark and understated.
        for index in range(3):
            z = -0.14 - index * 0.055
            b.box_x(0.003, 0.040, 0.016, (side * 0.073, -0.015 - index * 0.006, z), rubber, 0.006)
    b.box_z("Magazine rubber floorplate", 0.135, 0.11, 0.032, (0.0, -0.052, -0.423), rubber, 0.008)
    b.box_z("Magazine floorplate insert", 0.125, 0.10, 0.018, (0.0, -0.052, -0.443), steel, 0.004)
    # Feed lips and top locking shoulders.
    for side in (-1, 1):
        b.box_y("Magazine feed lip", 0.010, 0.082, 0.014, (side * 0.055, 0.0, 0.018), alloy, 0.003)
    b.box_z("Magazine top shoulder", 0.15, 0.10, 0.025, (0.0, 0.0, 0.018), graphite, 0.004)
    b.finalize()
    return pivot


def build_bolt(root, mats):
    pivot = create_empty("SC_BOLT", root, (0.0, 0.16, 0.337))
    b = ComponentBuilder("VX-4 / bolt carrier", pivot, bevel=0.0)
    steel, alloy, graphite = mats["brushed_steel"], mats["anodized_aluminium"], mats["graphite"]
    b.prism_y([(-0.043, -0.027), (-0.037, 0.027), (0.037, 0.027), (0.043, -0.027)],
             -0.105, 0.115, steel)
    b.box_y("Bolt carrier relief spine", 0.036, 0.15, 0.012, (0.0, 0.0, 0.033), alloy, 0.003)
    for index in range(5):
        y = -0.075 + index * 0.038
        b.box_y("Bolt carrier flute", 0.078, 0.008, 0.006, (0.0, y, 0.031), graphite, 0.001)
    b.lathe_y([(-0.11, 0.017, 0.017), (-0.125, 0.016, 0.016)], 0.0, 0.0, alloy, 24)
    b.finalize()
    return pivot


def build_charging_handle(root, mats):
    pivot = create_empty("SC_CHARGING_HANDLE", root, (0.105, -0.045, 0.348))
    b = ComponentBuilder("VX-4 / ambidextrous charging handle", pivot, bevel=0.0)
    steel, graphite, rubber = mats["brushed_steel"], mats["graphite"], mats["dark_rubber"]
    b.box_y("Charging handle stem", 0.025, 0.105, 0.028, (0.0, 0.015, 0.0), steel, 0.006)
    b.box_x("Charging handle wing", 0.024, 0.13, 0.034, (0.065, -0.015, 0.0), graphite, 0.008)
    b.box_x("Charging handle grip pad", 0.014, 0.075, 0.028, (0.079, -0.015, 0.0), rubber, 0.006)
    for index in range(5):
        y = -0.045 + index * 0.014
        b.box_x("Charging handle serration", 0.003, 0.005, 0.020, (0.088, y, 0.0), steel, 0.001)
    b.finalize()
    return pivot


def build_trigger(root, mats):
    pivot = create_empty("SC_TRIGGER", root, (0.0, -0.025, 0.12))
    b = ComponentBuilder("VX-4 / curved trigger", pivot, bevel=0.0)
    steel, graphite = mats["brushed_steel"], mats["graphite"]
    b.tube([(0.0, 0.0, 0.025), (0.0, 0.012, 0.005), (0.0, 0.008, -0.025),
            (0.0, -0.012, -0.052), (0.0, -0.034, -0.061)], 0.008, steel, 12)
    b.box_y("Trigger shoe", 0.024, 0.035, 0.012, (0.0, -0.027, -0.055), graphite, 0.003)
    b.finalize()
    return pivot


def build_optic(root, mats):
    pivot = create_empty("SC_OPTIC", root, (0.0, 0.17, 0.535))
    b = ComponentBuilder("VX-4 / compact prism optic", pivot, bevel=0.0)
    graphite, steel, alloy, glass, rubber = (mats[k] for k in
        ("graphite", "brushed_steel", "anodized_aluminium", "optic_glass", "dark_rubber"))
    # Raised dovetail shoe and compact eight-sided prism housing.
    b.prism_y([(-0.064, -0.112), (-0.052, -0.143), (0.052, -0.143),
               (0.064, -0.112)], -0.12, 0.15, steel)
    b.box_y("Optic recoil lug", 0.105, 0.025, 0.045, (0.0, 0.0, -0.115), alloy, 0.006)
    hood = [(-0.058, -0.045), (-0.043, -0.068), (0.043, -0.068),
            (0.058, -0.045), (0.058, 0.067), (0.043, 0.086),
            (-0.043, 0.086), (-0.058, 0.067)]
    inner_aperture = rounded_rect(0.088, 0.108, 0.014)
    b.hollow_prism_y(hood, inner_aperture, -0.115, 0.145, graphite)
    # Lens seats, recessed optical glass and protective retaining rings.
    for y in (-0.118, 0.148):
        b.ring_y(y - 0.008, y + 0.008, 0.050, 0.056, 0.043, 0.048, alloy, 40)
        b.ring_y(y + 0.009, y + 0.013, 0.043, 0.048, 0.040, 0.045, rubber, 40)
        # Keep the rear aperture open so the etched reticle remains visible
        # in the actual first-person sight picture; the forward objective
        # retains the optical-glass element and reflective coating.
        if y > 0:
            b.lathe_y([(y + 0.014, 0.040, 0.045), (y + 0.016, 0.040, 0.045)], 0.0, 0.0, glass, 40)
    # Subtle etched reticle in the optic's focal plane; independent geometry
    # remains visible in the dedicated ADS inspection camera.
    b.prism_y(rounded_rect(0.064, 0.0024, 0.0007), -0.061, -0.059, mats["reticle"])
    b.prism_y(rounded_rect(0.0024, 0.064, 0.0007), -0.061, -0.059, mats["reticle"])
    b.lathe_y([(-0.062, 0.0042, 0.0042), (-0.058, 0.0042, 0.0042)],
              0.0, 0.0, mats["reticle"], 16)

    # Top elevation turret, side windage dial and fine knurling.
    b.lathe_y([(-0.005, 0.066, 0.015), (0.005, 0.066, 0.015)], 0.0, 0.080, steel, 28)
    b.prism_y([(x, z + 0.098) for x, z in rounded_rect(0.040, 0.014, 0.005)], -0.012, 0.012, alloy)
    # Side dial is a turned X-axis assembly.
    b.lathe_x([(-0.080, 0.030), (-0.072, 0.032), (-0.064, 0.027)], 0.015, 0.0, steel, 28)
    b.lathe_x([(-0.085, 0.022), (-0.080, 0.022)], 0.015, 0.0, alloy, 28)
    for index in range(12):
        angle = index * 2 * math.pi / 12
        y = 0.015 + math.cos(angle) * 0.033
        z = math.sin(angle) * 0.033
        b.box_x("Optic windage knurl", 0.004, 0.007, 0.007, (-0.085, y, z), graphite, 0.001)
    # Rear diopter and front protective ears.
    for side in (-1, 1):
        b.prism_y([(side * 0.046, 0.06), (side * 0.058, 0.05),
                   (side * 0.058, 0.082), (side * 0.046, 0.095)], -0.13, -0.10, steel)
    b.finalize()
    return pivot


def create_clip(obj, name, channels):
    """Create a non-empty named Action/NLA strip on one independent pivot."""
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
        raise RuntimeError(f"{name}: failed to create action on {obj.name}")
    action.name = name
    track = obj.animation_data.nla_tracks.new()
    track.name = name
    strip = track.strips.new(name, int(min(frame for _, keys in channels.values() for frame, _ in keys)), action)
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

    root = create_empty("SC_ROOT")
    root.location = (0.0, 0.0, 0.0)
    root.scale = (VX4_ROOT_SCALE, VX4_ROOT_SCALE, VX4_ROOT_SCALE)
    mats = create_materials()

    # Contract markers are direct children of SC_ROOT. SC_GRIP is exactly zero.
    add_marker("SC_MUZZLE", root, (0.0, 1.565, 0.30))
    add_marker("SC_ADS", root, (0.0, 0.17, 0.535))
    add_marker("SC_EJECT", root, (0.132, 0.17, 0.337))
    add_marker("SC_GRIP", root, (0.0, 0.0, 0.0))

    build_receiver(root, mats)
    build_stock(root, mats)
    build_handguard(root, mats)
    build_barrel(root, mats)
    magazine = build_magazine(root, mats)
    bolt = build_bolt(root, mats)
    charging_handle = build_charging_handle(root, mats)
    build_trigger(root, mats)
    build_optic(root, mats)

    # Real exported clips: each named track owns an independently addressable part.
    create_clip(root, "SC_Idle", {
        "location": (2, ((1, 0.0), (24, 0.0025), (48, 0.0))),
        "rotation_euler": (0, ((1, 0.0), (24, 0.004), (48, 0.0))),
    })
    create_clip(bolt, "SC_Fire", {
        "location": (1, ((1, 0.0), (2, -0.038), (4, -0.038), (8, 0.0))),
    })
    create_clip(magazine, "SC_Reload", {
        "location": (2, ((1, 0.0), (12, -0.115), (22, -0.115), (34, 0.0))),
        "rotation_euler": (0, ((1, 0.0), (12, 0.10), (22, 0.10), (34, 0.0))),
    })
    create_clip(charging_handle, "SC_Inspect", {
        "location": (1, ((1, 0.0), (12, -0.055), (24, -0.055), (36, 0.0))),
    })
    bpy.context.scene.frame_set(1)
    return root


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Generate the definitive SHOTCLASH VX-4 carbine.")
    parser.add_argument("--output-glb", type=Path, default=DEFAULT_GLB)
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--preview-dir", type=Path, default=DEFAULT_PREVIEWS)
    parser.add_argument("--report", type=Path, default=DEFAULT_REPORT)
    parser.add_argument("--replace-existing", action="store_true",
                        help="explicitly replace the existing assault-rifle GLB after staged validation")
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
        raise RuntimeError(f"Refusing to replace existing production GLB without --replace-existing: {output}")
    if source.exists() and not args.replace_existing:
        raise RuntimeError(f"Refusing to overwrite editable VX-4 source without --replace-existing: {source}")

    output.parent.mkdir(parents=True, exist_ok=True)
    source.parent.mkdir(parents=True, exist_ok=True)
    previews.mkdir(parents=True, exist_ok=True)
    report_path.parent.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix="shotclash-vx4-stage-"))
    staged_glb = stage / output.name
    staged_source = stage / source.name

    try:
        root = build_weapon()
        authored = validate_weapon_scene(root)
        save_editable_source(staged_source)
        export_glb(root, staged_glb)
        glb_integrity = validate_glb_integrity(staged_glb)
        imported = reimport_and_validate(staged_glb)
        document, _ = parse_glb(staged_glb)
        gltf_nodes = {node.get("name"): node for node in document.get("nodes", []) if node.get("name")}
        required_components = ("SC_RECEIVER", "SC_BARREL", "SC_HANDGUARD", "SC_STOCK",
                               "SC_MAGAZINE", "SC_BOLT", "SC_CHARGING_HANDLE", "SC_TRIGGER", "SC_OPTIC")
        missing_components = [name for name in required_components if name not in gltf_nodes]
        if missing_components:
            raise RuntimeError("Exported GLB missing component pivots: " + ", ".join(missing_components))
        for name in ANIMATION_CLIPS:
            animation = next((item for item in document.get("animations", []) if item.get("name") == name), None)
            if animation is None or not animation.get("channels") or not animation.get("samplers"):
                raise RuntimeError(f"Exported GLB clip {name} is empty or missing")
        review_warnings = []
        if imported["triangles"] < 30000:
            warning = (
                f"{imported['triangles']} triangles is below the art-bible 30k rifle "
                "guidance; inspect silhouette and visible detail before approval. "
                "Do not add geometry solely to reach the advisory range."
            )
            review_warnings.append(warning)
            print(f"[SHOTCLASH] REVIEW WARNING: {warning}")

        # All preview renders use the clean-scene imported GLB, never the source scene.
        # The shared neutral studio uses strong area lights to reveal machined edges;
        # a small VX-4-only exposure trim keeps graphite and polymer dark while
        # preserving controlled steel highlights in the final inspection images.
        bpy.context.scene.view_settings.exposure = -0.65
        # Keep the art-bible palette intact in the GLB, but reduce the shared
        # renderer's studio-light energy for VX-4 inspection images so graphite
        # alloy and polymer remain visibly darker than the machined steel.
        original_make_lights = shared_render._make_lights

        def make_vx4_studio_lights(scene, target, prefix="SC_STUDIO"):
            lights = original_make_lights(scene, target, prefix)
            for light in lights:
                light.data.energy *= 0.70
            return lights

        shared_render._make_lights = make_vx4_studio_lights
        try:
            inspection = render_inspection_views(
                previews, "shotclash_vx4", target=(0.0, 0.1806, 0.1218), scale=1.1004,
                resolution=(1440, 960),
            )
            material_closeup = render_material_closeup(
                previews, "shotclash_vx4", target=(0.0, 0.1764, 0.126),
                scale=0.399, resolution=(1440, 960),
            )
        finally:
            shared_render._make_lights = original_make_lights
        preview_results = {
            "front": inspection[0],
            "side": inspection[1],
            "top": inspection[2],
            "three-quarter": inspection[3],
            "material-closeup": material_closeup,
            # Runtime camera studies are generated by the VX-4 Playwright test,
            # which uses the real loader, weaponViewmodels offsets and ADS state.
            "first-person": previews / "shotclash_vx4_first-person.png",
            "ads": previews / "shotclash_vx4_ads.png",
        }

        # Promote only after the exported GLB has passed strict re-import validation.
        os.replace(str(staged_glb), str(output))
        os.replace(str(staged_source), str(source))
        final_integrity = validate_glb_integrity(output)
        final_entry = build_manifest_entry(output, imported)
        payload = {
            "schemaVersion": 1,
            "asset": "SHOTCLASH VX-4 CARBINE",
            "generator": "tools/blender/weapons/generate_vx4.py",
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
            "authoringRootScale": VX4_ROOT_SCALE,
            "previewFiles": {key: str(path.relative_to(ROOT)) if path.is_relative_to(ROOT) else str(path)
                             for key, path in preview_results.items()},
            "designNotes": [
                "Original fictional offset-spine receiver and faceted free-float handguard.",
                "Skeletonized adjustable stock, swept ergonomic grip and curved detachable magazine.",
                "Compact prism optic with embedded optical glass and restrained signal-orange witness marks.",
                "Shared SHOTCLASH PBR palette and generated polymer/rubber roughness maps.",
            ],
        }
        write_validation_report(report_path, payload)
        print("[SHOTCLASH] VX-4 CARBINE generated and validated")
        print(f"[SHOTCLASH] GLB: {output} ({output.stat().st_size} bytes)")
        print(f"[SHOTCLASH] SHA-256: {final_integrity['sha256']}")
        print(f"[SHOTCLASH] triangles: {imported['triangles']}; mesh objects: {imported['meshObjects']}")
        print(f"[SHOTCLASH] materials: {imported['materialCount']}; textures: {imported['textures']['textureCount']}")
        print(f"[SHOTCLASH] animations: {', '.join(imported['animations'])}")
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
        print(f"[SHOTCLASH] VX-4 generator FAILED: {error}", file=sys.stderr)
        raise SystemExit(1)
