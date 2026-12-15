import { randomBytes } from "node:crypto";
import { matchMaker } from "@colyseus/core";
import { ARENA, type ArenaMapId } from "../../shared/gameConfig.js";
import { partyChatHub } from "./PartyChatHub.js";

export type PartyMode = "ffa" | "tdm";
export type PartyPhase = "lobby" | "searching" | "inMatch";
export const MAX_PARTY_MEMBERS = 4;

export interface PartyMember {
  sessionId: string;
  name: string;
  ready: boolean;
  connected: boolean;
  joinedAt: number;
}

export interface PartySnapshot {
  roomId: string;
  inviteCode: string;
  leaderSessionId: string;
  maxMembers: number;
  phase: PartyPhase;
  mode: PartyMode;
  mapId: ArenaMapId;
  matchRoomId: string;
  members: PartyMember[];
}

export interface PartyInviteDetails {
  roomId: string;
  memberCount: number;
  maxMembers: number;
  mode: PartyMode;
  mapId: ArenaMapId;
}

export interface PartyRoomCallbacks {
  onStateChanged: () => void;
  onMatchFound: (sessionId: string, reservation: PartySeatReservation) => void;
  onMatchmakingError: (message: string) => void;
}

export type PartySeatReservation = Awaited<ReturnType<typeof matchMaker.create>>;

export interface PartyMatchmaker {
  create: (roomName: string, options: Record<string, unknown>) => Promise<PartySeatReservation>;
  joinById: (roomId: string, options: Record<string, unknown>) => Promise<PartySeatReservation>;
  lock: (roomId: string) => Promise<void>;
}

interface PartyRecord {
  roomId: string;
  inviteCode: string;
  leaderSessionId: string;
  phase: PartyPhase;
  mode: PartyMode;
  mapId: ArenaMapId;
  matchRoomId: string;
  members: Map<string, PartyMember>;
  matchSessionIds: Map<string, string>;
  callbacks?: PartyRoomCallbacks;
}

interface PendingParty {
  roomId: string;
  memberSessionIds: string[];
  mode: PartyMode;
  mapId: ArenaMapId;
  queuedAt: number;
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const PARTY_INVITES_HASH = "shotclash:party-invites";
const SOLO_QUEUE_WAIT_MS = 9000;

export interface PartyInviteCodeStore {
  reserve: (code: string, roomId: string) => Promise<boolean>;
  release: (code: string, roomId: string) => Promise<void>;
}

const defaultInviteCodeStore: PartyInviteCodeStore = {
  reserve: (code, roomId) => matchMaker.presence.hset(PARTY_INVITES_HASH, code, roomId),
  release: async (code, roomId) => {
    const storedRoomId = await matchMaker.presence.hget(PARTY_INVITES_HASH, code);
    if (storedRoomId === roomId) await matchMaker.presence.hdel(PARTY_INVITES_HASH, code);
  }
};
const defaultMatchmaker: PartyMatchmaker = {
  create: (roomName, options) => matchMaker.create(roomName, options),
  joinById: (roomId, options) => matchMaker.joinById(roomId, options),
  lock: async (roomId) => {
    const remoteRoomCall = matchMaker.remoteRoomCall;
    if (!remoteRoomCall) throw new Error("Colyseus remote room calls are unavailable.");
    await remoteRoomCall(roomId, "lock");
  }
};

export class PartyServiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PartyServiceError";
  }
}

/**
 * Server-authoritative party state and squad matchmaking.
 *
 * Party records are intentionally separate from ArenaRoom and the existing
 * public/private invite-code registry. A party match uses dedicated room
 * handlers and reserves every squad seat before any member is notified.
 */
export class PartyService {
  private readonly partiesByRoom = new Map<string, PartyRecord>();
  private readonly roomByInviteCode = new Map<string, string>();
  private readonly partyBySession = new Map<string, string>();
  private readonly queues = new Map<string, PendingParty[]>();
  private readonly queueTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly flushingQueues = new Set<string>();
  private readonly partiesByMatchRoom = new Map<string, Set<string>>();

