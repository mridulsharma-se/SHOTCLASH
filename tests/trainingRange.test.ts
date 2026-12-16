import { describe, expect, it } from "vitest";
import {
  TRAINING_RANGE_PITCH,
  TRAINING_RANGE_SPAWN,
  TRAINING_RANGE_TARGETS,
  TRAINING_RANGE_TARGET_Z,
  TRAINING_RANGE_TARGET_Y,
  calculateTrainingAccuracy,
  getTrainingTargetX,
  hasTrainingTargetLineOfSight,
  isTrainingRangeLayoutClear
} from "../shared/trainingRange.js";
import { getArenaBlockers, isPlayerPositionBlocked } from "../shared/arenaGeometry.js";

const mapIds = ["industrial", "cargo"] as const;

describe("offline training range", () => {
  it("uses a clear, dedicated spawn that faces the target lane on both maps", () => {
    for (const mapId of mapIds) {
      expect(isPlayerPositionBlocked(TRAINING_RANGE_SPAWN, getArenaBlockers(mapId))).toBe(false);
    }
    expect(TRAINING_RANGE_SPAWN.x).toBe(0);
    expect(TRAINING_RANGE_SPAWN.z).toBe(8.5);
    expect(TRAINING_RANGE_SPAWN.yaw).toBeCloseTo(Math.PI);
    expect(TRAINING_RANGE_PITCH).toBeGreaterThan(0);
  });

  it("creates five targets with exactly three movers and two stationary plates", () => {
    expect(TRAINING_RANGE_TARGETS).toHaveLength(5);
    expect(TRAINING_RANGE_TARGETS.filter((target) => target.amplitude > 0)).toHaveLength(3);
    expect(TRAINING_RANGE_TARGETS.filter((target) => target.amplitude === 0)).toHaveLength(2);
    expect(TRAINING_RANGE_TARGETS.map((target) => target.baseX)).toEqual([-7, -3.5, 0, 3.5, 7]);
    expect(TRAINING_RANGE_TARGET_Z).toBe(26.2);
    expect(TRAINING_RANGE_TARGET_Y).toBe(1.95);
  });

  it("keeps every plate visible and clear of geometry throughout its movement envelope on both maps", () => {
    for (const mapId of mapIds) {
      expect(isTrainingRangeLayoutClear(mapId)).toBe(true);
      for (const target of TRAINING_RANGE_TARGETS) {
        for (let sample = 0; sample <= 16; sample += 1) {
          const targetX = target.baseX - target.amplitude
            + (target.amplitude * 2 * sample) / 16;
          expect(hasTrainingTargetLineOfSight(mapId, targetX)).toBe(true);
        }
      }
    }
  });

  it("moves only the three middle targets and keeps all targets inside their lanes", () => {
    const times = [0, 250, 500, 750, 1000, 1500, 2250, 3000];
    for (const target of TRAINING_RANGE_TARGETS) {
      for (const time of times) {
        const x = getTrainingTargetX(target, time);
        expect(x).toBeGreaterThanOrEqual(target.baseX - target.amplitude - 1e-9);
        expect(x).toBeLessThanOrEqual(target.baseX + target.amplitude + 1e-9);
        if (target.amplitude === 0) expect(x).toBe(target.baseX);
      }
    }
  });

  it("calculates accuracy per shot and handles an empty session", () => {
    expect(calculateTrainingAccuracy(0, 0)).toBe(0);
    expect(calculateTrainingAccuracy(1, 3)).toBe(33);
    expect(calculateTrainingAccuracy(2, 3)).toBe(67);
    expect(calculateTrainingAccuracy(3, 3)).toBe(100);
  });
});
