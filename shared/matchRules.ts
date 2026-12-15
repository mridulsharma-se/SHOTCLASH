import { ARENA, WEAPONS, clamp, type WeaponId } from "./gameConfig.js";

export interface MatchRules {
  startingHealth: number;
  respawnDelayMs: number;
  friendlyFire: boolean;
  allowedWeapons: WeaponId[];
  headshotOnly: boolean;
  infiniteAmmo: boolean;
  lowGravity: boolean;
  movementSpeedMultiplier: number;
  matchDurationSeconds: number;
  scoreLimit: number;
  maxPlayers: number;
  customModifiers: Record<string, boolean>;
}

export interface CustomMatchModifierDefinition {
  id: string;
  label: string;
  description: string;
  defaultEnabled: boolean;
}

/** Add future server-owned modifiers here. Unknown client IDs are ignored. */
export const CUSTOM_MATCH_MODIFIERS: readonly CustomMatchModifierDefinition[] = [];

export const DEFAULT_MATCH_RULES: MatchRules = {
  startingHealth: 100,
  respawnDelayMs: 1800,
  friendlyFire: false,
  allowedWeapons: Object.keys(WEAPONS) as WeaponId[],
  headshotOnly: false,
  infiniteAmmo: false,
  lowGravity: false,
  movementSpeedMultiplier: 1,
  matchDurationSeconds: ARENA.matchSeconds,
  scoreLimit: ARENA.scoreLimit,
  maxPlayers: ARENA.maxPlayers,
  customModifiers: {}
};

export function createDefaultMatchRules(): MatchRules {
  return {
    ...DEFAULT_MATCH_RULES,
    allowedWeapons: [...DEFAULT_MATCH_RULES.allowedWeapons],
    customModifiers: Object.fromEntries(
      CUSTOM_MATCH_MODIFIERS.map((modifier) => [modifier.id, modifier.defaultEnabled])
    )
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function boundedNumber(value: unknown, min: number, max: number, fallback: number, integer = false): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const bounded = clamp(value, min, max);
  return integer ? Math.round(bounded) : Math.round(bounded * 100) / 100;
}

/** Server-side allow-list and bounds. Legacy settings remain supported. */
export function normalizeMatchRules(value: unknown, legacySettings?: unknown): MatchRules {
  const source = asRecord(value);
  const legacy = asRecord(legacySettings);
  const defaults = createDefaultMatchRules();
  const requestedWeapons = Array.isArray(source.allowedWeapons)
    ? source.allowedWeapons.filter((weapon): weapon is WeaponId =>
      typeof weapon === "string" && Object.prototype.hasOwnProperty.call(WEAPONS, weapon))
    : defaults.allowedWeapons;
  const allowedWeapons = [...new Set(requestedWeapons)];
  if (allowedWeapons.length === 0) allowedWeapons.push(...defaults.allowedWeapons);

  const durationValue = typeof source.matchDurationSeconds === "number"
    ? source.matchDurationSeconds
    : typeof legacy.matchMinutes === "number" ? legacy.matchMinutes * 60 : defaults.matchDurationSeconds;
  const requestedModifiers = asRecord(source.customModifiers);
  const customModifiers = Object.fromEntries(CUSTOM_MATCH_MODIFIERS.map((modifier) => [
    modifier.id,
    typeof requestedModifiers[modifier.id] === "boolean"
      ? requestedModifiers[modifier.id] as boolean
      : modifier.defaultEnabled
  ]));

  return {
    startingHealth: boundedNumber(source.startingHealth, 25, 250, defaults.startingHealth, true),
    respawnDelayMs: boundedNumber(source.respawnDelayMs, 0, 10000, defaults.respawnDelayMs, true),
    friendlyFire: typeof source.friendlyFire === "boolean" ? source.friendlyFire : defaults.friendlyFire,
    allowedWeapons,
    headshotOnly: typeof source.headshotOnly === "boolean" ? source.headshotOnly : defaults.headshotOnly,
    infiniteAmmo: typeof source.infiniteAmmo === "boolean" ? source.infiniteAmmo : defaults.infiniteAmmo,
    lowGravity: typeof source.lowGravity === "boolean" ? source.lowGravity : defaults.lowGravity,
    movementSpeedMultiplier: boundedNumber(source.movementSpeedMultiplier, 0.5, 1.5, defaults.movementSpeedMultiplier),
    matchDurationSeconds: boundedNumber(durationValue, 60, 1800, defaults.matchDurationSeconds, true),
    scoreLimit: boundedNumber(
      typeof source.scoreLimit === "number" ? source.scoreLimit : legacy.scoreLimit,
      5, 50, defaults.scoreLimit, true
    ),
    maxPlayers: boundedNumber(
      typeof source.maxPlayers === "number" ? source.maxPlayers : legacy.maxPlayers,
      2, ARENA.maxPlayers, defaults.maxPlayers, true
    ),
    customModifiers
  };
}
