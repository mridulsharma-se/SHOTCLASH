import type { ArenaMapId } from "../../../shared/gameConfig.js";

export type MinimapRotationMode = "player" | "north";

export interface MinimapWorldPoint {
  x: number;
  z: number;
}

export interface MinimapWorldBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export type MinimapStructureKind = "building" | "cover" | "container" | "landmark";
export type MinimapStructureTone = "neutral" | "orange" | "blue" | "olive";

export interface MinimapStructure {
  id: string;
  kind: MinimapStructureKind;
  tone?: MinimapStructureTone;
  x: number;
  z: number;
  width: number;
  depth: number;
  label?: string;
}

/**
 * A top-down, world-space description of a playable map.
 *
 * Coordinates use the same convention as the Three.js arena:
 * +X is east/right, -Z is north/up, and dimensions are world units.
 * Add future maps here without changing the renderer.
 */
export interface MinimapMapData {
  id: ArenaMapId;
  title: string;
  code: string;
  bounds: MinimapWorldBounds;
  structures: readonly MinimapStructure[];
}

export interface MinimapPlayerState extends MinimapWorldPoint {
  id?: string;
  yaw: number;
}

export interface MinimapTeammateContact extends MinimapWorldPoint {
  id: string;
  name?: string;
  alive?: boolean;
}

export type MinimapRevealSource = "radar" | "spotting" | "recon" | "team-intel";

/**
 * Only server-approved, currently revealed enemy contacts should be passed
 * to Minimap. Do not pass the full enemy/player list to this component.
 */
export interface MinimapEnemyContact extends MinimapWorldPoint {
  id: string;
  revealSource: MinimapRevealSource;
  /** Absolute Unix timestamp in milliseconds at which this reveal expires. */
  revealedUntil: number;
}

export type MinimapPingKind = "radar" | "objective" | "sound";

export interface MinimapRadarPing extends MinimapWorldPoint {
  id: string;
  /** Absolute Unix timestamp in milliseconds when the ping was created. */
  startedAt: number;
  /** Absolute Unix timestamp in milliseconds when the ping expires. */
  expiresAt: number;
  kind?: MinimapPingKind;
  label?: string;
}

const ARENA_BOUNDS: MinimapWorldBounds = {
  minX: -30,
  maxX: 30,
  minZ: -30,
  maxZ: 30
};

/**
 * Shapes mirror the collision-bearing footprints in shared/arenaGeometry.ts
 * and GameEngine.buildArena(). Decorative ceiling dressing is intentionally
 * omitted: a tactical map should show navigable ground-plane information.
 */
export const MINIMAP_MAPS: Readonly<Record<ArenaMapId, MinimapMapData>> = {
  industrial: {
    id: "industrial",
    title: "INDUSTRIAL-01",
    code: "MAP 001",
    bounds: ARENA_BOUNDS,
    structures: [
      { id: "core", kind: "building", tone: "orange", x: 0, z: 0, width: 8, depth: 8, label: "CORE" },
      { id: "west-barricade", kind: "cover", tone: "blue", x: -10, z: 0, width: 5.5, depth: 2.2 },
      { id: "east-barricade", kind: "cover", tone: "orange", x: 10, z: 0, width: 5.5, depth: 2.2 },
      { id: "north-west-wall", kind: "cover", x: -17, z: -10, width: 8, depth: 2.4 },
      { id: "south-east-wall", kind: "cover", x: 17, z: 10, width: 8, depth: 2.4 },
      { id: "south-west-wall", kind: "cover", x: -17, z: 10, width: 7, depth: 2.4 },
      { id: "north-east-wall", kind: "cover", x: 17, z: -10, width: 7, depth: 2.4 },
      { id: "north-center-cover", kind: "cover", x: 0, z: -14, width: 3.2, depth: 3.2 },
      { id: "south-center-cover", kind: "cover", x: 0, z: 14, width: 3.2, depth: 3.2 },
      { id: "north-west-pillar", kind: "landmark", x: -7, z: -7, width: 2.2, depth: 2.2 },
      { id: "north-east-pillar", kind: "landmark", x: 7, z: -7, width: 2.2, depth: 2.2 },
      { id: "south-west-pillar", kind: "landmark", x: -7, z: 7, width: 2.2, depth: 2.2 },
      { id: "south-east-pillar", kind: "landmark", x: 7, z: 7, width: 2.2, depth: 2.2 },
      { id: "north-west-crate", kind: "cover", x: -22, z: -21, width: 3.5, depth: 3.5 },
      { id: "north-east-crate", kind: "cover", x: 22, z: -21, width: 3.5, depth: 3.5 },
      { id: "south-west-crate", kind: "cover", x: -22, z: 21, width: 3.5, depth: 3.5 },
      { id: "south-east-crate", kind: "cover", x: 22, z: 21, width: 3.5, depth: 3.5 }
    ]
  },
  cargo: {
    id: "cargo",
    title: "CARGO-02",
    code: "MAP 002",
    bounds: ARENA_BOUNDS,
    structures: [
      { id: "north-west-containers", kind: "container", tone: "orange", x: -16, z: -14, width: 12, depth: 4, label: "NORTH STACK" },
      { id: "north-east-containers", kind: "container", tone: "blue", x: 16, z: -14, width: 12, depth: 4, label: "NORTH STACK" },
      { id: "central-spine", kind: "building", tone: "neutral", x: 0, z: -2, width: 4.4, depth: 18, label: "SPINE" },
      { id: "south-west-containers", kind: "container", tone: "olive", x: -14, z: 12, width: 10, depth: 4, label: "FREIGHT" },
      { id: "south-east-containers", kind: "container", tone: "orange", x: 14, z: 12, width: 10, depth: 4, label: "FREIGHT" },
      { id: "north-west-stack", kind: "landmark", tone: "blue", x: -8, z: -22, width: 2.4, depth: 2.4 },
      { id: "south-east-stack", kind: "landmark", tone: "olive", x: 8, z: 22, width: 2.4, depth: 2.4 },
      { id: "west-side-containers", kind: "container", tone: "blue", x: -22, z: 0, width: 4, depth: 10, label: "WEST" },
      { id: "east-side-containers", kind: "container", tone: "orange", x: 22, z: 0, width: 4, depth: 10, label: "EAST" }
    ]
  }
};

export function getMinimapMapData(mapId: ArenaMapId): MinimapMapData {
  return MINIMAP_MAPS[mapId];
}
