import type { ArenaAabb } from "../../../shared/arenaGeometry.js";
import type { WeaponId } from "../../../shared/gameConfig.js";

export type BotDifficulty = "EASY" | "NORMAL" | "HARD";
export type BotBehaviorState = "PATROL" | "INVESTIGATE" | "ENGAGE" | "REPOSITION" | "RETREAT" | "SEEK_COVER";

export interface BotPoint {
  x: number;
  z: number;
}

export interface BotDifficultyProfile {
  reactionMs: number;
  accuracy: number;
  aimTurnRate: number;
  aimTolerance: number;
  movementSpeed: number;
  fireIntervalScale: number;
  burstMin: number;
  burstMax: number;
  burstPauseMs: number;
  damageScale: number;
  maxSightRange: number;
  maxEngageRange: number;
  coverHealthThreshold: number;
}

export const BOT_DIFFICULTIES: Record<BotDifficulty, BotDifficultyProfile> = {
  EASY: {
    reactionMs: 1050,
    accuracy: 0.22,
    aimTurnRate: 2.25,
    aimTolerance: 0.22,
    movementSpeed: 2.65,
    fireIntervalScale: 1.24,
    burstMin: 2,
    burstMax: 3,
    burstPauseMs: 1080,
    damageScale: 0.66,
    maxSightRange: 21,
    maxEngageRange: 19,
    coverHealthThreshold: 28
  },
  NORMAL: {
    reactionMs: 650,
    accuracy: 0.42,
    aimTurnRate: 3.25,
    aimTolerance: 0.16,
    movementSpeed: 3.15,
    fireIntervalScale: 1,
    burstMin: 3,
    burstMax: 4,
    burstPauseMs: 780,
    damageScale: 0.82,
    maxSightRange: 26,
    maxEngageRange: 24,
    coverHealthThreshold: 44
  },
  HARD: {
    reactionMs: 430,
    accuracy: 0.62,
    aimTurnRate: 4.1,
    aimTolerance: 0.12,
    movementSpeed: 3.45,
    fireIntervalScale: 0.94,
    burstMin: 4,
    burstMax: 5,
    burstPauseMs: 640,
    damageScale: 0.92,
    maxSightRange: 29,
    maxEngageRange: 27,
    coverHealthThreshold: 58
  }
};

export interface NavigationGrid {
  readonly min: number;
  readonly cellSize: number;
  readonly columns: number;
  readonly rows: number;
  readonly blocked: Uint8Array;
  readonly blockers: readonly ArenaAabb[];
  readonly clearance: number;
}

const GRID_MIN = -27;
const GRID_MAX = 27;

export function getBotDifficultyProfile(difficulty: BotDifficulty): BotDifficultyProfile {
  return BOT_DIFFICULTIES[difficulty];
}

export function isPointWalkable(
  x: number,
  z: number,
  blockers: readonly ArenaAabb[],
  clearance = 0.72
): boolean {
  for (const blocker of blockers) {
    if (blocker.max.y <= 0.2 || blocker.min.y >= 1.78) continue;
    const nearestX = Math.max(blocker.min.x, Math.min(x, blocker.max.x));
    const nearestZ = Math.max(blocker.min.z, Math.min(z, blocker.max.z));
    const dx = x - nearestX;
    const dz = z - nearestZ;
    if (dx * dx + dz * dz < clearance * clearance) return false;
  }
  return x >= GRID_MIN + clearance && x <= GRID_MAX - clearance
    && z >= GRID_MIN + clearance && z <= GRID_MAX - clearance;
}

export function createNavigationGrid(
  blockers: readonly ArenaAabb[],
  cellSize = 2,
  clearance = 0.72
): NavigationGrid {
  const columns = Math.floor((GRID_MAX - GRID_MIN) / cellSize) + 1;
  const rows = columns;
  const blocked = new Uint8Array(columns * rows);
  const grid: NavigationGrid = {
    min: GRID_MIN,
    cellSize,
    columns,
    rows,
    blocked,
    blockers,
    clearance
  };
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const x = grid.min + column * cellSize;
      const z = grid.min + row * cellSize;
      blocked[row * columns + column] = isPointWalkable(x, z, blockers, clearance) ? 0 : 1;
    }
  }
  return grid;
}

function nearestWalkableIndex(grid: NavigationGrid, x: number, z: number): number {
  let bestIndex = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let row = 0; row < grid.rows; row += 1) {
    const worldZ = grid.min + row * grid.cellSize;
    for (let column = 0; column < grid.columns; column += 1) {
      const index = row * grid.columns + column;
      if (grid.blocked[index] !== 0) continue;
      const worldX = grid.min + column * grid.cellSize;
      const dx = worldX - x;
      const dz = worldZ - z;
      const distance = dx * dx + dz * dz;
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = index;
      }
    }
  }
  return bestIndex;
}

