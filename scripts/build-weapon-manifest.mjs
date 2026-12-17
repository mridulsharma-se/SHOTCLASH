#!/usr/bin/env node
import { createHash } from "node:crypto";
import {
  existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEAPON_DIR = join(ROOT, "client/public/assets/weapons");
const OUTPUT = join(WEAPON_DIR, "manifest.json");
const REQUIRED_MARKERS = ["SC_MUZZLE", "SC_ADS", "SC_EJECT", "SC_GRIP"];
const REQUIRED_CLIPS = ["SC_Idle", "SC_Fire", "SC_Reload", "SC_Inspect"];
const SPECS = [
  { id: "assaultRifle", name: "VX-4 CARBINE", file: "shotclash_assault_rifle.glb", sourceBranch: "art/weapon-vx4-carbine", assetVersion: "1c7bfb66ba9e66cdda7fc788048e6644d89bfbfd", sourceManifest: "art-source/weapons/vx4/vx4-manifest.json" },
  { id: "sniper", name: "LONGSHOT 7", file: "shotclash_sniper.glb", sourceBranch: "art/weapon-longshot7", assetVersion: "97b7ad1af662b05e15557a679607b8d1d37e9e24", sourceManifest: "art-source/weapons/longshot7/longshot7-manifest.json" },
  { id: "shotgun", name: "BREACH-12", file: "shotclash_shotgun.glb", sourceBranch: "art/weapon-breach12", assetVersion: "e43954141e53c6215f19d97a82081880f2dfaaca", sourceManifest: "art-source/weapons/breach12/breach12-manifest.json" },
  { id: "smg", name: "VECTOR-9", file: "shotclash_smg.glb", sourceBranch: "art/weapon-vector9", assetVersion: "94993e1a3b196aa019ed776f3b62565ce95f6a63", sourceManifest: "art-source/weapons/vector9/vector9-manifest.json" },
  { id: "pistol", name: "SIDEKICK", file: "shotclash_pistol.glb", sourceBranch: "art/weapon-sidekick", assetVersion: "32836b1571f3aa12cc987e985e47f50f24ad5025", sourceManifest: "art-source/weapons/sidekick/sidekick-manifest.json" }
];

function parseGlb(bytes, label) {
  if (bytes.length < 20 || bytes.toString("ascii", 0, 4) !== "glTF") throw new Error(label + ": invalid GLB magic/header");
  if (bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length) throw new Error(label + ": invalid GLB version/declared length");
  let offset = 12, gltf = null, binary = Buffer.alloc(0);
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) throw new Error(label + ": truncated GLB chunk header");
    const length = bytes.readUInt32LE(offset), type = bytes.readUInt32LE(offset + 4);
    const start = offset + 8, end = start + length;
    if (length % 4 !== 0 || end > bytes.length) throw new Error(label + ": invalid GLB chunk length");
    if (type === 0x4e4f534a) gltf = JSON.parse(bytes.toString("utf8", start, end).replace(/[\\u0000\\u0020]+$/g, ""));
    if (type === 0x004e4942) binary = bytes.subarray(start, end);
    offset = end;
  }
  if (!gltf || gltf.asset?.version !== "2.0") throw new Error(label + ": glTF 2.0 JSON chunk missing");
  if (!Array.isArray(gltf.buffers) || gltf.buffers.length !== 1 || gltf.buffers[0].uri || gltf.buffers[0].byteLength > binary.length) {
    throw new Error(label + ": embedded BIN buffer contract failed");
  }
  return { gltf, binary };
}

function imagePayload(gltf, binary, image) {
  if (Number.isInteger(image.bufferView)) {
    const view = gltf.bufferViews?.[image.bufferView];
    if (!view) throw new Error("image references missing bufferView");
    return binary.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
  }
  if (typeof image.uri === "string" && image.uri.startsWith("data:")) {
    const comma = image.uri.indexOf(",");
    if (comma < 0) throw new Error("invalid data URI");
    const header = image.uri.slice(0, comma), payload = image.uri.slice(comma + 1);
    return header.includes(";base64") ? Buffer.from(payload, "base64") : Buffer.from(decodeURIComponent(payload));
  }
  throw new Error("external texture payload is not allowed in production GLB");
}

