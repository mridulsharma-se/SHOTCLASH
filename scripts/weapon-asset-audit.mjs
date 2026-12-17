#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG_PATH = join(ROOT, "weapon-visual-qa.config.json");
const args = process.argv.slice(2);
const strict = args.includes("--strict");

function option(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const config = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
const manifestPath = resolve(ROOT, option("--manifest", config.manifestPath));
const outputDir = resolve(ROOT, option("--output-dir", "artifacts/weapon-audit"));
const previewsDir = resolve(ROOT, option("--previews-dir", "artifacts/weapon-previews"));
const generatedAtUtc = new Date().toISOString();

const componentCounts = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16
};

const componentSizes = {
  5120: 1,
  5121: 1,
  5122: 2,
  5123: 2,
  5125: 4,
  5126: 4
};

const componentReaders = {
  5120: (buffer, offset) => buffer.readInt8(offset),
  5121: (buffer, offset) => buffer.readUInt8(offset),
  5122: (buffer, offset) => buffer.readInt16LE(offset),
  5123: (buffer, offset) => buffer.readUInt16LE(offset),
  5125: (buffer, offset) => buffer.readUInt32LE(offset),
  5126: (buffer, offset) => buffer.readFloatLE(offset)
};

function addCheck(checks, id, passed, detail, failureStatus = "FAIL") {
  checks.push({
    id,
    status: passed ? "PASS" : failureStatus,
    detail: String(detail)
  });
}

function finiteArray(value, length) {
  return Array.isArray(value) && value.length === length && value.every(Number.isFinite);
}

function accessorData(gltf, binary, accessorIndex) {
  const accessor = gltf.accessors?.[accessorIndex];
  if (!accessor) throw new Error("accessor " + accessorIndex + " does not exist");
  if (accessor.sparse) throw new Error("sparse accessor " + accessorIndex + " is not supported by the QA reader");
  const view = gltf.bufferViews?.[accessor.bufferView];
  if (!view) throw new Error("accessor " + accessorIndex + " has no valid bufferView");
  const componentSize = componentSizes[accessor.componentType];
  const components = componentCounts[accessor.type];
  const reader = componentReaders[accessor.componentType];
  if (!componentSize || !components || !reader) throw new Error("accessor " + accessorIndex + " has an unsupported layout");
  const packedStride = componentSize * components;
  const stride = view.byteStride ?? packedStride;
  if (stride < packedStride) throw new Error("accessor " + accessorIndex + " has an invalid byteStride");
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const lastByte = start + Math.max(0, accessor.count - 1) * stride + packedStride;
  if (!Number.isInteger(accessor.count) || accessor.count < 1 || start < 0 || lastByte > binary.length) {
    throw new Error("accessor " + accessorIndex + " exceeds its binary buffer");
  }

  const values = new Float64Array(accessor.count * components);
  for (let item = 0; item < accessor.count; item += 1) {
    for (let component = 0; component < components; component += 1) {
      let value = reader(binary, start + item * stride + component * componentSize);
      if (accessor.normalized && accessor.componentType !== 5126) {
        if (accessor.componentType === 5120) value = Math.max(value / 127, -1);
        else if (accessor.componentType === 5121) value /= 255;
        else if (accessor.componentType === 5122) value = Math.max(value / 32767, -1);
        else if (accessor.componentType === 5123) value /= 65535;
        else if (accessor.componentType === 5125) value /= 4294967295;
      }
      values[item * components + component] = value;
    }
  }

  return { accessor, values, count: accessor.count, components };
}

function extents(data) {
  const min = new Array(data.components).fill(Number.POSITIVE_INFINITY);
  const max = new Array(data.components).fill(Number.NEGATIVE_INFINITY);
  for (let item = 0; item < data.count; item += 1) {
    for (let component = 0; component < data.components; component += 1) {
      const value = data.values[item * data.components + component];
      if (!Number.isFinite(value)) throw new Error("accessor contains a non-finite value");
      min[component] = Math.min(min[component], value);
      max[component] = Math.max(max[component], value);
    }
  }
  return { min, max };
}

function getImageBytes(gltf, binary, image) {
  if (Number.isInteger(image.bufferView)) {
    const view = gltf.bufferViews?.[image.bufferView];
    if (!view) return null;
    const start = view.byteOffset ?? 0;
    return binary.subarray(start, start + view.byteLength);
  }
  if (typeof image.uri === "string" && image.uri.startsWith("data:")) {
    const comma = image.uri.indexOf(",");
    if (comma < 0) return null;
    const header = image.uri.slice(0, comma);
    const payload = image.uri.slice(comma + 1);
    return header.includes(";base64")
      ? Buffer.from(payload, "base64")
      : Buffer.from(decodeURIComponent(payload));
  }
  return null;
}

