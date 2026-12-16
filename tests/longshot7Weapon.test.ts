import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { getWeaponAdsPosition, WEAPON_VIEWMODELS } from "../shared/weaponViewmodels.js";

const root = process.cwd();
const glbPath = resolve(root, "client/public/assets/weapons/shotclash_sniper.glb");
const sourcePath = resolve(root, "art-source/weapons/longshot7/shotclash_longshot7.blend");
const manifestPath = resolve(root, "art-source/weapons/longshot7/longshot7-manifest.json");
const bytes = readFileSync(glbPath);
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

function parseGlb(buffer: Buffer) {
  expect(buffer.toString("ascii", 0, 4)).toBe("glTF");
  expect(buffer.readUInt32LE(4)).toBe(2);
  expect(buffer.readUInt32LE(8)).toBe(buffer.length);

  const jsonLength = buffer.readUInt32LE(12);
  expect(buffer.readUInt32LE(16)).toBe(0x4e4f534a);
  return JSON.parse(buffer.toString("utf8", 20, 20 + jsonLength));
}

const document = parseGlb(bytes);
const nodes: Array<Record<string, any>> = document.nodes ?? [];
const nodeIndex = new Map(nodes.map((node, index) => [node.name, index]));
const node = (name: string) => {
  const index = nodeIndex.get(name);
  if (index === undefined) throw new Error("Missing GLB node: " + name);
  return nodes[index];
};

function countTriangles() {
  let triangles = 0;
  for (const mesh of document.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      if ((primitive.mode ?? 4) !== 4) continue;
      if (primitive.indices !== undefined) {
        triangles += document.accessors[primitive.indices].count / 3;
      } else {
        triangles += document.accessors[primitive.attributes.POSITION].count / 3;
      }
    }
  }
  return triangles;
}

const requiredPivots = [
  "SC_RECEIVER",
  "SC_BARREL",
  "SC_STOCK",
  "SC_CHEEK_REST",
  "SC_OPTIC",
  "SC_SCOPE_MOUNTS",
  "SC_BIPOD",
  "SC_BOLT",
  "SC_BOLT_HANDLE",
  "SC_MAGAZINE",
  "SC_TRIGGER",
  "SC_GRIP_ASSEMBLY",
  "SC_MUZZLE_ASSEMBLY",
  "SC_RAIL_SYSTEM",
  "SC_HANDGUARD",
  "SC_SCOPE_ZOOM",
];

describe("SHOTCLASH LONGSHOT 7 asset", () => {
  it("is the asset referenced by the existing sniper viewmodel", () => {
    expect(WEAPON_VIEWMODELS.sniper.assetUrl).toBe("/assets/weapons/shotclash_sniper.glb");
    expect(existsSync(glbPath)).toBe(true);
    expect(existsSync(sourcePath)).toBe(true);
    expect(existsSync(manifestPath)).toBe(true);
  });

  it("stays inside the shared GLB, texture and triangle budgets", () => {
    expect(bytes.length).toBeLessThan(8 * 1024 * 1024);
    expect(countTriangles()).toBeGreaterThanOrEqual(30000);
    expect(countTriangles()).toBeLessThanOrEqual(45000);
    expect(document.materials).toHaveLength(9);
    expect(document.textures).toHaveLength(3);
    expect(document.images).toHaveLength(3);
    expect(manifest.cleanReimportValidation.triangles).toBe(countTriangles());
    expect(manifest.cleanReimportValidation.textures.textureCount).toBe(3);
    expect(manifest.reviewWarnings).toEqual([]);
  });

  it("exports the attachment markers and independent component hierarchy", () => {
    const rootNode = node("SC_ROOT");
    const rootChildren = new Set(rootNode.children ?? []);
    for (const name of ["SC_MUZZLE", "SC_ADS", "SC_EJECT", "SC_GRIP", ...requiredPivots]) {
      expect(rootChildren.has(nodeIndex.get(name))).toBe(true);
    }
    expect(rootNode.scale?.[0]).toBeCloseTo(0.42, 5);
    expect(rootNode.scale?.[1]).toBeCloseTo(0.42, 5);
    expect(rootNode.scale?.[2]).toBeCloseTo(0.42, 5);

    const grip = node("SC_GRIP");
    expect(grip.translation ?? [0, 0, 0]).toEqual([0, 0, 0]);
    const muzzle = node("SC_MUZZLE");
    expect(muzzle.translation[2] * rootNode.scale[2]).toBeLessThan(-0.9);
    expect(node("SC_EJECT").translation[0]).toBeGreaterThan(0);
  });

  it("keeps SC_ADS on the scope's actual optical axis and current ADS target", () => {
    const rootNode = node("SC_ROOT");
    const ads = node("SC_ADS").translation;
    const optic = node("SC_OPTIC").translation;
    expect(ads[0]).toBeCloseTo(optic[0], 5);
    expect(ads[1]).toBeCloseTo(optic[1], 5);
    expect(ads[2]).toBeGreaterThan(optic[2]);

    const marker = [
      ads[0] * rootNode.scale[0],
      ads[1] * rootNode.scale[1],
      ads[2] * rootNode.scale[2],
    ] as const;
    const adsOffset = getWeaponAdsPosition("sniper", marker);
    const resolvedTarget = adsOffset.map((value, axis) => value + marker[axis] * WEAPON_VIEWMODELS.sniper.scale);
    resolvedTarget.forEach((value, axis) => {
      expect(value).toBeCloseTo(WEAPON_VIEWMODELS.sniper.adsTarget[axis], 5);
    });
  });

  it("contains four non-empty clips with independent reload mechanism channels", () => {
    const animations = document.animations ?? [];
    expect(animations.map((animation: any) => animation.name).sort()).toEqual([
      "SC_Fire",
      "SC_Idle",
      "SC_Inspect",
      "SC_Reload",
    ]);
    for (const animation of animations) {
      expect(animation.channels.length).toBeGreaterThan(0);
      expect(animation.samplers.length).toBeGreaterThan(0);
    }

    const reload = animations.find((animation: any) => animation.name === "SC_Reload");
    const targets = new Set(
      reload.channels.map((channel: any) => nodes[channel.target.node]?.name),
    );
    expect(targets).toEqual(new Set(["SC_BOLT", "SC_BOLT_HANDLE", "SC_MAGAZINE"]));
  });

  it("keeps the editable source and all eight generated previews", () => {
    expect(statSync(sourcePath).size).toBeGreaterThan(500_000);
    const previewFiles = Object.values(manifest.previewFiles) as string[];
    expect(previewFiles).toHaveLength(8);
    for (const relativePath of previewFiles) {
      expect(existsSync(resolve(root, relativePath))).toBe(true);
    }
  });

  it("matches the SHA-256 and byte count recorded in the validation manifest", () => {
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    expect(sha256).toBe(manifest.glbIntegrity.sha256);
    expect(bytes.length).toBe(manifest.glbIntegrity.bytes);
  });
});
