import { getArenaBlockers, isPlayerPositionBlocked } from "./arenaGeometry.js";
import { rayAabbIntersection } from "./combat.js";
import type { ArenaMapId } from "./gameConfig.js";

export interface TrainingTargetLayout {
  baseX: number;
  amplitude: number;
  speed: number;
  phase: number;
}

/** The target range is placed along the clear southern lane on both live maps. */
export const TRAINING_RANGE_SPAWN = {
  x: 0,
  y: 0.98,
  z: 8.5,
  yaw: Math.PI
} as const;

export const TRAINING_RANGE_CAMERA_HEIGHT = 0.55;
export const TRAINING_RANGE_TARGET_Z = 26.2;
export const TRAINING_RANGE_TARGET_Y = 1.95;
export const TRAINING_RANGE_TARGET_RADIUS = 0.66;
export const TRAINING_RANGE_PITCH = Math.atan2(
  TRAINING_RANGE_TARGET_Y - (TRAINING_RANGE_SPAWN.y + TRAINING_RANGE_CAMERA_HEIGHT),
  TRAINING_RANGE_TARGET_Z - TRAINING_RANGE_SPAWN.z
);

export const TRAINING_RANGE_TARGETS: readonly TrainingTargetLayout[] = [
  { baseX: -7, amplitude: 0, speed: 0.72, phase: 0 },
  { baseX: -3.5, amplitude: 0.82, speed: 0.83, phase: 1.37 },
  { baseX: 0, amplitude: 1, speed: 0.94, phase: 2.74 },
  { baseX: 3.5, amplitude: 0.82, speed: 1.05, phase: 4.11 },
  { baseX: 7, amplitude: 0, speed: 1.16, phase: 5.48 }
] as const;

export function getTrainingTargetX(target: TrainingTargetLayout, nowMs: number): number {
  if (target.amplitude === 0) return target.baseX;
  return target.baseX + Math.sin(nowMs * 0.001 * target.speed + target.phase) * target.amplitude;
}

/** Accuracy is recorded per trigger pull, not per shotgun pellet. */
export function calculateTrainingAccuracy(hits: number, shots: number): number {
  if (!Number.isFinite(hits) || !Number.isFinite(shots) || shots <= 0) return 0;
  return Math.round((hits / shots) * 100);
}

const TARGET_PLATE_OFFSETS: readonly [number, number][] = [
  [0, 0],
  [-1, 0], [1, 0],
  [0, -1], [0, 1],
  [-Math.SQRT1_2, -Math.SQRT1_2],
  [-Math.SQRT1_2, Math.SQRT1_2],
  [Math.SQRT1_2, -Math.SQRT1_2],
  [Math.SQRT1_2, Math.SQRT1_2]
];

function targetIntersectsArenaBlocker(mapId: ArenaMapId, targetX: number): boolean {
  const targetBounds = {
    min: {
      x: targetX - TRAINING_RANGE_TARGET_RADIUS,
      y: 0,
      z: TRAINING_RANGE_TARGET_Z - 0.3
    },
    max: {
      x: targetX + TRAINING_RANGE_TARGET_RADIUS,
      y: TRAINING_RANGE_TARGET_Y + TRAINING_RANGE_TARGET_RADIUS,
      z: TRAINING_RANGE_TARGET_Z + 0.3
    }
  };

  return getArenaBlockers(mapId).some((blocker) =>
    targetBounds.min.x < blocker.max.x && targetBounds.max.x > blocker.min.x &&
    targetBounds.min.y < blocker.max.y && targetBounds.max.y > blocker.min.y &&
    targetBounds.min.z < blocker.max.z && targetBounds.max.z > blocker.min.z
  );
}

/** Tests the center and visible perimeter of a plate against the selected map's shared blockers. */
export function hasTrainingTargetLineOfSight(mapId: ArenaMapId, targetX: number): boolean {
  const origin = {
    x: TRAINING_RANGE_SPAWN.x,
    y: TRAINING_RANGE_SPAWN.y + TRAINING_RANGE_CAMERA_HEIGHT,
    z: TRAINING_RANGE_SPAWN.z
  };
  const blockers = getArenaBlockers(mapId);

  for (const [offsetX, offsetY] of TARGET_PLATE_OFFSETS) {
    const target = {
      x: targetX + offsetX * TRAINING_RANGE_TARGET_RADIUS,
      y: TRAINING_RANGE_TARGET_Y + offsetY * TRAINING_RANGE_TARGET_RADIUS,
      z: TRAINING_RANGE_TARGET_Z
    };
    const dx = target.x - origin.x;
    const dy = target.y - origin.y;
    const dz = target.z - origin.z;
    const distance = Math.hypot(dx, dy, dz);
    const direction = { x: dx / distance, y: dy / distance, z: dz / distance };

    for (const blocker of blockers) {
      const hitDistance = rayAabbIntersection(origin, direction, blocker, distance);
      if (hitDistance !== null && hitDistance < distance - 0.05) return false;
    }
  }

  return true;
}

/** Validates spawn clearance, target clearance and the full horizontal travel envelope. */
export function isTrainingRangeLayoutClear(mapId: ArenaMapId): boolean {
  const blockers = getArenaBlockers(mapId);
  if (isPlayerPositionBlocked(TRAINING_RANGE_SPAWN, blockers)) return false;

  for (const target of TRAINING_RANGE_TARGETS) {
    const minX = target.baseX - target.amplitude;
    const maxX = target.baseX + target.amplitude;
    for (let sample = 0; sample <= 16; sample += 1) {
      const targetX = minX + (maxX - minX) * (sample / 16);
      if (targetIntersectsArenaBlocker(mapId, targetX)) return false;
      if (!hasTrainingTargetLineOfSight(mapId, targetX)) return false;
    }
  }

  return true;
}
