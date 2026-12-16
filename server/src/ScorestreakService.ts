import {
  SCORESTREAKS,
  SCORESTREAK_POINTS,
  type ScorestreakId
} from "../../shared/scorestreaks.js";

export interface ScorestreakPlayer {
  sessionId: string;
  name?: string;
  x: number;
  z: number;
  yaw: number;
  team: number;
  health: number;
}

export interface ScorestreakEnemy {
  sessionId: string;
  x: number;
  z: number;
}

export interface ScorestreakAdapter {
  getPlayer(sessionId: string): ScorestreakPlayer | undefined;
  getEnemies(sessionId: string): readonly ScorestreakEnemy[];
  sendToPlayer(sessionId: string, message: string, payload: unknown): void;
  broadcast(message: string, payload: unknown): void;
  refillAmmo(sessionId: string): void;
}

export interface ScorestreakSnapshot {
  serverNow: number;
  points: number;
  maxPoints: number;
  cooldownUntil: Record<ScorestreakId, number>;
  activeUntil: Partial<Record<ScorestreakId, number>>;
  globalCooldownUntil: number;
}

export type ScorestreakFailureReason =
  | "player-not-found"
  | "dead"
  | "insufficient-points"
  | "cooldown"
  | "global-cooldown"
  | "intel-active";

export type ScorestreakActivationResult =
  | { ok: true }
  | { ok: false; reason: ScorestreakFailureReason };

interface PlayerScorestreakState {
  points: number;
  cooldownUntil: Record<ScorestreakId, number>;
  activeUntil: Partial<Record<ScorestreakId, number>>;
  globalCooldownUntil: number;
  lastIntelUpdateAt: number;
}

type DistanceBand = "near" | "medium" | "far";

function emptyCooldowns(): Record<ScorestreakId, number> {
  return {
    reconPulse: 0,
    supplyDrop: 0,
    tacticalScan: 0,
    emergencySupport: 0
  };
}

export class ScorestreakService {
  private readonly states = new Map<string, PlayerScorestreakState>();

  constructor(private readonly adapter: ScorestreakAdapter) {}

  registerPlayer(sessionId: string, now = Date.now()): void {
    if (!this.states.has(sessionId)) {
      this.states.set(sessionId, {
        points: 0,
        cooldownUntil: emptyCooldowns(),
        activeUntil: {},
        globalCooldownUntil: 0,
        lastIntelUpdateAt: 0
      });
    }
    this.sync(sessionId, now);
  }

  removePlayer(sessionId: string, now = Date.now()): void {
    const state = this.states.get(sessionId);
    if ((state?.activeUntil.emergencySupport ?? 0) > now) {
      this.adapter.broadcast("scorestreak:effectEnd", { sessionId, ability: "emergencySupport" });
    }
    this.states.delete(sessionId);
  }

  awardKill(sessionId: string, now = Date.now()): void {
    this.award(sessionId, SCORESTREAK_POINTS.kill, now);
  }

  /**
   * Server-only objective hook. Call this from a validated objective capture,
   * delivery, or hold-score event; never expose the award amount to clients.
   */
  awardObjective(sessionId: string, now = Date.now()): void {
    this.award(sessionId, SCORESTREAK_POINTS.objective, now);
  }

  private award(sessionId: string, amount: number, now: number): void {
    if (!this.adapter.getPlayer(sessionId)) return;
    const state = this.getOrCreateState(sessionId);
    state.points = Math.min(SCORESTREAK_POINTS.maximum, state.points + amount);
    this.sync(sessionId, now);
  }

  activate(sessionId: string, ability: ScorestreakId, now = Date.now()): ScorestreakActivationResult {
    const player = this.adapter.getPlayer(sessionId);
    if (!player) return { ok: false, reason: "player-not-found" };
    if (player.health <= 0) return { ok: false, reason: "dead" };

    const state = this.getOrCreateState(sessionId);
    const definition = SCORESTREAKS[ability];
    if (state.points < definition.cost) return { ok: false, reason: "insufficient-points" };
    if (state.cooldownUntil[ability] > now) return { ok: false, reason: "cooldown" };
    if (state.globalCooldownUntil > now) return { ok: false, reason: "global-cooldown" };

    const intelActive = (state.activeUntil.reconPulse ?? 0) > now
      || (state.activeUntil.tacticalScan ?? 0) > now;
    if (intelActive && (ability === "reconPulse" || ability === "tacticalScan")) {
      return { ok: false, reason: "intel-active" };
    }

    state.points -= definition.cost;
    state.cooldownUntil[ability] = now + definition.cooldownMs;
    state.globalCooldownUntil = now + SCORESTREAK_POINTS.globalCooldownMs;
    if (definition.durationMs > 0) state.activeUntil[ability] = now + definition.durationMs;

    if (ability === "reconPulse") {
      this.publishRecon(sessionId, now);
      state.lastIntelUpdateAt = now;
    } else if (ability === "tacticalScan") {
      this.publishTacticalScan(sessionId, player, now);
      state.lastIntelUpdateAt = now;
    } else if (ability === "supplyDrop") {
      this.adapter.refillAmmo(sessionId);
      this.adapter.sendToPlayer(sessionId, "scorestreak:supply", { restored: true });
    } else if (ability === "emergencySupport") {
      this.adapter.sendToPlayer(sessionId, "scorestreak:support", {
        expiresAt: state.activeUntil.emergencySupport,
        damageReduction: 0.35
      });
    }

    this.adapter.broadcast("scorestreak:activation", {
      sessionId,
      ability,
      durationMs: definition.durationMs,
      endsAt: state.activeUntil[ability] ?? 0
    });
    this.sync(sessionId, now);
    return { ok: true };
  }

