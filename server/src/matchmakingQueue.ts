import { randomUUID } from "node:crypto";
import type { ArenaMapId } from "../../shared/gameConfig.js";

export type RankedQueueMode = "ffa" | "tdm";
export type RankedTicketStatus = "queued" | "matched" | "cancelled";

export interface RankedQueueRequest {
  /** Stable account ID. Do not use a client-generated display name as identity. */
  playerId: string;
  mode: RankedQueueMode;
  rating: number;
  region?: string;
  mapPreference?: ArenaMapId;
}

export interface RankedQueueTicket extends RankedQueueRequest {
  ticketId: string;
  region: string;
  enqueuedAt: number;
  status: RankedTicketStatus;
  matchId?: string;
}

export interface RankedQueueMatch {
  matchId: string;
  mode: RankedQueueMode;
  region: string;
  playerIds: string[];
  ticketIds: string[];
  createdAt: number;
  averageRating: number;
  mapId: ArenaMapId;
}

export interface RankedQueueOptions {
  playersPerMatch?: number;
  baseRatingWindow?: number;
  ratingWindowGrowthPerSecond?: number;
  maxRatingWindow?: number;
  createId?: () => string;
}

export interface RankedQueueStats {
  queued: number;
  byMode: Record<RankedQueueMode, number>;
  byRegion: Record<string, number>;
}

const DEFAULT_PLAYERS_PER_MATCH = 8;
const DEFAULT_BASE_RATING_WINDOW = 100;
const DEFAULT_RATING_GROWTH_PER_SECOND = 4;
const DEFAULT_MAX_RATING_WINDOW = 500;

/**
 * In-memory ranked queue core for a future authenticated/rated mode.
 *
 * It intentionally has no anonymous HTTP endpoint: callers must provide a
 * stable server-verified account ID and rating before enqueueing. Match results
 * are handed to the room-allocation layer through createReadyMatches().
 */
export class RankedMatchmakingQueue {
  private readonly tickets = new Map<string, RankedQueueTicket>();
  private readonly activeTicketByPlayer = new Map<string, string>();
  private readonly readyMatches = new Map<string, RankedQueueMatch>();
  private readonly playersPerMatch: number;
  private readonly baseRatingWindow: number;
  private readonly ratingWindowGrowthPerSecond: number;
  private readonly maxRatingWindow: number;
  private readonly createId: () => string;

  constructor(options: RankedQueueOptions = {}) {
    this.playersPerMatch = Math.max(2, Math.floor(options.playersPerMatch ?? DEFAULT_PLAYERS_PER_MATCH));
    this.baseRatingWindow = Math.max(0, options.baseRatingWindow ?? DEFAULT_BASE_RATING_WINDOW);
    this.ratingWindowGrowthPerSecond = Math.max(0, options.ratingWindowGrowthPerSecond ?? DEFAULT_RATING_GROWTH_PER_SECOND);
    this.maxRatingWindow = Math.max(this.baseRatingWindow, options.maxRatingWindow ?? DEFAULT_MAX_RATING_WINDOW);
    this.createId = options.createId ?? randomUUID;
  }

  enqueue(request: RankedQueueRequest, now = Date.now()): RankedQueueTicket {
    const playerId = request.playerId.trim();
    if (!playerId || playerId.length > 128) throw new Error("A valid authenticated player ID is required.");
    if (request.mode !== "ffa" && request.mode !== "tdm") throw new Error("Unsupported ranked game mode.");
    if (!Number.isFinite(request.rating) || request.rating < 0 || request.rating > 5000) {
      throw new Error("Player rating must be between 0 and 5000.");
    }
    if (request.mapPreference !== undefined && request.mapPreference !== "industrial" && request.mapPreference !== "cargo") {
      throw new Error("Unsupported map preference.");
    }

    const existingId = this.activeTicketByPlayer.get(playerId);
    const existing = existingId ? this.tickets.get(existingId) : undefined;
    if (existing && (existing.status === "queued" || existing.status === "matched")) {
      throw new Error("Player already has an active ranked matchmaking ticket.");
    }

    const ticket: RankedQueueTicket = {
      ticketId: this.createId(),
      playerId,
      mode: request.mode,
      rating: Math.round(request.rating),
      region: (request.region?.trim().toLowerCase() || "global").slice(0, 32),
      ...(request.mapPreference ? { mapPreference: request.mapPreference } : {}),
      enqueuedAt: now,
      status: "queued"
    };
    this.tickets.set(ticket.ticketId, ticket);
    this.activeTicketByPlayer.set(playerId, ticket.ticketId);
    return { ...ticket };
  }

