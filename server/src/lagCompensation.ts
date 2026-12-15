import type { Vec3 } from "../../shared/combat.js";

export const MAX_REWIND_MS = 200;
export const FUTURE_TIMESTAMP_TOLERANCE_MS = 25;
export const HISTORY_RETENTION_MS = MAX_REWIND_MS + 100;
export const MAX_HISTORY_SNAPSHOTS = 24;

export interface HistoricalPlayerSnapshot {
  timestamp: number;
  sessionId: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  team: number;
  alive: boolean;
  lifeId: number;
  hitboxCenter: Vec3;
  hitboxRadius: number;
  headCenter?: Vec3;
  headRadius?: number;
}

/** A hard rewind ceiling prevents high-ping clients from extending history. */
export function validateShotTimestamp(clientTimestamp: unknown, serverNow: number): number | null {
  if (typeof clientTimestamp !== "number" || !Number.isSafeInteger(clientTimestamp) || !Number.isFinite(serverNow)) {
    return null;
  }
  const age = serverNow - clientTimestamp;
  if (age > MAX_REWIND_MS || age < -FUTURE_TIMESTAMP_TOLERANCE_MS) return null;
  return age < 0 ? serverNow : clientTimestamp;
}

function copySnapshot(snapshot: HistoricalPlayerSnapshot): HistoricalPlayerSnapshot {
  return { ...snapshot, hitboxCenter: { ...snapshot.hitboxCenter }, headCenter: snapshot.headCenter ? { ...snapshot.headCenter } : undefined };
}

function interpolateAngle(from: number, to: number, alpha: number): number {
  const delta = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  return from + delta * alpha;
}

/** Per-player history bounded by both retention age and maximum entry count. */
export class PlayerHistoryBuffer {
  private readonly snapshots: HistoricalPlayerSnapshot[] = [];

  get size(): number {
    return this.snapshots.length;
  }

  push(snapshot: HistoricalPlayerSnapshot): void {
    const values = [
      snapshot.timestamp, snapshot.x, snapshot.y, snapshot.z, snapshot.yaw,
      snapshot.team, snapshot.lifeId, snapshot.hitboxCenter.x,
      snapshot.hitboxCenter.y, snapshot.hitboxCenter.z, snapshot.hitboxRadius,
      ...(snapshot.headCenter ? [snapshot.headCenter.x, snapshot.headCenter.y, snapshot.headCenter.z, snapshot.headRadius ?? Number.NaN] : [])
    ];
    if (!values.every(Number.isFinite) || snapshot.hitboxRadius <= 0
      || (snapshot.headCenter !== undefined && (snapshot.headRadius === undefined || snapshot.headRadius <= 0))) return;

    const next = copySnapshot(snapshot);
    const last = this.snapshots[this.snapshots.length - 1];
    if (last && next.timestamp < last.timestamp) return;
    if (last && next.timestamp === last.timestamp) {
      this.snapshots[this.snapshots.length - 1] = next;
    } else {
      this.snapshots.push(next);
    }

    const cutoff = next.timestamp - HISTORY_RETENTION_MS;
    while (this.snapshots.length > 0 && this.snapshots[0]!.timestamp < cutoff) this.snapshots.shift();
    while (this.snapshots.length > MAX_HISTORY_SNAPSHOTS) this.snapshots.shift();
  }

  /** Returns an interpolated authoritative snapshot, or null outside retained history. */
  getAt(timestamp: number): HistoricalPlayerSnapshot | null {
    if (!Number.isFinite(timestamp) || this.snapshots.length === 0) return null;
    const first = this.snapshots[0]!;
    const last = this.snapshots[this.snapshots.length - 1]!;
    if (timestamp < first.timestamp || timestamp > last.timestamp) return null;

    const rightIndex = this.snapshots.findIndex((entry) => entry.timestamp >= timestamp);
    if (rightIndex < 0) return null;
    const right = this.snapshots[rightIndex]!;
    if (right.timestamp === timestamp || rightIndex === 0) return copySnapshot(right);

    const left = this.snapshots[rightIndex - 1]!;
    // Never blend across a death, respawn, or team/life boundary.
    if (left.lifeId !== right.lifeId || left.alive !== right.alive || left.team !== right.team) {
      return copySnapshot(left);
    }

    const span = right.timestamp - left.timestamp;
    if (span <= 0) return copySnapshot(right);
    const alpha = (timestamp - left.timestamp) / span;
    const lerp = (a: number, b: number): number => a + (b - a) * alpha;
    return {
      ...left,
      timestamp,
      x: lerp(left.x, right.x),
      y: lerp(left.y, right.y),
      z: lerp(left.z, right.z),
      yaw: interpolateAngle(left.yaw, right.yaw, alpha),
      hitboxCenter: {
        x: lerp(left.hitboxCenter.x, right.hitboxCenter.x),
        y: lerp(left.hitboxCenter.y, right.hitboxCenter.y),
        z: lerp(left.hitboxCenter.z, right.hitboxCenter.z)
      },
      hitboxRadius: lerp(left.hitboxRadius, right.hitboxRadius),
      headCenter: left.headCenter && right.headCenter
        ? { x: lerp(left.headCenter.x, right.headCenter.x), y: lerp(left.headCenter.y, right.headCenter.y), z: lerp(left.headCenter.z, right.headCenter.z) }
        : left.headCenter ? { ...left.headCenter } : undefined,
      headRadius: left.headRadius !== undefined && right.headRadius !== undefined
        ? lerp(left.headRadius, right.headRadius) : left.headRadius
    };
  }
}

/** Stable per-shot PRNG; the server supplies a secret seed not exposed to clients. */
export function hashShotSeed(serverSecret: string, sessionId: string, sequence: number): number {
  let hash = 2166136261;
  const source = serverSecret + ":" + sessionId;
  for (let index = 0; index < source.length; index += 1) {
    hash = Math.imul(hash ^ source.charCodeAt(index), 16777619);
  }
  return Math.imul(hash ^ (sequence >>> 0), 16777619) >>> 0;
}

export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  if (state === 0) state = 0x6d2b79f5;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}