  constructor(
    private readonly matchmaker: PartyMatchmaker = defaultMatchmaker,
    private readonly inviteCodes: PartyInviteCodeStore = defaultInviteCodeStore
  ) {}

  async createParty(roomId: string, mode: unknown, mapId: unknown): Promise<PartySnapshot> {
    if (!roomId || this.partiesByRoom.has(roomId)) {
      throw new PartyServiceError("A party already exists for this room.");
    }

    const inviteCode = await this.createInviteCode(roomId);
    const party: PartyRecord = {
      roomId,
      inviteCode,
      leaderSessionId: "",
      phase: "lobby",
      mode: mode === "tdm" ? "tdm" : "ffa",
      mapId: mapId === "cargo" ? "cargo" : "industrial",
      matchRoomId: "",
      members: new Map(),
      matchSessionIds: new Map()
    };

    this.partiesByRoom.set(roomId, party);
    this.roomByInviteCode.set(inviteCode, roomId);
    return this.snapshot(party);
  }

  attachRoomCallbacks(roomId: string, callbacks: PartyRoomCallbacks): void {
    const party = this.requireParty(roomId);
    party.callbacks = callbacks;
  }

  addLeader(roomId: string, member: Omit<PartyMember, "ready" | "connected" | "joinedAt">): PartySnapshot {
    const party = this.requireParty(roomId);
    if (party.members.size !== 0 || party.leaderSessionId) {
      throw new PartyServiceError("This party already has a leader.");
    }
    this.assertSessionAvailable(member.sessionId);
    const entry: PartyMember = {
      sessionId: member.sessionId,
      name: this.cleanName(member.name),
      ready: false,
      connected: true,
      joinedAt: Date.now()
    };
    party.members.set(entry.sessionId, entry);
    party.leaderSessionId = entry.sessionId;
    this.partyBySession.set(entry.sessionId, roomId);
    this.changed(party);
    return this.snapshot(party);
  }

  canJoinParty(roomId: string, inviteCode: string): boolean {
    const party = this.partiesByRoom.get(roomId);
    return Boolean(
      party
      && this.roomByInviteCode.get(this.normalizeCode(inviteCode)) === roomId
      && party.phase === "lobby"
      && party.members.size < MAX_PARTY_MEMBERS
    );
  }

  joinParty(
    roomId: string,
    inviteCode: string,
    member: Omit<PartyMember, "ready" | "connected" | "joinedAt">
  ): PartySnapshot {
    const party = this.requireParty(roomId);
    if (!this.canJoinParty(roomId, inviteCode)) {
      throw new PartyServiceError("That party invite code is invalid, the party is full, or matchmaking has started.");
    }
    this.assertSessionAvailable(member.sessionId);
    const entry: PartyMember = {
      sessionId: member.sessionId,
      name: this.cleanName(member.name),
      ready: false,
      connected: true,
      joinedAt: Date.now()
    };
    party.members.set(entry.sessionId, entry);
    this.partyBySession.set(entry.sessionId, roomId);
    if (!party.members.get(party.leaderSessionId)?.connected) party.leaderSessionId = entry.sessionId;
    this.changed(party);
    return this.snapshot(party);
  }

  findPartyByInviteCode(inviteCode: string): PartyInviteDetails | undefined {
    const roomId = this.roomByInviteCode.get(this.normalizeCode(inviteCode));
    if (!roomId) return undefined;
    const party = this.partiesByRoom.get(roomId);
    if (!party || party.members.size >= MAX_PARTY_MEMBERS || party.phase !== "lobby") return undefined;
    return {
      roomId,
      memberCount: party.members.size,
      maxMembers: MAX_PARTY_MEMBERS,
      mode: party.mode,
      mapId: party.mapId
    };
  }