function jpegDimensions(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1];
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > bytes.length) return null;
    const isFrame = [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker);
    if (isFrame && length >= 7) {
      return {
        width: bytes.readUInt16BE(offset + 7),
        height: bytes.readUInt16BE(offset + 5),
        format: "jpeg"
      };
    }
    offset += 2 + length;
  }
  return null;
}

function imageDimensions(bytes) {
  if (bytes.length >= 24 && bytes.toString("ascii", 1, 4) === "PNG") {
    return {
      width: bytes.readUInt32BE(16),
      height: bytes.readUInt32BE(20),
      format: "png"
    };
  }
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    const kind = bytes.toString("ascii", 12, 16);
    if (kind === "VP8X" && bytes.length >= 30) {
      return {
        width: 1 + bytes.readUIntLE(24, 3),
        height: 1 + bytes.readUIntLE(27, 3),
        format: "webp"
      };
    }
  }
  return jpegDimensions(bytes);
}

function parseGlb(bytes) {
  if (bytes.length < 20) throw new Error("file is too small to be a GLB 2.0 container");
  if (bytes.toString("ascii", 0, 4) !== "glTF") throw new Error("GLB magic header is missing");
  const version = bytes.readUInt32LE(4);
  const declaredLength = bytes.readUInt32LE(8);
  if (version !== 2) throw new Error("unsupported GLB version " + version);
  if (declaredLength !== bytes.length) {
    throw new Error("GLB declared length " + declaredLength + " does not match actual length " + bytes.length);
  }

  const chunks = [];
  let offset = 12;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) throw new Error("truncated GLB chunk header");
    const length = bytes.readUInt32LE(offset);
    const type = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + length;
    if (length % 4 !== 0 || end > bytes.length) throw new Error("invalid GLB chunk length at offset " + offset);
    chunks.push({ type, bytes: bytes.subarray(start, end) });
    offset = end;
  }
  if (offset !== bytes.length) throw new Error("GLB chunks do not end at the declared file boundary");
  const jsonChunk = chunks.find((chunk) => chunk.type === 0x4e4f534a);
  if (!jsonChunk) throw new Error("GLB JSON chunk is missing");
  const jsonText = jsonChunk.bytes.toString("utf8").replace(/[\u0000\u0020]+$/g, "");
  const gltf = JSON.parse(jsonText);
  const binaryChunk = chunks.find((chunk) => chunk.type === 0x004e4942);
  return { gltf, binary: binaryChunk?.bytes ?? Buffer.alloc(0), chunks };
}

function nodeTranslation(node) {
  if (Array.isArray(node.matrix) && node.matrix.length === 16) {
    return [node.matrix[12], node.matrix[13], node.matrix[14]];
  }
  return node.translation ?? [0, 0, 0];
}

