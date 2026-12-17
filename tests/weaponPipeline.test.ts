import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("SHOTCLASH Blender weapon pipeline contract", () => {
  const pipeline = read("tools/blender/weapon_pipeline.py");
  const materials = read("tools/blender/weapon_materials.py");
  const validation = read("tools/blender/weapon_validation.py");
  const rendering = read("tools/blender/weapon_render.py");
  const generator = read("tools/blender/generate_weapon_pack.py");
  const contract = read("docs/art/weapon-glb-contract.md");
  const readme = read("tools/blender/README.md");
  const smoke = read("tools/blender/tests/weapon_pipeline_smoke.py");
  const example = read("tools/blender/examples/weapon_template.py");
  const workflow = read(".github/workflows/ci.yml");

  it("keeps the original pipeline facade and all four shared import modules", () => {
    for (const module of ["weapon_validation", "weapon_render"]) {
      expect(pipeline).toContain(`from ${module} import`);
    }
    expect(pipeline).toContain("def add_bevel");
    expect(pipeline).toContain("def add_weighted_normals");
    expect(pipeline).toContain("def ensure_uv_map");
    expect(pipeline).toContain("def export_glb");
    expect(pipeline).toContain("reimport_and_validate,");
    expect(pipeline).toContain("def export_and_validate_weapon");
  });

  it("declares all required markers, optional component pivots and animation clips", () => {
    for (const node of ["SC_ROOT", "SC_MUZZLE", "SC_ADS", "SC_EJECT", "SC_GRIP"]) {
      expect(validation).toContain(`"${node}"`);
      expect(contract).toContain(node);
    }
    for (const component of ["SC_MAGAZINE", "SC_BOLT", "SC_SLIDE", "SC_PUMP",
      "SC_CHARGING_HANDLE", "SC_STOCK", "SC_TRIGGER", "SC_SAFETY"]) {
      expect(validation).toContain(`"${component}"`);
      expect(contract).toContain(component);
    }
    for (const clip of ["SC_Idle", "SC_Fire", "SC_Reload", "SC_Inspect"]) {
      expect(validation).toContain(`"${clip}"`);
      expect(smoke).toContain(clip);
      expect(example).toContain(clip);
    }
  });

  it("provides strict GLB, geometry, UV, normal, material, marker and animation validation", () => {
    for (const fn of ["parse_glb", "validate_glb_integrity", "validate_mesh_topology",
      "validate_uvs", "validate_normals", "validate_materials",
      "validate_attachment_nodes", "validate_component_hierarchy",
      "validate_animation_clips", "validate_texture_budgets",
      "get_bounding_box", "validate_coordinate_orientation",
      "validate_weapon_scene", "reimport_and_validate",
      "diagnose_legacy_glb", "sha256_file", "write_validation_report"]) {
      expect(validation).toContain(`def ${fn}`);
    }
    expect(validation).toContain("clear_scene_for_import");
    expect(validation).toContain("mesh_objects=meshes");
    expect(validation).toContain("orphan images left by prior imports");
    expect(validation).toContain("legacy");
    expect(validation).toContain("pipeline-compliant");
    expect(validation).toContain("invalid");
  });

  it("provides shared PBR presets and cross-version studio rendering", () => {
    expect(materials).toContain("def make_pbr_material");
    expect(materials).toContain("def build_weapon_materials");
    expect(materials).toContain("def attach_pbr_texture");
    expect(materials).toContain('"rubber": result["dark_rubber"]');
    for (const material of ["graphite", "brushed_steel", "anodized_aluminium",
      "reinforced_polymer", "dark_rubber", "optic_glass", "signal_orange"]) {
      expect(materials).toContain(`"${material}"`);
    }
    for (const fn of ["configure_studio_scene", "render_inspection_views",
      "render_material_closeup", "render_first_person_preview", "render_all_previews"]) {
      expect(rendering).toContain(`def ${fn}`);
    }
    for (const view of ["front", "side", "top", "three-quarter"]) {
      expect(rendering).toContain(view);
    }
  });

  it("tests separate animated components, actual clips, clean re-import and SHA-256", () => {
    expect(smoke).toContain("SC_MAGAZINE");
    expect(smoke).toContain("SC_BOLT");
    expect(smoke).toContain("keyframe_insert");
    expect(smoke).toContain("attach_pbr_texture");
    expect(smoke).toContain("textureCount");
    expect(smoke).toContain("reimport_and_validate");
    expect(smoke).toContain("verify_manifest_entry");
    expect(smoke).toContain("diagnose_legacy_glb");
    expect(smoke).toContain("render_all_previews");
    expect(example).toContain("export_glb");
    expect(example).toContain("save_editable_source");
    expect(example).toContain("write_manifest");
  });

  it("preserves original generator compatibility and documents the legacy boundary", () => {
    expect(generator).toContain("from weapon_pipeline import");
    expect(generator).toContain("from weapon_materials import");
    expect(generator).toContain("export_glb(root, filepath)");
    expect(generator).toContain("reimport_and_validate(filepath)");
    expect(generator).toContain("Refusing to overwrite existing weapon asset");
    expect(contract).toContain("diagnose_legacy_glb");
    expect(contract).toContain("never add meaningless");
    expect(readme).toContain("Legacy asset handling");
    expect(readme).toContain("weapon_template.py");
  });

  it("runs the same Blender smoke test on both supported versions in CI", () => {
    expect(workflow).toContain('version: "4.2.23"');
    expect(workflow).toContain('version: "5.3.1"');
    expect(workflow).toContain("weapon_pipeline_smoke.py");
    expect(workflow).toContain("weapon-pipeline-compatibility");
  });

  it("documents the authoring and runtime coordinate contract", () => {
    expect(contract).toContain("Blender +Y");
    expect(contract).toContain("Three.js -Z");
    expect(contract).toContain("SC_GRIP");
    expect(contract).toContain("own Empty pivot");
    expect(readme).toContain("4.2.23 LTS");
    expect(readme).toContain("5.3.1");
  });
});
