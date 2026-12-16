import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { getWeaponAdsPosition, WEAPON_VIEWMODELS } from "../shared/weaponViewmodels.js";

type GltfNode = { name?: string; children?: number[]; translation?: number[]; scale?: number[] };
type GltfPrimitive = { mode?: number; indices?: number; attributes?: { POSITION?: number } };
type GltfAnimationChannel = { target?: { node?: number; path?: string } };
type GltfDocument = {
  nodes?: GltfNode[];
  meshes?: Array<{ primitives?: GltfPrimitive[] }>;
  accessors?: Array<{ count: number }>;
  animations?: Array<{ name?: string; channels?: GltfAnimationChannel[]; samplers?: unknown[] }>;
  materials?: Array<{ name?: string }>;
  textures?: unknown[];
  images?: Array<{ bufferView?: number; mimeType?: string; uri?: string }>;
  bufferViews?: Array<{ byteOffset?: number; byteLength: number }>;
};

const root = resolve(process.cwd());
const glbPath = resolve(root, "client/public/assets/weapons/shotclash_assault_rifle.glb");
const sourcePath = resolve(root, "art-source/weapons/vx4/shotclash_vx4.blend");
const manifestPath = resolve(root, "art-source/weapons/vx4/vx4-manifest.json");
const previewDirectory = resolve(root, "art-source/weapons/vx4/previews");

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
      triangles += primitive.indices === undefined ? Math.max(0, count - 2) : Math.floor(count / 3);
    }
  }
  return triangles;
}

