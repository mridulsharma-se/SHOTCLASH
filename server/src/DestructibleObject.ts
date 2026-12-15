import {
  getEnvironmentalObjectBounds,
  type EnvironmentalObjectDefinition,
  type EnvironmentalObjectSnapshot
} from "../../shared/environment.js";
import type { ArenaAabb } from "../../shared/arenaGeometry.js";

export interface ObjectDamageResult {
  changed: boolean;
  destroyedNow: boolean;
  healthBefore: number;
  healthAfter: number;
}

export class DestructibleObject {
  readonly definition: EnvironmentalObjectDefinition;
  private currentHealth: number;
  private isDestroyed = false;
  private currentRevision = 0;

  constructor(definition: EnvironmentalObjectDefinition) {
    this.definition = { ...definition };
    this.currentHealth = definition.maxHealth;
  }

  get id(): string { return this.definition.id; }
  get health(): number { return this.currentHealth; }
  get maxHealth(): number { return this.definition.maxHealth; }
  get destroyed(): boolean { return this.isDestroyed; }
  get collisionEnabled(): boolean { return !this.isDestroyed; }
  get bounds(): ArenaAabb { return getEnvironmentalObjectBounds(this.definition); }

  snapshot(): EnvironmentalObjectSnapshot {
    return {
      ...this.definition,
      health: this.currentHealth,
      destroyed: this.isDestroyed,
      revision: this.currentRevision
    };
  }

  applyDamage(requestedDamage: number): ObjectDamageResult {
    const healthBefore = this.currentHealth;
    if (this.isDestroyed || !Number.isFinite(requestedDamage) || requestedDamage <= 0) {
      return { changed: false, destroyedNow: false, healthBefore, healthAfter: healthBefore };
    }

    const damage = Math.min(500, Math.max(0, Math.round(requestedDamage)));
    if (damage <= 0) {
      return { changed: false, destroyedNow: false, healthBefore, healthAfter: healthBefore };
    }

    this.currentHealth = Math.max(0, this.currentHealth - damage);
    this.isDestroyed = this.currentHealth === 0;
    this.currentRevision += 1;
    return {
      changed: this.currentHealth !== healthBefore,
      destroyedNow: healthBefore > 0 && this.isDestroyed,
      healthBefore,
      healthAfter: this.currentHealth
    };
  }

  reset(): EnvironmentalObjectSnapshot {
    this.currentHealth = this.definition.maxHealth;
    this.isDestroyed = false;
    this.currentRevision += 1;
    return this.snapshot();
  }
}
