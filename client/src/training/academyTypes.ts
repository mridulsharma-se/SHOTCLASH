import type { WeaponId } from "../../../shared/gameConfig.js";

export type TrainingLessonId =
  | "movement-basics"
  | "sprint-jump"
  | "mouse-aim"
  | "flick-aim"
  | "tracking"
  | "recoil-control"
  | "weapon-switching"
  | "reload-timing"
  | "using-cover"
  | "ai-combat";

export type TrainingDifficulty = "rookie" | "veteran" | "elite";

export type TrainingTelemetryEvent =
  | {
      type: "movement";
      deltaMs: number;
      distanceDelta: number;
      sprinting: boolean;
      jumpPressed: boolean;
      aiming: boolean;
    }
  | {
      type: "aim";
      yawDelta: number;
      pitchDelta: number;
      aiming: boolean;
    }
  | {
      type: "shot";
      hit: boolean;
      movingTargetHit: boolean;
      reactionMs: number | null;
      shotIntervalMs: number | null;
      botHit: boolean;
      weaponId: WeaponId;
    }
  | {
      type: "weapon-switch";
      previousWeaponId: WeaponId;
      weaponId: WeaponId;
    }
  | {
      type: "reload-start";
      weaponId: WeaponId;
      ammoBefore: number;
      magazine: number;
    }
  | {
      type: "reload-complete";
      weaponId: WeaponId;
      ammoBefore: number;
      magazine: number;
      durationMs: number;
      reloadMs: number;
    }
  | { type: "cover-enter"; at: number }
  | { type: "cover-exit"; durationMs: number }
  | { type: "bot-kill"; totalKills: number }
  | { type: "damage"; health: number };

export interface TrainingObjectiveSnapshot {
  id: string;
  label: string;
  value: number;
  target: number;
  unit: string;
  progress: number;
  complete: boolean;
  displayValue: string;
  displayTarget: string;
}

export interface TrainingLessonSnapshot {
  lessonId: TrainingLessonId;
  difficulty: TrainingDifficulty;
  objectives: TrainingObjectiveSnapshot[];
  completed: boolean;
  progressPercent: number;
  accuracy: number;
  shots: number;
  hits: number;
  rapidShots: number;
  averageReactionMs: number | null;
  distanceMeters: number;
  sprintSeconds: number;
  jumps: number;
  movingTargetHits: number;
  uniqueWeapons: number;
  successfulReloads: number;
  coverSeconds: number;
  botKills: number;
  health: number;
  durationMs: number;
}