function auditAsset(spec, manifestEntry, filePath, config) {
  const checks = [];
  const bytes = readFileSync(filePath);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const parsed = parseGlb(bytes);
  const gltf = parsed.gltf;
  const binary = parsed.binary;

  addCheck(checks, "glb-integrity", gltf.asset?.version === "2.0", "GLB v2 container and glTF asset version are valid");
  addCheck(checks, "embedded-buffer", Array.isArray(gltf.buffers) && gltf.buffers.length === 1
    && !gltf.buffers[0]?.uri && gltf.buffers[0].byteLength <= binary.length,
    "GLB contains one embedded buffer whose declared length fits the BIN chunk");
  addCheck(checks, "manifest-size", !Number.isFinite(manifestEntry.bytes) || manifestEntry.bytes === bytes.length,
    "manifest bytes=" + manifestEntry.bytes + "; actual bytes=" + bytes.length);
  addCheck(checks, "manifest-sha256", !manifestEntry.sha256 || manifestEntry.sha256.toLowerCase() === hash,
    "manifest SHA-256 " + (manifestEntry.sha256 ?? "(not provided)") + "; actual " + hash);
  addCheck(checks, "file-size-budget", bytes.length <= config.budgets.maxFileBytes,
    bytes.length + " bytes; limit " + config.budgets.maxFileBytes + " bytes");

  const nodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];
  const nodeByName = new Map();
  const parents = new Map();
  const duplicateNodeNames = [];
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (typeof node.name === "string" && node.name.length > 0) {
      if (nodeByName.has(node.name)) duplicateNodeNames.push(node.name);
      else nodeByName.set(node.name, index);
    }
    if (node.matrix) {
      const matrix = node.matrix;
      const determinant = finiteArray(matrix, 16)
        ? matrix[0] * (matrix[5] * matrix[10] - matrix[9] * matrix[6])
          - matrix[4] * (matrix[1] * matrix[10] - matrix[9] * matrix[2])
          + matrix[8] * (matrix[1] * matrix[6] - matrix[5] * matrix[2])
        : 0;
      addCheck(checks, "transform-" + index, finiteArray(matrix, 16) && Math.abs(determinant) > 1e-10,
        "node " + (node.name ?? index) + " matrix must be finite and non-singular");
    }
    if (node.translation && !finiteArray(node.translation, 3)) {
      addCheck(checks, "transform-" + index, false, "node " + (node.name ?? index) + " has an invalid translation");
    }
    if (node.rotation) {
      const valid = finiteArray(node.rotation, 4) && Math.hypot(...node.rotation) > 1e-6;
      addCheck(checks, "rotation-" + index, valid, "node " + (node.name ?? index) + " quaternion is finite and non-zero");
    }
    if (node.scale) {
      const valid = finiteArray(node.scale, 3) && node.scale.every((value) => Math.abs(value) > 1e-6);
      addCheck(checks, "scale-" + index, valid, "node " + (node.name ?? index) + " scale is finite and non-zero");
    }
    for (const child of node.children ?? []) {
      if (!Number.isInteger(child) || child < 0 || child >= nodes.length) {
        addCheck(checks, "child-index-" + index, false, "node " + (node.name ?? index) + " references invalid child " + child);
      } else {
        if (parents.has(child)) addCheck(checks, "parent-" + child, false, "node " + child + " has multiple parents");
        parents.set(child, index);
      }
    }
    if (node.mesh !== undefined && (!Number.isInteger(node.mesh) || !gltf.meshes?.[node.mesh])) {
      addCheck(checks, "mesh-reference-" + index, false, "node " + (node.name ?? index) + " references missing mesh " + node.mesh);
    }
  }
  addCheck(checks, "duplicate-node-names", duplicateNodeNames.length === 0,
    duplicateNodeNames.length ? "duplicate names: " + [...new Set(duplicateNodeNames)].join(", ") : "all named nodes are unique");

  const rootIndex = nodeByName.get("SC_ROOT");
  addCheck(checks, "required-root", rootIndex !== undefined, rootIndex === undefined ? "SC_ROOT is missing" : "SC_ROOT found at node " + rootIndex);
  const sceneRoots = gltf.scenes?.[gltf.scene ?? 0]?.nodes ?? [];
  addCheck(checks, "root-active-scene", rootIndex !== undefined && sceneRoots.includes(rootIndex),
    rootIndex === undefined ? "SC_ROOT cannot be checked without a root node" : "SC_ROOT is an active scene root");
  const reachableNodes = new Set();
  const visitNode = (index) => {
    if (reachableNodes.has(index)) return;
    reachableNodes.add(index);
    for (const child of nodes[index]?.children ?? []) visitNode(child);
  };
  for (const sceneRoot of sceneRoots) visitNode(sceneRoot);
  for (const markerName of config.requiredNodes.filter((name) => name !== "SC_ROOT")) {
    const markerIndex = nodeByName.get(markerName);
    const exists = markerIndex !== undefined;
    const directChild = exists && parents.get(markerIndex) === rootIndex;
    addCheck(checks, "marker-" + markerName, exists && directChild,
      exists ? markerName + " exists" + (directChild ? " as a direct SC_ROOT child" : " but is not a direct SC_ROOT child") : markerName + " is missing");
  }

  const gripIndex = nodeByName.get("SC_GRIP");
  if (gripIndex !== undefined) {
    const gripTranslation = nodeTranslation(nodes[gripIndex]);
    addCheck(checks, "grip-origin", finiteArray(gripTranslation, 3)
      && gripTranslation.every((value) => Math.abs(value) <= 1e-5),
      "SC_GRIP local translation is " + JSON.stringify(gripTranslation) + "; expected origin");
  }
  const muzzleIndex = nodeByName.get("SC_MUZZLE");
  const adsIndex = nodeByName.get("SC_ADS");
  if (muzzleIndex !== undefined && gripIndex !== undefined) {
    const muzzle = nodeTranslation(nodes[muzzleIndex]);
    const grip = nodeTranslation(nodes[gripIndex]);
    addCheck(checks, "muzzle-axis", muzzle[2] < grip[2] - 0.1,
      "SC_MUZZLE glTF Z=" + muzzle[2] + "; SC_GRIP Z=" + grip[2] + "; muzzle must point along -Z");
  }
  if (adsIndex !== undefined && gripIndex !== undefined) {
    const ads = nodeTranslation(nodes[adsIndex]);
    const grip = nodeTranslation(nodes[gripIndex]);
    addCheck(checks, "ads-axis", ads[1] > grip[1] + 0.1,
      "SC_ADS glTF Y=" + ads[1] + "; SC_GRIP Y=" + grip[1] + "; sightline must be above grip");
  }
  const ejectIndex = nodeByName.get("SC_EJECT");
  if (ejectIndex !== undefined && gripIndex !== undefined) {
    const eject = nodeTranslation(nodes[ejectIndex]);
    const grip = nodeTranslation(nodes[gripIndex]);
    addCheck(checks, "eject-axis", eject[0] > grip[0] && eject[1] > grip[1] && eject[2] < grip[2],
      "SC_EJECT must be above/right of SC_GRIP and on local -Z; actual=" + JSON.stringify(eject));
  }

  const optionalComponents = config.optionalComponents.map((name) => ({
    name,
    present: nodeByName.has(name)
  }));
  const optionalPresent = optionalComponents.filter((component) => component.present);
  addCheck(checks, "optional-components-inspected", optionalPresent.length > 0,
    optionalPresent.map((component) => component.name).join(", ") || "no optional pivots found; verify this weapon does not require a moving component",
    "WARN");

  let meshCount = 0;
  let triangleCount = 0;
  let meshPrimitiveCount = 0;
  let meshesWithUvs = 0;
  let meshesWithNormals = 0;
  let missingMaterialAssignments = 0;
  const boundsMin = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const boundsMax = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  const meshNames = (gltf.meshes ?? []).map((mesh) => mesh.name).filter(Boolean);
  addCheck(checks, "duplicate-mesh-names", new Set(meshNames).size === meshNames.length,
    new Set(meshNames).size === meshNames.length ? "mesh names are unique" : "duplicate mesh names found");

  for (let meshIndex = 0; meshIndex < (gltf.meshes ?? []).length; meshIndex += 1) {
    const mesh = gltf.meshes[meshIndex];
    meshCount += 1;
    for (let primitiveIndex = 0; primitiveIndex < (mesh.primitives ?? []).length; primitiveIndex += 1) {
      const primitive = mesh.primitives[primitiveIndex];
      meshPrimitiveCount += 1;
      const attributes = primitive.attributes ?? {};
      try {
        if (!Number.isInteger(attributes.POSITION)) throw new Error("POSITION accessor is missing");
        const positions = accessorData(gltf, binary, attributes.POSITION);
        if (positions.components !== 3) throw new Error("POSITION accessor is not VEC3");
        const positionExtents = extents(positions);
        for (let axis = 0; axis < 3; axis += 1) {
          boundsMin[axis] = Math.min(boundsMin[axis], positionExtents.min[axis]);
          boundsMax[axis] = Math.max(boundsMax[axis], positionExtents.max[axis]);
        }

        if (Number.isInteger(attributes.TEXCOORD_0)) {
          const uvs = accessorData(gltf, binary, attributes.TEXCOORD_0);
          const uvExtents = extents(uvs);
          const valid = uvs.components === 2 && uvs.count === positions.count
            && uvExtents.min[0] >= -0.001 && uvExtents.min[1] >= -0.001
            && uvExtents.max[0] <= 1.001 && uvExtents.max[1] <= 1.001;
          if (valid) meshesWithUvs += 1;
          addCheck(checks, "uv-" + meshIndex + "-" + primitiveIndex, valid,
            "UV accessor has " + uvs.count + " vertices; U range " + uvExtents.min[0] + "…" + uvExtents.max[0]
            + ", V range " + uvExtents.min[1] + "…" + uvExtents.max[1]);
        } else {
          addCheck(checks, "uv-" + meshIndex + "-" + primitiveIndex, false, "TEXCOORD_0 is missing");
        }

        if (Number.isInteger(attributes.NORMAL)) {
          const normals = accessorData(gltf, binary, attributes.NORMAL);
          let normalized = normals.components === 3 && normals.count === positions.count;
          let worstDeviation = 0;
          for (let vertex = 0; normalized && vertex < normals.count; vertex += 1) {
            const x = normals.values[vertex * 3];
            const y = normals.values[vertex * 3 + 1];
            const z = normals.values[vertex * 3 + 2];
            const deviation = Math.abs(Math.hypot(x, y, z) - 1);
            worstDeviation = Math.max(worstDeviation, deviation);
            if (deviation > 0.12) normalized = false;
          }
          if (normalized) meshesWithNormals += 1;
          addCheck(checks, "normal-" + meshIndex + "-" + primitiveIndex, normalized,
            "normal vectors are finite and normalized within 0.12; worst deviation " + worstDeviation.toFixed(5));
        } else {
          addCheck(checks, "normal-" + meshIndex + "-" + primitiveIndex, false, "NORMAL attribute is missing");
        }

        const indexCount = Number.isInteger(primitive.indices)
          ? gltf.accessors?.[primitive.indices]?.count ?? 0
          : positions.count;
        const mode = primitive.mode ?? 4;
        if (mode === 4) triangleCount += Math.floor(indexCount / 3);
        else if (mode === 5 || mode === 6) triangleCount += Math.max(0, indexCount - 2);

        const materialValid = Number.isInteger(primitive.material) && Boolean(gltf.materials?.[primitive.material]);
        if (!materialValid) missingMaterialAssignments += 1;
        addCheck(checks, "material-" + meshIndex + "-" + primitiveIndex, materialValid,
          materialValid ? "primitive references material " + primitive.material : "primitive has no valid material reference");
      } catch (error) {
        addCheck(checks, "primitive-" + meshIndex + "-" + primitiveIndex, false,
          error instanceof Error ? error.message : String(error));
      }
    }
  }

  const boundsValid = boundsMin.every(Number.isFinite) && boundsMax.every(Number.isFinite)
    && boundsMax.every((value, axis) => value - boundsMin[axis] > 1e-6);
  addCheck(checks, "bounding-box", boundsValid,
    boundsValid ? "local-space bounds min=" + JSON.stringify(boundsMin) + " max=" + JSON.stringify(boundsMax)
      : "mesh bounds are missing, non-finite or degenerate");
  addCheck(checks, "mesh-count", meshCount > 0, meshCount + " glTF meshes / " + meshPrimitiveCount + " primitives");
  addCheck(checks, "triangle-budget", triangleCount > 0 && triangleCount <= config.budgets.maxTriangles,
    triangleCount + " triangles; limit " + config.budgets.maxTriangles);
  addCheck(checks, "uv-coverage", meshPrimitiveCount > 0 && meshesWithUvs === meshPrimitiveCount,
    meshesWithUvs + " of " + meshPrimitiveCount + " primitives have valid UVs");
  addCheck(checks, "normal-coverage", meshPrimitiveCount > 0 && meshesWithNormals === meshPrimitiveCount,
    meshesWithNormals + " of " + meshPrimitiveCount + " primitives have valid normals");
  addCheck(checks, "material-coverage", meshPrimitiveCount > 0 && missingMaterialAssignments === 0,
    (meshPrimitiveCount - missingMaterialAssignments) + " of " + meshPrimitiveCount + " primitives have material assignments");

  const materials = gltf.materials ?? [];
  const materialNames = materials.map((material) => material.name).filter(Boolean);
  addCheck(checks, "duplicate-material-names", new Set(materialNames).size === materialNames.length,
    new Set(materialNames).size === materialNames.length ? "material names are unique" : "duplicate material names found");

  const images = gltf.images ?? [];
  const imageReports = [];
  let texturePayloadBytes = 0;
  let textureMemoryBytes = 0;
  let largestTextureDimension = 0;
  let unembeddedImages = 0;
  for (let imageIndex = 0; imageIndex < images.length; imageIndex += 1) {
    const image = images[imageIndex];
    const imageBytes = getImageBytes(gltf, binary, image);
    if (!imageBytes) {
      unembeddedImages += 1;
      imageReports.push({ index: imageIndex, name: image.name ?? null, embedded: false, width: null, height: null, payloadBytes: null, estimatedGpuBytes: null });
      continue;
    }
    const dimensions = imageDimensions(imageBytes);
    if (!dimensions) {
      addCheck(checks, "texture-dimensions-" + imageIndex, false,
        (image.name ?? "image " + imageIndex) + ": embedded image format or dimensions could not be decoded");
      imageReports.push({ index: imageIndex, name: image.name ?? null, embedded: true, width: null, height: null, payloadBytes: imageBytes.length, estimatedGpuBytes: null });
      continue;
    }
    const gpuBytes = Math.ceil(dimensions.width * dimensions.height * 4 * 4 / 3);
    texturePayloadBytes += imageBytes.length;
    textureMemoryBytes += gpuBytes;
    largestTextureDimension = Math.max(largestTextureDimension, dimensions.width, dimensions.height);
    imageReports.push({
      index: imageIndex,
      name: image.name ?? null,
      embedded: true,
      format: dimensions.format,
      width: dimensions.width,
      height: dimensions.height,
      payloadBytes: imageBytes.length,
      estimatedGpuBytes: gpuBytes
    });
    addCheck(checks, "texture-dimensions-" + imageIndex,
      dimensions.width > 0 && dimensions.height > 0
      && dimensions.width <= config.budgets.maxTextureDimension
      && dimensions.height <= config.budgets.maxTextureDimension,
      (image.name ?? "image " + imageIndex) + ": " + dimensions.width + "×" + dimensions.height
      + "; max dimension " + config.budgets.maxTextureDimension);
    addCheck(checks, "texture-memory-" + imageIndex, gpuBytes <= config.budgets.maxTextureMemoryBytes,
      (image.name ?? "image " + imageIndex) + ": estimated mipmapped RGBA memory " + gpuBytes + " bytes");
  }
  addCheck(checks, "embedded-images", unembeddedImages === 0,
    images.length + " images; " + unembeddedImages + " external or unreadable image payloads");
  addCheck(checks, "aggregate-texture-memory",
    textureMemoryBytes <= config.budgets.maxAggregateTextureMemoryBytes,
    textureMemoryBytes + " estimated bytes; limit " + config.budgets.maxAggregateTextureMemoryBytes);

  let invalidTextureReferences = 0;
  for (let textureIndex = 0; textureIndex < (gltf.textures ?? []).length; textureIndex += 1) {
    const texture = gltf.textures[textureIndex];
    if (!Number.isInteger(texture.source) || !images[texture.source]) invalidTextureReferences += 1;
    if (texture.sampler !== undefined && !gltf.samplers?.[texture.sampler]) invalidTextureReferences += 1;
  }
  for (const material of materials) {
    const slots = [material.pbrMetallicRoughness?.baseColorTexture,
      material.pbrMetallicRoughness?.metallicRoughnessTexture,
      material.normalTexture, material.occlusionTexture, material.emissiveTexture];
    for (const slot of slots) {
      if (slot && (!Number.isInteger(slot.index) || !gltf.textures?.[slot.index])) invalidTextureReferences += 1;
    }
  }
  addCheck(checks, "texture-references", invalidTextureReferences === 0,
    invalidTextureReferences + " invalid texture or sampler references");

  const animations = gltf.animations ?? [];
  const animationNames = new Set(animations.map((animation) => animation.name).filter(Boolean));
  const animationReports = [];
  for (const clipName of config.requiredAnimationClips) {
    const clip = animations.find((animation) => animation.name === clipName);
    if (!clip) {
      addCheck(checks, "animation-" + clipName, false, clipName + " is missing");
      animationReports.push({ name: clipName, present: false, channels: 0, durationSeconds: 0 });
      continue;
    }
    let duration = 0;
    let samplerValid = true;
    for (const sampler of clip.samplers ?? []) {
      try {
        const input = accessorData(gltf, binary, sampler.input);
        const range = extents(input);
        duration = Math.max(duration, range.max[0] - range.min[0]);
      } catch {
        samplerValid = false;
      }
    }
    const channelCount = clip.channels?.length ?? 0;
    const channelRefsValid = clip.channels.every((channel) => {
      const sampler = clip.samplers?.[channel.sampler];
      if (!sampler) return false;
      try {
        const output = accessorData(gltf, binary, sampler.output);
        return output.count > 0;
      } catch {
        return false;
      }
    });
    const targetRefsValid = clip.channels.every((channel) =>
      Number.isInteger(channel.target?.node)
      && Boolean(nodes[channel.target.node])
      && reachableNodes.has(channel.target.node)
      && ["translation", "rotation", "scale", "weights"].includes(channel.target?.path)
    );
    const valid = channelCount > 0 && duration > 0 && samplerValid && channelRefsValid && targetRefsValid;
    addCheck(checks, "animation-" + clipName, valid,
      clipName + ": " + channelCount + " channels, " + duration.toFixed(3)
      + " seconds; sampler outputs and target nodes " + (channelRefsValid && targetRefsValid ? "valid" : "invalid"));
    animationReports.push({ name: clipName, present: true, channels: channelCount, durationSeconds: duration, valid });
  }
  addCheck(checks, "animation-name-duplicates", animationNames.size === animations.length,
    animationNames.size === animations.length ? "animation clip names are unique" : "one or more animation clip names are missing or duplicated");

  const manifestTriangleCount = manifestEntry.triangles;
  addCheck(checks, "manifest-triangles", !Number.isFinite(manifestTriangleCount) || manifestTriangleCount === triangleCount,
    "manifest triangles=" + manifestTriangleCount + "; actual triangles=" + triangleCount);

  const failed = checks.some((check) => check.status === "FAIL");
  const legacyWarnings = [];
  if (rootIndex === undefined) legacyWarnings.push("SC_ROOT is absent");
  for (const markerName of config.requiredNodes.filter((name) => name !== "SC_ROOT")) {
    const markerIndex = nodeByName.get(markerName);
    if (markerIndex === undefined) legacyWarnings.push(markerName + " is absent");
    else if (parents.get(markerIndex) !== rootIndex) legacyWarnings.push(markerName + " is outside the required SC_ROOT hierarchy");
  }
  for (const clipName of config.requiredAnimationClips) {
    if (!animationNames.has(clipName)) legacyWarnings.push("animation " + clipName + " is absent");
  }
  const binaryIntegrityPassed = checks
    .filter((check) => check.id === "glb-integrity" || check.id === "embedded-buffer")
    .every((check) => check.status === "PASS");
  const classification = !binaryIntegrityPassed
    ? "INVALID"
    : legacyWarnings.length > 0
      ? "LEGACY"
      : failed
        ? "NONCOMPLIANT"
        : "PIPELINE_COMPLIANT";
  return {
    id: spec.id,
    name: spec.name,
    file: spec.file,
    path: spec.path,
    publicUrl: spec.publicUrl,
    classification,
    legacyWarnings,
    status: failed ? "FAILED" : "STRUCTURALLY PASSED",
    structuralPassed: !failed,
    generatedAtUtc,
    fileSizeBytes: bytes.length,
    sha256: hash,
    metrics: {
      meshCount,
      primitiveCount: meshPrimitiveCount,
      triangleCount,
      bounds: boundsValid ? { min: boundsMin, max: boundsMax } : null,
      textureCount: images.length,
      texturePayloadBytes,
      textureMemoryBytes,
      textureMemoryMiB: Number((textureMemoryBytes / 1024 / 1024).toFixed(3)),
      largestTextureDimension,
      materialCount: materials.length,
      nodeCount: nodes.length,
      animationCount: animations.length,
      animations: animationReports,
      optionalComponents,
      images: imageReports
    },
    checks
  };
}

