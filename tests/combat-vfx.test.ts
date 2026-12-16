import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CombatVFX } from "../client/src/game/CombatVFX.js";

describe("CombatVFX", () => {
  let scene: THREE.Scene;
  let vfx: CombatVFX;

  beforeEach(() => {
    scene = new THREE.Scene();
    vfx = new CombatVFX(scene, { seed: 42 });
  });

  afterEach(() => {
    vfx.dispose();
  });

  it("recycles short-lived tracer instances after their lifetime", () => {
    vfx.spawnTracer(
      new THREE.Vector3(0, 1.4, 0),
      new THREE.Vector3(0, 0, -1),
      "assaultRifle"
    );

    expect(vfx.getStats().activeByPool.tracer).toBe(1);
    expect(vfx.getStats().activeParticles).toBe(1);

    vfx.update(0.1);

    expect(vfx.getStats().activeByPool.tracer).toBe(0);
    expect(vfx.getStats().activeParticles).toBe(0);
  });

  it("keeps the global particle count within the configured hard limit", () => {
    vfx.dispose();
    vfx = new CombatVFX(scene, { maxParticles: 5, seed: 7 });

    for (let index = 0; index < 6; index += 1) {
      vfx.spawnImpact(
        { x: index * 0.1, y: 0.8, z: -4 },
        { x: 0, y: 1, z: 0 },
        "concrete"
      );
    }

    const stats = vfx.getStats();
    expect(stats.activeParticles).toBeLessThanOrEqual(5);
    expect(stats.maxParticles).toBe(5);
    expect(stats.droppedSpawns).toBeGreaterThan(0);
  });

  it("uses distinct pooled families for hard and soft surface impacts", () => {
    vfx.spawnImpact({ x: 0, y: 1, z: 0 }, { x: 0, y: 1, z: 0 }, "concrete");
    vfx.spawnImpact({ x: 1, y: 1, z: 0 }, { x: 0, y: 1, z: 0 }, "metal");
    vfx.spawnImpact({ x: 2, y: 1, z: 0 }, { x: 0, y: 1, z: 0 }, "shippingContainer");
    vfx.spawnImpact({ x: 3, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, "ground");

    const pools = vfx.getStats().activeByPool;
    expect(pools.dust).toBeGreaterThan(0);
    expect(pools.debris).toBeGreaterThan(0);
    expect(pools.spark).toBeGreaterThan(0);
    expect(pools.ring).toBeGreaterThan(0);
    expect(pools.tracer).toBeGreaterThan(0);
  });

  it("produces repeatable particle trajectories for the same seed", () => {
    const sampleFirstDustPosition = (seed: number): THREE.Vector3 => {
      const sampleScene = new THREE.Scene();
      const sampleVfx = new CombatVFX(sampleScene, { seed });
      sampleVfx.spawnImpact(
        { x: 0, y: 1, z: 0 },
        { x: 0, y: 1, z: 0 },
        "concrete"
      );
      sampleVfx.update(0.016);

      const dustMesh = sampleScene.children.find(
        (object): object is THREE.InstancedMesh =>
          object instanceof THREE.InstancedMesh && object.name === "SHOTCLASH_VFX_DUST"
      );
      if (!dustMesh) {
        sampleVfx.dispose();
        throw new Error("Dust instance pool was not created");
      }

      const matrix = new THREE.Matrix4();
      dustMesh.getMatrixAt(0, matrix);
      const position = new THREE.Vector3().setFromMatrixPosition(matrix);
      sampleVfx.dispose();
      return position;
    };

    const first = sampleFirstDustPosition(1234);
    const second = sampleFirstDustPosition(1234);
    expect(first.x).toBeCloseTo(second.x, 7);
    expect(first.y).toBeCloseTo(second.y, 7);
    expect(first.z).toBeCloseTo(second.z, 7);
  });

  it("supports muzzle flashes, hit confirmation and shell casing cleanup", () => {
    vfx.spawnMuzzleFlash(
      { x: 0, y: 1.5, z: 0 },
      { x: 0, y: 0, z: -1 },
      "sniper"
    );
    vfx.spawnHitEffect({ x: 0, y: 1.6, z: -8 }, "headshot", { x: 0, y: 0, z: 1 });
    vfx.spawnShellCasing(
      { x: 0.2, y: 1.4, z: 0 },
      { x: 0, y: 0, z: -1 },
      "assaultRifle"
    );

    expect(vfx.getStats().activeParticles).toBeGreaterThan(0);
    for (let frame = 0; frame < 40; frame += 1) vfx.update(0.1);
    expect(vfx.getStats().activeByPool.flash).toBe(0);
    expect(vfx.getStats().activeByPool.shell).toBe(0);
    expect(vfx.getStats().activeByPool.ring).toBe(0);
  });

  it("removes pooled scene objects on dispose and ignores later spawns", () => {
    expect(scene.children.length).toBeGreaterThan(0);
    vfx.dispose();

    expect(scene.children).toHaveLength(0);
    vfx.spawnTracer(
      { x: 0, y: 1, z: 0 },
      { x: 0, y: 0, z: -1 },
      "pistol"
    );
    vfx.update(0.1);
    expect(vfx.getStats().activeParticles).toBe(0);
  });
});