function heapPush(nodes: number[], scores: number[], node: number, score: number): void {
  let index = nodes.length;
  nodes.push(node);
  scores.push(score);
  while (index > 0) {
    const parent = (index - 1) >> 1;
    if (scores[parent]! <= score) break;
    nodes[index] = nodes[parent]!;
    scores[index] = scores[parent]!;
    index = parent;
  }
  nodes[index] = node;
  scores[index] = score;
}

function heapPop(nodes: number[], scores: number[]): number {
  const result = nodes[0]!;
  const lastNode = nodes.pop()!;
  const lastScore = scores.pop()!;
  if (nodes.length === 0) return result;
  let index = 0;
  while (true) {
    const left = index * 2 + 1;
    if (left >= nodes.length) break;
    const right = left + 1;
    const child = right < nodes.length && scores[right]! < scores[left]! ? right : left;
    if (scores[child]! >= lastScore) break;
    nodes[index] = nodes[child]!;
    scores[index] = scores[child]!;
    index = child;
  }
  nodes[index] = lastNode;
  scores[index] = lastScore;
  return result;
}

function octileDistance(ax: number, az: number, bx: number, bz: number): number {
  const dx = Math.abs(ax - bx);
  const dz = Math.abs(az - bz);
  const diagonal = Math.min(dx, dz);
  return Math.max(dx, dz) + (Math.SQRT2 - 1) * diagonal;
}

/** Returns a flattened [x,z,...] route. The starting cell is omitted. */
export function findPath(
  grid: NavigationGrid,
  startX: number,
  startZ: number,
  targetX: number,
  targetZ: number
): Float32Array {
  const start = nearestWalkableIndex(grid, startX, startZ);
  const goal = nearestWalkableIndex(grid, targetX, targetZ);
  if (start < 0 || goal < 0 || start === goal) return new Float32Array(0);

  const total = grid.columns * grid.rows;
  const gScore = new Float32Array(total);
  gScore.fill(Number.POSITIVE_INFINITY);
  const cameFrom = new Int32Array(total);
  cameFrom.fill(-1);
  const closed = new Uint8Array(total);
  const openNodes: number[] = [];
  const openScores: number[] = [];
  const goalColumn = goal % grid.columns;
  const goalRow = Math.floor(goal / grid.columns);
  gScore[start] = 0;
  heapPush(openNodes, openScores, start, octileDistance(
    start % grid.columns,
    Math.floor(start / grid.columns),
    goalColumn,
    goalRow
  ));

  let reached = false;
  while (openNodes.length > 0) {
    const current = heapPop(openNodes, openScores);
    if (closed[current] !== 0) continue;
    if (current === goal) {
      reached = true;
      break;
    }
    closed[current] = 1;
    const column = current % grid.columns;
    const row = Math.floor(current / grid.columns);

    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (dx === 0 && dz === 0) continue;
        const nextColumn = column + dx;
        const nextRow = row + dz;
        if (nextColumn < 0 || nextColumn >= grid.columns || nextRow < 0 || nextRow >= grid.rows) continue;
        const next = nextRow * grid.columns + nextColumn;
        if (grid.blocked[next] !== 0 || closed[next] !== 0) continue;
        if (dx !== 0 && dz !== 0) {
          const horizontal = row * grid.columns + nextColumn;
          const vertical = nextRow * grid.columns + column;
          if (grid.blocked[horizontal] !== 0 || grid.blocked[vertical] !== 0) continue;
        }
        const cost = gScore[current]! + (dx !== 0 && dz !== 0 ? Math.SQRT2 : 1);
        if (cost >= gScore[next]!) continue;
        cameFrom[next] = current;
        gScore[next] = cost;
        const heuristic = octileDistance(nextColumn, nextRow, goalColumn, goalRow);
        heapPush(openNodes, openScores, next, cost + heuristic);
      }
    }
  }

  if (!reached) return new Float32Array(0);
  const reversed: number[] = [];
  let cursor = goal;
  while (cursor !== start && cursor >= 0) {
    reversed.push(cursor);
    cursor = cameFrom[cursor]!;
  }
  if (cursor !== start) return new Float32Array(0);

  const path = new Float32Array(reversed.length * 2);
  for (let index = 0; index < reversed.length; index += 1) {
    const node = reversed[reversed.length - 1 - index]!;
    path[index * 2] = grid.min + (node % grid.columns) * grid.cellSize;
    path[index * 2 + 1] = grid.min + Math.floor(node / grid.columns) * grid.cellSize;
  }
  return path;
}

