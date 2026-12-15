import { describe, expect, it } from "vitest";
import { EnvironmentalInteraction } from "../server/src/EnvironmentalInteraction.js";
import { getArenaBlockers, getArenaSpawn, isPlayerPositionBlocked } from "../shared/arenaGeometry.js";

describe("server-authoritative environmental interaction", () => {
  it("uses per-object health and removes destroyed objects from collision", () => {
    const environment = new EnvironmentalInteraction("industrial");
    const crate = environment.getObject("industrial-crate-east")!;
    const cover = environment.getObject("industrial-cover-south")!;
    const initialBlockers = environment.getCollisionBlockers().length;

    expect(crate.maxHealth).toBe(100);
    expect(cover.maxHealth).toBeGreaterThan(crate.maxHealth);

    const result = environment.damage(crate.id, crate.maxHealth);
    expect(result.changed[0]).toMatchObject({ id: crate.id, health: 0, destroyed: true });
    expect(environment.getCollisionBlockers()).toHaveLength(initialBlockers - 1);
    expect(environment.getObject(crate.id)?.collisionEnabled).toBe(false);
  });

  it("raycasts the nearest intact destructible object", () => {
    const environment = new EnvironmentalInteraction("industrial");
    const hit = environment.raycast(
      { x: 18, y: 1.2, z: 18 },
      { x: -Math.SQRT1_2, y: 0, z: -Math.SQRT1_2 },
      30
    );
    expect(hit?.object.id).toBe("industrial-crate-east");
    expect(hit?.distance).toBeGreaterThan(0);
  });

  it("chains explosive barrels and returns explosion events", () => {
    const environment = new EnvironmentalInteraction("industrial");
    const result = environment.damage("industrial-barrel-west", 55);
    expect(result.explosions.map((explosion) => explosion.id)).toEqual([
      "industrial-barrel-west",
      "industrial-barrel-west-2"
    ]);
    expect(environment.getObject("industrial-barrel-west-2")?.destroyed).toBe(true);
  });

  it("restores health and collision for a fresh match", () => {
    const environment = new EnvironmentalInteraction("cargo");
    const crate = environment.getObject("cargo-crate-north")!;
    environment.damage(crate.id, crate.maxHealth);
    expect(crate.destroyed).toBe(true);

    const reset = environment.reset();
    expect(reset.every((object) => object.health === object.maxHealth && !object.destroyed)).toBe(true);
    expect(environment.getCollisionBlockers()).toHaveLength(reset.length);
  });

  it("ignores invalid damage and unknown identifiers", () => {
    const environment = new EnvironmentalInteraction("industrial");
    const crate = environment.getObject("industrial-crate-east")!;
    expect(environment.damage(crate.id, Number.NaN).changed).toHaveLength(0);
    expect(environment.damage("not-a-real-object", 999).changed).toHaveLength(0);
    expect(crate.health).toBe(crate.maxHealth);
  });
  for (const mapId of ["industrial", "cargo"] as const) {
    it("keeps " + mapId + " props clear of static geometry and player spawns", () => {
      const environment = new EnvironmentalInteraction(mapId);
      const dynamicBlockers = environment.getCollisionBlockers();
      for (const dynamic of dynamicBlockers) {
        for (const fixed of getArenaBlockers(mapId)) {
          const overlaps = dynamic.min.x < fixed.max.x && dynamic.max.x > fixed.min.x
            && dynamic.min.y < fixed.max.y && dynamic.max.y > fixed.min.y
            && dynamic.min.z < fixed.max.z && dynamic.max.z > fixed.min.z;
          expect(overlaps).toBe(false);
        }
      }
      for (const mode of ["ffa", "tdm"] as const) {
        for (let ordinal = 0; ordinal < 8; ordinal += 1) {
          const spawn = getArenaSpawn(mapId, mode, ordinal, ordinal % 2);
          expect(isPlayerPositionBlocked({ x: spawn.x, y: 0.92, z: spawn.z }, dynamicBlockers)).toBe(false);
        }
      }
    });
  }
});