function dimensions(bytes) {
  if (bytes.length >= 24 && bytes.toString("ascii", 1, 4) === "PNG") return {
    width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), format: "png"
  };
  if (bytes.length >= 30 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP" && bytes.toString("ascii", 12, 16) === "VP8X") return {
    width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3), format: "webp"
  };
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let o = 2;
    while (o + 4 < bytes.length) {
      if (bytes[o] !== 0xff) { o++; continue; }
      const marker = bytes[o + 1], len = bytes.readUInt16BE(o + 2);
      if (len < 2 || o + 2 + len > bytes.length) break;
      if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker) && len >= 7) return {
        width: bytes.readUInt16BE(o + 7), height: bytes.readUInt16BE(o + 5), format: "jpeg"
      };
      o += 2 + len;
    }
  }
  throw new Error("unsupported or unreadable embedded image format");
}

function triangles(gltf) {
  let count = 0;
  for (const mesh of gltf.meshes ?? []) for (const primitive of mesh.primitives ?? []) {
    const mode = primitive.mode ?? 4;
    const position = gltf.accessors?.[primitive.attributes?.POSITION];
    const indexCount = Number.isInteger(primitive.indices) ? gltf.accessors?.[primitive.indices]?.count : position?.count;
    if (!Number.isInteger(indexCount)) throw new Error("mesh primitive has no valid index/position count");
    if (mode === 4) count += Math.floor(indexCount / 3);
    else if (mode === 5 || mode === 6) count += Math.max(0, indexCount - 2);
  }
  return count;
}

function makeEntry(spec) {
  const filePath = join(WEAPON_DIR, spec.file);
  if (!existsSync(filePath)) throw new Error("missing production GLB: " + spec.file);
  const bytes = readFileSync(filePath);
  const { gltf, binary } = parseGlb(bytes, spec.file);
  const nodes = gltf.nodes ?? [];
  const nodeIndex = new Map();
  const parents = new Map();
  nodes.forEach((node, index) => {
    if (node.name) {
      if (nodeIndex.has(node.name)) throw new Error(spec.id + ": duplicate node name " + node.name);
      nodeIndex.set(node.name, index);
    }
    for (const child of node.children ?? []) {
      if (parents.has(child)) throw new Error(spec.id + ": node has multiple parents");
      parents.set(child, index);
    }
  });
  const rootIndex = nodeIndex.get("SC_ROOT");
  if (rootIndex === undefined) throw new Error(spec.id + ": SC_ROOT is missing");
  const sceneRoots = gltf.scenes?.[gltf.scene ?? 0]?.nodes ?? [];
  if (!sceneRoots.includes(rootIndex)) throw new Error(spec.id + ": SC_ROOT is not an active scene root");
  for (const marker of REQUIRED_MARKERS) {
    const index = nodeIndex.get(marker);
    if (index === undefined || parents.get(index) !== rootIndex) throw new Error(spec.id + ": " + marker + " is not a direct SC_ROOT child");
  }
  const missingClips = REQUIRED_CLIPS.filter(name => !(gltf.animations ?? []).some(animation => animation.name === name && (animation.channels?.length ?? 0) > 0));
  if (missingClips.length) throw new Error(spec.id + ": missing animation clips " + missingClips.join(", "));
  const clipEntries = REQUIRED_CLIPS.map(name => {
    const clip = gltf.animations.find(animation => animation.name === name);
    let duration = 0;
    for (const sampler of clip.samplers ?? []) {
      const accessor = gltf.accessors?.[sampler.input];
      if (!accessor) throw new Error(spec.id + ": " + name + " references a missing input accessor");
      if (Array.isArray(accessor.min) && Array.isArray(accessor.max)) duration = Math.max(duration, accessor.max[0] - accessor.min[0]);
    }
    if (!(duration > 0)) throw new Error(spec.id + ": " + name + " has no measurable duration");
    return { name, channels: clip.channels.length, durationSeconds: Number(duration.toFixed(5)) };
  });
  const images = (gltf.images ?? []).map((image, index) => {
    const payload = imagePayload(gltf, binary, image);
    const size = dimensions(payload);
    if (!size.width || !size.height) throw new Error(spec.id + ": image " + index + " has invalid dimensions");
    return {
      index, name: image.name ?? "image-" + index, mimeType: image.mimeType ?? null,
      format: size.format, width: size.width, height: size.height,
      payloadBytes: payload.length,
      estimatedMipmappedRgbaBytes: Math.ceil(size.width * size.height * 4 * 4 / 3)
    };
  });
  const componentNames = [...new Set(nodes.map(node => node.name).filter(name =>
    typeof name === "string" && name.startsWith("SC_") &&
    !["SC_ROOT", ...REQUIRED_MARKERS].includes(name)
  ))].sort();
  const sourceManifest = JSON.parse(readFileSync(join(ROOT, spec.sourceManifest), "utf8"));
  const triangleCount = triangles(gltf);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return {
    id: spec.id, displayName: spec.name, assetUrl: "/assets/weapons/" + spec.file,
    file: spec.file, fileSizeBytes: bytes.length, bytes: bytes.length,
    triangleCount, triangles: triangleCount, sha256,
    assetVersion: spec.assetVersion, sourceBranch: spec.sourceBranch,
    blenderVersion: sourceManifest.blenderVersion ?? null,
    gltfVersion: gltf.asset.version,
    nodes: { muzzle: "SC_MUZZLE", ads: "SC_ADS", eject: "SC_EJECT", grip: "SC_GRIP" },
    rootNode: "SC_ROOT", componentNames,
    requiredMarkerNames: ["SC_ROOT", ...REQUIRED_MARKERS],
    animationClips: clipEntries,
    textureInfo: {
      textureCount: gltf.textures?.length ?? images.length,
      imageCount: images.length,
      payloadBytes: images.reduce((sum, image) => sum + image.payloadBytes, 0),
      estimatedMipmappedRgbaBytes: images.reduce((sum, image) => sum + image.estimatedMipmappedRgbaBytes, 0),
      images
    }
  };
}

