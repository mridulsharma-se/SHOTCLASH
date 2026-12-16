#!/usr/bin/env python3
"""Shared SHOTCLASH PBR material constructors (Blender 4.2+)."""
from __future__ import annotations

import bpy

PALETTE = {
    "graphite": ((0.022, 0.032, 0.040, 1.0), 0.68, 0.34),
    "brushed_steel": ((0.17, 0.20, 0.22, 1.0), 0.82, 0.29),
    "reinforced_polymer": ((0.028, 0.038, 0.044, 1.0), 0.04, 0.76),
    "dark_rubber": ((0.009, 0.012, 0.014, 1.0), 0.0, 0.91),
    "optic_glass": ((0.035, 0.22, 0.27, 1.0), 0.08, 0.12),
    "signal_orange": ((0.78, 0.17, 0.04, 1.0), 0.28, 0.43),
    "cartridge_brass": ((0.48, 0.28, 0.08, 1.0), 0.72, 0.31),
}


def make_pbr_material(name: str, color, metallic: float, roughness: float,
                      *, emission: float = 0.0, alpha: float = 1.0,
                      transmission: float = 0.0):
    """Create a Principled BSDF material with version-tolerant sockets."""
    material = bpy.data.materials.new(name)
    material.diffuse_color = color
    material.use_nodes = True
    nodes = material.node_tree.nodes
    shader = nodes.get("Principled BSDF")
    if shader is None:
        shader = nodes.new("ShaderNodeBsdfPrincipled")
    inputs = shader.inputs
    inputs["Base Color"].default_value = color
    inputs["Metallic"].default_value = metallic
    inputs["Roughness"].default_value = roughness
    if inputs.get("Alpha"):
        inputs["Alpha"].default_value = alpha
    transmission_socket = inputs.get("Transmission Weight") or inputs.get("Transmission")
    if transmission_socket:
        transmission_socket.default_value = transmission
    emission_color = inputs.get("Emission Color") or inputs.get("Emission")
    if emission_color and emission > 0:
        emission_color.default_value = color
    emission_strength = inputs.get("Emission Strength")
    if emission_strength:
        emission_strength.default_value = emission
    if alpha < 1.0 and hasattr(material, "surface_render_method"):
        material.surface_render_method = "DITHERED"
    return material


def build_weapon_materials(prefix: str = "SC") -> dict:
    """Return the canonical shared weapon material palette."""
    result = {}
    display_names = {
        "graphite": "Graphite alloy", "brushed_steel": "Dark brushed steel",
        "reinforced_polymer": "Reinforced polymer", "dark_rubber": "Dark rubber",
        "optic_glass": "Optic glass", "signal_orange": "Signal orange",
        "cartridge_brass": "Cartridge brass",
    }
    for key, (color, metallic, roughness) in PALETTE.items():
        name = f"{prefix} / {display_names[key]}"
        result[key] = make_pbr_material(
            name, color, metallic, roughness,
            emission=0.018 if key == "signal_orange" else 0.0,
            alpha=0.24 if key == "optic_glass" else 1.0,
            transmission=0.78 if key == "optic_glass" else 0.0,
        )
    # Backwards-compatible keys used by generate_weapon_pack.py.
    result.update({
        "steel": result["brushed_steel"], "polymer": result["reinforced_polymer"],
        "orange": result["signal_orange"], "glass": result["optic_glass"],
        "brass": result["cartridge_brass"],
        "shell": make_pbr_material(f"{prefix} / Shell polymer", (0.34, 0.035, 0.02, 1), 0.05, 0.62),
    })
    return result
