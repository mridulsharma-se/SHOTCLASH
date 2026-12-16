import { ARENA_MAPS } from "../../shared/gameConfig.js";

export interface VoteMap {
  id: string;
  name: string;
  description: string;
}

export interface MapVoteSnapshot {
  maps: Array<VoteMap & { votes: number }>;
  totalVotes: number;
  voterCount: number;
  votedSessionIds: string[];
  selectedMapId: string | null;
  recentMaps: string[];
}

/** Shared process-local rotation history, retained across rooms and matches. */
export const serverMapRotationHistory: string[] = [];
const DEFAULT_MAPS: readonly VoteMap[] = ARENA_MAPS;

export class MapVotingService {
  private readonly maps = new Map<string, VoteMap>();
  private readonly votes = new Map<string, string>();
  private readonly eligible = new Set<string>();
  private readonly recent: string[];
  private selectedMapId: string | null = null;
  private open = false;

  constructor(
    maps: readonly VoteMap[] = DEFAULT_MAPS,
    private readonly random: () => number = Math.random,
    private readonly recentLimit = 3,
    recentHistory: string[] = []
  ) {
    this.recent = recentHistory;
    for (const map of maps) this.registerMap(map);
  }

  get isOpen(): boolean {
    return this.open;
  }

  registerMap(map: VoteMap): void {
    const id = typeof map.id === "string" ? map.id.trim() : "";
    const name = typeof map.name === "string" ? map.name.trim() : "";
    if (!id || !name) throw new Error("Map id and name are required.");
    this.maps.set(id, { id, name, description: String(map.description ?? "") });
  }

  getAvailableMaps(): VoteMap[] {
    return [...this.maps.values()].map((map) => ({ ...map }));
  }

  start(participantIds: Iterable<string>): MapVoteSnapshot {
    this.votes.clear();
    this.eligible.clear();
    for (const id of participantIds) this.eligible.add(id);
    this.selectedMapId = null;
    this.open = true;
    return this.snapshot();
  }

  /** Add an eligible reconnecting participant while voting is still open. */
  join(sessionId: string): MapVoteSnapshot {
    if (this.open && sessionId) this.eligible.add(sessionId);
    return this.snapshot();
  }

  /** Remove a departed participant and their vote while voting is still open. */
  leave(sessionId: string): MapVoteSnapshot {
    if (this.open) {
      this.eligible.delete(sessionId);
      this.votes.delete(sessionId);
    }
    return this.snapshot();
  }

  castVote(sessionId: string, mapId: string): { accepted: boolean; reason?: string; snapshot: MapVoteSnapshot } {
    if (!this.open) return { accepted: false, reason: "Voting is closed.", snapshot: this.snapshot() };
    if (!this.eligible.has(sessionId)) return { accepted: false, reason: "You are not eligible to vote.", snapshot: this.snapshot() };
    if (this.votes.has(sessionId)) return { accepted: false, reason: "You have already voted.", snapshot: this.snapshot() };
    if (!this.maps.has(mapId)) return { accepted: false, reason: "That map is not available.", snapshot: this.snapshot() };
    this.votes.set(sessionId, mapId);
    return { accepted: true, snapshot: this.snapshot() };
  }

  resolve(): MapVoteSnapshot {
    if (!this.open) return this.snapshot();

    const counts = new Map<string, number>();
    for (const mapId of this.maps.keys()) counts.set(mapId, 0);
    for (const mapId of this.votes.values()) counts.set(mapId, (counts.get(mapId) ?? 0) + 1);
    const maxVotes = Math.max(0, ...counts.values());

    let candidates: string[];
    if (maxVotes === 0) {
      // No votes means rotate to the next map, skipping the recent-history window.
      candidates = this.rotationCandidates().slice(0, 1);
    } else {
      candidates = [...counts]
        .filter(([, count]) => count === maxVotes)
        .map(([id]) => id);
      const notRecentlyPlayed = candidates.filter((id) => !this.recent.includes(id));
      if (notRecentlyPlayed.length > 0) candidates = notRecentlyPlayed;
    }

    const sample = this.random();
    const normalized = Number.isFinite(sample) ? Math.max(0, Math.min(0.999999999, sample)) : 0;
    const index = candidates.length > 1 ? Math.floor(normalized * candidates.length) : 0;
    this.selectedMapId = candidates[index] ?? this.maps.keys().next().value ?? null;

    if (this.selectedMapId) {
      this.recent.push(this.selectedMapId);
      while (this.recent.length > this.recentLimit) this.recent.shift();
    }
    this.open = false;
    return this.snapshot();
  }

  snapshot(): MapVoteSnapshot {
    const counts = new Map<string, number>();
    for (const id of this.maps.keys()) counts.set(id, 0);
    for (const id of this.votes.values()) counts.set(id, (counts.get(id) ?? 0) + 1);
    return {
      maps: [...this.maps.values()].map((map) => ({ ...map, votes: counts.get(map.id) ?? 0 })),
      totalVotes: this.votes.size,
      voterCount: this.eligible.size,
      votedSessionIds: [...this.votes.keys()].sort(),
      selectedMapId: this.selectedMapId,
      recentMaps: [...this.recent]
    };
  }

  private rotationCandidates(): string[] {
    const all = [...this.maps.keys()];
    if (all.length === 0) return [];
    const lastIndex = this.recent.length > 0 ? all.indexOf(this.recent[this.recent.length - 1]) : -1;
    const ordered = all.map((_, offset) => all[(lastIndex + 1 + offset + all.length) % all.length]);
    const fresh = ordered.filter((id) => !this.recent.includes(id));
    return fresh.length > 0 ? fresh : ordered;
  }
}
