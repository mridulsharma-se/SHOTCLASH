import { Client, type Room } from "@colyseus/sdk";
import type { ArenaMapId } from "../../../shared/gameConfig.js";

export type SupportedPublicGameMode = "ffa" | "tdm";
export type PublicGameMode = string & {};
export type PublicRoomStatus = "waiting" | "starting" | "live" | "finished";

export interface PublicRoomMetadata {
  isPublic?: boolean;
  mode?: string;
  mapId?: string;
  status?: string;
  phase?: string;
  maxPlayers?: number;
  scoreLimit?: number;
  matchSeconds?: number;
}

export interface PublicRoomSummary {
  roomId: string;
  roomType: string;
  mode: PublicGameMode;
  mapId: ArenaMapId;
  clients: number;
  maxClients: number;
  availableSlots: number;
  status: PublicRoomStatus;
  locked: boolean;
  joinable: boolean;
  supported: boolean;
}

export interface QuickMatchOptions {
  name: string;
  mode: SupportedPublicGameMode;
  mapId: ArenaMapId;
}

export class MatchmakingError extends Error {
  constructor(
    readonly code: "LIST_FAILED" | "ROOM_UNAVAILABLE" | "ROOM_JOIN_FAILED" | "QUEUE_UNAVAILABLE",
    message: string
  ) {
    super(message);
    this.name = "MatchmakingError";
  }
}

interface ColyseusRoomAvailable {
  roomId?: unknown;
  name?: unknown;
  clients?: unknown;
  maxClients?: unknown;
  locked?: unknown;
  private?: unknown;
  unlisted?: unknown;
  metadata?: unknown;
}

function asMetadata(value: unknown): PublicRoomMetadata {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as PublicRoomMetadata;
}

function asMode(value: unknown): PublicGameMode | null {
  if (typeof value !== "string") return null;
  const mode = value.trim().toLowerCase();
  return /^[a-z][a-z0-9_-]{0,23}$/.test(mode) && mode !== "private" ? mode : null;
}

function asMapId(value: unknown): ArenaMapId {
  return value === "cargo" ? "cargo" : "industrial";
}

function asStatus(metadata: PublicRoomMetadata): PublicRoomStatus {
  const value = String(metadata.status ?? metadata.phase ?? "live").toLowerCase();
  if (value === "waiting" || value === "lobby") return "waiting";
  if (value === "starting" || value === "deploying") return "starting";
  if (value === "finished" || value === "complete" || value === "ended") return "finished";
  return "live";
}

/**
 * Public-room discovery and joining on top of Colyseus' built-in matchmaker.
 *
 * Private rooms use a separate room type and are never queried here. A listed
 * room is revalidated against a fresh public listing immediately before joining,
 * so a stale browser card cannot be used as a private-room ID entry point.
 */
export class PublicMatchmakingService {
  constructor(private readonly client: Client, private readonly serverUrl: string) {}

  async listPublicRooms(): Promise<PublicRoomSummary[]> {
    let rawRooms: ColyseusRoomAvailable[];
    try {
      const baseUrl = this.serverUrl.endsWith("/") ? this.serverUrl.slice(0, -1) : this.serverUrl;
      const response = await fetch(baseUrl + "/api/public-rooms", {
        headers: { Accept: "application/json" },
        cache: "no-store"
      });
      if (!response.ok) {
        throw new Error("Public room listing returned HTTP " + response.status + ".");
      }
      const payload: unknown = await response.json();
      if (!Array.isArray(payload)) throw new Error("Public room listing response was invalid.");
      rawRooms = payload as ColyseusRoomAvailable[];
    } catch {
      throw new MatchmakingError(
        "LIST_FAILED",
        "The public server list is unavailable. Check your connection and try again."
      );
    }

    const unique = new Map<string, PublicRoomSummary>();
    for (const room of rawRooms) {
      const roomId = typeof room.roomId === "string" ? room.roomId : "";
      const roomType = typeof room.name === "string" ? room.name : "";
      const metadata = asMetadata(room.metadata);
      const mode = asMode(metadata.mode) ?? asMode(roomType);
      if (!roomId || !mode || metadata.isPublic !== true || room.private === true || room.unlisted === true || room.locked === true) continue;

      const parsedClients = Number(room.clients);
      const parsedMaxClients = Number(room.maxClients);
      const clients = Number.isFinite(parsedClients) ? Math.max(0, parsedClients) : 0;
      const maxClients = Number.isFinite(parsedMaxClients) ? Math.max(1, parsedMaxClients) : 8;
      const status = asStatus(metadata);
      const locked = room.locked === true;
      const availableSlots = Math.max(0, maxClients - clients);

      unique.set(roomId, {
        roomId,
        roomType: roomType || mode,
        mode,
        mapId: asMapId(metadata.mapId),
        clients,
        maxClients,
        availableSlots,
        status,
        locked,
        joinable: !locked && room.private !== true && availableSlots > 0 && status !== "finished",
        supported: mode === "ffa" || mode === "tdm"
      });
    }

    return [...unique.values()].sort((left, right) =>
      Number(right.joinable) - Number(left.joinable)
      || right.clients - left.clients
      || left.mode.localeCompare(right.mode)
      || left.mapId.localeCompare(right.mapId)
    );
  }

