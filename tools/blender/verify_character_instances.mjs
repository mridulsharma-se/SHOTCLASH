import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone as cloneSkeleton } from "three/addons/utils/SkeletonUtils.js";

const assetDirectory = path.resolve(process.argv[2] ?? "client/public/assets/characters");
const requiredClips = ["idle", "walk", "run", "death"];

function meshObjects(root) {
  const meshes = [];
  root.traverse((object) => {
    if (object instanceof THREE.Mesh) meshes.push(object);
  });
  return meshes;
}

function skinnedMeshes(root) {
  const meshes = [];
  root.traverse((object) => {
    if (object instanceof THREE.SkinnedMesh) meshes.push(object);
  });
  return meshes;
}

function disposeInstance(root, mixer) {
  mixer.stopAllAction();
  mixer.uncacheRoot(root);
  const skeletons = new Set();
  root.traverse((object) => {
    if (object instanceof THREE.SkinnedMesh) skeletons.add(object.skeleton);
  });
  for (const skeleton of skeletons) skeleton.dispose();
  return skeletons;
}

function disposeTemplate(gltf) {
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  const skeletons = new Set();
  gltf.scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    geometries.add(object.geometry);
    if (object instanceof THREE.SkinnedMesh) skeletons.add(object.skeleton);
    const list = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of list) {
      materials.add(material);
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) textures.add(value);
      }
    }
  });
  for (const texture of textures) texture.dispose();
  for (const material of materials) material.dispose();
  for (const geometry of geometries) geometry.dispose();
  for (const skeleton of skeletons) skeleton.dispose();
}

async function verifyTeam(team) {
  const filename = `shotclash_soldier_${team}.glb`;
  const bytes = await readFile(path.join(assetDirectory, filename));
  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const loader = new GLTFLoader();
  const gltf = await loader.parseAsync(arrayBuffer, "");

  for (const token of requiredClips) {
    assert.ok(gltf.animations.some((clip) => clip.name.toLowerCase().includes(token)), `${filename} missing ${token} clip`);
  }

  const templateMeshes = meshObjects(gltf.scene);
  const templateSkinnedMeshes = skinnedMeshes(gltf.scene);
  assert.equal(
    templateMeshes.length,
    templateSkinnedMeshes.length,
    `${filename} contains unskinned mesh objects: ${templateMeshes.filter((mesh) => !(mesh instanceof THREE.SkinnedMesh)).map((mesh) => mesh.name).join(", ")}`
  );

  const first = cloneSkeleton(gltf.scene);
  const second = cloneSkeleton(gltf.scene);
  const firstMeshes = skinnedMeshes(first);
  const secondMeshes = skinnedMeshes(second);
  assert.ok(firstMeshes.length >= 2, `${filename} should have a skinned body and weapon mesh`);
  assert.equal(firstMeshes.length, secondMeshes.length);

  for (let index = 0; index < firstMeshes.length; index += 1) {
    const a = firstMeshes[index];
    const b = secondMeshes[index];
    assert.equal(a.name, b.name, "clone mesh order/name must remain stable");
    assert.equal(a.geometry, b.geometry, "clones should share immutable geometry");
    assert.equal(a.material, b.material, "clones should share immutable PBR materials");
    assert.notEqual(a.skeleton, b.skeleton, "each player clone must own an independent skeleton");
    assert.notEqual(a.skeleton.bones[0], b.skeleton.bones[0], "each player clone must own independent bone objects");
  }

  const firstBone = firstMeshes[0].skeleton.bones.find((bone) => bone.name === "thigh.L");
  const secondBone = secondMeshes[0].skeleton.bones.find((bone) => bone.name === "thigh.L");
  assert.ok(firstBone && secondBone, `${filename} must expose named thigh.L bone`);
  const secondInitialRotation = secondBone.rotation.x;
  firstBone.rotation.x += 0.25;
  assert.equal(secondBone.rotation.x, secondInitialRotation, "posing one player must not deform another player");
  firstBone.rotation.x -= 0.25;

  const idleClip = gltf.animations.find((clip) => clip.name.toLowerCase().includes("idle"));
  const walkClip = gltf.animations.find((clip) => clip.name.toLowerCase().includes("walk"));
  assert.ok(idleClip && walkClip);
  const firstMixer = new THREE.AnimationMixer(first);
  const secondMixer = new THREE.AnimationMixer(second);
  const walkAction = firstMixer.clipAction(walkClip).play();
  const idleAction = secondMixer.clipAction(idleClip).play();
  for (let frame = 0; frame < 60; frame += 1) {
    firstMixer.update(1 / 60);
    secondMixer.update(1 / 60);
  }
  first.updateMatrixWorld(true);
  second.updateMatrixWorld(true);
  assert.ok(walkAction.time > 0.5 && idleAction.time > 0.5, "both independent mixers must advance");
  assert.ok(Math.abs(firstBone.rotation.x - secondBone.rotation.x) > 0.02, "walk and idle clips must produce distinct poses");

  let sharedGeometryDisposals = 0;
  const sharedGeometry = firstMeshes[0].geometry;
  const originalGeometryDispose = sharedGeometry.dispose.bind(sharedGeometry);
  sharedGeometry.dispose = () => {
    sharedGeometryDisposals += 1;
    originalGeometryDispose();
  };

  const firstSkeletons = disposeInstance(first, firstMixer);
  const secondSkeletons = disposeInstance(second, secondMixer);
  assert.ok(firstSkeletons.size > 0 && secondSkeletons.size > 0);
  assert.equal(sharedGeometryDisposals, 0, "disposing player instances must not dispose shared template geometry");

  disposeTemplate(gltf);
  assert.equal(sharedGeometryDisposals, 1, "template disposal should release shared geometry exactly once");
  console.log(`Verified ${team} character: ${firstMeshes.length} skinned meshes, independent skeletons/mixers, four clips and shared-resource disposal`);
}

await verifyTeam("red");
await verifyTeam("blue");
console.log("SHOTCLASH multi-instance character smoke test passed.");