/** Checks an eye-level ray against the exact map-specific blocker AABBs without per-call allocations. */
export function hasLineOfSight(
  from: BotPoint,
  to: BotPoint,
  blockers: readonly ArenaAabb[],
  eyeHeight = 1.35
): boolean {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const distance = Math.hypot(dx, dz);
  if (distance <= 0.1) return true;

  const directionX = dx / distance;
  const directionZ = dz / distance;
  const maxDistance = Math.max(0, distance - 0.28);
  for (const blocker of blockers) {
    if (eyeHeight < blocker.min.y || eyeHeight > blocker.max.y) continue;

    let near = 0;
    let far = maxDistance;
    let intersects = true;

    if (Math.abs(directionX) < 1e-8) {
      if (from.x < blocker.min.x || from.x > blocker.max.x) intersects = false;
    } else {
      let first = (blocker.min.x - from.x) / directionX;
      let second = (blocker.max.x - from.x) / directionX;
      if (first > second) {
        const swap = first;
        first = second;
        second = swap;
      }
      near = Math.max(near, first);
      far = Math.min(far, second);
      if (far < near) intersects = false;
    }

    if (!intersects) continue;
    if (Math.abs(directionZ) < 1e-8) {
      if (from.z < blocker.min.z || from.z > blocker.max.z) intersects = false;
    } else {
      let first = (blocker.min.z - from.z) / directionZ;
      let second = (blocker.max.z - from.z) / directionZ;
      if (first > second) {
        const swap = first;
        first = second;
        second = swap;
      }
      near = Math.max(near, first);
      far = Math.min(far, second);
      if (far < near) intersects = false;
    }

    if (intersects && far >= 0 && near <= maxDistance && far >= near) return false;
  }
  return true;
}

export function chooseSafeSpawn<T extends BotPoint>(
  candidates: readonly T[],
  blockers: readonly ArenaAabb[],
  avoid: readonly BotPoint[],
  minimumSeparation = 7
): BotPoint | null {
  let bestAllowed: BotPoint | null = null;
  let bestAllowedScore = Number.NEGATIVE_INFINITY;
  let bestFallback: BotPoint | null = null;
  let bestFallbackScore = Number.NEGATIVE_INFINITY;

  for (const candidate of candidates) {
    if (!isPointWalkable(candidate.x, candidate.z, blockers, 0.72)) continue;
    let nearest = Number.POSITIVE_INFINITY;
    for (const point of avoid) {
      const distance = Math.hypot(candidate.x - point.x, candidate.z - point.z);
      if (distance < nearest) nearest = distance;
    }
    if (nearest > bestFallbackScore) {
      bestFallbackScore = nearest;
      bestFallback = candidate;
    }
    if (nearest >= minimumSeparation && nearest > bestAllowedScore) {
      bestAllowedScore = nearest;
      bestAllowed = candidate;
    }
  }
  const selected = bestAllowed ?? bestFallback;
  return selected ? { x: selected.x, z: selected.z } : null;
}

export function isAttackReady(now: number, nextShotAt: number, reloadUntil = 0): boolean {
  return now >= nextShotAt && now >= reloadUntil;
}

export function isRespawnReady(now: number, respawnAt: number): boolean {
  return now >= respawnAt;
}

export function getWeaponForDistance(distance: number): WeaponId {
  if (distance <= 6.5) return "shotgun";
  if (distance <= 13.5) return "smg";
  if (distance <= 23) return "assaultRifle";
  return "sniper";
}

export function getBotHitChance(
  profile: BotDifficultyProfile,
  distance: number,
  weaponRange: number,
  targetMoving: boolean,
  botMoving = false
): number {
  const rangeFactor = Math.max(0.28, 1 - (distance / Math.max(1, weaponRange)) * 0.52);
  const movementFactor = (targetMoving ? 0.76 : 1) * (botMoving ? 0.82 : 1);
  return Math.max(0.02, Math.min(0.9, profile.accuracy * rangeFactor * movementFactor));
}

export function nextBotRandom(bot: { rngState: number }): number {
  let value = bot.rngState | 0;
  value ^= value << 13;
  value ^= value >>> 17;
  value ^= value << 5;
  bot.rngState = value >>> 0;
  return bot.rngState / 0x100000000;
}

export function angleDifference(target: number, current: number): number {
  let difference = (target - current + Math.PI) % (Math.PI * 2);
  if (difference < 0) difference += Math.PI * 2;
  return difference - Math.PI;
}

export function rotateAngleToward(current: number, target: number, maxStep: number): number {
  const difference = angleDifference(target, current);
  if (Math.abs(difference) <= maxStep) return target;
  return current + Math.sign(difference) * maxStep;
}
