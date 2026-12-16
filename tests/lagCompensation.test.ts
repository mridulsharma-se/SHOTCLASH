import { describe, expect, it } from "vitest";
import {
  allowWithinRollingWindow,
  createSeededRandom,
  hashShotSeed,
  HISTORY_RETENTION_MS,
  MAX_HISTORY_SNAPSHOTS,
  MAX_REWIND_MS,
  PlayerHistoryBuffer,
  validateShotTimestamp,
  type HistoricalPlayerSnapshot
} from "../server/src/lagCompensation.js";

function makeSnapshot(overrides: Partial<HistoricalPlayerSnapshot> = {}): HistoricalPlayerSnapshot {
  const base: HistoricalPlayerSnapshot = {
    timestamp: 1000,
    sessionId: "target",
    x: 0,
    y: 0.92,
    z: 0,
    yaw: 0,
    team: 1,
    alive: true,
    lifeId: 0,
    hitboxCenter: { x: 0, y: 1.27, z: 0 },
    hitboxRadius: 0.72
  };
  return {
    ...base,
    ...overrides,
    hitboxCenter: { ...base.hitboxCenter, ...(overrides.hitboxCenter ?? {}) }
  };
}

describe("bounded lag-compensation history", () => {
  it("accepts the 200 ms rewind boundary and rejects future or expired timestamps", () => {
    expect(validateShotTimestamp(800, 1000)).toBe(800);
    expect(validateShotTimestamp(1000 - MAX_REWIND_MS, 1000)).toBe(800);
    expect(validateShotTimestamp(799, 1000)).toBeNull();
    expect(validateShotTimestamp(1026, 1000)).toBeNull();
    expect(validateShotTimestamp(1020, 1000)).toBe(1000);
    expect(validateShotTimestamp(Number.NaN, 1000)).toBeNull();
    expect(validateShotTimestamp("900", 1000)).toBeNull();
    expect(validateShotTimestamp(1000.5, 1000)).toBeNull();
  });

  it("enforces a strict rolling one-second combat-message window", () => {
    const timestamps: number[] = [];
    for (let index = 0; index < 30; index += 1) {
      expect(allowWithinRollingWindow(timestamps, 1000 + index)).toBe(true);
    }
    expect(allowWithinRollingWindow(timestamps, 1999)).toBe(false);
    expect(allowWithinRollingWindow(timestamps, 2000)).toBe(true);
    expect(timestamps).toHaveLength(30);
    expect(allowWithinRollingWindow(timestamps, Number.NaN)).toBe(false);
  });

  it("interpolates historical position, hitbox and shortest-path yaw", () => {
    const history = new PlayerHistoryBuffer();
    history.push(makeSnapshot({ timestamp: 1000, x: 0, yaw: 3.1, hitboxCenter: { x: 0, y: 1.27, z: 0 } }));
    history.push(makeSnapshot({ timestamp: 1100, x: 10, yaw: -3.1, hitboxCenter: { x: 10, y: 1.27, z: 0 } }));

    const at = history.getAt(1050);
    expect(at?.x).toBeCloseTo(5);
    expect(at?.hitboxCenter.x).toBeCloseTo(5);
    expect(Math.abs(at?.yaw ?? 0)).toBeCloseTo(Math.PI, 2);
    expect(at?.hitboxRadius).toBe(0.72);
  });

  it("does not interpolate across a death/respawn life boundary", () => {
    const history = new PlayerHistoryBuffer();
    history.push(makeSnapshot({ timestamp: 1000, x: 0, lifeId: 0, alive: true }));
    history.push(makeSnapshot({ timestamp: 1100, x: 50, lifeId: 1, alive: true }));

    const at = history.getAt(1050);
    expect(at?.x).toBe(0);
    expect(at?.lifeId).toBe(0);
  });

  it("bounds the history by maximum snapshot count", () => {
    const history = new PlayerHistoryBuffer();
    for (let index = 0; index < MAX_HISTORY_SNAPSHOTS + 10; index += 1) {
      history.push(makeSnapshot({ timestamp: 1000 + index, x: index }));
    }
    expect(history.size).toBe(MAX_HISTORY_SNAPSHOTS);
    expect(history.getAt(1000)).toBeNull();
    expect(history.getAt(1000 + MAX_HISTORY_SNAPSHOTS + 9)).not.toBeNull();
  });

  it("prunes snapshots older than the retention window", () => {
    const history = new PlayerHistoryBuffer();
    for (let index = 0; index <= 10; index += 1) {
      history.push(makeSnapshot({ timestamp: 1000 + index * 100, x: index }));
    }
    expect(history.getAt(1000)).toBeNull();
    expect(history.getAt(2000)).not.toBeNull();
    expect(history.size).toBeLessThanOrEqual(Math.ceil(HISTORY_RETENTION_MS / 100) + 1);
  });

  it("produces repeatable pellet spread from a server secret and shot sequence", () => {
    const seed = hashShotSeed("private-room-secret", "session-A", 42);
    const first = createSeededRandom(seed);
    const second = createSeededRandom(seed);
    expect(Array.from({ length: 16 }, first)).toEqual(Array.from({ length: 16 }, second));
    expect(hashShotSeed("private-room-secret", "session-A", 42))
      .not.toBe(hashShotSeed("private-room-secret", "session-A", 43));
    expect(hashShotSeed("other-secret", "session-A", 42))
      .not.toBe(hashShotSeed("private-room-secret", "session-A", 42));
  });
});