  getSnapshot(roomId: string): PartySnapshot | undefined {
    const party = this.partiesByRoom.get(roomId);
    return party ? this.snapshot(party) : undefined;
  }

  setReady(roomId: string, sessionId: string, ready: boolean): PartySnapshot {
    const party = this.requireMember(roomId, sessionId);
    if (party.phase !== "lobby") throw new PartyServiceError("Ready status cannot change while matchmaking.");
    party.members.get(sessionId)!.ready = ready;
    this.changed(party);
    return this.snapshot(party);
  }

  updateSettings(
    roomId: string,
    actorSessionId: string,
    mode: unknown,
    mapId: unknown
  ): PartySnapshot {
    const party = this.requireLeader(roomId, actorSessionId);
    if (party.phase !== "lobby") throw new PartyServiceError("Party settings are locked during matchmaking.");
    if (mode !== "ffa" && mode !== "tdm") throw new PartyServiceError("Choose FFA or Team Deathmatch.");
    if (mapId !== "industrial" && mapId !== "cargo") throw new PartyServiceError("Choose a supported arena.");
    party.mode = mode;
    party.mapId = mapId;
    for (const member of party.members.values()) member.ready = false;
    this.changed(party);
    return this.snapshot(party);
  }

  kickMember(roomId: string, actorSessionId: string, targetSessionId: string): string {
    const party = this.requireLeader(roomId, actorSessionId);
    if (party.phase !== "lobby") throw new PartyServiceError("Members cannot be removed while matchmaking.");
    if (!targetSessionId || targetSessionId === actorSessionId) {
      throw new PartyServiceError("Choose another party member to remove.");
    }
    if (!party.members.has(targetSessionId)) throw new PartyServiceError("That operator is not in this party.");
    return targetSessionId;
  }

  leaveParty(roomId: string, sessionId: string): PartySnapshot | undefined {
    const party = this.partiesByRoom.get(roomId);
    if (!party || !party.members.has(sessionId)) return party ? this.snapshot(party) : undefined;

    if (party.phase === "searching") this.cancelQueuedParty(party, "A party member left. Matchmaking was cancelled.");
    const matchSessionId = party.matchSessionIds.get(sessionId);
    if (matchSessionId) {
      partyChatHub.removeMembership(matchSessionId);
      party.matchSessionIds.delete(sessionId);
    }
    party.members.delete(sessionId);
    this.partyBySession.delete(sessionId);

    if (party.members.size === 0) {
      this.destroyParty(roomId);
      return undefined;
    }

    if (party.leaderSessionId === sessionId) this.transferLeadership(party);
    this.changed(party);
    return this.snapshot(party);
  }

  setConnection(roomId: string, sessionId: string, connected: boolean): PartySnapshot | undefined {
    const party = this.partiesByRoom.get(roomId);
    const member = party?.members.get(sessionId);
    if (!party || !member) return party ? this.snapshot(party) : undefined;

    member.connected = connected;
    if (!connected && party.phase === "searching") {
      this.cancelQueuedParty(party, "A squad connection was interrupted. Ready up again to restart matchmaking.");
    }
    if (!connected && party.leaderSessionId === sessionId) {
      this.transferLeadership(party);
    } else if (connected && !party.members.get(party.leaderSessionId)?.connected) {
      this.transferLeadership(party);
    }
    this.changed(party);
    return this.snapshot(party);
  }

