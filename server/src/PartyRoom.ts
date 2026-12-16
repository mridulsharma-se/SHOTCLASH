import { ChatService } from "./ChatService.js";
import { Room, type Client } from "@colyseus/core";
import { MapSchema, Schema, defineTypes } from "@colyseus/schema";
import type { ArenaMapId } from "../../shared/gameConfig.js";
import {
  logEvent, recordInvalidMessage, recordMessage, recordReconnect,
  recordRoomCreated, recordRoomDisposed, removePlayer, setPlayerConnected
} from "./telemetry.js";
import {
  MAX_PARTY_MEMBERS,
  PartyServiceError,
  partyService,
  type PartyMode,
  type PartyPhase,
  type PartySeatReservation
} from "./PartyService.js";

class PartyMemberState extends Schema {
  declare sessionId: string;
  declare name: string;
  declare ready: boolean;
  declare connected: boolean;
  declare joinedAt: number;

  constructor() {
    super();
    this.sessionId = "";
    this.name = "Rookie";
    this.ready = false;
    this.connected = true;
    this.joinedAt = 0;
  }
}

defineTypes(PartyMemberState, {
  sessionId: "string",
  name: "string",
  ready: "boolean",
  connected: "boolean",
  joinedAt: "number"
});

class PartyState extends Schema {
  declare members: MapSchema<PartyMemberState>;
  declare inviteCode: string;
  declare leaderSessionId: string;
  declare maxMembers: number;
  declare phase: string;
  declare mode: string;
  declare mapId: string;
  declare matchRoomId: string;

  constructor() {
    super();
    this.members = new MapSchema<PartyMemberState>();
    this.inviteCode = "";
    this.leaderSessionId = "";
    this.maxMembers = MAX_PARTY_MEMBERS;
    this.phase = "lobby";
    this.mode = "ffa";
    this.mapId = "industrial";
    this.matchRoomId = "";
  }
}

defineTypes(PartyState, {
  members: { map: PartyMemberState },
  inviteCode: "string",
  leaderSessionId: "string",
  maxMembers: "number",
  phase: "string",
  mode: "string",
  mapId: "string",
  matchRoomId: "string"
});

interface PartyJoinOptions {
  name?: unknown;
  inviteCode?: unknown;
}

interface PartyCreateOptions {
  mode?: unknown;
  mapId?: unknown;
}

interface ReadyPayload {
  ready?: unknown;
}

interface SettingsPayload {
  mode?: unknown;
  mapId?: unknown;
}

interface KickPayload {
  sessionId?: unknown;
}

export class PartyRoom extends Room<{ state: PartyState }> {
  state = new PartyState();
  maxClients = MAX_PARTY_MEMBERS;
  maxMessagesPerSecond = 30;
  private readonly chat = new ChatService({
    peers: () => Array.from(this.state.members.values(), p => ({ sessionId: p.sessionId, name: p.name, connected: p.connected, partyId: this.roomId })),
    clients: () => this.connectedClients.values(),
    channels: () => this.state.phase === "inMatch" ? [] : ["party"],
    restrictDead: () => false
  });
  private readonly connectedClients = new Map<string, Client>();

