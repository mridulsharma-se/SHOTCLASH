import { describe, expect, it } from "vitest";
import { MINIMAP_MAPS } from "../client/src/game/minimapMapData.js";
import {
  clampMinimapOpacity,
  clampMinimapSize,
  getActiveMinimapPings,
  getMinimapHeading,
  isMinimapEnemyRevealed,
  projectWorldToMinimap
} from "../client/src/game/minimapMath.js";
import type {
  MinimapEnemyContact,
  MinimapPlayerState,
  MinimapRadarPing
} from "../client/src/game/minimapMapData.js";

const player: MinimapPlayerState = { id: "local", x: 0, z: 0, yaw: 0 };

describe("tactical minimap map data", () => {
  it("provides map footprints for both playable arenas", () => {
    expect(MINIMAP_MAPS.industrial.structures.length).toBeGreaterThan(10);
    expect(MINIMAP_MAPS.cargo.structures.length).toBeGreaterThan(5);
    expect(MINIMAP_MAPS.industrial.bounds).toEqual(MINIMAP_MAPS.cargo.bounds);
  });

  it("keeps all structure footprints inside the playable map boundary", () => {
    for (const map of Object.values(MINIMAP_MAPS)) {
      for (const structure of map.structures) {
        expect(structure.x - structure.width / 2).toBeGreaterThanOrEqual(map.bounds.minX);
        expect(structure.x + structure.width / 2).toBeLessThanOrEqual(map.bounds.maxX);
        expect(structure.z - structure.depth / 2).toBeGreaterThanOrEqual(map.bounds.minZ);
        expect(structure.z + structure.depth / 2).toBeLessThanOrEqual(map.bounds.maxZ);
      }
    }
  });
});

describe("minimap world projection", () => {
  it("fits the complete map into north-up mode", () => {
    const map = MINIMAP_MAPS.industrial;
    const northWest = projectWorldToMinimap({ x: -30, z: -30 }, map, 200, "north", player);
    const southEast = projectWorldToMinimap({ x: 30, z: 30 }, map, 200, "north", player);
    expect(northWest.x).toBeCloseTo(8);
    expect(northWest.y).toBeCloseTo(8);
    expect(southEast.x).toBeCloseTo(192);
    expect(southEast.y).toBeCloseTo(192);
  });

  it("keeps the local player at the centre in player-up mode", () => {
    const point = projectWorldToMinimap(player, MINIMAP_MAPS.cargo, 200, "player", player);
    expect(point.x).toBe(100);
    expect(point.y).toBe(100);
  });

  it("rotates world north to the right when the player faces west", () => {
    const north = projectWorldToMinimap(
      { x: 0, z: -10 },
      MINIMAP_MAPS.industrial,
      200,
      "player",
      { ...player, yaw: Math.PI / 2 }
    );
    expect(north.x).toBeGreaterThan(100);
    expect(north.y).toBeCloseTo(100);
  });

  it("keeps the player arrow pointing upward in player-up mode", () => {
    expect(getMinimapHeading(0, "player")).toBeCloseTo(-Math.PI / 2);
    expect(getMinimapHeading(Math.PI / 2, "player")).toBeCloseTo(-Math.PI / 2);
  });

  it("rotates the player arrow with yaw in north-up mode", () => {
    expect(getMinimapHeading(Math.PI / 2, "north")).toBeCloseTo(0);
  });
});

describe("minimap contact visibility", () => {
  const revealed: MinimapEnemyContact = {
    id: "enemy-1",
    x: 4,
    z: -8,
    revealSource: "radar",
    revealedUntil: 5000
  };

  it("shows an enemy only while a recognized reveal is active", () => {
    expect(isMinimapEnemyRevealed(revealed, 4999)).toBe(true);
    expect(isMinimapEnemyRevealed(revealed, 5000)).toBe(false);
    expect(isMinimapEnemyRevealed({ ...revealed, revealSource: "radar" }, 5001)).toBe(false);
  });

  it("rejects malformed or unrecognized reveal sources", () => {
    expect(isMinimapEnemyRevealed({ ...revealed, x: Number.NaN }, 1000)).toBe(false);
    expect(isMinimapEnemyRevealed(
      { ...revealed, revealSource: "unknown" as MinimapEnemyContact["revealSource"] },
      1000
    )).toBe(false);
  });

  it("filters expired and not-yet-started radar pings", () => {
    const pings: MinimapRadarPing[] = [
      { id: "active", x: 1, z: 2, startedAt: 100, expiresAt: 900, kind: "radar" },
      { id: "expired", x: 3, z: 4, startedAt: 100, expiresAt: 500 },
      { id: "future", x: 5, z: 6, startedAt: 700, expiresAt: 1200 }
    ];
    expect(getActiveMinimapPings(pings, 600).map((ping) => ping.id)).toEqual(["active"]);
  });
});

describe("minimap display settings", () => {
  it("clamps size to the supported range", () => {
    expect(clampMinimapSize(80)).toBe(144);
    expect(clampMinimapSize(240)).toBe(240);
    expect(clampMinimapSize(400)).toBe(280);
  });

  it("clamps opacity to a readable range", () => {
    expect(clampMinimapOpacity(0.1)).toBe(0.35);
    expect(clampMinimapOpacity(0.8)).toBe(0.8);
    expect(clampMinimapOpacity(1.4)).toBe(1);
  });
});