  startMatchmaking(
    roomId: string,
    actorSessionId: string,
    callbacks: PartyRoomCallbacks
  ): PartySnapshot {
    const party = this.requireLeader(roomId, actorSessionId);
    if (party.phase !== "lobby") throw new PartyServiceError("This party is already searching or in a match.");
    if (party.members.size < 1 || party.members.size > MAX_PARTY_MEMBERS) {
      throw new PartyServiceError("Party size is not valid for matchmaking.");
    }
    const members = Array.from(party.members.values());
    if (members.some((member) => !member.connected)) {
      throw new PartyServiceError("Wait for every party member to reconnect before matchmaking.");
    }
    if (members.some((member) => !member.ready)) {
      throw new PartyServiceError("Every connected party member must be ready.");
    }

    party.phase = "searching";
    party.callbacks = callbacks;
    const key = this.queueKey(party.mode, party.mapId);
    const queue = this.queues.get(key) ?? [];
    queue.push({
      roomId,
      memberSessionIds: members.map((member) => member.sessionId),
      mode: party.mode,
      mapId: party.mapId,
      queuedAt: Date.now()
    });
    this.queues.set(key, queue);
    this.changed(party);

    if (queue.length >= 2) {
      this.clearQueueTimer(key);
      void this.flushQueue(key, false);
    } else {
      this.scheduleQueueFlush(key);
    }
    return this.snapshot(party);
  }

  cancelMatchmaking(roomId: string, actorSessionId: string): PartySnapshot {
    const party = this.requireLeader(roomId, actorSessionId);
    if (party.phase !== "searching") throw new PartyServiceError("This party is not searching.");
    this.cancelQueuedParty(party, "The party leader cancelled matchmaking.");
    this.changed(party);
    return this.snapshot(party);
  }

  onMatchRoomDisposed(matchRoomId: string): void {
    const partyRooms = this.partiesByMatchRoom.get(matchRoomId);
    if (!partyRooms) return;
    this.partiesByMatchRoom.delete(matchRoomId);
    for (const roomId of partyRooms) {
      const party = this.partiesByRoom.get(roomId);
      if (!party || party.matchRoomId !== matchRoomId) continue;
      for (const matchSessionId of party.matchSessionIds.values()) partyChatHub.removeMembership(matchSessionId);
      party.matchSessionIds.clear();
      party.matchRoomId = "";
      party.phase = "lobby";
      for (const member of party.members.values()) member.ready = false;
      this.changed(party);
    }
  }

  destroyParty(roomId: string): void {
    const party = this.partiesByRoom.get(roomId);
    if (!party) return;
    if (party.phase === "searching") this.cancelQueuedParty(party, "The party was closed.");
    this.partiesByRoom.delete(roomId);
    this.roomByInviteCode.delete(party.inviteCode);
    for (const member of party.members.values()) this.partyBySession.delete(member.sessionId);
    for (const matchSessionId of party.matchSessionIds.values()) partyChatHub.removeMembership(matchSessionId);
    party.matchSessionIds.clear();
    void this.inviteCodes.release(party.inviteCode, roomId).catch(() => undefined);
    if (party.matchRoomId) {
      const parties = this.partiesByMatchRoom.get(party.matchRoomId);
      parties?.delete(roomId);
      if (parties?.size === 0) this.partiesByMatchRoom.delete(party.matchRoomId);
    }
  }

