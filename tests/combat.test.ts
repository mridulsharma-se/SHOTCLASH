import { describe, expect, it } from "vitest";
import { directionFromYawPitch, rayAabbIntersection, raySphereIntersection } from "../shared/combat.js";
import { ARENA_BLOCKERS, CARGO_BLOCKERS, getArenaBlockers, getArenaSpawn, isPlayerPositionBlocked } from "../shared/arenaGeometry.js";
import { WEAPONS } from "../shared/gameConfig.js";

describe("map-aware spawn layouts", () => {
  for (const mapId of ["industrial", "cargo"] as const) {
    for (const mode of ["ffa", "tdm"] as const) {
      it(`keeps all ${mapId} ${mode.toUpperCase()} player spawns clear of cover`, () => {
        const blockers = getArenaBlockers(mapId);
        for (let ordinal = 0; ordinal < 8; ordinal += 1) {
          const spawn = getArenaSpawn(mapId, mode, ordinal, ordinal % 2);
          expect(isPlayerPositionBlocked({ x: spawn.x, y: 0.92, z: spawn.z }, blockers)).toBe(false);
        }
      });
      if (mode === "tdm") {
        it(`mirrors ${mapId} TDM spawn pairs across the arena center`, () => {
          for (let ordinal = 0; ordinal < 8; ordinal += 2) {
            const teamZero = getArenaSpawn(mapId, "tdm", ordinal, 0);
            const teamOne = getArenaSpawn(mapId, "tdm", ordinal + 1, 1);
            expect(teamOne.x).toBe(-teamZero.x);
            expect(teamOne.z).toBe(teamZero.z);
          }
        });
      }
    }
  }
});

describe("cargo FFA flank symmetry", () => {
  it("places each cargo FFA spawn pair on mirrored sides of the same lane", () => {
    for (let ordinal = 0; ordinal < 8; ordinal += 2) {
      const left = getArenaSpawn("cargo", "ffa", ordinal);
      const right = getArenaSpawn("cargo", "ffa", ordinal + 1);
      expect(right.x).toBe(-left.x);
      expect(right.z).toBe(left.z);
    }
  });
});

describe("FPS combat math", () => {
  it("blocks a standing player capsule inside central industrial cover", () => {
    expect(isPlayerPositionBlocked({ x: 0, y: 0.92, z: 0 })).toBe(true);
    expect(isPlayerPositionBlocked({ x: -20, y: 0.92, z: 0 })).toBe(false);
    expect(isPlayerPositionBlocked({ x: 0, y: 2.25, z: 0 })).toBe(false);
  });

  it("selects cargo map collision separately from industrial collision", () => {
    expect(getArenaBlockers("cargo")).toBe(CARGO_BLOCKERS);
    expect(isPlayerPositionBlocked({ x: -16, y: 0.92, z: -14 }, CARGO_BLOCKERS)).toBe(true);
    expect(isPlayerPositionBlocked({ x: -16, y: 0.92, z: -14 }, ARENA_BLOCKERS)).toBe(false);
  });

  it("treats the upper cargo-container tiers as player and hitscan cover", () => {
    const upperContainer = CARGO_BLOCKERS.find((blocker) =>
      Math.abs(blocker.min.x + 22) < 1e-6 && Math.abs(blocker.max.x + 10) < 1e-6 &&
      Math.abs(blocker.min.y - 2.4) < 1e-6 && Math.abs(blocker.max.y - 4.8) < 1e-6 &&
      Math.abs(blocker.min.z + 16) < 1e-6 && Math.abs(blocker.max.z + 12) < 1e-6
    );
    expect(upperContainer).toBeDefined();
    expect(isPlayerPositionBlocked({ x: -16, y: 3.2, z: -14 }, CARGO_BLOCKERS)).toBe(true);
    expect(rayAabbIntersection(
      { x: -16, y: 3.2, z: 0 },
      { x: 0, y: 0, z: -1 },
      upperContainer!,
      100
    )).toBeCloseTo(12);
  });

  it("configures the shotgun as eight pellets per shell", () => {
    expect(WEAPONS.shotgun.pellets).toBe(8);
    expect(WEAPONS.shotgun.damage * WEAPONS.shotgun.pellets).toBe(96);
  });
  it("points down the negative Z axis at zero yaw and pitch", () => {
    const direction = directionFromYawPitch(0, 0);
    expect(direction.x).toBeCloseTo(0);
    expect(direction.y).toBeCloseTo(0);
    expect(direction.z).toBeCloseTo(-1);
  });

  it("finds a sphere directly in front of the shooter", () => {
    const distance = raySphereIntersection(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: -1 },
      { x: 0, y: 0, z: -10 },
      1,
      100
    );
    expect(distance).toBe(9);
  });

  it("rejects a target outside the ray", () => {
    const distance = raySphereIntersection(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: -1 },
      { x: 4, y: 0, z: -10 },
      1,
      100
    );
    expect(distance).toBeNull();
  });

  it("rejects targets beyond weapon range", () => {
    const distance = raySphereIntersection(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: -1 },
      { x: 0, y: 0, z: -30 },
      1,
      20
    );
    expect(distance).toBeNull();
  });

  it("blocks shots behind an industrial arena wall", () => {
    const distance = rayAabbIntersection(
      { x: 0, y: 2, z: 0 },
      { x: 0, y: 0, z: -1 },
      ARENA_BLOCKERS[0],
      100
    );
    expect(distance).toBe(29.4);
  });

  it("rejects rays that miss all blocker bounds", () => {
    const distance = rayAabbIntersection(
      { x: 0, y: 2, z: 0 },
      { x: 0, y: 0, z: -1 },
      ARENA_BLOCKERS[4],
      100
    );
    expect(distance).toBeNull();
  });
});
