import type { ArenaAabb } from "./arenaGeometry.js";
import type { ArenaMapId } from "./gameConfig.js";

export type EnvironmentalObjectKind = "crate" | "barrel" | "cover";

export interface EnvironmentalObjectDefinition {
  id: string;
  mapId: ArenaMapId;
  kind: EnvironmentalObjectKind;
  x: number;
  y: number;
  z: number;
  halfX: number;
  halfY: number;
  halfZ: number;
  maxHealth: number;
  explosive: boolean;
  explosionRadius?: number;
  explosionDamage?: number;
}

export interface EnvironmentalObjectSnapshot extends EnvironmentalObjectDefinition {
  health: number;
  destroyed: boolean;
  revision: number;
}

export interface EnvironmentalExplosion {
  id: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  damage: number;
}

const INDUSTRIAL_OBJECTS: readonly EnvironmentalObjectDefinition[] = [
  { id: "industrial-crate-east", mapId: "industrial", kind: "crate", x: 14, y: 0.85, z: 14, halfX: 0.7, halfY: 0.85, halfZ: 0.7, maxHealth: 100, explosive: false },
  { id: "industrial-crate-west", mapId: "industrial", kind: "crate", x: -24, y: 0.85, z: 0, halfX: 0.7, halfY: 0.85, halfZ: 0.7, maxHealth: 100, explosive: false },
  { id: "industrial-barrel-west", mapId: "industrial", kind: "barrel", x: -14, y: 0.65, z: -14, halfX: 0.45, halfY: 0.65, halfZ: 0.45, maxHealth: 55, explosive: true, explosionRadius: 6.5, explosionDamage: 90 },
  { id: "industrial-barrel-west-2", mapId: "industrial", kind: "barrel", x: -11.5, y: 0.65, z: -14, halfX: 0.45, halfY: 0.65, halfZ: 0.45, maxHealth: 55, explosive: true, explosionRadius: 6.5, explosionDamage: 90 },
  { id: "industrial-cover-south", mapId: "industrial", kind: "cover", x: 0, y: 0.8, z: 24, halfX: 1, halfY: 0.8, halfZ: 0.3, maxHealth: 240, explosive: false }
];

const CARGO_OBJECTS: readonly EnvironmentalObjectDefinition[] = [
  { id: "cargo-crate-north", mapId: "cargo", kind: "crate", x: 0, y: 0.85, z: 20, halfX: 0.7, halfY: 0.85, halfZ: 0.7, maxHealth: 100, explosive: false },
  { id: "cargo-crate-south", mapId: "cargo", kind: "crate", x: 0, y: 0.85, z: -20, halfX: 0.7, halfY: 0.85, halfZ: 0.7, maxHealth: 100, explosive: false },
  { id: "cargo-barrel-east", mapId: "cargo", kind: "barrel", x: 10.5, y: 0.65, z: 17.5, halfX: 0.45, halfY: 0.65, halfZ: 0.45, maxHealth: 55, explosive: true, explosionRadius: 6.5, explosionDamage: 90 },
  { id: "cargo-barrel-east-2", mapId: "cargo", kind: "barrel", x: 13, y: 0.65, z: 17.5, halfX: 0.45, halfY: 0.65, halfZ: 0.45, maxHealth: 55, explosive: true, explosionRadius: 6.5, explosionDamage: 90 },
  { id: "cargo-cover-west", mapId: "cargo", kind: "cover", x: -11, y: 0.8, z: -17.5, halfX: 1, halfY: 0.8, halfZ: 0.3, maxHealth: 240, explosive: false }
];

export function getEnvironmentalObjectDefinitions(mapId: ArenaMapId): EnvironmentalObjectDefinition[] {
  const source = mapId === "cargo" ? CARGO_OBJECTS : INDUSTRIAL_OBJECTS;
  return source.map((definition) => ({ ...definition }));
}

export function getEnvironmentalObjectBounds(
  object: Pick<EnvironmentalObjectDefinition, "x" | "y" | "z" | "halfX" | "halfY" | "halfZ">
): ArenaAabb {
  return {
    min: { x: object.x - object.halfX, y: object.y - object.halfY, z: object.z - object.halfZ },
    max: { x: object.x + object.halfX, y: object.y + object.halfY, z: object.z + object.halfZ }
  };
}

export function createEnvironmentalObjectSnapshot(
  definition: EnvironmentalObjectDefinition
): EnvironmentalObjectSnapshot {
  return { ...definition, health: definition.maxHealth, destroyed: false, revision: 0 };
}
