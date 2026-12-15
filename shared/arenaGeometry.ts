import type { Vec3 } from "./combat.js";
import { ARENA, clamp } from "./gameConfig.js";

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

/**
 * Collision volumes for the INDUSTRIAL-01 server-side line-of-sight test.
 * Keep these dimensions aligned with the collidable meshes in GameEngine.
 */
export const ARENA_BLOCKERS: readonly ArenaAabb[] = [
  box(0, 3.8, -30, 30, 3.8, 0.6),
  box(0, 3.8, 30, 30, 3.8, 0.6),
  box(-30, 3.8, 0, 0.6, 3.8, 30),
  box(30, 3.8, 0, 0.6, 3.8, 30),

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

export function isPlayerPositionBlocked(position: Vec3): boolean {
  const halfHeight = ARENA.playerHeight / 2;
  const bottom = position.y - halfHeight;
  const top = position.y + halfHeight;

  for (const blocker of ARENA_BLOCKERS) {
    if (top <= blocker.min.y || bottom >= blocker.max.y) continue;
    const nearestX = clamp(position.x, blocker.min.x, blocker.max.x);
    const nearestZ = clamp(position.z, blocker.min.z, blocker.max.z);
    const dx = position.x - nearestX;
    const dz = position.z - nearestZ;
    if (dx * dx + dz * dz < ARENA.playerRadius * ARENA.playerRadius) return true;
  }
  return false;
}
