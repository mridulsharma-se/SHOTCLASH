import type { WeaponId } from "./gameConfig.js";

export interface SpectatorTarget {
  sessionId: string;
  name: string;
  team: number;
}

export interface SpectatorSnapshot {
  timestamp: number;
  sessionId: string;
  name: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  team: number;
  weaponId: WeaponId;
  alive: boolean;
  serverTick: number;
  lifeId: number;
}

export interface KillcamPayload {
  attackerSessionId: string;
  attackerName: string;
  victimName: string;
  weaponId: WeaponId;
  weaponLabel: string;
  damage: number;
  durationMs: number;
  frames: SpectatorSnapshot[];
}

export type SpectatorMode = "inactive" | "killcam" | "live" | "waiting" | "free";
export type SpectatorCameraMode = "first-person" | "third-person";

export interface SpectatorControllerState {
  mode: SpectatorMode;
  cameraMode: SpectatorCameraMode;
  targetSessionId: string | null;
  targetName: string | null;
  killcam: {
    attackerName: string;
    weaponLabel: string;
    damage: number;
    progress: number;
  } | null;
}
