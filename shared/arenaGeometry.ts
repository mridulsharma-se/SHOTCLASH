import type { Vec3 } from "./combat.js";
import { ARENA, clamp, type ArenaMapId } from "./gameConfig.js";

export interface ArenaAabb {
  min: Vec3;
  max: Vec3;
}

function box(
  x: number, y: number, z: number,
  halfX: number, halfY: number, halfZ: number
): ArenaAabb {
  return {
    min: { x: x - halfX, y: y - halfY, z: z - halfZ },
    max: { x: x + halfX, y: y + halfY, z: z + halfZ }
  };
}

const BOUNDARY_BLOCKERS: readonly ArenaAabb[] = [
  box(0, 3.8, -30, 30, 3.8, 0.6),
  box(0, 3.8, 30, 30, 3.8, 0.6),
  box(-30, 3.8, 0, 0.6, 3.8, 30),
  box(30, 3.8, 0, 0.6, 3.8, 30)
];

/** Collision volumes for INDUSTRIAL-01; keep aligned with GameEngine meshes. */
export const ARENA_BLOCKERS: readonly ArenaAabb[] = [
  ...BOUNDARY_BLOCKERS,
  box(-17, 1.15, -10, 4, 1.15, 1.2),
  box(17, 1.15, 10, 4, 1.15, 1.2),
  box(-17, 1.15, 10, 3.5, 1.15, 1.2),
  box(17, 1.15, -10, 3.5, 1.15, 1.2),
  box(0, 0.7, 0, 4, 0.7, 4),
  box(-7, 2.4, -7, 1.1, 2.4, 1.1),
  box(7, 2.4, 7, 1.1, 2.4, 1.1),
  box(7, 2.4, -7, 1.1, 2.4, 1.1),
  box(-7, 2.4, 7, 1.1, 2.4, 1.1),
  box(-10, 0.85, 0, 2.75, 0.85, 1.1),
  box(10, 0.85, 0, 2.75, 0.85, 1.1),
  box(0, 0.7, -14, 1.6, 0.7, 1.6),
  box(0, 0.7, 14, 1.6, 0.7, 1.6),
  box(-22, 0.65, -21, 1.75, 0.65, 1.75),
  box(22, 0.65, 21, 1.75, 0.65, 1.75),
  box(22, 0.65, -21, 1.75, 0.65, 1.75),
  box(-22, 0.65, 21, 1.75, 0.65, 1.75)
];

/** Collision volumes for CARGO-02; dimensions match its shipping containers. */
export const CARGO_BLOCKERS: readonly ArenaAabb[] = [
  ...BOUNDARY_BLOCKERS,
  box(-16, 1.2, -14, 6, 1.2, 2),
  box(16, 1.2, -14, 6, 1.2, 2),
  box(0, 1.4, -2, 2.2, 1.4, 9),
  box(-14, 1.2, 12, 5, 1.2, 2),
  box(14, 1.2, 12, 5, 1.2, 2),
  // Upper shipping-container tiers are real cover: mirror the client Rapier boxes.
  box(-16, 3.6, -14, 6, 1.2, 2),
  box(16, 3.6, -14, 6, 1.2, 2),
  box(-14, 3.6, 12, 5, 1.2, 2),
  box(14, 3.6, 12, 5, 1.2, 2),
  box(-8, 2, -22, 1.2, 2, 1.2),
  box(8, 2, 22, 1.2, 2, 1.2),
  box(-22, 1, 0, 2, 1, 5),
  box(22, 1, 0, 2, 1, 5)
];

export function getArenaBlockers(mapId: ArenaMapId): readonly ArenaAabb[] {
  return mapId === "cargo" ? CARGO_BLOCKERS : ARENA_BLOCKERS;
}

export type ArenaMatchMode = "ffa" | "tdm";
export interface ArenaSpawn {
  x: number;
  z: number;
}

const INDUSTRIAL_FFA_SPAWNS: readonly ArenaSpawn[] = [
  { x: -18, z: -18 }, { x: 18, z: 18 },
  { x: 18, z: -18 }, { x: -18, z: 18 },
  { x: 0, z: -22 }, { x: 0, z: 22 },
  { x: -22, z: 0 }, { x: 22, z: 0 }
];

// CARGO-02's outer container stacks occupy the old +/-22 side spawn points.
// Move only those two FFA positions into the clear outside shoulder lanes.
const CARGO_FFA_SPAWNS: readonly ArenaSpawn[] = [
  { x: -18, z: -18 }, { x: 18, z: 18 },
  { x: 18, z: -18 }, { x: -18, z: 18 },
  { x: 0, z: -22 }, { x: 0, z: 22 },
  { x: -25, z: 0 }, { x: 25, z: 0 }
];

const TDM_SPAWN_LANES = [-16, -5, 5, 16] as const;

/** Deterministic, map-aware match spawns shared by the server and geometry tests. */
export function getArenaSpawn(
  mapId: ArenaMapId,
  mode: ArenaMatchMode,
  ordinal: number,
  team = ordinal % 2
): ArenaSpawn {
  const safeOrdinal = Math.max(0, Math.floor(ordinal));
  if (mode === "tdm") {
    const lane = TDM_SPAWN_LANES[Math.floor(safeOrdinal / 2) % TDM_SPAWN_LANES.length] ?? 0;
    return {
      x: team === 0 ? -25 : 25,
      z: team === 0 ? lane : -lane
    };
  }
  const spawns = mapId === "cargo" ? CARGO_FFA_SPAWNS : INDUSTRIAL_FFA_SPAWNS;
  return spawns[safeOrdinal % spawns.length] ?? { x: 0, z: 0 };
}

export function isPlayerPositionBlocked(
  position: Vec3,
  blockers: readonly ArenaAabb[] = ARENA_BLOCKERS
): boolean {
  const halfHeight = ARENA.playerHeight / 2;
  const bottom = position.y - halfHeight;
  const top = position.y + halfHeight;

  for (const blocker of blockers) {
    if (top <= blocker.min.y || bottom >= blocker.max.y) continue;
    const nearestX = clamp(position.x, blocker.min.x, blocker.max.x);
    const nearestZ = clamp(position.z, blocker.min.z, blocker.max.z);
    const dx = position.x - nearestX;
    const dz = position.z - nearestZ;
    if (dx * dx + dz * dz < ARENA.playerRadius * ARENA.playerRadius) return true;
  }
  return false;
}