  /**
   * Quick Match fills the most populated compatible room first. If that room
   * fills or disappears between listing and reservation, it tries the next
   * candidate and finally delegates to joinOrCreate() for an atomic fallback.
   */
  async quickMatch(options: QuickMatchOptions): Promise<Room> {
    let candidates: PublicRoomSummary[] = [];
    try {
      candidates = (await this.listPublicRooms())
        .filter((room) => room.joinable && room.mode === options.mode && room.mapId === options.mapId)
        .sort((left, right) => right.clients - left.clients);
    } catch {
      // The authoritative joinOrCreate fallback may still work if listing is transiently unavailable.
    }

    const candidateFailures: string[] = [];
    for (const candidate of candidates) {
      try {
        return await this.client.joinById(candidate.roomId, { name: options.name });
      } catch (cause) {
        const detail = cause instanceof Error ? cause.message : String(cause);
        candidateFailures.push(candidate.roomId + ": " + detail);
        // A room can fill, lock, or disappear after the listing response. Try the next one.
      }
    }

    let joinOrCreateFailure = "";
    try {
      return await this.client.joinOrCreate(options.mode, {
        name: options.name,
        mode: options.mode,
        mapId: options.mapId
      });
    } catch (cause) {
      joinOrCreateFailure = cause instanceof Error ? cause.message : String(cause);
    }

    // joinOrCreate may race a room becoming full/locked after the listing. A
    // direct create is a safe final fallback and still publishes a normal public
    // room with the requested map metadata for subsequent players to discover.
    try {
      return await this.client.create(options.mode, {
        name: options.name,
        mode: options.mode,
        mapId: options.mapId
      });
    } catch (cause) {
      const createFailure = cause instanceof Error ? cause.message : String(cause);
      const candidateSummary = candidateFailures.length > 0
        ? " Candidate joins: " + candidateFailures.slice(0, 2).join("; ") + "."
        : "";
      throw new MatchmakingError(
        "ROOM_JOIN_FAILED",
        "No public match could be joined or created. joinOrCreate: " + joinOrCreateFailure
          + ". create: " + createFailure + "." + candidateSummary
      );
    }
  }

  /** Join only a room that is currently visible in the public room listing. */
  async joinListedRoom(
    roomId: string,
    name: string,
    expectedMode: PublicGameMode,
    expectedMapId: ArenaMapId
  ): Promise<Room> {
    let listing: PublicRoomSummary[];
    try {
      listing = await this.listPublicRooms();
    } catch (cause) {
      throw new MatchmakingError(
        "LIST_FAILED",
        cause instanceof Error ? cause.message : "The public server list is unavailable."
      );
    }

    const selected = listing.find((room) => room.roomId === roomId);
    if (
      !selected ||
      !selected.joinable ||
      selected.mode !== expectedMode ||
      selected.mapId !== expectedMapId
    ) {
      throw new MatchmakingError(
        "ROOM_UNAVAILABLE",
        "That public server is full, closed, or no longer available. Refresh the browser and choose another room."
      );
    }

    try {
      return await this.client.joinById(roomId, { name });
    } catch {
      throw new MatchmakingError(
        "ROOM_JOIN_FAILED",
        "The server filled up or disconnected before you could join. Refresh the browser and try another room."
      );
    }
  }
}