  tick(now = Date.now()): void {
    for (const [sessionId, state] of this.states) {
      const player = this.adapter.getPlayer(sessionId);
      if (!player) continue;
      if (player.health <= 0) {
        if (state.points > 0 || Object.keys(state.activeUntil).length > 0) this.resetOnDeath(sessionId, now);
        continue;
      }

      let changed = false;
      for (const ability of Object.keys(state.activeUntil) as ScorestreakId[]) {
        const endsAt = state.activeUntil[ability] ?? 0;
        if (endsAt <= now) {
          delete state.activeUntil[ability];
          this.adapter.sendToPlayer(sessionId, "scorestreak:effectEnd", { ability });
          if (ability === "emergencySupport") {
            this.adapter.broadcast("scorestreak:effectEnd", { sessionId, ability });
          }
          changed = true;
        }
      }

      const reconActive = (state.activeUntil.reconPulse ?? 0) > now;
      const scanActive = (state.activeUntil.tacticalScan ?? 0) > now;
      if ((reconActive || scanActive) && now - state.lastIntelUpdateAt >= SCORESTREAK_POINTS.intelUpdateMs) {
        if (reconActive) this.publishRecon(sessionId, now);
        else this.publishTacticalScan(sessionId, player, now);
        state.lastIntelUpdateAt = now;
      }

      if (changed) this.sync(sessionId, now);
    }
  }

  getDamageMultiplier(sessionId: string, now = Date.now()): number {
    const state = this.states.get(sessionId);
    return (state?.activeUntil.emergencySupport ?? 0) > now ? 0.65 : 1;
  }

  resetOnDeath(sessionId: string, now = Date.now()): void {
    const state = this.states.get(sessionId);
    if (!state) return;
    const hadSupport = (state.activeUntil.emergencySupport ?? 0) > now;
    for (const ability of Object.keys(state.activeUntil) as ScorestreakId[]) {
      this.adapter.sendToPlayer(sessionId, "scorestreak:effectEnd", { ability });
    }
    if (SCORESTREAK_POINTS.resetOnDeath) state.points = 0;
    state.activeUntil = {};
    state.lastIntelUpdateAt = 0;
    if (hadSupport) {
      this.adapter.broadcast("scorestreak:effectEnd", { sessionId, ability: "emergencySupport" });
    }
    // Per-ability cooldowns intentionally survive death to prevent respawn cycling.
    this.sync(sessionId, now);
  }

  resetMatch(now = Date.now()): void {
    for (const [sessionId, state] of this.states) {
      for (const ability of Object.keys(state.activeUntil) as ScorestreakId[]) {
        this.adapter.sendToPlayer(sessionId, "scorestreak:effectEnd", { ability });
        if (ability === "emergencySupport") {
          this.adapter.broadcast("scorestreak:effectEnd", { sessionId, ability });
        }
      }
      state.points = 0;
      state.cooldownUntil = emptyCooldowns();
      state.activeUntil = {};
      state.globalCooldownUntil = 0;
      state.lastIntelUpdateAt = 0;
      this.sync(sessionId, now);
    }
  }

  sync(sessionId: string, now = Date.now()): void {
    const state = this.states.get(sessionId);
    if (!state) return;
    const snapshot: ScorestreakSnapshot = {
      points: state.points,
      maxPoints: SCORESTREAK_POINTS.maximum,
      cooldownUntil: { ...state.cooldownUntil },
      activeUntil: { ...state.activeUntil },
      globalCooldownUntil: state.globalCooldownUntil,
      serverNow: now
    };
    this.adapter.sendToPlayer(sessionId, "scorestreak:update", snapshot);
  }

  dispose(): void {
    this.states.clear();
  }

  private getOrCreateState(sessionId: string): PlayerScorestreakState {
    let state = this.states.get(sessionId);
    if (!state) {
      state = {
        points: 0,
        cooldownUntil: emptyCooldowns(),
        activeUntil: {},
        globalCooldownUntil: 0,
        lastIntelUpdateAt: 0
      };
      this.states.set(sessionId, state);
    }
    return state;
  }

  private publishRecon(sessionId: string, now: number): void {
    const contacts = this.adapter.getEnemies(sessionId)
      .filter((enemy) => enemy.sessionId !== sessionId)
      .map((enemy) => ({ sessionId: enemy.sessionId, x: enemy.x, z: enemy.z }));
    this.adapter.sendToPlayer(sessionId, "scorestreak:recon", {
      expiresAt: now + SCORESTREAKS.reconPulse.durationMs,
      contacts
    });
  }

  private publishTacticalScan(sessionId: string, player: ScorestreakPlayer, now: number): void {
    const contacts = this.adapter.getEnemies(sessionId).flatMap((enemy) => {
      const dx = enemy.x - player.x;
      const dz = enemy.z - player.z;
      const distance = Math.hypot(dx, dz);
      if (distance > SCORESTREAK_POINTS.intelRadius) return [];
      const right = dx * Math.cos(player.yaw) - dz * Math.sin(player.yaw);
      const forward = -dx * Math.sin(player.yaw) - dz * Math.cos(player.yaw);
      const bearing = Math.atan2(right, forward);
      const distanceBand: DistanceBand = distance <= 7 ? "near" : distance <= 14 ? "medium" : "far";
      return [{ bearing, distanceBand }];
    });
    this.adapter.sendToPlayer(sessionId, "scorestreak:scan", {
      expiresAt: now + SCORESTREAKS.tacticalScan.durationMs,
      contacts
    });
  }
}