describe("SHOTCLASH VX-4 production GLB", () => {
  const { bytes, document, binary } = readGlb(glbPath);
  const nodes = document.nodes ?? [];
  const byName = new Map(nodes.map((node, index) => [node.name, { node, index }]));
  const rootNode = byName.get("SC_ROOT");
  const rootChildren = new Set(rootNode?.node.children ?? []);

  it("is a valid, size-bounded GLB with the editable source and seven previews", () => {
    expect(bytes.length).toBeLessThan(8 * 1024 * 1024);
    expect(existsSync(sourcePath)).toBe(true);
    expect(statSync(sourcePath).size).toBeGreaterThan(100_000);
    expect(existsSync(manifestPath)).toBe(true);
    for (const name of [
      "shotclash_vx4_front.png",
      "shotclash_vx4_side.png",
      "shotclash_vx4_top.png",
      "shotclash_vx4_three-quarter.png",
      "shotclash_vx4_material-closeup.png",
      "shotclash_vx4_first-person.png",
      "shotclash_vx4_ads.png"
    ]) {
      expect(existsSync(resolve(previewDirectory, name)), `${name} should exist`).toBe(true);
      expect(statSync(resolve(previewDirectory, name)).size).toBeGreaterThan(10_000);
    }
  });

  it("keeps SC_GRIP at the origin and all contract markers under SC_ROOT", () => {
    expect(rootNode).toBeDefined();
    expect(rootChildren.has(byName.get("SC_GRIP")?.index ?? -1)).toBe(true);
    const gripTranslation = byName.get("SC_GRIP")?.node.translation ?? [0, 0, 0];
    expect(gripTranslation.every((value) => Math.abs(value) < 1e-6)).toBe(true);
    for (const name of ["SC_MUZZLE", "SC_ADS", "SC_EJECT"]) {
      expect(rootChildren.has(byName.get(name)?.index ?? -1), `${name} must be a direct root child`).toBe(true);
    }
    const rootScale = rootNode?.node.scale ?? [1, 1, 1];
    expect(rootScale[0]).toBeCloseTo(0.42, 5);
    expect(rootScale[1]).toBeCloseTo(0.42, 5);
    expect(rootScale[2]).toBeCloseTo(0.42, 5);
    const worldMarker = (name: string) => {
      const translation = byName.get(name)?.node.translation ?? [0, 0, 0];
      return translation.map((value, axis) => value * (rootScale[axis] ?? 1));
    };
    const muzzle = worldMarker("SC_MUZZLE");
    const ads = worldMarker("SC_ADS");
    const eject = worldMarker("SC_EJECT");
    expect(muzzle[2]).toBeLessThan(-0.6);
    expect(ads[1]).toBeGreaterThan(0.2);
    expect(eject[0]).toBeGreaterThan(0.05);

    const viewmodel = WEAPON_VIEWMODELS.assaultRifle;
    const muzzleCameraZ = viewmodel.hipOffset[2] + muzzle[2] * viewmodel.scale;
    expect(Math.abs(muzzleCameraZ - viewmodel.fallbackMuzzle[2])).toBeLessThan(0.03);
    const adsOffset = getWeaponAdsPosition("assaultRifle", ads as [number, number, number]);
    for (let axis = 0; axis < 3; axis += 1) {
      expect(adsOffset[axis] + ads[axis] * viewmodel.scale).toBeCloseTo(viewmodel.adsTarget[axis], 6);
    }
  });

  it("exports independently addressable receiver, barrel, handguard, stock and moving parts", () => {
    for (const name of [
      "SC_RECEIVER", "SC_BARREL", "SC_HANDGUARD", "SC_STOCK", "SC_MAGAZINE",
      "SC_BOLT", "SC_CHARGING_HANDLE", "SC_TRIGGER", "SC_OPTIC"
    ]) {
      expect(rootChildren.has(byName.get(name)?.index ?? -1), `${name} must be a direct root child`).toBe(true);
    }
    expect((document.meshes ?? []).length).toBeGreaterThan(20);
    expect(nodes.length).toBeGreaterThan(50);
  });

  it("contains four real, non-empty exported animation clips", () => {
    const clips = new Map((document.animations ?? []).map((animation) => [animation.name, animation]));
    for (const name of ["SC_Idle", "SC_Fire", "SC_Reload", "SC_Inspect"]) {
      const clip = clips.get(name);
      expect(clip, `${name} should be exported`).toBeDefined();
      expect(clip?.channels?.length, `${name} must animate at least one channel`).toBeGreaterThan(0);
      expect(clip?.samplers?.length, `${name} must contain animation samplers`).toBeGreaterThan(0);
    }

    const targets = (name: string) => {
      const clip = clips.get(name);
      return (clip?.channels ?? []).map((channel) =>
        nodes[channel.target?.node ?? -1]?.name
      );
    };
    expect(targets("SC_Idle")).toContain("SC_ROOT");
    expect(targets("SC_Fire")).toContain("SC_BOLT");
    expect(targets("SC_Reload")).toContain("SC_MAGAZINE");
    expect(targets("SC_Inspect")).toContain("SC_CHARGING_HANDLE");
  });

  it("uses the shared PBR palette and embeds bounded polymer/rubber roughness textures", () => {
    const materialNames = (document.materials ?? []).map((material) => material.name ?? "");
    for (const expected of [
      "Graphite alloy", "Dark brushed steel", "Anodized aluminium",
      "Reinforced polymer", "Dark rubber", "Optic glass", "Signal orange", "amber etched reticle"
    ]) {
      expect(materialNames.some((name) => name.includes(expected)), expected).toBe(true);
    }
    expect(document.images?.length).toBeGreaterThanOrEqual(2);
    const dimensions = (document.images ?? []).map((image) => {
      expect(image.bufferView).toBeDefined();
      expect(image.mimeType).toBe("image/png");
      const view = document.bufferViews?.[image.bufferView!];
      expect(view).toBeDefined();
      const offset = view?.byteOffset ?? 0;
      const png = binary.subarray(offset, offset + (view?.byteLength ?? 0));
      expect(png.toString("hex", 0, 8)).toBe("89504e470d0a1a0a");
      return [png.readUInt32BE(16), png.readUInt32BE(20)];
    });
    for (const [width, height] of dimensions) {
      expect(width).toBeLessThanOrEqual(512);
      expect(height).toBeLessThanOrEqual(512);
    }
  });

  it("stays within the 45k triangle budget and matches its SHA-256 sidecar", () => {
    const triangles = triangleCount(document);
    expect(triangles).toBeGreaterThan(15_000);
    expect(triangles).toBeLessThanOrEqual(45_000);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      file?: { sha256?: string; bytes?: number; triangles?: number };
      authoringRootScale?: number;
      cleanReimportValidation?: { bounds?: { dimensions?: number[] } };
      reviewWarnings?: string[];
    };
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    expect(manifest.file?.sha256).toBe(sha256);
    expect(manifest.file?.bytes).toBe(bytes.length);
    expect(manifest.file?.triangles).toBe(triangles);
    expect(manifest.authoringRootScale).toBeCloseTo(0.42, 5);
    const dimensions = manifest.cleanReimportValidation?.bounds?.dimensions ?? [];
    expect(dimensions[1]).toBeGreaterThan(0.9);
    expect(dimensions[1]).toBeLessThan(1.05);
    expect(dimensions[2]).toBeGreaterThan(0.35);
    expect(dimensions[2]).toBeLessThan(0.5);
    if (triangles < 30_000) {
      expect(manifest.reviewWarnings?.some((warning) => warning.includes("below the art-bible 30k rifle guidance"))).toBe(true);
    }
  });
});
