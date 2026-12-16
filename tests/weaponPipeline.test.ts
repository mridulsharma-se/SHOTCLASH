import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("SHOTCLASH Blender weapon pipeline contract", () => {
  const pipeline = read("tools/blender/weapon_pipeline.py");
  const materials = read("tools/blender/weapon_materials.py");
  const generator = read("tools/blender/generate_weapon_pack.py");
  const contract = read("docs/art/weapon-glb-contract.md");

  it("declares all required attachment nodes and animation clips", () => {
    for (const node of ["SC_ROOT", "SC_MUZZLE", "SC_ADS", "SC_EJECT", "SC_GRIP"]) {
      expect(pipeline).toContain(`"${node}"`);
      expect(contract).toContain(`\`${node}\``);
    }
    for (const clip of ["SC_Idle", "SC_Fire", "SC_Reload", "SC_Inspect"]) {
      expect(pipeline).toContain(`"${clip}"`);
      expect(generator).toContain(`"${clip}"`);
    }
  });

  it("provides shared PBR, bevel and weighted-normal constructors", () => {
    expect(materials).toContain("def make_pbr_material");
    expect(materials).toContain("def build_weapon_materials");
    expect(pipeline).toContain("def add_bevel");
    expect(pipeline).toContain("def add_weighted_normals");
  });

  it("validates UVs, topology, attachments, animations, textures and budgets", () => {
    for (const fn of ["validate_uvs", "validate_mesh_topology", "validate_attachment_nodes",
      "validate_animation_clips", "validate_texture_budgets", "validate_weapon_scene",
      "reimport_and_validate", "sha256_file", "render_inspection_views"]) {
      expect(pipeline).toContain(`def ${fn}`);
    }
    for (const view of ["front", "side", "top", "three-quarter"]) expect(pipeline).toContain(view);
  });

  it("keeps geometry objects separate and refuses accidental asset replacement", () => {
    expect(generator).toContain("obj.parent = root");
    expect(generator).not.toContain("bpy.ops.object.join()");
    expect(generator).toContain("Refusing to overwrite existing weapon asset");
    expect(generator).toContain("--overwrite");
  });

  it("documents Z-up, +Y muzzle, -Z runtime forward and grip-origin requirements", () => {
    expect(contract).toContain("Blender +Y");
    expect(contract).toContain("Three.js -Z");
    expect(contract).toContain("zero local translation");
    expect(contract).toContain("independent animation channels");
  });
});
