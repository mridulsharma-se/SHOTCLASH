import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

type GltfNode = { name?: string; children?: number[]; translation?: number[]; scale?: number[] };
type GltfPrimitive = { mode?: number; indices?: number; attributes?: { POSITION?: number } };
type GltfAnimationChannel = { target?: { node?: number; path?: string } };
type GltfDocument = {
  nodes?: GltfNode[];
  meshes?: Array<{ primitives?: GltfPrimitive[] }>;
  accessors?: Array<{ count: number }>;
  animations?: Array<{ name?: string; channels?: GltfAnimationChannel[]; samplers?: unknown[] }>;
  materials?: Array<{ name?: string }>;
  images?: Array<{ bufferView?: number; mimeType?: string; uri?: string }>;
  bufferViews?: Array<{ byteOffset?: number; byteLength: number }>;
};

const root = resolve(process.cwd());
const glbPath = resolve(root, "client/public/assets/weapons/shotclash_smg.glb");
const sourcePath = resolve(root, "art-source/weapons/vector9/shotclash_vector9.blend");
const manifestPath = resolve(root, "art-source/weapons/vector9/vector9-manifest.json");
const previewDirectory = resolve(root, "art-source/weapons/vector9/previews");

function readGlb(path: string): { bytes: Buffer; document: GltfDocument; binary: Buffer } {
  const bytes = readFileSync(path);
  expect(bytes.toString("ascii", 0, 4)).toBe("glTF");
  expect(bytes.readUInt32LE(4)).toBe(2);
  expect(bytes.readUInt32LE(8)).toBe(bytes.length);
  const jsonLength = bytes.readUInt32LE(12);
  expect(bytes.readUInt32LE(16)).toBe(0x4e4f534a);
  const document = JSON.parse(bytes.toString("utf8", 20, 20 + jsonLength).trim()) as GltfDocument;
  const binaryHeader = 20 + jsonLength;
  const binaryLength = bytes.readUInt32LE(binaryHeader);
  expect(bytes.readUInt32LE(binaryHeader + 4)).toBe(0x004e4942);
  const binary = bytes.subarray(binaryHeader + 8, binaryHeader + 8 + binaryLength);
  return { bytes, document, binary };
}

function triangleCount(document: GltfDocument): number {
  let triangles = 0;
  for (const mesh of document.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      if ((primitive.mode ?? 4) !== 4) continue;
      const accessorIndex = primitive.indices ?? primitive.attributes?.POSITION;
      if (accessorIndex === undefined) continue;
      const count = document.accessors?.[accessorIndex]?.count ?? 0;
      triangles += Math.floor(count / 3);
    }
  }
  return triangles;
}

