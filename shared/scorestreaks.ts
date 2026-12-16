export type ScorestreakId = "reconPulse" | "supplyDrop" | "tacticalScan" | "emergencySupport";

export interface ScorestreakDefinition {
  id: ScorestreakId;
  label: string;
  cost: number;
  cooldownMs: number;
  durationMs: number;
  key: string;
  description: string;
}

export const SCORESTREAKS: Record<ScorestreakId, ScorestreakDefinition> = {
  reconPulse: {
    id: "reconPulse",
    label: "RECON PULSE",
    cost: 300,
    cooldownMs: 45000,
    durationMs: 6000,
    key: "Z",
    description: "Reveal live enemy positions to your team for six seconds."
  },
  supplyDrop: {
    id: "supplyDrop",
    label: "SUPPLY DROP",
    cost: 400,
    cooldownMs: 55000,
    durationMs: 0,
    key: "X",
    description: "Refill your current magazine and restore at least half a magazine to other weapons."
  },
  tacticalScan: {
    id: "tacticalScan",
    label: "TACTICAL SCAN",
    cost: 250,
    cooldownMs: 35000,
    durationMs: 5000,
    key: "C",
    description: "Pulse nearby enemy activity using approximate direction and distance."
  },
  emergencySupport: {
    id: "emergencySupport",
    label: "EMERGENCY SUPPORT",
    cost: 500,
    cooldownMs: 70000,
    durationMs: 7000,
    key: "V",
    description: "Reduce incoming damage by 35% for seven seconds."
  }
};

export const SCORESTREAK_ORDER: readonly ScorestreakId[] = [
  "reconPulse",
  "supplyDrop",
  "tacticalScan",
  "emergencySupport"
];

export const SCORESTREAK_POINTS = {
  kill: 100,
  objective: 150,
  maximum: 1000,
  globalCooldownMs: 8000,
  intelRadius: 20,
  intelUpdateMs: 500,
  resetOnDeath: true
} as const;

export function isScorestreakId(value: unknown): value is ScorestreakId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(SCORESTREAKS, value);
}
