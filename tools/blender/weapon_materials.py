#!/usr/bin/env python3
"""Shared, version-tolerant SHOTCLASH PBR material constructors."""
from __future__ import annotations

import bpy

PALETTE = {
    "graphite": ((0.022, 0.032, 0.040, 1.0), 0.68, 0.34),
    "brushed_steel": ((0.17, 0.20, 0.22, 1.0), 0.82, 0.29),
    "anodized_aluminium": ((0.29, 0.32, 0.34, 1.0), 0.78, 0.31),
    "reinforced_polymer": ((0.028, 0.038, 0.044, 1.0), 0.04, 0.76),
    "dark_rubber": ((0.009, 0.012, 0.014, 1.0), 0.0, 0.91),
    "painted_metal": ((0.035, 0.048, 0.055, 1.0), 0.48, 0.52),
    "coated_metal": ((0.065, 0.078, 0.084, 1.0), 0.72, 0.38),
    "optic_glass": ((0.035, 0.22, 0.27, 1.0), 0.08, 0.12),
    "signal_orange": ((0.78, 0.17, 0.04, 1.0), 0.28, 0.43),
    "weapon_markings": ((0.66, 0.69, 0.68, 1.0), 0.18, 0.56),
    "cartridge_brass": ((0.48, 0.28, 0.08, 1.0), 0.72, 0.31),
}


def _set_socket(shader, names, value):
    for name in names:
        socket = shader.inputs.get(name)
        if socket is not None:
            socket.default_value = value
            return socket
    return None


def make_pbr_material(name: str, color, metallic: float, roughness: float,
                      *, emission: float = 0.0, alpha: float = 1.0,
                      transmission: float = 0.0):
    """Create a Principled BSDF material with Blender 4.2/5.x socket compatibility."""
    material = bpy.data.materials.new(name)
    material.diffuse_color = color
    material.use_nodes = True
    nodes = material.node_tree.nodes
    shader = next((node for node in nodes if node.type == "BSDF_PRINCIPLED"), None)
    if shader is None:
        shader = nodes.new("ShaderNodeBsdfPrincipled")
    _set_socket(shader, ("Base Color",), color)
    _set_socket(shader, ("Metallic",), max(0.0, min(1.0, float(metallic))))
    _set_socket(shader, ("Roughness",), max(0.0, min(1.0, float(roughness))))
    _set_socket(shader, ("Alpha",), max(0.0, min(1.0, float(alpha))))
    _set_socket(shader, ("Transmission Weight", "Transmission"),
                max(0.0, min(1.0, float(transmission))))
    if emission > 0:
        _set_socket(shader, ("Emission Color", "Emission"), color)
        _set_socket(shader, ("Emission Strength",), float(emission))
    if alpha < 1.0:
        if hasattr(material, "surface_render_method"):
            choices = {item.identifier for item in material.bl_rna.properties["surface_render_method"].enum_items}
            if "DITHERED" in choices:
                material.surface_render_method = "DITHERED"
            elif "BLENDED" in choices:
                material.surface_render_method = "BLENDED"
        elif hasattr(material, "blend_method"):
            material.blend_method = "BLEND"
            if hasattr(material, "use_screen_refraction"):
                material.use_screen_refraction = True
    return material


def attach_pbr_texture(material, image, channel: str):
    """Attach an existing Blender image to a Principled PBR channel.

    Supported channels: base_color, metallic, roughness, normal and ao.
    The caller owns image loading/packing; the GLB exporter embeds used images.
    """
    if not material.use_nodes:
        material.use_nodes = True
    tree = material.node_tree
    shader = next((node for node in tree.nodes if node.type == "BSDF_PRINCIPLED"), None)
    if shader is None:
        raise RuntimeError(f"{material.name}: missing Principled BSDF")
    texture = tree.nodes.new("ShaderNodeTexImage")
    texture.image = image
    texture.label = f"SHOTCLASH {channel.replace('_', ' ').title()}"
    texture.location = (-520, -180 * len([n for n in tree.nodes if n.type == "TEX_IMAGE"]))
    if channel == "base_color":
        tree.links.new(texture.outputs["Color"], shader.inputs["Base Color"])
    elif channel in {"metallic", "roughness"}:
        tree.links.new(texture.outputs["Color"], shader.inputs[channel.title()])
        texture.image.colorspace_settings.name = "Non-Color"
    elif channel == "normal":
        texture.image.colorspace_settings.name = "Non-Color"
        normal = tree.nodes.new("ShaderNodeNormalMap")
        normal.location = (-250, -320)
        tree.links.new(texture.outputs["Color"], normal.inputs["Color"])
        tree.links.new(normal.outputs["Normal"], shader.inputs["Normal"])
    elif channel == "ao":
        texture.image.colorspace_settings.name = "Non-Color"
        base = shader.inputs["Base Color"]
        previous = next((link.from_socket for link in tree.links if link.to_socket == base), None)
        multiply = tree.nodes.new("ShaderNodeMixRGB")
        multiply.blend_type = "MULTIPLY"
        multiply.inputs["Fac"].default_value = 1.0
        multiply.location = (-120, -500)
        if previous is not None:
            tree.links.new(previous, multiply.inputs[1])
        else:
            multiply.inputs[1].default_value = base.default_value
        tree.links.new(texture.outputs["Color"], multiply.inputs[2])
        tree.links.new(multiply.outputs["Color"], base)
    else:
        tree.nodes.remove(texture)
        raise ValueError(f"Unsupported PBR texture channel: {channel}")
    return texture


def build_weapon_materials(prefix: str = "SC") -> dict:
    """Return the canonical shared weapon palette plus legacy key aliases."""
    display_names = {
        "graphite": "Graphite alloy",
        "brushed_steel": "Dark brushed steel",
        "anodized_aluminium": "Anodized aluminium",
        "reinforced_polymer": "Reinforced polymer",
        "dark_rubber": "Dark rubber",
        "painted_metal": "Painted metal",
        "coated_metal": "Coated metal",
        "optic_glass": "Optic glass",
        "signal_orange": "Signal orange",
        "weapon_markings": "Weapon markings",
        "cartridge_brass": "Cartridge brass",
    }
    result = {}
    for key, (color, metallic, roughness) in PALETTE.items():
        result[key] = make_pbr_material(
            f"{prefix} / {display_names[key]}", color, metallic, roughness,
            emission=0.018 if key == "signal_orange" else 0.0,
            alpha=0.24 if key == "optic_glass" else 1.0,
            transmission=0.78 if key == "optic_glass" else 0.0,
        )
    # Backwards-compatible keys consumed by generate_weapon_pack.py.
    result.update({
        "steel": result["brushed_steel"],
        "polymer": result["reinforced_polymer"],
        "rubber": result["dark_rubber"],
        "orange": result["signal_orange"],
        "glass": result["optic_glass"],
        "brass": result["cartridge_brass"],
        "shell": make_pbr_material(
            f"{prefix} / Shell polymer", (0.34, 0.035, 0.02, 1), 0.05, 0.62
        ),
    })
    return result
