import { rayAabbIntersection, type Vec3 } from "../../shared/combat.js";
import {
  type EnvironmentalExplosion,
  type EnvironmentalObjectSnapshot,
  getEnvironmentalObjectDefinitions
} from "../../shared/environment.js";
import type { ArenaMapId } from "../../shared/gameConfig.js";
import type { ArenaAabb } from "../../shared/arenaGeometry.js";
import { DestructibleObject } from "./DestructibleObject.js";

export interface EnvironmentalRayHit {
  object: DestructibleObject;
  distance: number;
}

export interface EnvironmentalInteractionResult {
  changed: EnvironmentalObjectSnapshot[];
  explosions: EnvironmentalExplosion[];
}

export class EnvironmentalInteraction {
  private readonly objects = new Map<string, DestructibleObject>();

  constructor(mapId: ArenaMapId) {
    for (const definition of getEnvironmentalObjectDefinitions(mapId)) {
      this.objects.set(definition.id, new DestructibleObject(definition));
    }
  }

  getObject(id: string): DestructibleObject | undefined {
    return this.objects.get(id);
  }

  getSnapshots(): EnvironmentalObjectSnapshot[] {
    return Array.from(this.objects.values(), (object) => object.snapshot());
  }

  getCollisionBlockers(): ArenaAabb[] {
    return Array.from(this.objects.values())
      .filter((object) => object.collisionEnabled)
      .map((object) => object.bounds);
  }

  raycast(origin: Vec3, direction: Vec3, maxDistance: number): EnvironmentalRayHit | null {
    let nearest: EnvironmentalRayHit | null = null;
    for (const object of this.objects.values()) {
      if (!object.collisionEnabled) continue;
      const distance = rayAabbIntersection(origin, direction, object.bounds, maxDistance);
      if (distance !== null && (!nearest || distance < nearest.distance)) {
        nearest = { object, distance };
      }
    }
    return nearest;
  }

  damage(id: string, requestedDamage: number): EnvironmentalInteractionResult {
    const changed = new Map<string, EnvironmentalObjectSnapshot>();
    const explosions: EnvironmentalExplosion[] = [];
    const pending: Array<{ id: string; damage: number }> = [{ id, damage: requestedDamage }];
    const detonated = new Set<string>();

    while (pending.length > 0) {
      const next = pending.shift()!;
      const object = this.objects.get(next.id);
      if (!object) continue;

      const damageResult = object.applyDamage(next.damage);
      if (!damageResult.changed) continue;
      changed.set(object.id, object.snapshot());

      if (!damageResult.destroyedNow || !object.definition.explosive || detonated.has(object.id)) continue;
      detonated.add(object.id);

      const definition = object.definition;
      const explosion: EnvironmentalExplosion = {
        id: object.id,
        x: definition.x,
        y: definition.y,
        z: definition.z,
        radius: definition.explosionRadius ?? 6.5,
        damage: definition.explosionDamage ?? 90
      };
      explosions.push(explosion);

      for (const candidate of this.objects.values()) {
        if (candidate.id === object.id || candidate.destroyed) continue;
        const other = candidate.definition;
        const distance = Math.hypot(other.x - explosion.x, other.y - explosion.y, other.z - explosion.z);
        if (distance > explosion.radius) continue;
        const falloffDamage = Math.max(1, Math.round(explosion.damage * (1 - distance / explosion.radius)));
        pending.push({ id: candidate.id, damage: falloffDamage });
      }
    }

    return { changed: Array.from(changed.values()), explosions };
  }

  reset(): EnvironmentalObjectSnapshot[] {
    return Array.from(this.objects.values(), (object) => object.reset());
  }
}
