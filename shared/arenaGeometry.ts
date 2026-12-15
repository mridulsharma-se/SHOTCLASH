import type { Vec3 } from "./combat.js";
import { ARENA, ARENA_MAPS, clamp, type ArenaMapId } from "./gameConfig.js";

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

const BLOCKERS_BY_LAYOUT: Record<"industrial" | "cargo", readonly ArenaAabb[]> = {
  industrial: ARENA_BLOCKERS,
  cargo: CARGO_BLOCKERS
};
export function getArenaBlockers(mapId: ArenaMapId): readonly ArenaAabb[] {
  return BLOCKERS_BY_LAYOUT[ARENA_MAPS[mapId].layout];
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

// Cargo FFA uses left/right mirrored flank lanes with clearance from the
// side containers, central spine and boundary walls.
const CARGO_FFA_SPAWNS: readonly ArenaSpawn[] = [
  { x: -24, z: -22 }, { x: 24, z: -22 },
  { x: -24, z: -8 }, { x: 24, z: -8 },
  { x: -24, z: 8 }, { x: 24, z: 8 },
  { x: -24, z: 22 }, { x: 24, z: 22 }
];

const TDM_SPAWN_LANES = [-16, -8, 8, 16] as const;

const SPAWN_OFFSETS: readonly ArenaSpawn[] = [
  { x: 0, z: 0 }, { x: 0, z: -2.5 }, { x: 0, z: 2.5 },
  { x: -2.5, z: 0 }, { x: 2.5, z: 0 },
  { x: -2.5, z: -2.5 }, { x: 2.5, z: -2.5 },
  { x: -2.5, z: 2.5 }, { x: 2.5, z: 2.5 },
  { x: -3, z: 0 }, { x: 3, z: 0 },
  { x: 0, z: -3 }, { x: 0, z: 3 },
  // Some alternatives are intentionally near cover; the room rejects them.
  { x: 9, z: 0 }, { x: -9, z: 0 }
];

/** Ordered, map-aware alternatives for spawn collision and player-separation checks. */
export function getArenaSpawnCandidates(
  mapId: ArenaMapId,
  mode: ArenaMatchMode,
  team = 0
): ArenaSpawn[] {
  const bases = mode === "tdm"
    ? TDM_SPAWN_LANES.map((z) => ({ x: team === 0 ? -25 : 25, z }))
    : ARENA_MAPS[mapId].layout === "cargo" ? CARGO_FFA_SPAWNS : INDUSTRIAL_FFA_SPAWNS;

  const candidates: ArenaSpawn[] = [];
  const seen = new Set<string>();
  for (const offset of SPAWN_OFFSETS) {
    for (const base of bases) {
      const candidate = { x: base.x + offset.x, z: base.z + offset.z };
      const key = candidate.x.toFixed(2) + ":" + candidate.z.toFixed(2);
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push(candidate);
    }
  }
  return candidates;
}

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
      z: lane
    };
  }
  const spawns = ARENA_MAPS[mapId].layout === "cargo" ? CARGO_FFA_SPAWNS : INDUSTRIAL_FFA_SPAWNS;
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