  async onCreate(options: PartyCreateOptions): Promise<void> {
    const created = await partyService.createParty(this.roomId, options?.mode, options?.mapId);
    await this.setPrivate(true);
    await this.setMetadata({
      inviteCode: created.inviteCode,
      memberCount: 0,
      maxMembers: MAX_PARTY_MEMBERS,
      mode: created.mode,
      mapId: created.mapId,
      phase: "lobby"
    });
    partyService.attachRoomCallbacks(this.roomId, {
      onStateChanged: () => this.syncState(),
      onMatchFound: (sessionId, reservation) => this.sendMatchReservation(sessionId, reservation),
      onMatchmakingError: (message) => {
        this.broadcast("party:matchmakingError", { message });
        this.syncState();
      }
    });

    this.onMessage("chat:send", (client, payload: unknown) => this.chat.send(client, payload));
    this.onMessage("chat:report", (client, payload: unknown) => this.chat.report(client, payload));
    this.onMessage("party:ready", (client, payload: ReadyPayload) => {
      recordMessage("party:ready");
      try {
        if (typeof payload?.ready !== "boolean") throw new PartyServiceError("Ready status must be true or false.");
        partyService.setReady(this.roomId, client.sessionId, payload.ready);
      } catch (error) { this.sendError(client, error); }
    });

    this.onMessage("party:updateSettings", (client, payload: SettingsPayload) => {
      recordMessage("party:updateSettings");
      try {
        partyService.updateSettings(this.roomId, client.sessionId, payload?.mode, payload?.mapId);
      } catch (error) { this.sendError(client, error); }
    });

    this.onMessage("party:kick", (client, payload: KickPayload) => {
      recordMessage("party:kick");
      try {
        if (typeof payload?.sessionId !== "string") throw new PartyServiceError("Choose a party member to remove.");
        const targetSessionId = partyService.kickMember(this.roomId, client.sessionId, payload.sessionId);
        const target = this.connectedClients.get(targetSessionId);
        // Remove the authoritative roster entry before closing the socket;
        // the subsequent onLeave callback is intentionally idempotent.
        partyService.leaveParty(this.roomId, targetSessionId);
        this.connectedClients.delete(targetSessionId);
        this.syncState();
        if (target) {
          target.send("party:kicked", { message: "The party leader removed you from the squad." });
          target.leave(4003, "Removed from party by the leader");
        }
      } catch (error) { this.sendError(client, error); }
    });

    this.onMessage("party:startMatchmaking", (client) => {
      recordMessage("party:startMatchmaking");
      try {
        partyService.startMatchmaking(this.roomId, client.sessionId, {
          onStateChanged: () => this.syncState(),
          onMatchFound: (sessionId, reservation) => this.sendMatchReservation(sessionId, reservation),
          onMatchmakingError: (message) => {
            this.broadcast("party:matchmakingError", { message });
            this.syncState();
          }
        });
      } catch (error) { this.sendError(client, error); }
    });

    this.onMessage("party:cancelMatchmaking", (client) => {
      recordMessage("party:cancelMatchmaking");
      try {
        partyService.cancelMatchmaking(this.roomId, client.sessionId);
      } catch (error) { this.sendError(client, error); }
    });
    recordRoomCreated(this.roomId);
    logEvent("party_room_ready", { maxMembers: this.maxClients });
  }

  onAuth(_client: Client, options: PartyJoinOptions): boolean {
    const snapshot = partyService.getSnapshot(this.roomId);
    const inviteCode = typeof options?.inviteCode === "string" ? options.inviteCode : "";
    // Colyseus authenticates create requests before onCreate has registered the
    // party record. Only an invite-code-free first connection may bootstrap it.
    if (!snapshot) {
      const allowed = inviteCode.length === 0;
      if (!allowed) recordInvalidMessage("party_auth");
      return allowed;
    }
    if (inviteCode.length === 0) {
      const allowed = snapshot.members.length === 0;
      if (!allowed) recordInvalidMessage("party_auth");
      return allowed;
    }
    const allowed = partyService.canJoinParty(this.roomId, inviteCode);
    if (!allowed) recordInvalidMessage("party_auth");
    return allowed;
  }

  onJoin(client: Client, options: PartyJoinOptions): void {
    const member = {
      sessionId: client.sessionId,
      name: this.cleanName(options?.name)
    };
    try {
      const snapshot = partyService.getSnapshot(this.roomId);
      if (!snapshot || snapshot.members.length === 0) {
        partyService.addLeader(this.roomId, member);
      } else {
        if (typeof options?.inviteCode !== "string") {
          throw new PartyServiceError("A valid party invite code is required.");
        }
        partyService.joinParty(this.roomId, options.inviteCode, member);
      }
      this.connectedClients.set(client.sessionId, client);
      setPlayerConnected(this.roomId, client.sessionId, true);
      logEvent("party_member_joined", { memberCount: this.state.members.size });
      this.syncState();
      client.send("party:joined", { leader: this.state.leaderSessionId === client.sessionId });
    } catch (error) {
      recordInvalidMessage("party_join");
      client.error(4001, error instanceof Error ? error.message : "Unable to join this party.");
      client.leave(4001, "Unable to join party");
    }
  }

