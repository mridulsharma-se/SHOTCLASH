import { describe, expect, it } from "vitest";
import { WEAPONS } from "../shared/gameConfig.js";
import {
  calculateWeaponMetrics,
  classifyBalance,
  DEFAULT_ANALYSIS_SETTINGS,
  getDamageMultiplierAtDistance,
  simulatePelletPattern
} from "../client/src/tools/weapon-balance/analysis.js";

describe("SHOTCLASH weapon balance analysis", () => {
  it("uses the shared shotgun pellet count for per-trigger damage", () => {
    const metrics = calculateWeaponMetrics(WEAPONS.shotgun, 100, 10, DEFAULT_ANALYSIS_SETTINGS);
    expect(metrics.bodyDamagePerShot).toBe(96);
    expect(metrics.bodyShotsToKill).toBe(2);
    expect(metrics.bodyTtkMs).toBe(720);
  });

  it("models a one-shot sniper kill as zero elapsed time after the first shot", () => {
    const metrics = calculateWeaponMetrics(WEAPONS.sniper, 100, 20, DEFAULT_ANALYSIS_SETTINGS);
    expect(metrics.bodyShotsToKill).toBe(1);
    expect(metrics.bodyTtkMs).toBe(0);
  });

  it("includes a reload when the kill needs a shot beyond the magazine", () => {
    const metrics = calculateWeaponMetrics(WEAPONS.assaultRifle, 1055, 20, DEFAULT_ANALYSIS_SETTINGS);
    expect(metrics.bodyShotsToKill).toBe(32);
    expect(metrics.bodyTtkMs).toBe(31 * 115 + 1450);
  });

  it("applies the configured hard range cap", () => {
    const metrics = calculateWeaponMetrics(WEAPONS.shotgun, 100, 29, DEFAULT_ANALYSIS_SETTINGS);
    expect(metrics.isInRange).toBe(false);
    expect(metrics.bodyShotsToKill).toBeNull();
    expect(metrics.bodyTtkMs).toBeNull();
  });

  it("interpolates optional falloff without changing the default no-falloff model", () => {
    expect(getDamageMultiplierAtDistance(WEAPONS.assaultRifle, 75, DEFAULT_ANALYSIS_SETTINGS)).toBe(1);
    const settings = { ...DEFAULT_ANALYSIS_SETTINGS, falloffEnabled: true, falloffStartRatio: 0.5, minimumDamageRatio: 0.5 };
    expect(getDamageMultiplierAtDistance(WEAPONS.assaultRifle, 75, settings)).toBeCloseTo(0.75);
    expect(getDamageMultiplierAtDistance(WEAPONS.assaultRifle, 100, settings)).toBeCloseTo(0.5);
  });

  it("returns deterministic shotgun pellet samples using the configured pellet count", () => {
    const first = simulatePelletPattern(WEAPONS.shotgun, 18, 0.72);
    const second = simulatePelletPattern(WEAPONS.shotgun, 18, 0.72);
    expect(first).toHaveLength(8);
    expect(first).toEqual(second);
  });

  it("flags a weapon outside range and classifies relative TTK inside range", () => {
    const outOfRange = calculateWeaponMetrics(WEAPONS.shotgun, 100, 40, DEFAULT_ANALYSIS_SETTINGS);
    expect(classifyBalance(outOfRange, 250)).toBe("OUT OF RANGE");
    const fast = calculateWeaponMetrics(WEAPONS.sniper, 100, 40, DEFAULT_ANALYSIS_SETTINGS);
    expect(classifyBalance(fast, 250)).toBe("OVERPOWERED");
  });

  it("calculates reload downtime as a share of the magazine cycle", () => {
    const metrics = calculateWeaponMetrics(WEAPONS.assaultRifle, 100, 20, DEFAULT_ANALYSIS_SETTINGS);
    expect(metrics.reloadDowntimePercent).toBeCloseTo(1450 / (30 * 115 + 1450) * 100);
  });
});