function previewCoverage(spec) {
  const folder = join(previewsDir, spec.id);
  const files = config.previewFiles.map((file) => {
    const path = join(folder, file);
    const present = existsSync(path) && statSync(path).size > 1024;
    return { file, present, bytes: present ? statSync(path).size : 0 };
  });
  return {
    complete: files.every((file) => file.present),
    count: files.filter((file) => file.present).length,
    total: files.length,
    files
  };
}

function validApproval(approval, coverage) {
  if (!approval || approval.status !== "APPROVED" || !coverage.complete) return false;
  if (!approval.reviewer || !approval.reviewedAt || !approval.notes) return false;
  const reviewed = new Set(approval.reviewedPreviews ?? []);
  return config.previewFiles.every((file) => reviewed.has(file));
}

function writeReports(reports) {
  mkdirSync(outputDir, { recursive: true });
  for (const report of reports) {
    writeFileSync(join(outputDir, report.id + ".json"), JSON.stringify(report, null, 2) + "\n");
  }
  const counts = Object.fromEntries(config.statuses.map((status) => [
    status,
    reports.filter((report) => report.status === status).length
  ]));
  const summary = {
    schemaVersion: 1,
    generatedAtUtc,
    source: {
      manifest: config.manifestPath,
      branchBase: "art/weapon-vx4-carbine",
      previewDirectory: "artifacts/weapon-previews"
    },
    statusCounts: counts,
    assets: reports.map((report) => ({
      id: report.id,
      name: report.name,
      file: report.file,
      status: report.status,
      classification: report.classification ?? (report.status === "PENDING" ? "MISSING" : null),
      fileSizeBytes: report.fileSizeBytes ?? null,
      triangleCount: report.metrics?.triangleCount ?? null,
      textureMemoryMiB: report.metrics?.textureMemoryMiB ?? null,
      previewCoverage: report.previewCoverage ?? null,
      sha256: report.sha256 ?? null
    }))
  };
  writeFileSync(join(outputDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");

  const lines = [
    "# SHOTCLASH weapon asset QA",
    "",
    "Generated: " + generatedAtUtc,
    "",
    "| Weapon | Status | Classification | GLB size | Triangles | Texture memory | Preview coverage |",
    "|---|---|---|---:|---:|---:|---:|"
  ];
  for (const report of reports) {
    lines.push("| " + report.name + " | " + report.status + " | " + (report.classification ?? (report.status === "PENDING" ? "MISSING" : "—")) + " | "
      + (report.fileSizeBytes === undefined ? "—" : (report.fileSizeBytes / 1024 / 1024).toFixed(2) + " MiB")
      + " | " + (report.metrics?.triangleCount ?? "—")
      + " | " + (report.metrics?.textureMemoryMiB === undefined ? "—" : report.metrics.textureMemoryMiB + " MiB")
      + " | " + (report.previewCoverage ? report.previewCoverage.count + "/" + report.previewCoverage.total : "0/" + config.previewFiles.length)
      + " |");
  }
  lines.push("", "## Status definitions", "",
    "- PENDING: expected GLB or manifest entry is missing; no approval is implied.",
    "- STRUCTURALLY PASSED: exported GLB passed machine checks, but the complete visual capture set is not available.",
    "- VISUAL REVIEW REQUIRED: structural checks and the required preview capture set exist; a human must inspect them.",
    "- APPROVED: an explicit reviewer record covers every required preview in the QA configuration.",
    "- FAILED: one or more structural, integrity, budget, marker, material or animation checks failed.",
    "",
    "Structural success never grants visual approval.");
  writeFileSync(join(outputDir, "summary.md"), lines.join("\n") + "\n");
  return summary;
}

let manifest;
try {
  manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
} catch (error) {
  console.error("[weapon-asset-audit] Cannot read manifest: " + (error instanceof Error ? error.message : String(error)));
  process.exit(2);
}

const manifestAssets = Array.isArray(manifest.assets) ? manifest.assets : [];
const reports = [];

for (const spec of config.weapons) {
  const filePath = resolve(ROOT, "client/public/assets/weapons", spec.file);
  const manifestEntry = manifestAssets.find((asset) => asset.id === spec.id || asset.file === spec.file);
  let report;

  if (!existsSync(filePath)) {
    report = {
      id: spec.id,
      name: spec.name,
      file: spec.file,
      path: filePath,
      status: "PENDING",
      classification: "MISSING",
      structuralPassed: false,
      generatedAtUtc,
      checks: [{ id: "asset-present", status: "PENDING", detail: "Expected production GLB is missing; no placeholder is substituted." }]
    };
  } else if (!manifestEntry) {
    report = {
      id: spec.id,
      name: spec.name,
      file: spec.file,
      path: filePath,
      status: "FAILED",
      classification: "MANIFEST_MISMATCH",
      structuralPassed: false,
      generatedAtUtc,
      checks: [{ id: "manifest-entry", status: "FAIL", detail: "GLB exists but no matching production manifest entry exists." }]
    };
  } else {
    try {
      report = auditAsset(spec, manifestEntry, filePath, config);
    } catch (error) {
      report = {
        id: spec.id,
        name: spec.name,
        file: spec.file,
        path: filePath,
        status: "FAILED",
        classification: "INVALID",
        structuralPassed: false,
        generatedAtUtc,
        checks: [{ id: "audit-exception", status: "FAIL", detail: error instanceof Error ? error.message : String(error) }]
      };
    }
  }

  const coverage = previewCoverage(spec);
  report.previewCoverage = coverage;
  const approval = config.approvals?.[spec.id];
  if (report.status !== "FAILED" && report.status !== "PENDING") {
    if (validApproval(approval, coverage)) {
      report.status = "APPROVED";
      report.visualReview = {
        status: "APPROVED",
        reviewer: approval.reviewer,
        reviewedAt: approval.reviewedAt,
        notes: approval.notes
      };
    } else if (coverage.complete) {
      report.status = "VISUAL REVIEW REQUIRED";
      report.visualReview = { status: "REQUIRED", detail: "All required screenshots exist; human visual sign-off is still missing." };
    } else {
      report.status = "STRUCTURALLY PASSED";
      report.visualReview = {
        status: "PENDING CAPTURE",
        detail: "Structural checks passed. " + coverage.count + " of " + coverage.total + " required preview images exist."
      };
    }
  }
  reports.push(report);
}

const summary = writeReports(reports);
console.log("[weapon-asset-audit] Reports written to " + outputDir);
console.log(JSON.stringify(summary.statusCounts, null, 2));
for (const report of reports) {
  console.log(report.status.padEnd(23) + " " + report.id + " — " + report.name);
  for (const check of report.checks ?? []) {
    if (check.status === "FAIL") console.error("  FAIL " + check.id + ": " + check.detail);
  }
}

const blocking = reports.filter((report) => report.status === "FAILED" || report.status === "PENDING");
if (strict && blocking.length > 0) {
  console.error("[weapon-asset-audit] Strict mode failed: " + blocking.length + " asset(s) are FAILED or PENDING.");
  process.exitCode = 1;
}