describe("SHOTCLASH VECTOR-9 production SMG", () => {
  const { bytes, document, binary } = readGlb(glbPath);
  const nodes = document.nodes ?? [];
  const byName = new Map(nodes.map((node, index) => [node.name, { node, index }]));
  const rootNode = byName.get("SC_ROOT");
  const rootChildren = new Set(rootNode?.node.children ?? []);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    file?: { sha256?: string; bytes?: number; triangles?: number };
    authoringRootScale?: number;
    cleanReimportValidation?: { triangles?: number; bounds?: { dimensions?: number[] } };
    reviewWarnings?: string[];
    previewFiles?: Record<string, string>;
  };

  it("ships the editable source, manifest and six standardized previews", () => {
    expect(bytes.length).toBeLessThan(8 * 1024 * 1024);
    expect(existsSync(sourcePath)).toBe(true);
    expect(statSync(sourcePath).size).toBeGreaterThan(100_000);
    expect(existsSync(manifestPath)).toBe(true);
    for (const name of [
      "shotclash_vector9_front.png",
      "shotclash_vector9_side.png",
      "shotclash_vector9_top.png",
      "shotclash_vector9_three-quarter.png",
      "shotclash_vector9_material-closeup.png",
      "shotclash_vector9_first-person.png"
    ]) {
      const path = resolve(previewDirectory, name);
      expect(existsSync(path), name + " should exist").toBe(true);
      expect(statSync(path).size).toBeGreaterThan(10_000);
    }
    expect(Object.keys(manifest.previewFiles ?? {})).toHaveLength(6);
  });

  it("preserves the coordinate contract and SC_GRIP origin", () => {
    expect(rootNode).toBeDefined();
    expect(rootChildren.has(byName.get("SC_GRIP")?.index ?? -1)).toBe(true);
    const grip = byName.get("SC_GRIP")?.node.translation ?? [0, 0, 0];
    expect(grip.every((value) => Math.abs(value) < 1e-6)).toBe(true);
    for (const name of ["SC_MUZZLE", "SC_ADS", "SC_EJECT"]) {
      expect(rootChildren.has(byName.get(name)?.index ?? -1), name + " must be a direct root child").toBe(true);
    }
    const scale = rootNode?.node.scale ?? [1, 1, 1];
    expect(scale[0]).toBeCloseTo(0.9, 5);
    expect(scale[1]).toBeCloseTo(0.9, 5);
    expect(scale[2]).toBeCloseTo(0.9, 5);

    const muzzle = byName.get("SC_MUZZLE")?.node.translation ?? [0, 0, 0];
    const ads = byName.get("SC_ADS")?.node.translation ?? [0, 0, 0];
    const eject = byName.get("SC_EJECT")?.node.translation ?? [0, 0, 0];
    expect(muzzle[2]).toBeLessThan(-1.0);
    expect(ads[1]).toBeGreaterThan(0.45);
    expect(eject[0]).toBeGreaterThan(0.10);
  });

  it("exports independently addressable SMG components under SC_ROOT", () => {
    for (const name of [
      "SC_RECEIVER", "SC_BARREL", "SC_HANDGUARD", "SC_STOCK", "SC_MAGAZINE",
      "SC_BOLT", "SC_CHARGING_HANDLE", "SC_TRIGGER", "SC_SAFETY", "SC_OPTIC"
    ]) {
      expect(rootChildren.has(byName.get(name)?.index ?? -1), name + " must be a direct root child").toBe(true);
    }
    expect((document.meshes ?? []).length).toBeGreaterThan(30);
    expect(nodes.length).toBeGreaterThan(65);
  });

  it("contains exactly four named, non-empty animation clips with independent moving parts", () => {
    const animations = document.animations ?? [];
    const clips = new Map(animations.map((animation) => [animation.name, animation]));
    expect(animations.map((animation) => animation.name).sort()).toEqual(
      ["SC_Fire", "SC_Idle", "SC_Inspect", "SC_Reload"].sort()
    );
    for (const name of ["SC_Idle", "SC_Fire", "SC_Reload", "SC_Inspect"]) {
      const clip = clips.get(name);
      expect(clip, name + " should be exported").toBeDefined();
      expect(clip?.channels?.length, name + " must animate at least one channel").toBeGreaterThan(0);
      expect(clip?.samplers?.length, name + " must contain animation samplers").toBeGreaterThan(0);
    }
    const targets = (name: string) => {
      const clip = clips.get(name);
      return new Set((clip?.channels ?? []).map((channel) => nodes[channel.target?.node ?? -1]?.name));
    };
    expect(targets("SC_Idle").has("SC_ROOT")).toBe(true);
    expect(targets("SC_Fire").has("SC_BOLT")).toBe(true);
    expect(targets("SC_Fire").has("SC_TRIGGER")).toBe(true);
    expect(targets("SC_Reload").has("SC_MAGAZINE")).toBe(true);
    expect(targets("SC_Reload").has("SC_BOLT")).toBe(true);
    expect(targets("SC_Inspect").has("SC_CHARGING_HANDLE")).toBe(true);
    expect(targets("SC_Inspect").has("SC_SAFETY")).toBe(true);
  });

  it("uses the shared PBR palette and embeds bounded polymer/rubber roughness textures", () => {
    const materialNames = (document.materials ?? []).map((material) => material.name ?? "");
    for (const expected of [
      "Graphite alloy", "Dark brushed steel", "Anodized aluminium",
      "Reinforced polymer", "Dark rubber", "Optic glass", "Signal orange", "Weapon markings"
    ]) {
      expect(materialNames.some((name) => name.includes(expected)), expected).toBe(true);
    }
    expect(document.images?.length).toBeGreaterThanOrEqual(2);
    for (const image of document.images ?? []) {
      expect(image.bufferView).toBeDefined();
      expect(image.mimeType).toBe("image/png");
      const view = document.bufferViews?.[image.bufferView!];
      expect(view).toBeDefined();
      const offset = view?.byteOffset ?? 0;
      const png = binary.subarray(offset, offset + (view?.byteLength ?? 0));
      expect(png.toString("hex", 0, 8)).toBe("89504e470d0a1a0a");
      expect(png.readUInt32BE(16)).toBeLessThanOrEqual(512);
      expect(png.readUInt32BE(20)).toBeLessThanOrEqual(512);
    }
  });

  it("stays inside the 45k triangle/8 MiB budgets and matches its SHA-256 manifest", () => {
    const triangles = triangleCount(document);
    expect(triangles).toBeGreaterThanOrEqual(25_000);
    expect(triangles).toBeLessThanOrEqual(45_000);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    expect(manifest.file?.sha256).toBe(sha256);
    expect(manifest.file?.bytes).toBe(bytes.length);
    expect(manifest.file?.triangles).toBe(triangles);
    expect(manifest.cleanReimportValidation?.triangles).toBe(triangles);
    expect(manifest.authoringRootScale).toBeCloseTo(0.9, 5);
    expect(manifest.reviewWarnings ?? []).toHaveLength(0);
    const dimensions = manifest.cleanReimportValidation?.bounds?.dimensions ?? [];
    expect(dimensions[0]).toBeGreaterThan(0.20);
    expect(dimensions[1]).toBeGreaterThan(1.10);
    expect(dimensions[1]).toBeLessThan(1.45);
    expect(dimensions[2]).toBeGreaterThan(0.65);
    expect(dimensions[2]).toBeLessThan(0.90);
  });
});
