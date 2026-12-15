import { ARENA_MAP_IDS, type ArenaMapId } from "../../shared/gameConfig.js";

export type MapVoteFailure = "not-eligible" | "unknown-map" | "already-voted";
export type MapVoteResult = { accepted: true } | { accepted: false; reason: MapVoteFailure };

export class MapVoteSession {
  private readonly eligiblePlayers = new Set<string>();
  private readonly votesByPlayer = new Map<string, ArenaMapId>();
  private readonly counts = new Map<ArenaMapId, number>();

  start(mapIds: readonly ArenaMapId[] = ARENA_MAP_IDS, eligiblePlayers: Iterable<string> = []): void {
    this.reset();
    for (const mapId of mapIds) this.counts.set(mapId, 0);
    for (const sessionId of eligiblePlayers) this.addPlayer(sessionId);
  }
  addPlayer(sessionId: string): void { if (sessionId) this.eligiblePlayers.add(sessionId); }
  castVote(sessionId: string, mapId: ArenaMapId): MapVoteResult {
    if (!this.eligiblePlayers.has(sessionId)) return { accepted: false, reason: "not-eligible" };
    if (!this.counts.has(mapId)) return { accepted: false, reason: "unknown-map" };
    if (this.votesByPlayer.has(sessionId)) return { accepted: false, reason: "already-voted" };
    this.votesByPlayer.set(sessionId, mapId);
    this.counts.set(mapId, (this.counts.get(mapId) ?? 0) + 1);
    return { accepted: true };
  }
  removePlayer(sessionId: string): ArenaMapId | null {
    this.eligiblePlayers.delete(sessionId);
    const previousVote = this.votesByPlayer.get(sessionId) ?? null;
    if (previousVote) {
      this.votesByPlayer.delete(sessionId);
      this.counts.set(previousVote, Math.max(0, (this.counts.get(previousVote) ?? 0) - 1));
    }
    return previousVote;
  }
  getVote(sessionId: string): ArenaMapId | null { return this.votesByPlayer.get(sessionId) ?? null; }
  getCount(mapId: ArenaMapId): number { return this.counts.get(mapId) ?? 0; }
  getVotesCast(): number { return this.votesByPlayer.size; }
  reset(): void { this.eligiblePlayers.clear(); this.votesByPlayer.clear(); this.counts.clear(); }
}

/** Per-room history; least-recently-played maps lead the next ballot. */
export class MapRotation {
  private readonly history: ArenaMapId[] = [];
  constructor(initialMapId?: ArenaMapId) { if (initialMapId) this.record(initialMapId); }
  record(mapId: ArenaMapId): void {
    this.history.push(mapId);
    if (this.history.length > 64) this.history.shift();
  }
  getRecentMaps(limit = 5): ArenaMapId[] {
    return this.history.slice(-Math.max(0, limit)).reverse();
  }
  getRotationOrder(mapIds: readonly ArenaMapId[] = ARENA_MAP_IDS): ArenaMapId[] {
    const lastPlayedAt = new Map<ArenaMapId, number>();
    this.history.forEach((mapId, index) => lastPlayedAt.set(mapId, index));
    return [...mapIds].sort((a, b) => {
      const aLast = lastPlayedAt.get(a) ?? -1;
      const bLast = lastPlayedAt.get(b) ?? -1;
      return aLast - bLast || mapIds.indexOf(a) - mapIds.indexOf(b);
    });
  }
}

export interface MapVoteTally { mapId: ArenaMapId; votes: number; }

export function chooseMapFromVotes(
  options: readonly MapVoteTally[],
  rotationOrder: readonly ArenaMapId[],
  randomIndex: (exclusiveMax: number) => number
): ArenaMapId {
  if (options.length === 0) return rotationOrder[0] ?? ARENA_MAP_IDS[0]!;
  const highestVotes = Math.max(...options.map((option) => option.votes));
  if (highestVotes <= 0) {
    return rotationOrder.find((mapId) => options.some((option) => option.mapId === mapId))
      ?? options[0]!.mapId;
  }
  const tiedMaps = options.filter((option) => option.votes === highestVotes).map((option) => option.mapId);
  const rawIndex = Math.floor(randomIndex(tiedMaps.length));
  const safeIndex = ((rawIndex % tiedMaps.length) + tiedMaps.length) % tiedMaps.length;
  return tiedMaps[safeIndex]!;
}
