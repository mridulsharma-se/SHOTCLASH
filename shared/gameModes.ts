import type { ArenaMapId, WeaponId } from "./gameConfig.js";

export type GameModeId = "ffa" | "tdm" | "gungame" | "ctf" | "hardpoint";
export type SelectableGameModeId = GameModeId | "practice" | "bots";
export type TeamId = 0 | 1;

export interface ModePlayer {
  sessionId: string;
  name: string;
  team: TeamId;
  x: number;
  z: number;
  health: number;
  connected: boolean;
}

export interface FlagHudState {
  team: TeamId;
  status: "home" | "carried" | "dropped";
  x: number;
  z: number;
  carrierName: string;
}

export type GameModeHudState =
  | { mode: "standard" }
  | {
      mode: "gungame";
      weaponOrder: WeaponId[];
      players: Array<{ sessionId: string; name: string; stage: number; weaponId: WeaponId }>;
    }
  | {
      mode: "ctf";
      flags: { red: FlagHudState; blue: FlagHudState };
      captureLimit: number;
    }
  | {
      mode: "hardpoint";
      pointIndex: number;
      pointCount: number;
      pointName: string;
      x: number;
      z: number;
      secondsUntilRotation: number;
      controllingTeam: TeamId | null;
      contested: boolean;
      scoreLimit: number;
    };

export interface GameModeContext {
  readonly mapId: ArenaMapId;
  getPlayers(): readonly ModePlayer[];
  getPlayer(sessionId: string): ModePlayer | undefined;
  setWeapon(sessionId: string, weaponId: WeaponId): void;
  addTeamScore(team: TeamId, points: number): void;
  broadcast(type: string, payload: Record<string, unknown>): void;
  finish(winner: string): void;
}

export interface ServerGameMode {
  readonly id: Exclude<GameModeId, "ffa" | "tdm">;
  readonly teamBased: boolean;
  onPlayerJoin(player: ModePlayer): void;
  onPlayerDisconnect(player: ModePlayer): void;
  onPlayerLeave(player: ModePlayer): void;
  onPlayerDeath(player: ModePlayer): void;
  onElimination(killer: ModePlayer, victim: ModePlayer): void;
  tick(deltaMs: number): void;
  getHudState(): GameModeHudState;
  getWinner(): string | null;
}

export const GUN_GAME_WEAPON_ORDER: readonly WeaponId[] = [
  "assaultRifle",
  "smg",
  "shotgun",
  "sniper",
  "pistol"
];

export interface ObjectiveLocation {
  x: number;
  z: number;
  name: string;
}

export const CTF_FLAG_BASES: Record<ArenaMapId, { red: ObjectiveLocation; blue: ObjectiveLocation }> = {
  industrial: {
    red: { x: -25, z: 0, name: "RED BASE" },
    blue: { x: 25, z: 0, name: "BLUE BASE" }
  },
  cargo: {
    red: { x: -25, z: 24, name: "RED DOCK" },
    blue: { x: 25, z: -24, name: "BLUE DOCK" }
  }
};

export const HARDPOINT_LOCATIONS: Record<ArenaMapId, readonly ObjectiveLocation[]> = {
  industrial: [
    { x: -24, z: 0, name: "WEST SERVICE LANE" },
    { x: 24, z: 0, name: "EAST SERVICE LANE" },
    { x: 0, z: -23, name: "NORTH ACCESS" },
    { x: 0, z: 23, name: "SOUTH ACCESS" },
    { x: -24, z: 16, name: "WEST GANTRY" }
  ],
  cargo: [
    { x: -25, z: 23, name: "WEST DOCK" },
    { x: 25, z: -23, name: "EAST DOCK" },
    { x: 0, z: 23, name: "SOUTH CONTAINER LANE" },
    { x: 0, z: -23, name: "NORTH CONTAINER LANE" },
    { x: -25, z: -23, name: "WEST STACK" }
  ]
};
