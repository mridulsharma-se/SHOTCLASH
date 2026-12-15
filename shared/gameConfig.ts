export type WeaponId = "assaultRifle" | "sniper" | "shotgun" | "smg" | "pistol";
export const ARENA_MAPS = {
  industrial: { label: "INDUSTRIAL-01", subtitle: "WAREHOUSE / CLOSE QUARTERS", description: "Close quarters. Long sightlines. No safe corners.", environment: "ABANDONED DEPOT", combatStyle: "RUN & GUN", theme: "industrial", layout: "industrial" },
  cargo: { label: "CARGO-02", subtitle: "CONTAINER YARD / OPEN LANES", description: "Stacked freight lanes. Container sightlines. Elevated routes.", environment: "CONTAINER TERMINAL", combatStyle: "LANE CONTROL", theme: "cargo", layout: "cargo" }
} as const;
export type ArenaMapId = keyof typeof ARENA_MAPS;
export const ARENA_MAP_IDS: readonly ArenaMapId[] = Object.freeze(Object.keys(ARENA_MAPS) as ArenaMapId[]);
export function isArenaMapId(value: unknown): value is ArenaMapId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(ARENA_MAPS, value);
}
export type MatchPhase = "waiting" | "starting" | "live" | "finished";
export type MatchEndReason = "score_limit" | "time_limit";

export const MATCH = {
  startCountdownMs: 1500,
  respawnDelayMs: 1800,
  spawnProtectionMs: 1500,
  reconnectWindowSeconds: 25,
  postMatchRoomLifetimeMs: 45_000,
  minSpawnSeparation: 2.2
} as const;

export interface WeaponConfig {
  id: WeaponId;
  label: string;
  damage: number;
  fireIntervalMs: number;
  magazine: number;
  reloadMs: number;
  range: number;
  spread: number;
  automatic: boolean;
  pellets: number;
}

export const WEAPONS: Record<WeaponId, WeaponConfig> = {
  assaultRifle: {
    id: "assaultRifle",
    label: "VX-4 CARBINE",
    damage: 34,
    fireIntervalMs: 115,
    magazine: 30,
    reloadMs: 1450,
    range: 100,
    spread: 0.012,
    automatic: true,
    pellets: 1
  },
  sniper: {
    id: "sniper",
    label: "LONGSHOT 7",
    damage: 100,
    fireIntervalMs: 1050,
    magazine: 5,
    reloadMs: 1900,
    range: 180,
    spread: 0.001,
    automatic: false,
    pellets: 1
  },
  shotgun: {
    id: "shotgun",
    label: "BREACH-12",
    damage: 12,
    fireIntervalMs: 720,
    magazine: 6,
    reloadMs: 1750,
    range: 28,
    spread: 0.075,
    automatic: false,
    pellets: 8
  },
  smg: {
    id: "smg",
    label: "VECTOR-9",
    damage: 22,
    fireIntervalMs: 75,
    magazine: 36,
    reloadMs: 1250,
    range: 62,
    spread: 0.022,
    automatic: true,
    pellets: 1
  },
  pistol: {
    id: "pistol",
    label: "SIDEKICK",
    damage: 28,
    fireIntervalMs: 260,
    magazine: 12,
    reloadMs: 1050,
    range: 65,
    spread: 0.009,
    automatic: false,
    pellets: 1
  }
};

export const ARENA = {
  halfExtent: 30,
  playerRadius: 0.34,
  playerHeight: 1.6,
  maxPlayers: 8,
  scoreLimit: 20,
  matchSeconds: 300,
  tickRate: 20
} as const;


export const MOVEMENT = {
  tickRate: 60,
  fixedDeltaSeconds: 1 / 60,
  walkSpeed: 6.3,
  sprintSpeed: 9.1,
  acceleration: 14,
  deceleration: 18,
  airAcceleration: 6,
  gravity: 19.5,
  jumpVelocity: 6.6,
  groundY: 0.92,
  inputTimeoutMs: 220,
  maxSequenceGap: 4096,
  maxInputHistory: 512,
  remoteInterpolationDelayMs: 100
} as const;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function isFiniteVector(value: unknown): value is { x: number; y: number; z: number } {
  if (!value || typeof value !== "object") return false;
  const vector = value as Record<string, unknown>;
  return Number.isFinite(vector.x) && Number.isFinite(vector.y) && Number.isFinite(vector.z);
}
