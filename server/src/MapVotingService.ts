export interface VoteMap {
  id: string;
  name: string;
  description: string;
}

export interface MapVoteSnapshot {
  maps: Array<VoteMap & { votes: number }>;
  totalVotes: number;
  voterCount: number;
  selectedMapId: string | null;
  recentMaps: string[];
}

export const serverMapRotationHistory: string[] = [];

const DEFAULT_MAPS: VoteMap[] = [
  { id: "industrial", name: "INDUSTRIAL-01", description: "Abandoned depot · close quarters" },
  { id: "cargo", name: "CARGO-02", description: "Container terminal · open lanes" }
];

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

  registerMap(map: VoteMap): void {
    if (!map.id.trim() || !map.name.trim()) throw new Error("Map id and name are required.");
    this.maps.set(map.id, { ...map });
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

  join(sessionId: string): MapVoteSnapshot {
    if (this.open) this.eligible.add(sessionId);
    return this.snapshot();
  }

  leave(sessionId: string): MapVoteSnapshot {
    this.eligible.delete(sessionId);
    this.votes.delete(sessionId);
    return this.snapshot();
  }

  castVote(sessionId: string, mapId: string): { accepted: boolean; reason?: string; snapshot: MapVoteSnapshot } {
    if (!this.open) return { accepted: false, reason: "Voting is closed.", snapshot: this.snapshot() };
    if (!this.eligible.has(sessionId)) return { accepted: false, reason: "You are not eligible to vote.", snapshot: this.snapshot() };
    if (!this.maps.has(mapId)) return { accepted: false, reason: "That map is not available.", snapshot: this.snapshot() };
    this.votes.set(sessionId, mapId);
    return { accepted: true, snapshot: this.snapshot() };
  }

  resolve(): MapVoteSnapshot {
    if (this.selectedMapId) return this.snapshot();
    const counts = new Map<string, number>();
    for (const mapId of this.maps.keys()) counts.set(mapId, 0);
    for (const mapId of this.votes.values()) counts.set(mapId, (counts.get(mapId) ?? 0) + 1);
    const maxVotes = Math.max(0, ...counts.values());
    let tied = [...counts].filter(([, count]) => count === maxVotes).map(([id]) => id);
    if (maxVotes === 0) tied = this.rotationCandidates();
    const recentSafe = tied.filter((id) => !this.recent.includes(id));
    if (recentSafe.length > 0) tied = recentSafe;
    const index = Math.min(tied.length - 1, Math.floor(Math.max(0, Math.min(0.999999999, this.random())) * tied.length));
    this.selectedMapId = tied[index] ?? this.getAvailableMaps()[0]?.id ?? null;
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
      selectedMapId: this.selectedMapId,
      recentMaps: [...this.recent]
    };
  }

  private rotationCandidates(): string[] {
    const all = [...this.maps.keys()];
    const fresh = all.filter((id) => !this.recent.includes(id));
    return fresh.length ? fresh : all;
  }
}