function validateStagedManifest(manifest) {
  if (manifest.assets.length !== SPECS.length) throw new Error("staged manifest does not contain exactly five weapons");
  for (const entry of manifest.assets) {
    const filePath = join(WEAPON_DIR, entry.file);
    const bytes = readFileSync(filePath);
    if (bytes.length !== entry.fileSizeBytes || createHash("sha256").update(bytes).digest("hex") !== entry.sha256) {
      throw new Error("staged manifest does not match current GLB bytes: " + entry.file);
    }
    if (entry.triangles !== entry.triangleCount || entry.animationClips.length !== REQUIRED_CLIPS.length) {
      throw new Error("staged manifest metadata validation failed: " + entry.file);
    }
  }
}

const manifest = {
  schemaVersion: 2,
  assetPack: "SHOTCLASH first-person weapon viewmodels",
  generator: "scripts/build-weapon-manifest.mjs",
  coordinateSystem: {
    authoring: "Blender Z-up; weapon muzzle points along +Y",
    glb: "glTF Y-up; weapon muzzle points along -Z",
    origin: "SC_GRIP marker; first-person support-hand pivot",
    units: "meters"
  },
  requiredAnimationClips: REQUIRED_CLIPS,
  assets: SPECS.map(makeEntry)
};

validateStagedManifest(manifest);
const stagingDir = mkdtempSync(join(WEAPON_DIR, ".manifest-staging-"));
const stagedPath = join(stagingDir, "manifest.json");
try {
  writeFileSync(stagedPath, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o644 });
  const staged = JSON.parse(readFileSync(stagedPath, "utf8"));
  validateStagedManifest(staged);
  renameSync(stagedPath, OUTPUT);
  console.log("[weapon-manifest] Atomically replaced " + OUTPUT);
  for (const entry of manifest.assets) console.log(entry.id + ": " + entry.fileSizeBytes + " bytes; " + entry.triangleCount + " triangles; sha256 " + entry.sha256);
} finally {
  rmSync(stagingDir, { recursive: true, force: true });
}