  onDrop(client: Client): void {
    setPlayerConnected(this.roomId, client.sessionId, false);
    logEvent("party_member_disconnected", { memberCount: this.state.members.size });
    partyService.setConnection(this.roomId, client.sessionId, false);
    this.connectedClients.delete(client.sessionId);
    void this.allowReconnection(client, 25).catch(() => undefined);
  }

  onReconnect(client: Client): void {
    const snapshot = partyService.getSnapshot(this.roomId);
    if (!snapshot?.members.some((member) => member.sessionId === client.sessionId)) {
      recordInvalidMessage("party_reconnect_removed");
      client.leave(4003, "You are no longer a member of this party.");
      return;
    }
    this.connectedClients.set(client.sessionId, client);
    setPlayerConnected(this.roomId, client.sessionId, true);
    recordReconnect();
    logEvent("party_member_reconnected", { memberCount: this.state.members.size });
    partyService.setConnection(this.roomId, client.sessionId, true);
  }

  onLeave(client: Client): void {
    this.chat.remove(client.sessionId);
    removePlayer(this.roomId, client.sessionId);
    logEvent("party_member_left", { memberCount: this.state.members.size });
    this.connectedClients.delete(client.sessionId);
    partyService.leaveParty(this.roomId, client.sessionId);
    this.syncState();
  }

  onDispose(): void {
    recordRoomDisposed(this.roomId);
    partyService.destroyParty(this.roomId);
    this.connectedClients.clear();
  }

  /** Called remotely by PartyMatchRoom when its match finishes and disposes. */
  handleMatchRoomDisposed(matchRoomId: string): void {
    const snapshot = partyService.getSnapshot(this.roomId);
    if (!snapshot || snapshot.matchRoomId !== matchRoomId) return;
    partyService.onMatchRoomDisposed(matchRoomId);
    this.syncState();
  }

  private syncState(): void {
    const snapshot = partyService.getSnapshot(this.roomId);
    if (!snapshot) return;
    this.state.inviteCode = snapshot.inviteCode;
    this.state.leaderSessionId = snapshot.leaderSessionId;
    this.state.maxMembers = snapshot.maxMembers;
    this.state.phase = snapshot.phase satisfies PartyPhase;
    this.state.mode = snapshot.mode satisfies PartyMode;
    this.state.mapId = snapshot.mapId satisfies ArenaMapId;
    this.state.matchRoomId = snapshot.matchRoomId;
    void this.setMetadata({
      inviteCode: snapshot.inviteCode,
      memberCount: snapshot.members.length,
      maxMembers: snapshot.maxMembers,
      mode: snapshot.mode,
      mapId: snapshot.mapId,
      phase: snapshot.phase
    }).catch(() => undefined);

    const memberIds = new Set(snapshot.members.map((member) => member.sessionId));
    for (const sessionId of this.state.members.keys()) {
      if (!memberIds.has(sessionId)) this.state.members.delete(sessionId);
    }
    for (const member of snapshot.members) {
      let state = this.state.members.get(member.sessionId);
      if (!state) {
        state = new PartyMemberState();
        this.state.members.set(member.sessionId, state);
      }
      state.sessionId = member.sessionId;
      state.name = member.name;
      state.ready = member.ready;
      state.connected = member.connected;
      state.joinedAt = member.joinedAt;
    }
  }

  private sendMatchReservation(sessionId: string, reservation: PartySeatReservation): void {
    const client = this.connectedClients.get(sessionId);
    if (!client) return;
    this.syncState();
    client.send("party:matchFound", reservation);
  }

  private sendError(client: Client, error: unknown): void {
    recordInvalidMessage("party_action");
    const message = error instanceof Error ? error.message : "Party action could not be completed.";
    client.send("party:error", { message });
  }

  private cleanName(value: unknown): string {
    if (typeof value !== "string") return "Rookie";
    const cleaned = value.replace(/[^a-zA-Z0-9 _-]/g, "").trim().slice(0, 16);
    return cleaned || "Rookie";
  }
}
