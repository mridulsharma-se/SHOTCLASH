import type { Client, Room } from "@colyseus/sdk";
import type { ArenaMapId } from "../../../shared/gameConfig.js";

export type PublicGameMode = "ffa" | "tdm";
export type PublicMatchStatus = "waiting" | "starting" | "live" | "finished";

export interface PublicRoomMetadata {
  mode?: string;
  mapId?: string;
  phase?: string;
  maxPlayers?: number;
  playerCount?: number;
}

export interface PublicRoom {
  roomId: string;
  name: string;
  clients: number;
  maxClients: number;
  metadata: PublicRoomMetadata;
  publicAddress?: string;
  mode: PublicGameMode;
  mapId: ArenaMapId;
  status: PublicMatchStatus;
  openSlots: number;
}

export interface PublicRoomFilter {
  modes?: readonly PublicGameMode[];
  mapId?: ArenaMapId;
  joinableOnly?: boolean;
}

export interface MatchmakingQueueTicket {
  id: string;
  mode: PublicGameMode;
  createdAt: number;
  status: "queued" | "matched" | "cancelled" | "expired";
}

export interface MatchmakingQueueAdapter {
  enqueue(mode: PublicGameMode): Promise<MatchmakingQueueTicket>;
  cancel(ticketId: string): Promise<void>;
  getTicket(ticketId: string): Promise<MatchmakingQueueTicket | null>;
}

export interface MatchmakingOptions {
  /** Number of room join attempts before reporting failure. */
  maxJoinAttempts?: number;
  /** Optional ranked queue adapter; no queue transport is assumed by default. */
  queue?: MatchmakingQueueAdapter;
  now?: () => number;
}

export class MatchmakingError extends Error {
  constructor(
    message: string,
    readonly code: "NO_PUBLIC_ROOMS" | "ROOM_FULL" | "SERVER_UNAVAILABLE" | "JOIN_FAILED" | "QUEUE_UNAVAILABLE"
  ) {
    super(message);
    this.name = "MatchmakingError";
  }
}

const PUBLIC_MODES: readonly PublicGameMode[] = ["ffa", "tdm"];

function asMode(value: unknown): PublicGameMode | null {
  return value === "ffa" || value === "tdm" ? value : null;
}

function asMap(value: unknown): ArenaMapId | null {
  return value === "industrial" || value === "cargo" ? value : null;
}

function asStatus(value: unknown): PublicMatchStatus {
  if (value === "starting" || value === "live" || value === "finished") return value;
  return "waiting";
}

function isUnavailableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return /full|maximum clients|not found|not available|closed|disconnect|timeout|network|websocket|room/i.test(message);
}

/**
 * Public-room browser and join coordinator for the existing Colyseus matchmaker.
 *
 * It deliberately uses getAvailableRooms + joinById rather than joinOrCreate:
 * private invite rooms and existing create/join flows are unaffected.
 */
export class MatchmakingService {
  private readonly maxJoinAttempts: number;
  private readonly now: () => number;
  private activeTicket: MatchmakingQueueTicket | null = null;

  constructor(
    private readonly client: Client,
    private readonly options: MatchmakingOptions = {}
  ) {
    this.maxJoinAttempts = Math.max(1, Math.min(10, Math.floor(options.maxJoinAttempts ?? 4)));
    this.now = options.now ?? Date.now;
  }

  async listPublicRooms(filter: PublicRoomFilter = {}): Promise<PublicRoom[]> {
    const requestedModes = filter.modes?.length ? filter.modes : PUBLIC_MODES;
    const modes = [...new Set(requestedModes.filter((mode): mode is PublicGameMode => PUBLIC_MODES.includes(mode)))];
    if (modes.length === 0) return [];

    const results = await Promise.all(modes.map(async (mode) => {
      const rooms = await this.client.getAvailableRooms(mode);
      return rooms.map((room) => this.normalizeRoom(room, mode)).filter((room): room is PublicRoom => room !== null);
    }));

    return results.flat()
      .filter((room) => !filter.mapId || room.mapId === filter.mapId)
      .filter((room) => !filter.joinableOnly || (room.openSlots > 0 && room.status !== "finished"))
      .sort((a, b) => {
        const statusRank = (room: PublicRoom): number => room.status === "waiting" ? 0 : room.status === "starting" ? 1 : 2;
        return statusRank(a) - statusRank(b) || b.clients - a.clients || a.roomId.localeCompare(b.roomId);
      });
  }

