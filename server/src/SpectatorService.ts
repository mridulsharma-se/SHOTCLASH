import type { KillcamPayload, SpectatorSnapshot } from "../../shared/spectator.js";
import type { WeaponId } from "../../shared/gameConfig.js";

export const SPECTATOR_HISTORY_WINDOW_MS = 6_000;
export const KILLCAM_WINDOW_MS = 2_800;
export const MAX_KILLCAM_FRAMES = 42;

export interface SpectatorPlayerLike {
  sessionId: string;
  name: string;
  team: number;
  health: number;
  connected: boolean;
}

export class SpectatorHistoryBuffer {
  private readonly frames = new Map<string, SpectatorSnapshot[]>();

  record(snapshot: SpectatorSnapshot): void {
    const frames = this.frames.get(snapshot.sessionId) ?? [];
    const last = frames[frames.length - 1];
    if (last && snapshot.timestamp < last.timestamp) return;
    if (last && snapshot.timestamp === last.timestamp) frames[frames.length - 1] = { ...snapshot };
    else frames.push({ ...snapshot });

    const cutoff = snapshot.timestamp - SPECTATOR_HISTORY_WINDOW_MS;
    while (frames.length > 0 && frames[0]!.timestamp < cutoff) frames.shift();
    while (frames.length > 160) frames.shift();
    this.frames.set(snapshot.sessionId, frames);
  }

  getWindow(sessionId: string, startAt: number, endAt: number, maxFrames = MAX_KILLCAM_FRAMES): SpectatorSnapshot[] {
    const source = this.frames.get(sessionId) ?? [];
    const selected = source.filter((frame) => frame.timestamp >= startAt && frame.timestamp <= endAt);
    if (selected.length <= maxFrames) return selected.map((frame) => ({ ...frame }));
    const result: SpectatorSnapshot[] = [];
    const stride = (selected.length - 1) / Math.max(1, maxFrames - 1);
    for (let index = 0; index < maxFrames; index += 1) {
      result.push({ ...selected[Math.round(index * stride)]! });
    }
    return result;
  }

  remove(sessionId: string): void {
    this.frames.delete(sessionId);
  }

  clear(): void {
    this.frames.clear();
  }
}

export function canReceiveLivePlayerEvent(
  viewer: SpectatorPlayerLike,
  subject: SpectatorPlayerLike,
  mode: string,
  phase: string
): boolean {
  return phase === "finished"
    || viewer.health > 0
    || viewer.sessionId === subject.sessionId
    || (mode === "tdm" && viewer.team === subject.team);
}

export function canSpectatePlayer(
  viewer: SpectatorPlayerLike,
  target: SpectatorPlayerLike,
  mode: string,
  phase: string
): boolean {
  return phase === "live"
    && mode === "tdm"
    && viewer.sessionId !== target.sessionId
    && viewer.health <= 0
    && target.health > 0
    && target.connected
    && viewer.team === target.team;
}

export function createKillcamPayload(input: {
  history: SpectatorHistoryBuffer;
  attacker: SpectatorPlayerLike;
  attackerLifeId: number;
  victim: SpectatorPlayerLike;
  weaponId: WeaponId;
  weaponLabel: string;
  damage: number;
  now: number;
}): KillcamPayload {
  const frames = input.history.getWindow(
    input.attacker.sessionId,
    input.now - KILLCAM_WINDOW_MS,
    input.now,
    MAX_KILLCAM_FRAMES
  ).filter((frame) => frame.lifeId === input.attackerLifeId && frame.alive);
  return {
    attackerSessionId: input.attacker.sessionId,
    attackerName: input.attacker.name,
    victimName: input.victim.name,
    weaponId: input.weaponId,
    weaponLabel: input.weaponLabel,
    damage: Math.max(0, Math.round(input.damage)),
    durationMs: frames.length > 1 ? Math.max(0, frames[frames.length - 1]!.timestamp - frames[0]!.timestamp) : 0,
    frames
  };
}
