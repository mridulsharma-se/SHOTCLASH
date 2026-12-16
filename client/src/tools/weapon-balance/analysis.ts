import { WEAPONS, type WeaponConfig, type WeaponId } from "../../../../shared/gameConfig.js";

export interface WeaponAnalysisSettings {
  falloffEnabled: boolean;
  falloffStartRatio: number;
  minimumDamageRatio: number;
  headshotMultiplier: number;
  targetRadius: number;
}

export const DEFAULT_ANALYSIS_SETTINGS: WeaponAnalysisSettings = {
  falloffEnabled: false,
  falloffStartRatio: 0.65,
  minimumDamageRatio: 0.5,
  headshotMultiplier: 1.5,
  targetRadius: 0.72
};

export interface WeaponMetrics {
  weaponId: WeaponId;
  label: string;
  isInRange: boolean;
  effectiveRange: number;
  damageMultiplier: number;
  bodyDamagePerShot: number;
  headDamagePerShot: number;
  bodyDps: number;
  headDps: number;
  sustainedBodyDps: number;
  bodyShotsToKill: number | null;
  headShotsToKill: number | null;
  bodyTtkMs: number | null;
  headTtkMs: number | null;
  magazineDamage: number;
  potentialKillsPerMagazine: number;
  wholeKillsPerMagazine: number;
  reloadMs: number;
  reloadDowntimePercent: number;
  fireIntervalMs: number;
  magazineSize: number;
  pellets: number;
}

export interface PelletPoint {
  x: number;
  y: number;
  hit: boolean;
}

export type BalanceStatus = "OVERPOWERED" | "UNDERPOWERED" | "IN LINE" | "OUT OF RANGE";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function getDamageMultiplierAtDistance(
  weapon: WeaponConfig,
  distance: number,
  settings: WeaponAnalysisSettings
): number {
  const safeDistance = Math.max(0, distance);
  if (safeDistance > weapon.range) return 0;
  if (!settings.falloffEnabled || safeDistance <= weapon.range * clamp(settings.falloffStartRatio, 0.1, 0.99)) {
    return 1;
  }

  const falloffStart = weapon.range * clamp(settings.falloffStartRatio, 0.1, 0.99);
  const falloffSpan = Math.max(0.0001, weapon.range - falloffStart);
  const progress = clamp((safeDistance - falloffStart) / falloffSpan, 0, 1);
  const minimum = clamp(settings.minimumDamageRatio, 0.05, 1);
  return 1 - progress * (1 - minimum);
}

function timeToKillMs(shots: number | null, weapon: WeaponConfig): number | null {
  if (shots === null) return null;
  const shotsAfterFirst = Math.max(0, shots - 1);
  const reloadsBeforeKill = Math.floor(shotsAfterFirst / weapon.magazine);
  const normalShotIntervals = shotsAfterFirst - reloadsBeforeKill;
  return normalShotIntervals * weapon.fireIntervalMs + reloadsBeforeKill * weapon.reloadMs;
}

export function calculateWeaponMetrics(
  weapon: WeaponConfig,
  targetHealth: number,
  distance: number,
  settings: WeaponAnalysisSettings
): WeaponMetrics {
  const damageMultiplier = getDamageMultiplierAtDistance(weapon, distance, settings);
  const isInRange = damageMultiplier > 0;
  const bodyDamagePerShot = weapon.damage * weapon.pellets * damageMultiplier;
  const headDamagePerShot = bodyDamagePerShot * clamp(settings.headshotMultiplier, 1, 3);
  const safeHealth = Math.max(1, targetHealth);
  const bodyShotsToKill = bodyDamagePerShot > 0 ? Math.ceil(safeHealth / bodyDamagePerShot) : null;
  const headShotsToKill = headDamagePerShot > 0 ? Math.ceil(safeHealth / headDamagePerShot) : null;
  const magazineDamage = bodyDamagePerShot * weapon.magazine;
  // The first round fires immediately; reload starts after the last round in the magazine.
  const cycleDurationMs = Math.max(0, weapon.magazine - 1) * weapon.fireIntervalMs + weapon.reloadMs;

  return {
    weaponId: weapon.id,
    label: weapon.label,
    isInRange,
    effectiveRange: weapon.range,
    damageMultiplier,
    bodyDamagePerShot,
    headDamagePerShot,
    bodyDps: bodyDamagePerShot * 1000 / weapon.fireIntervalMs,
    headDps: headDamagePerShot * 1000 / weapon.fireIntervalMs,
    sustainedBodyDps: cycleDurationMs > 0 ? magazineDamage * 1000 / cycleDurationMs : 0,
    bodyShotsToKill,
    headShotsToKill,
    bodyTtkMs: timeToKillMs(bodyShotsToKill, weapon),
    headTtkMs: timeToKillMs(headShotsToKill, weapon),
    magazineDamage,
    potentialKillsPerMagazine: magazineDamage / safeHealth,
    wholeKillsPerMagazine: Math.floor(magazineDamage / safeHealth),
    reloadMs: weapon.reloadMs,
    reloadDowntimePercent: cycleDurationMs > 0 ? weapon.reloadMs / cycleDurationMs * 100 : 0,
    fireIntervalMs: weapon.fireIntervalMs,
    magazineSize: weapon.magazine,
    pellets: weapon.pellets
  };
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

export function classifyBalance(metrics: WeaponMetrics, medianTtkMs: number): BalanceStatus {
  if (!metrics.isInRange || metrics.bodyTtkMs === null) return "OUT OF RANGE";
  if (medianTtkMs <= 0) return "IN LINE";
  if (metrics.bodyTtkMs < medianTtkMs * 0.8) return "OVERPOWERED";
  if (metrics.bodyTtkMs > medianTtkMs * 1.2) return "UNDERPOWERED";
  return "IN LINE";
}

export function simulatePelletPattern(
  weapon: WeaponConfig,
  distance: number,
  targetRadius: number,
  seed = 0x51a7
): PelletPoint[] {
  let state = seed >>> 0;
  const random = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  const safeDistance = Math.max(0, distance);
  const safeRadius = Math.max(0.01, targetRadius);

  return Array.from({ length: weapon.pellets }, () => {
    // Mirrors the server's uniform yaw/pitch offsets: [-spread / 2, +spread / 2].
    const yawOffset = (random() - 0.5) * weapon.spread;
    const pitchOffset = (random() - 0.5) * weapon.spread;
    const x = Math.tan(yawOffset) * safeDistance;
    const y = Math.tan(pitchOffset) * safeDistance;
    return { x, y, hit: Math.hypot(x, y) <= safeRadius };
  });
}

export function buildDamageCurve(
  weapon: WeaponConfig,
  settings: WeaponAnalysisSettings,
  maxDistance: number,
  sampleCount = 36
): Array<{ distance: number; damage: number }> {
  return Array.from({ length: sampleCount + 1 }, (_, index) => {
    const distance = maxDistance * index / sampleCount;
    return {
      distance,
      damage: weapon.damage * weapon.pellets * getDamageMultiplierAtDistance(weapon, distance, settings)
    };
  });
}

export const WEAPON_IDS = Object.keys(WEAPONS) as WeaponId[];