  cancel(ticketId: string, playerId: string): boolean {
    const ticket = this.tickets.get(ticketId);
    if (!ticket || ticket.playerId !== playerId || ticket.status !== "queued") return false;
    ticket.status = "cancelled";
    if (this.activeTicketByPlayer.get(playerId) === ticketId) {
      this.activeTicketByPlayer.delete(playerId);
    }
    return true;
  }

  getTicket(ticketId: string): RankedQueueTicket | undefined {
    const ticket = this.tickets.get(ticketId);
    return ticket ? { ...ticket } : undefined;
  }

  getStats(): RankedQueueStats {
    const byMode: Record<RankedQueueMode, number> = { ffa: 0, tdm: 0 };
    const byRegion: Record<string, number> = {};
    let queued = 0;
    for (const ticket of this.tickets.values()) {
      if (ticket.status !== "queued") continue;
      queued += 1;
      byMode[ticket.mode] += 1;
      byRegion[ticket.region] = (byRegion[ticket.region] ?? 0) + 1;
    }
    return { queued, byMode, byRegion };
  }

  /**
   * Create complete match groups from compatible tickets. Rating tolerance
   * widens with the oldest player's wait time, while mode and region stay strict.
   */
  createReadyMatches(now = Date.now()): RankedQueueMatch[] {
    const partitions = new Map<string, RankedQueueTicket[]>();
    for (const ticket of this.tickets.values()) {
      if (ticket.status !== "queued") continue;
      const key = ticket.mode + ":" + ticket.region;
      const group = partitions.get(key) ?? [];
      group.push(ticket);
      partitions.set(key, group);
    }

    const matches: RankedQueueMatch[] = [];
    for (const [key, group] of partitions) {
      group.sort((left, right) => left.enqueuedAt - right.enqueuedAt || left.ticketId.localeCompare(right.ticketId));
      while (group.length >= this.playersPerMatch) {
        const anchor = group[0]!;
        const waitedSeconds = Math.max(0, now - anchor.enqueuedAt) / 1000;
        const ratingWindow = Math.min(
          this.maxRatingWindow,
          this.baseRatingWindow + waitedSeconds * this.ratingWindowGrowthPerSecond
        );
        const candidates = group
          .filter((ticket) => Math.abs(ticket.rating - anchor.rating) <= ratingWindow)
          .sort((left, right) =>
            Math.abs(left.rating - anchor.rating) - Math.abs(right.rating - anchor.rating)
            || left.enqueuedAt - right.enqueuedAt
          );
        if (candidates.length < this.playersPerMatch) break;

        const selected = candidates.slice(0, this.playersPerMatch);
        const selectedIds = new Set(selected.map((ticket) => ticket.ticketId));
        const matchId = this.createId();
        const mapVotes = new Map<ArenaMapId, number>();
        for (const ticket of selected) {
          if (ticket.mapPreference) mapVotes.set(ticket.mapPreference, (mapVotes.get(ticket.mapPreference) ?? 0) + 1);
        }
        const preferredMap = [...mapVotes.entries()].sort((left, right) => right[1] - left[1])[0]?.[0];
        const averageRating = Math.round(selected.reduce((total, ticket) => total + ticket.rating, 0) / selected.length);
        const match: RankedQueueMatch = {
          matchId,
          mode: anchor.mode,
          region: anchor.region,
          playerIds: selected.map((ticket) => ticket.playerId),
          ticketIds: selected.map((ticket) => ticket.ticketId),
          createdAt: now,
          averageRating,
          mapId: preferredMap ?? anchor.mapPreference ?? "industrial"
        };

        for (const ticket of selected) {
          ticket.status = "matched";
          ticket.matchId = matchId;
        }
        for (let index = group.length - 1; index >= 0; index -= 1) {
          if (selectedIds.has(group[index]!.ticketId)) group.splice(index, 1);
        }
        this.readyMatches.set(matchId, match);
        matches.push({ ...match, playerIds: [...match.playerIds], ticketIds: [...match.ticketIds] });
      }
      partitions.set(key, group);
    }

    return matches;
  }

  /** The room-allocation layer consumes a match exactly once. */
  consumeMatch(matchId: string): RankedQueueMatch | undefined {
    const match = this.readyMatches.get(matchId);
    if (!match) return undefined;
    this.readyMatches.delete(matchId);
    for (const playerId of match.playerIds) {
      const ticketId = this.activeTicketByPlayer.get(playerId);
      const ticket = ticketId ? this.tickets.get(ticketId) : undefined;
      if (ticket?.matchId === matchId) this.activeTicketByPlayer.delete(playerId);
    }
    return { ...match, playerIds: [...match.playerIds], ticketIds: [...match.ticketIds] };
  }
}