  private async flushQueue(key: string, force: boolean): Promise<void> {
    if (this.flushingQueues.has(key)) return;
    const queue = this.queues.get(key) ?? [];
    if (queue.length === 0 || (!force && queue.length < 2)) return;

    const selected: PendingParty[] = [];
    let playerCount = 0;
    for (const pending of queue) {
      if (playerCount + pending.memberSessionIds.length > ARENA.maxPlayers) continue;
      selected.push(pending);
      playerCount += pending.memberSessionIds.length;
      if (playerCount >= ARENA.maxPlayers) break;
    }
    if (selected.length === 0 || (!force && selected.length < 2)) return;

    this.flushingQueues.add(key);
    const selectedRooms = new Set(selected.map((item) => item.roomId));
    this.queues.set(key, queue.filter((item) => !selectedRooms.has(item.roomId)));
    if ((this.queues.get(key)?.length ?? 0) === 0) this.queues.delete(key);
    this.clearQueueTimer(key);

    try {
      const firstParty = selected[0]!;
      const roomName = firstParty.mode === "tdm" ? "party-tdm" : "party-ffa";
      const settings = { maxPlayers: ARENA.maxPlayers, scoreLimit: ARENA.scoreLimit, matchMinutes: 5 };
      let roomId = "";
      const deliveries: Array<{ pending: PendingParty; sessionId: string; reservation: PartySeatReservation }> = [];

      for (const pending of selected) {
        const party = this.partiesByRoom.get(pending.roomId);
        if (!party || party.phase !== "searching" || pending.memberSessionIds.some((id) => {
          const member = party.members.get(id);
          return !member || !member.connected || !member.ready;
        })) {
          throw new PartyServiceError("A party changed while matchmaking was being prepared.");
        }

        for (const sessionId of pending.memberSessionIds) {
          const member = party.members.get(sessionId)!;
          const options: Record<string, unknown> = {
            name: member.name,
            mode: pending.mode,
            mapId: pending.mapId,
            partyId: pending.roomId,
            partyRoomIds: selected.map((entry) => entry.roomId),
            settings
          };
          const reservation = roomId
            ? await this.matchmaker.joinById(roomId, options)
            : await this.matchmaker.create(roomName, options);
          roomId = reservation.roomId;
          deliveries.push({ pending, sessionId, reservation });
        }
      }

      // Revalidate every seat owner before publishing any reservation. If a member
      // left or disconnected during allocation, all reservations simply expire.
      for (const pending of selected) {
        const party = this.partiesByRoom.get(pending.roomId);
        if (!party || party.phase !== "searching" || pending.memberSessionIds.some((id) => {
          const member = party.members.get(id);
          return !member || !member.connected || !member.ready;
        })) {
          throw new PartyServiceError("A squad changed during matchmaking. Please ready up and try again.");
        }
      }

      // No additional seat may be reserved after the exact party roster is allocated.
      await this.matchmaker.lock(roomId);

      const matchParties = this.partiesByMatchRoom.get(roomId) ?? new Set<string>();
      for (const pending of selected) {
        const party = this.partiesByRoom.get(pending.roomId)!;
        party.phase = "inMatch";
        party.matchRoomId = roomId;
        matchParties.add(party.roomId);
        this.changed(party);
      }
      this.partiesByMatchRoom.set(roomId, matchParties);

      for (const delivery of deliveries) {
        const party = this.partiesByRoom.get(delivery.pending.roomId);
        const member = party?.members.get(delivery.sessionId);
        const matchSessionId = delivery.reservation.sessionId;
        if (party && member && typeof matchSessionId === "string") {
          party.matchSessionIds.set(delivery.sessionId, matchSessionId);
          partyChatHub.setMembership(matchSessionId, party.roomId, member.name);
        }
      }

      for (const delivery of deliveries) {
        const party = this.partiesByRoom.get(delivery.pending.roomId);
        party?.callbacks?.onMatchFound(delivery.sessionId, delivery.reservation);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Matchmaking failed. Please try again.";
      for (const pending of selected) {
        const party = this.partiesByRoom.get(pending.roomId);
        if (!party) continue;
        for (const matchSessionId of party.matchSessionIds.values()) partyChatHub.removeMembership(matchSessionId);
        party.matchSessionIds.clear();
        party.phase = "lobby";
        party.matchRoomId = "";
        for (const member of party.members.values()) member.ready = false;
        party.callbacks?.onMatchmakingError(message);
        this.changed(party);
      }
    } finally {
      this.flushingQueues.delete(key);
      const remaining = this.queues.get(key) ?? [];
      if (remaining.length >= 2) {
        this.clearQueueTimer(key);
        void this.flushQueue(key, false);
      } else if (remaining.length === 1) {
        this.scheduleQueueFlush(key);
      }
    }
  }

  private cancelQueuedParty(party: PartyRecord, reason: string): void {
    const key = this.queueKey(party.mode, party.mapId);
    const queue = this.queues.get(key);
    if (queue) {
      const next = queue.filter((pending) => pending.roomId !== party.roomId);
      if (next.length) this.queues.set(key, next);
      else {
        this.queues.delete(key);
        this.clearQueueTimer(key);
      }
    }
    party.phase = "lobby";
    for (const member of party.members.values()) member.ready = false;
    party.callbacks?.onMatchmakingError(reason);
  }

  private scheduleQueueFlush(key: string): void {
    if (this.queueTimers.has(key)) return;
    const timer = setTimeout(() => {
      this.queueTimers.delete(key);
      void this.flushQueue(key, true);
    }, SOLO_QUEUE_WAIT_MS);
    this.queueTimers.set(key, timer);
  }

  private clearQueueTimer(key: string): void {
    const timer = this.queueTimers.get(key);
    if (timer) clearTimeout(timer);
    this.queueTimers.delete(key);
  }

  private transferLeadership(party: PartyRecord): void {
    const nextLeader = Array.from(party.members.values())
      .filter((member) => member.sessionId !== party.leaderSessionId && member.connected)
      .sort((a, b) => a.joinedAt - b.joinedAt)[0]
      ?? Array.from(party.members.values())
        .filter((member) => member.sessionId !== party.leaderSessionId)
        .sort((a, b) => a.joinedAt - b.joinedAt)[0];
    if (nextLeader) party.leaderSessionId = nextLeader.sessionId;
  }

  private requireLeader(roomId: string, sessionId: string): PartyRecord {
    const party = this.requireMember(roomId, sessionId);
    if (party.leaderSessionId !== sessionId) {
      throw new PartyServiceError("Only the party leader can do that.");
    }
    return party;
  }

  private requireMember(roomId: string, sessionId: string): PartyRecord {
    const party = this.requireParty(roomId);
    if (!party.members.has(sessionId)) throw new PartyServiceError("You are not a member of this party.");
    return party;
  }

  private requireParty(roomId: string): PartyRecord {
    const party = this.partiesByRoom.get(roomId);
    if (!party) throw new PartyServiceError("This party no longer exists.");
    return party;
  }

  private assertSessionAvailable(sessionId: string): void {
    if (!sessionId || this.partyBySession.has(sessionId)) {
      throw new PartyServiceError("This player already belongs to a party.");
    }
  }

  private changed(party: PartyRecord): void {
    party.callbacks?.onStateChanged();
  }

  private snapshot(party: PartyRecord): PartySnapshot {
    return {
      roomId: party.roomId,
      inviteCode: party.inviteCode,
      leaderSessionId: party.leaderSessionId,
      maxMembers: MAX_PARTY_MEMBERS,
      phase: party.phase,
      mode: party.mode,
      mapId: party.mapId,
      matchRoomId: party.matchRoomId,
      members: Array.from(party.members.values())
        .sort((a, b) => a.joinedAt - b.joinedAt)
        .map((member) => ({ ...member }))
    };
  }

  private async createInviteCode(roomId: string): Promise<string> {
    for (let attempt = 0; attempt < 32; attempt += 1) {
      const bytes = randomBytes(8);
      const code = Array.from(bytes, (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join("");
      if (this.roomByInviteCode.has(code)) continue;
      if (await this.inviteCodes.reserve(code, roomId)) return code;
    }
    throw new PartyServiceError("Unable to allocate a unique party invite code. Please try again.");
  }

  private normalizeCode(value: string): string {
    return typeof value === "string" ? value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
  }

  private cleanName(value: string): string {
    const cleaned = value.replace(/[^a-zA-Z0-9 _-]/g, "").trim().slice(0, 16);
    return cleaned || "Rookie";
  }

  private queueKey(mode: PartyMode, mapId: ArenaMapId): string {
    return mode + ":" + mapId;
  }
}

export const partyService = new PartyService();