  /** Quick match prefers waiting rooms with slots, then starting/live rooms with slots. */
  async quickMatch(options: { mode?: PublicGameMode; name?: string } = {}): Promise<Room> {
    const modes = options.mode ? [options.mode] : [...PUBLIC_MODES];
    const rooms = await this.listPublicRooms({ modes, joinableOnly: true });
    if (rooms.length === 0) {
      throw new MatchmakingError("No public matches currently have an available slot.", "NO_PUBLIC_ROOMS");
    }

    const candidates = rooms
      .filter((room) => room.openSlots > 0 && room.status !== "finished")
      .sort((a, b) => {
        const aWaiting = a.status === "waiting" ? 0 : 1;
        const bWaiting = b.status === "waiting" ? 0 : 1;
        return aWaiting - bWaiting
          || (b.clients / b.maxClients) - (a.clients / a.maxClients)
          || a.roomId.localeCompare(b.roomId);
      })
      .slice(0, this.maxJoinAttempts);

    let lastError: unknown;
    for (const room of candidates) {
      try {
        return await this.client.joinById(room.roomId, { name: options.name ?? "Rookie" });
      } catch (error) {
        lastError = error;
        // Matchmaker listings can be stale by the time the join request arrives.
        // Continue to the next candidate; never fall back to joinOrCreate.
        if (!isUnavailableError(error)) continue;
      }
    }

    if (lastError && !isUnavailableError(lastError)) {
      throw new MatchmakingError(
        lastError instanceof Error ? lastError.message : "Could not join a public match.",
        "JOIN_FAILED"
      );
    }
    throw new MatchmakingError(
      "The listed public matches filled or disconnected before you could join. Refresh and try again.",
      "ROOM_FULL"
    );
  }

  async joinPublicRoom(roomId: string, name = "Rookie"): Promise<Room> {
    if (!roomId.trim()) throw new MatchmakingError("A public room ID is required.", "JOIN_FAILED");
    try {
      return await this.client.joinById(roomId, { name });
    } catch (error) {
      if (isUnavailableError(error)) {
        throw new MatchmakingError("This match is full or no longer available. Refresh the server browser.", "SERVER_UNAVAILABLE");
      }
      throw new MatchmakingError(
        error instanceof Error ? error.message : "Could not join this public match.",
        "JOIN_FAILED"
      );
    }
  }

  /** Ranked queue is an optional adapter seam; no fake local queue is presented as server matchmaking. */
  async enqueueRanked(mode: PublicGameMode): Promise<MatchmakingQueueTicket> {
    if (!this.options.queue) {
      throw new MatchmakingError("Ranked matchmaking is not enabled on this server yet.", "QUEUE_UNAVAILABLE");
    }
    const ticket = await this.options.queue.enqueue(mode);
    this.activeTicket = ticket;
    return ticket;
  }

  async getRankedTicket(): Promise<MatchmakingQueueTicket | null> {
    if (!this.activeTicket || !this.options.queue) return null;
    const ticket = await this.options.queue.getTicket(this.activeTicket.id);
    if (ticket) this.activeTicket = ticket;
    return ticket;
  }

  async cancelRankedQueue(): Promise<void> {
    if (!this.activeTicket || !this.options.queue) return;
    const ticketId = this.activeTicket.id;
    await this.options.queue.cancel(ticketId);
    this.activeTicket = { ...this.activeTicket, status: "cancelled" };
  }

  private normalizeRoom(raw: unknown, requestedMode: PublicGameMode): PublicRoom | null {
    if (!raw || typeof raw !== "object") return null;
    const room = raw as {
      roomId?: unknown;
      name?: unknown;
      clients?: unknown;
      maxClients?: unknown;
      metadata?: unknown;
      publicAddress?: unknown;
    };
    if (typeof room.roomId !== "string" || room.roomId.length === 0) return null;
    const metadata = room.metadata && typeof room.metadata === "object"
      ? room.metadata as PublicRoomMetadata
      : {};
    const mode = asMode(metadata.mode) ?? requestedMode;
    const mapId = asMap(metadata.mapId);
    if (!mapId) return null;
    const clients = Number.isFinite(room.clients) ? Math.max(0, Number(room.clients)) : 0;
    const maxClients = Number.isFinite(room.maxClients) ? Math.max(1, Number(room.maxClients)) : 8;
    return {
      roomId: room.roomId,
      name: typeof room.name === "string" ? room.name : mode.toUpperCase(),
      clients,
      maxClients,
      metadata,
      ...(typeof room.publicAddress === "string" ? { publicAddress: room.publicAddress } : {}),
      mode,
      mapId,
      status: asStatus(metadata.phase),
      openSlots: Math.max(0, maxClients - clients)
    };
  }
}
