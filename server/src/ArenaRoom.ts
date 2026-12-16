import { ChatService } from "./ChatService.js";
import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { Room, type Client } from "@colyseus/core";
import { ArraySchema, MapSchema, Schema, defineTypes } from "@colyseus/schema";
import { ARENA, ARENA_MAPS, MATCH, MOVEMENT, WEAPONS, clamp, type ArenaMapId, type MatchEndReason, type MatchPhase, type WeaponId } from "../../shared/gameConfig.js";
import { neutralMovementInput, parseMovementInput, simulateMovementStep, type MovementInput } from "../../shared/movement.js";
import { directionFromYawPitch, rayAabbIntersection, raySphereIntersection } from "../../shared/combat.js";
import { getArenaBlockers, getArenaSpawnCandidates, isPlayerPositionBlocked, type ArenaAabb, type ArenaSpawn } from "../../shared/arenaGeometry.js";
import { findPrivateRoom, registerPrivateRoom, removePrivateRoom } from "./inviteCodes.js";
import { ScorestreakService } from "./ScorestreakService.js";
import { SCORESTREAK_POINTS, isScorestreakId } from "../../shared/scorestreaks.js";
import { MapVotingService, serverMapRotationHistory } from "./MapVotingService.js";
import {
  logEvent, recordInvalidMessage, recordLatency, recordMessage, recordReconnect,
  recordRoomCreated, recordRoomDisposed, recordTick, removePlayer, setPlayerConnected
} from "./telemetry.js";

const SHUTDOWN_DRAIN_MS = 8_000;
const MAP_VOTE_DURATION_MS = process.env.SHOTCLASH_TEST_MODE === "1" ? 60_000 : 15_000;
const POST_MATCH_ROOM_LIFETIME_MS = process.env.SHOTCLASH_TEST_MODE === "1"
  ? Math.max(MATCH.postMatchRoomLifetimeMs, MAP_VOTE_DURATION_MS + 5_000)
  : MATCH.postMatchRoomLifetimeMs;
import { allowWithinRollingWindow, createSeededRandom, hashShotSeed, PlayerHistoryBuffer, validateShotTimestamp, type HistoricalPlayerSnapshot } from "./lagCompensation.js";
import { ReplayRecorder, type ReplaySourcePlayer } from "./replay/ReplayRecorder.js";
import { REPLAY_SAMPLE_INTERVAL_TICKS } from "../../shared/replay.js";

class PlayerState extends Schema {
  declare sessionId: string;
  declare name: string;
  declare x: number;
  declare y: number;
  declare z: number;
  declare yaw: number;
  declare vx: number; declare vy: number; declare vz: number;
  declare grounded: boolean; declare jumpHeld: boolean;
  declare lastProcessedInput: number; declare serverTick: number;
  declare health: number;
  declare ammo: number;
  declare ammoByWeapon: MapSchema<number>;
  declare weaponId: string;
  declare kills: number;
  declare deaths: number;
  declare team: number;
  declare connected: boolean;
  declare spawnProtectionUntil: number;

  constructor() {
    super();
    this.sessionId = "";
    this.name = "Rookie";
    this.x = 0;
    this.y = 0.92;
    this.z = 0;
    this.yaw = 0;
    this.vx = 0; this.vy = 0; this.vz = 0;
    this.grounded = true; this.jumpHeld = false;
    this.lastProcessedInput = 0; this.serverTick = 0;
    this.health = 100;
    this.ammo = WEAPONS.assaultRifle.magazine;
    this.ammoByWeapon = new MapSchema<number>();
    this.weaponId = "assaultRifle";
    this.kills = 0;
    this.deaths = 0;
    this.team = 0;
    this.connected = true;
    this.spawnProtectionUntil = 0;
  }
}

defineTypes(PlayerState, {
  sessionId: "string",
  name: "string",
  x: "number",
  y: "number",
  z: "number",
  yaw: "number",
  vx: "number", vy: "number", vz: "number",
  grounded: "boolean", jumpHeld: "boolean",
  lastProcessedInput: "number", serverTick: "number",
  health: "number",
  ammo: "number",
  ammoByWeapon: { map: "number" },
  weaponId: "string",
  kills: "number",
  deaths: "number",
  team: "number",
  connected: "boolean",
  spawnProtectionUntil: "number"
});


class ScoreboardEntryState extends Schema {
  declare sessionId: string;
  declare name: string;
  declare kills: number;
  declare deaths: number;
  declare team: number;
  declare health: number;
  declare connected: boolean;

  constructor() {
    super();
    this.sessionId = "";
    this.name = "Rookie";
    this.kills = 0;
    this.deaths = 0;
    this.team = 0;
    this.health = 100;
    this.connected = true;
  }
}

defineTypes(ScoreboardEntryState, {
  sessionId: "string",
  name: "string",
  kills: "number",
  deaths: "number",
  team: "number",
  health: "number",
  connected: "boolean"
});

class ArenaState extends Schema {
  declare players: MapSchema<PlayerState>;
  declare mode: string;
  declare phase: MatchPhase;
  declare phaseEndsAt: number;
  declare startedAt: number;
  declare finishedAt: number;
  declare remainingSeconds: number;
  declare redScore: number;
  declare blueScore: number;
  declare inviteCode: string;
  declare maxPlayers: number;
  declare scoreLimit: number;
  declare mapId: string;
  declare winner: string;
  declare endReason: string;
  declare matchSummary: string;
  declare finalScoreboard: ArraySchema<ScoreboardEntryState>;

  constructor() {
    super();
    this.players = new MapSchema<PlayerState>();
    this.mode = "ffa";
    this.phase = "waiting";
    this.phaseEndsAt = 0;
    this.startedAt = 0;
    this.finishedAt = 0;
    this.remainingSeconds = ARENA.matchSeconds;
    this.redScore = 0;
    this.blueScore = 0;
    this.inviteCode = "";
    this.maxPlayers = ARENA.maxPlayers;
    this.scoreLimit = ARENA.scoreLimit;
    this.mapId = "industrial";
    this.winner = "";
    this.endReason = "";
    this.matchSummary = "";
    this.finalScoreboard = new ArraySchema<ScoreboardEntryState>();
  }
}

defineTypes(ArenaState, {
  players: { map: PlayerState },
  mode: "string",
  phase: "string",
  phaseEndsAt: "number",
  startedAt: "number",
  finishedAt: "number",
  remainingSeconds: "number",
  redScore: "number",
  blueScore: "number",
  inviteCode: "string",
  maxPlayers: "number",
  scoreLimit: "number",
  mapId: "string",
  winner: "string",
  endReason: "string",
  matchSummary: "string",
  finalScoreboard: [ScoreboardEntryState]
});

type MovementInputPayload = MovementInput;
type AimPayload = { yaw?: unknown; pitch?: unknown; sequence?: unknown; clientTimestamp?: unknown };
type EquipPayload = { weaponId?: unknown };

type MatchEndPayload = {
  winner: string;
  reason: MatchEndReason;
  summary: string;
  mode: "ffa" | "tdm";
  redScore: number;
  blueScore: number;
  finalScoreboard: Array<{
    sessionId: string;
    name: string;
    kills: number;
    deaths: number;
    team: number;
    health: number;
    connected: boolean;
  }>;
};

export class ArenaRoom extends Room<{ state: ArenaState }> {
  state = new ArenaState();
  maxClients: number = ARENA.maxPlayers;
  maxMessagesPerSecond = 120;
  protected chatPartyId(_sessionId: string): string | undefined { return undefined; }
  private readonly chat = new ChatService({
    peers: () => Array.from(this.state.players.values(), p => ({ sessionId: p.sessionId, name: p.name, connected: p.connected, team: p.team, alive: p.health > 0, partyId: this.chatPartyId(p.sessionId) })),
    clients: () => this.clients,
    channels: () => this.state.mode === "tdm" ? ["global", "team", "party"] : ["global", "party"],
    restrictDead: () => this.state.phase === "live"
  });
  private readonly spreadSecret = randomBytes(16).toString("hex");
  private readonly lastShotAt = new Map<string, number>();
  private readonly lastShotSequence = new Map<string, number>();
  private readonly playerHistory = new Map<string, PlayerHistoryBuffer>();
  private readonly lifeGeneration = new Map<string, number>();
  private readonly combatMessageWindows = new Map<string, number[]>();
  private readonly lastInputAt = new Map<string, number>();
  private readonly lastReceivedInputSequence = new Map<string, number>();
  private readonly activeInputs = new Map<string, MovementInput>();
  private readonly jumpWasDown = new Map<string, boolean>();
  private readonly playerPitch = new Map<string, number>();
  private replayRecorder!: ReplayRecorder;
  private serverTick = 0;
  private readonly reloading = new Set<string>();
  private readonly pendingRespawns = new Map<string, number>();
  private readonly reloadTimers = new Map<string, any>();
  private blockers: readonly ArenaAabb[] = getArenaBlockers("industrial");
  private scoreLimit: number = ARENA.scoreLimit;
  private matchSeconds: number = ARENA.matchSeconds;
  private readonly scorestreaks = new ScorestreakService({
    getPlayer: (sessionId) => {
      const player = this.state.players.get(sessionId);
      return player ? { sessionId, name: player.name, x: player.x, z: player.z, yaw: player.yaw, team: player.team, health: player.health } : undefined;
    },
    getEnemies: (sessionId) => {
      const source = this.state.players.get(sessionId);
      if (!source) return [];
      return Array.from(this.state.players.values())
        .filter((candidate) => candidate.sessionId !== sessionId && candidate.health > 0
          && (this.state.mode !== "tdm" || candidate.team !== source.team))
        .map((candidate) => ({ sessionId: candidate.sessionId, x: candidate.x, z: candidate.z }));
    },
    sendToPlayer: (sessionId, message, payload) => {
      this.clients.find((candidate) => candidate.sessionId === sessionId)?.send(message, payload);
    },
    broadcast: (message, payload) => this.broadcast(message, payload),
    refillAmmo: (sessionId) => {
      const player = this.state.players.get(sessionId);
      if (!player) return;
      for (const [weaponId, config] of Object.entries(WEAPONS)) {
        const current = player.ammoByWeapon.get(weaponId) ?? 0;
        const minimum = Math.ceil(config.magazine * 0.5);
        player.ammoByWeapon.set(weaponId, weaponId === player.weaponId ? config.magazine : Math.max(current, minimum));
      }
      player.ammo = player.ammoByWeapon.get(player.weaponId) ?? WEAPONS.assaultRifle.magazine;
      this.reloading.delete(sessionId);
    }
  });
  private startAt = 0;
  private matchEndsAt = 0;
  private spawnSequence = 0;
  private readonly spawnSequenceByTeam: [number, number] = [0, 0];
  private privateRoom = false;
  private hostSessionId: string | null = null;
  private shuttingDown = false;
  private lastTickAt = performance.now();
  private nextTelemetryNonce = 0;
  private readonly pendingTelemetryPings = new Map<string, { nonce: number; sentAt: number }>();
  private readonly mapVoting = new MapVotingService(ARENA_MAPS, Math.random, 3, serverMapRotationHistory);
  private mapVoteTimer: any = null;

  async onCreate(options: {
    mode?: string;
    privateRoom?: boolean;
    mapId?: string;
    settings?: { maxPlayers?: unknown; scoreLimit?: unknown; matchMinutes?: unknown };
  }): Promise<void> {
    const settings = options?.settings ?? {};
    const clampInteger = (value: unknown, min: number, max: number, fallback: number): number => {
      const parsed = typeof value === "number" ? Math.round(value) : Number(value);
      return Number.isFinite(parsed) ? clamp(parsed, min, max) : fallback;
    };
    this.autoDispose = true;
    this.state.mode = options?.mode === "tdm" ? "tdm" : "ffa";
    this.state.mapId = options?.mapId === "cargo" ? "cargo" : "industrial";
    this.blockers = getArenaBlockers(this.state.mapId as "industrial" | "cargo");
    this.replayRecorder = new ReplayRecorder(this.state.mapId as ArenaMapId, this.state.mode as "ffa" | "tdm");
    this.maxClients = clampInteger(settings.maxPlayers, 2, ARENA.maxPlayers, ARENA.maxPlayers);
    this.scoreLimit = clampInteger(settings.scoreLimit, 1, 50, ARENA.scoreLimit);
    this.matchSeconds = clampInteger(settings.matchMinutes, 3, 15, 5) * 60;
    this.state.maxPlayers = this.maxClients;
    this.state.scoreLimit = this.scoreLimit;
    this.state.remainingSeconds = this.matchSeconds;
    this.privateRoom = options?.privateRoom === true;
    if (this.privateRoom) {
      await this.setPrivate(true);
      this.state.inviteCode = await registerPrivateRoom({
        roomId: this.roomId,
        mode: this.state.mode as "ffa" | "tdm",
        mapId: this.state.mapId as "industrial" | "cargo",
        maxPlayers: this.maxClients,
        scoreLimit: this.scoreLimit,
        matchSeconds: this.matchSeconds
      });
    }
    await this.setMetadata({ mode: this.state.mode, mapId: this.state.mapId, phase: this.state.phase, status: this.state.phase, maxPlayers: this.maxClients, isPublic: !this.privateRoom });
    this.onMessage("chat:send", (client, payload: unknown) => this.chat.send(client, payload));
    this.onMessage("chat:report", (client, payload: unknown) => this.chat.report(client, payload));
    this.onMessage("input", (client, payload: MovementInputPayload) => {
      recordMessage("input");
      this.handleInput(client, payload);
    });
    this.onMessage("shoot", (client, payload: unknown) => {
      recordMessage("shoot");
      this.handleShoot(client, payload);
    });
    this.onMessage("reload", (client) => {
      recordMessage("reload");
      this.handleReload(client);
    });
    this.onMessage("equip", (client, payload: unknown) => {
      recordMessage("equip");
      this.handleEquip(client, payload);
    });
    this.onMessage("telemetryPong", (client, payload: { nonce?: unknown }) => {
      recordMessage("telemetryPong");
      const pending = this.pendingTelemetryPings.get(client.sessionId);
      if (!pending || payload?.nonce !== pending.nonce) {
        recordInvalidMessage("telemetryPong");
        return;
      }
      this.pendingTelemetryPings.delete(client.sessionId);
      recordLatency(performance.now() - pending.sentAt);
    });
    if (process.env.NODE_ENV !== "production" && process.env.SHOTCLASH_TEST_MODE === "1") {
      this.onMessage("test:finish", (client) => {
        recordMessage("test:finish");
        const isHost = this.privateRoom
          ? client.sessionId === this.hostSessionId
          : this.clients[0]?.sessionId === client.sessionId;
        if (!isHost || this.state.phase !== "live" || this.shuttingDown) {
          recordInvalidMessage("test:finish");
          return;
        }
        this.finishMatch("time_limit", "TEST WINNER");
      });
    }
    this.onMessage("scorestreak:activate", (client, payload: unknown) => {
      this.handleScorestreakActivate(client, payload);
    });
    this.onMessage("scorestreak:sync", (client) => {
      this.scorestreaks.sync(client.sessionId);
    });
    this.onMessage("map-vote:state", (client) => {
      if (this.state.phase !== "finished") return;
      const snapshot = this.mapVoting.snapshot();
      client.send(snapshot.selectedMapId ? "map-vote:result" : "map-vote:update", snapshot);
    });
    this.onMessage("map-vote:cast", (client, payload: unknown) => {
      recordMessage("map-vote:cast");
      if (this.state.phase !== "finished" || this.shuttingDown) {
        recordInvalidMessage("map-vote:cast");
        client.send("map-vote:error", { message: "Map voting is not open." });
        return;
      }
      const mapId = payload && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as { mapId?: unknown }).mapId
        : undefined;
      if (typeof mapId !== "string") {
        recordInvalidMessage("map-vote:cast");
        client.send("map-vote:error", { message: "Choose a valid map." });
        return;
      }
      const result = this.mapVoting.castVote(client.sessionId, mapId);
      if (!result.accepted) {
        recordInvalidMessage("map-vote:cast");
        client.send("map-vote:error", { message: result.reason ?? "Your vote was rejected." });
        return;
      }
      this.broadcast("map-vote:update", result.snapshot);
      this.resolveMapVoteIfComplete();
    });

    this.setFixedTimestep(() => this.simulateMovementTick(), MOVEMENT.tickRate);
    this.clock.setInterval(() => this.tickMatch(), 100);
    this.clock.setInterval(() => this.scorestreaks.tick(), SCORESTREAK_POINTS.intelUpdateMs);
    this.clock.setInterval(() => this.sendTelemetryPings(), 5000);
    recordRoomCreated(this.roomId);
    logEvent("room_ready", {
      mode: this.state.mode,
      mapId: this.state.mapId,
      privateRoom: this.privateRoom,
      maxPlayers: this.maxClients
    });
  }


  onAuth(client: Client, options: any): boolean | Promise<boolean> {
    return this.authorizeJoin(client, options);
  }

  private async authorizeJoin(
    client: Client,
    options: { inviteCode?: string }
  ): Promise<boolean> {
    const existingPlayer = this.state.players.get(client.sessionId);
    if (!this.canAcceptJoin(client)) {
      recordInvalidMessage("join_rejected");
      return false;
    }
    if (!this.privateRoom) return true;
    if (this.hostSessionId === null) {
      this.hostSessionId = client.sessionId;
      return true;
    }
    if (client.sessionId === this.hostSessionId || existingPlayer) return true;
    const code = typeof options?.inviteCode === "string"
      ? options.inviteCode.trim().toUpperCase()
      : "";
    const registered = code ? await findPrivateRoom(code) : undefined;
    const allowed = code.length === 6
      && code === this.state.inviteCode
      && registered?.roomId === this.roomId;
    if (!allowed) recordInvalidMessage("private_invite_auth");
    return allowed;
  }

  onJoin(client: Client, options: { name?: string }): void {
    if (this.state.phase === "finished" || this.shuttingDown) return;
    if (this.privateRoom && this.hostSessionId === null) this.hostSessionId = client.sessionId;
    const player = new PlayerState();
    const team = this.assignTeam();
    const spawn = this.findSafeSpawn(team);
    if (!spawn) throw new Error("No safe spawn is currently available in this arena.");
    player.sessionId = client.sessionId;
    player.name = this.cleanName(options?.name);
    player.x = spawn.x;
    player.y = 0.92;
    player.z = spawn.z;
    player.yaw = Math.atan2(spawn.x, spawn.z);
    player.team = team;
    player.connected = true;
    player.spawnProtectionUntil = Date.now() + MATCH.spawnProtectionMs;
    for (const [weaponId, config] of Object.entries(WEAPONS)) {
      player.ammoByWeapon.set(weaponId, config.magazine);
    }
    this.state.players.set(client.sessionId, player);
    this.scorestreaks.registerPlayer(client.sessionId);
    void this.setMetadata({ ...this.metadata, phase: this.state.phase, status: this.state.phase, maxPlayers: this.maxClients }).catch(() => undefined);
    setPlayerConnected(this.roomId, client.sessionId, true);
    logEvent("player_joined", { mode: this.state.mode, mapId: this.state.mapId, playerCount: this.state.players.size });
    this.lifeGeneration.set(client.sessionId, 0);
    player.serverTick = this.serverTick;
    this.lastReceivedInputSequence.set(client.sessionId, 0);
    this.activeInputs.set(client.sessionId, neutralMovementInput(0, player.yaw));
    this.lastInputAt.set(client.sessionId, Date.now());
    this.jumpWasDown.set(client.sessionId, false);
    this.playerPitch.set(client.sessionId, 0);
    this.replayRecorder.registerPlayer({ id: player.sessionId, name: player.name, team: player.team }, this.serverTick);
    this.capturePlayerHistory(Date.now());
    if (this.state.phase === "waiting") this.startMatchCountdown();
    client.send("joined", { sessionId: client.sessionId, team });
    this.broadcast("feed", { text: player.name + " entered the arena", kind: "join" });
  }

  onBeforeShutdown(): void {
    this.mapVoteTimer?.clear?.();
    this.mapVoteTimer = null;
    this.scorestreaks.resetMatch();
    const summary = this.createMatchSummary();
    this.captureReplayFrame();
    this.flushReplayChunk();
    this.shuttingDown = true;
    this.broadcast("server-shutdown", {
      message: "The game server is restarting. This match is closing shortly.",
      summary
    });
    this.clock.setTimeout(() => {
      void this.disconnect();
    }, SHUTDOWN_DRAIN_MS);
  }

  async onDispose(): Promise<void> {
    this.mapVoteTimer?.clear?.();
    this.mapVoteTimer = null;
    this.scorestreaks.dispose();
    recordRoomDisposed(this.roomId);
    this.clock.clear();
    this.playerHistory.clear();
    this.lifeGeneration.clear();
    this.lastShotAt.clear();
    this.lastShotSequence.clear();
    this.lastInputAt.clear();
    this.lastReceivedInputSequence.clear();
    this.activeInputs.clear();
    this.jumpWasDown.clear();
    this.playerPitch.clear();
    this.reloading.clear();
    for (const timer of this.reloadTimers.values()) timer?.clear?.();
    this.reloadTimers.clear();
    this.pendingRespawns.clear();
    this.combatMessageWindows.clear();
    try {
      await removePrivateRoom(this.roomId);
    } catch {
      // Disposal must still release timers and per-session state if presence is unavailable.
    }
  }

  onDrop(client: Client): void {
    this.clearReloadTimer(client.sessionId);
    this.reloading.delete(client.sessionId);
    const player = this.state.players.get(client.sessionId);
    if (player) {
      player.connected = false;
      setPlayerConnected(this.roomId, client.sessionId, false);
      this.pendingTelemetryPings.delete(client.sessionId);
      logEvent("player_disconnected", { playerCount: this.state.players.size });
      this.activeInputs.set(client.sessionId, neutralMovementInput(player.lastProcessedInput, player.yaw));
      this.lastInputAt.set(client.sessionId, 0);
      this.jumpWasDown.set(client.sessionId, false);
      player.jumpHeld = false;
      player.vx = 0; player.vy = 0; player.vz = 0;
      this.replayRecorder.recordEvent({ tick: this.serverTick, type: "disconnect", playerId: player.sessionId });
      this.broadcast("feed", { text: player.name + " connection interrupted · reconnecting", kind: "leave" });
      if (this.state.phase === "finished" && this.mapVoting.isOpen) {
        this.broadcast("map-vote:update", this.mapVoting.leave(client.sessionId));
        this.resolveMapVoteIfComplete();
      }
    }
    void this.allowReconnection(client, MATCH.reconnectWindowSeconds).catch(() => undefined);
  }

  onReconnect(client: Client): void {
    const player = this.state.players.get(client.sessionId);
    if (player) {
      player.connected = true;
      setPlayerConnected(this.roomId, client.sessionId, true);
      recordReconnect();
      logEvent("player_reconnected", { playerCount: this.state.players.size });
      this.activeInputs.set(client.sessionId, neutralMovementInput(player.lastProcessedInput, player.yaw));
      this.lastInputAt.set(client.sessionId, 0);
      this.jumpWasDown.set(client.sessionId, false);
      player.jumpHeld = false;
      this.replayRecorder.recordEvent({ tick: this.serverTick, type: "reconnect", playerId: player.sessionId });
      this.broadcast("feed", { text: player.name + " reconnected", kind: "join" });
      this.scorestreaks.sync(client.sessionId);
      if (this.state.phase === "finished") {
        client.send("matchEnd", this.buildMatchEndPayload());
        if (this.mapVoting.isOpen) {
          this.broadcast("map-vote:update", this.mapVoting.join(client.sessionId));
        } else {
          client.send("map-vote:result", this.mapVoting.snapshot());
        }
      }
    }
  }

  onLeave(client: Client): void {
    if (this.state.phase === "finished" && this.mapVoting.isOpen) {
      this.broadcast("map-vote:update", this.mapVoting.leave(client.sessionId));
      this.resolveMapVoteIfComplete();
    }
    this.chat.remove(client.sessionId);
    const player = this.state.players.get(client.sessionId);
    if (player) {
      this.replayRecorder.recordEvent({ tick: this.serverTick, type: "leave", playerId: player.sessionId });
      this.broadcast("feed", { text: player.name + " left the arena", kind: "leave" });
      this.flushReplayChunk();
    }
    this.scorestreaks.removePlayer(client.sessionId);
    this.state.players.delete(client.sessionId);
    this.playerPitch.delete(client.sessionId);
    void this.setMetadata({ ...this.metadata, phase: this.state.phase, status: this.state.phase, maxPlayers: this.maxClients }).catch(() => undefined);
    removePlayer(this.roomId, client.sessionId);
    this.pendingTelemetryPings.delete(client.sessionId);
    logEvent("player_left", { playerCount: this.state.players.size });
    this.lastShotAt.delete(client.sessionId);
    this.lastShotSequence.delete(client.sessionId);
    this.playerHistory.delete(client.sessionId);
    this.lifeGeneration.delete(client.sessionId);
    this.combatMessageWindows.delete(client.sessionId);
    this.lastInputAt.delete(client.sessionId);
    this.lastReceivedInputSequence.delete(client.sessionId);
    this.activeInputs.delete(client.sessionId);
    this.jumpWasDown.delete(client.sessionId);
    this.reloading.delete(client.sessionId);
    this.clearReloadTimer(client.sessionId);
    this.pendingRespawns.delete(client.sessionId);
  }

  private consumeCombatMessage(sessionId: string, now: number): boolean {
    const timestamps = this.combatMessageWindows.get(sessionId) ?? [];
    const allowed = allowWithinRollingWindow(timestamps, now);
    if (allowed) this.combatMessageWindows.set(sessionId, timestamps);
    else recordInvalidMessage("combat_rate_limit");
    return allowed;
  }

  private capturePlayerHistory(timestamp: number): void {
    for (const player of this.state.players.values()) {
      let history = this.playerHistory.get(player.sessionId);
      if (!history) {
        history = new PlayerHistoryBuffer();
        this.playerHistory.set(player.sessionId, history);
      }
      const snapshot: HistoricalPlayerSnapshot = {
        timestamp,
        sessionId: player.sessionId,
        x: player.x,
        y: player.y,
        z: player.z,
        yaw: player.yaw,
        team: player.team,
        alive: player.health > 0,
        lifeId: this.lifeGeneration.get(player.sessionId) ?? 0,
        hitboxCenter: { x: player.x, y: player.y + 0.35, z: player.z },
        hitboxRadius: 0.72
      };
      history.push(snapshot);
    }
  }

  private createMatchSummary() {
    const scoreboard = Array.from(this.state.players.values()).map((player) => ({
      sessionId: player.sessionId,
      name: player.name,
      kills: player.kills,
      deaths: player.deaths,
      health: player.health,
      team: player.team,
      connected: player.connected
    }));
    scoreboard.sort((a, b) =>
      b.kills - a.kills || a.deaths - b.deaths || a.name.localeCompare(b.name)
    );

    let winner = "DRAW";
    if (this.state.mode === "tdm") {
      winner = this.state.redScore === this.state.blueScore
        ? "DRAW"
        : this.state.redScore > this.state.blueScore ? "RED TEAM" : "BLUE TEAM";
    } else if (scoreboard[0]) {
      winner = scoreboard[1] && scoreboard[1].kills === scoreboard[0].kills
        ? "DRAW"
        : scoreboard[0].name;
    }

    return {
      mode: this.state.mode,
      mapId: this.state.mapId,
      winner,
      redScore: this.state.redScore,
      blueScore: this.state.blueScore,
      scoreboard
    };
  }

  private sendTelemetryPings(): void {
    const now = performance.now();
    for (const client of this.clients) {
      const pending = this.pendingTelemetryPings.get(client.sessionId);
      if (pending && now - pending.sentAt < 15_000) continue;
      const nonce = ++this.nextTelemetryNonce;
      this.pendingTelemetryPings.set(client.sessionId, { nonce, sentAt: now });
      try { client.send("telemetryPing", { nonce }); }
      catch { this.pendingTelemetryPings.delete(client.sessionId); }
    }
  }

  private cleanName(value: unknown): string {
    if (typeof value !== "string") return "Rookie";
    const cleaned = value.replace(/[^a-zA-Z0-9 _-]/g, "").trim().slice(0, 16);
    return cleaned || "Rookie";
  }

  protected canAcceptJoin(client: Client): boolean {
    const existingPlayer = this.state.players.get(client.sessionId);
    if (this.shuttingDown) return false;
    if (this.state.phase === "finished") return Boolean(existingPlayer && !existingPlayer.connected);
    return true;
  }

  protected assignPlayerToTeam(sessionId: string, team: number): boolean {
    const player = this.state.players.get(sessionId);
    if (!player) return false;
    const spawn = this.findSafeSpawn(team, sessionId);
    if (!spawn) return false;
    player.team = team;
    player.x = spawn.x;
    player.y = MOVEMENT.groundY;
    player.z = spawn.z;
    player.yaw = Math.atan2(spawn.x, spawn.z);
    player.vx = 0; player.vy = 0; player.vz = 0;
    player.grounded = true;
    player.jumpHeld = false;
    player.spawnProtectionUntil = Date.now() + MATCH.spawnProtectionMs;
    this.activeInputs.set(sessionId, neutralMovementInput(player.lastProcessedInput, player.yaw));
    this.lastInputAt.set(sessionId, 0);
    this.jumpWasDown.set(sessionId, false);
    this.reloading.delete(sessionId);
    this.clearReloadTimer(sessionId);
    this.capturePlayerHistory(Date.now());
    return true;
  }

  private assignTeam(): number {
    if (this.state.mode !== "tdm") return this.state.players.size % 2;
    let red = 0;
    let blue = 0;
    for (const player of this.state.players.values()) {
      if (player.team === 0) red += 1;
      else blue += 1;
    }
    return red <= blue ? 0 : 1;
  }

  private findSafeSpawn(team: number, ignoreSessionId?: string): ArenaSpawn | null {
    const isTdm = this.state.mode === "tdm";
    const candidates = getArenaSpawnCandidates(
      this.state.mapId as ArenaMapId,
      isTdm ? "tdm" : "ffa",
      team
    );
    if (candidates.length === 0) return null;
    let startIndex: number;
    if (isTdm) {
      const teamIndex = team === 1 ? 1 : 0;
      const sequence = this.spawnSequenceByTeam[teamIndex];
      this.spawnSequenceByTeam[teamIndex] = sequence + 1;
      startIndex = sequence % candidates.length;
    } else {
      startIndex = this.spawnSequence % candidates.length;
      this.spawnSequence += 1;
    }
    for (let offset = 0; offset < candidates.length; offset += 1) {
      const candidate = candidates[(startIndex + offset) % candidates.length];
      if (!candidate) continue;
      if (isPlayerPositionBlocked(
        { x: candidate.x, y: MOVEMENT.groundY, z: candidate.z },
        this.blockers
      )) continue;
      let occupied = false;
      for (const player of this.state.players.values()) {
        if (player.sessionId === ignoreSessionId || player.health <= 0) continue;
        if (Math.hypot(player.x - candidate.x, player.z - candidate.z) < MATCH.minSpawnSeparation) {
          occupied = true;
          break;
        }
      }
      if (!occupied) return candidate;
    }
    return null;
  }

  private startMatchCountdown(): void {
    if (!this.transitionTo("starting")) return;
    this.startAt = Date.now() + MATCH.startCountdownMs;
    this.state.phaseEndsAt = this.startAt;
    this.broadcast("matchPhase", {
      phase: "starting",
      startsAt: this.startAt,
      countdownMs: MATCH.startCountdownMs
    });
  }

  private transitionTo(next: MatchPhase): boolean {
    const allowed: Record<MatchPhase, readonly MatchPhase[]> = {
      waiting: ["starting"],
      starting: ["live"],
      live: ["finished"],
      finished: []
    };
    if (!allowed[this.state.phase].includes(next)) return false;
    this.state.phase = next;
    void this.setMetadata({ ...this.metadata, phase: next, status: next }).catch(() => undefined);
    return true;
  }

  private tickMatch(): void {
    if (this.shuttingDown) return;
    const now = Date.now();
    if (this.state.phase === "starting") {
      if (now < this.startAt || !this.transitionTo("live")) return;
      this.state.startedAt = now;
      this.matchEndsAt = now + this.matchSeconds * 1000;
      this.state.phaseEndsAt = this.matchEndsAt;
      this.state.remainingSeconds = this.matchSeconds;
      this.broadcast("matchStart", {
        startedAt: now,
        endsAt: this.matchEndsAt,
        durationSeconds: this.matchSeconds
      });
      return;
    }
    if (this.state.phase !== "live") return;
    if (now >= this.matchEndsAt) {
      this.state.remainingSeconds = 0;
      this.finishMatch("time_limit");
      return;
    }
    const remaining = Math.max(0, Math.ceil((this.matchEndsAt - now) / 1000));
    if (remaining !== this.state.remainingSeconds) this.state.remainingSeconds = remaining;
    this.processPendingRespawns(now);
  }

  private processPendingRespawns(now: number): void {
    for (const [sessionId, respawnAt] of this.pendingRespawns) {
      if (respawnAt > now) continue;
      const player = this.state.players.get(sessionId);
      if (!player) {
        this.pendingRespawns.delete(sessionId);
        continue;
      }
      if (!player.connected) continue;
      const spawn = this.findSafeSpawn(player.team, sessionId);
      if (!spawn) {
        this.pendingRespawns.set(sessionId, now + 250);
        continue;
      }
      player.x = spawn.x;
      player.y = MOVEMENT.groundY;
      player.z = spawn.z;
      player.yaw = Math.atan2(spawn.x, spawn.z);
      player.vx = 0; player.vy = 0; player.vz = 0;
      player.grounded = true; player.jumpHeld = false;
      player.health = 100;
      player.spawnProtectionUntil = now + MATCH.spawnProtectionMs;
      player.lastProcessedInput = this.lastReceivedInputSequence.get(sessionId) ?? player.lastProcessedInput;
      player.serverTick = this.serverTick;
      for (const [weaponId, config] of Object.entries(WEAPONS)) {
        player.ammoByWeapon.set(weaponId, config.magazine);
      }
      const activeWeapon = WEAPONS[player.weaponId as WeaponId] ?? WEAPONS.assaultRifle;
      player.ammo = activeWeapon.magazine;
      player.ammoByWeapon.set(activeWeapon.id, player.ammo);
      this.activeInputs.set(sessionId, neutralMovementInput(player.lastProcessedInput, player.yaw));
      this.lastInputAt.set(sessionId, 0);
      this.jumpWasDown.set(sessionId, false);
      this.reloading.delete(sessionId);
      this.clearReloadTimer(sessionId);
      this.lifeGeneration.set(sessionId, (this.lifeGeneration.get(sessionId) ?? 0) + 1);
      this.pendingRespawns.delete(sessionId);
      this.replayRecorder.recordEvent({ tick: this.serverTick, type: "respawn", playerId: sessionId, x: player.x, y: player.y, z: player.z, yaw: player.yaw });
      this.capturePlayerHistory(now);
      this.broadcast("respawn", { sessionId });
    }
  }



  private handleInput(client: Client, payload: MovementInputPayload): void {
    const player = this.state.players.get(client.sessionId);
    if (!player || this.state.phase !== "live" || this.shuttingDown) return;
    const input = parseMovementInput(payload);
    if (!input) {
      recordInvalidMessage("input");
      return;
    }
    const previousSequence = this.lastReceivedInputSequence.get(client.sessionId) ?? 0;
    if (input.sequence <= previousSequence || input.sequence - previousSequence > MOVEMENT.maxSequenceGap) {
      recordInvalidMessage("input_sequence");
      return;
    }
    this.lastReceivedInputSequence.set(client.sessionId, input.sequence);
    this.activeInputs.set(client.sessionId, input);
    if (typeof input.pitch === "number") this.playerPitch.set(client.sessionId, input.pitch);
    this.lastInputAt.set(client.sessionId, Date.now());
  }

  private simulateMovementTick(): void {
    const tickNow = performance.now();
    recordTick(this.roomId, tickNow - this.lastTickAt, 1000 / MOVEMENT.tickRate);
    this.lastTickAt = tickNow;
    if (this.state.phase !== "live" || this.shuttingDown) return;
    this.serverTick += 1;
    const now = Date.now();
    for (const player of this.state.players.values()) {
      const sessionId = player.sessionId;
      const receivedInput = this.activeInputs.get(sessionId);
      const receivedSequence = this.lastReceivedInputSequence.get(sessionId) ?? player.lastProcessedInput;
      if (receivedSequence > player.lastProcessedInput) player.lastProcessedInput = receivedSequence;

      if (player.health <= 0) {
        player.vx = 0; player.vy = 0; player.vz = 0;
        player.grounded = true; player.jumpHeld = false;
        this.jumpWasDown.set(sessionId, false);
        player.serverTick = this.serverTick;
        continue;
      }

      const inputIsFresh = player.connected
        && now - (this.lastInputAt.get(sessionId) ?? 0) <= MOVEMENT.inputTimeoutMs;
      const input = inputIsFresh && receivedInput
        ? receivedInput
        : neutralMovementInput(player.lastProcessedInput, player.yaw);
      const currentState = {
        x: player.x, y: player.y, z: player.z,
        vx: player.vx, vy: player.vy, vz: player.vz,
        yaw: player.yaw, grounded: player.grounded,
        jumpWasDown: this.jumpWasDown.get(sessionId) ?? player.jumpHeld
      };
      const next = simulateMovementStep(currentState, input, this.blockers, MOVEMENT.fixedDeltaSeconds);
      player.x = next.x; player.y = next.y; player.z = next.z;
      player.vx = next.vx; player.vy = next.vy; player.vz = next.vz;
      player.yaw = next.yaw; player.grounded = next.grounded;
      player.jumpHeld = next.jumpWasDown;
      player.serverTick = this.serverTick;
      this.jumpWasDown.set(sessionId, next.jumpWasDown);
    }
    this.capturePlayerHistory(now);
    if (this.serverTick % REPLAY_SAMPLE_INTERVAL_TICKS === 0) this.captureReplayFrame();
    if (this.serverTick % MOVEMENT.tickRate === 0) this.flushReplayChunk();
  }

  private captureReplayFrame(): void {
    const players: ReplaySourcePlayer[] = Array.from(this.state.players.values(), (p) => ({
      id: p.sessionId, name: p.name, team: p.team, x: p.x, y: p.y, z: p.z, yaw: p.yaw,
      pitch: this.playerPitch.get(p.sessionId) ?? 0, vx: p.vx, vz: p.vz,
      health: p.health, ammo: p.ammo, weaponId: p.weaponId as WeaponId,
      kills: p.kills, deaths: p.deaths, connected: p.connected
    }));
    this.replayRecorder.recordFrame(this.serverTick, players, {
      redScore: this.state.redScore, blueScore: this.state.blueScore, remainingSeconds: this.state.remainingSeconds
    });
  }

  private flushReplayChunk(complete = false, winner?: string): void {
    const chunk = this.replayRecorder.createChunk(this.serverTick, complete, winner);
    if (chunk) this.broadcast("replayChunk", chunk);
  }

  /**
   * Server-only integration point for future objective modes. Objective modules
   * should call this only after the server validates a completed objective.
   */
  awardObjectivePoints(sessionId: string): void {
    if (this.state.phase === "live") this.scorestreaks.awardObjective(sessionId);
  }

  private handleScorestreakActivate(client: Client, payload: unknown): void {
    const now = Date.now();
    if (!this.consumeCombatMessage(client.sessionId, now)) return;
    if (this.state.phase !== "live" || this.shuttingDown || !payload || typeof payload !== "object" || Array.isArray(payload)) return;
    const ability = (payload as { ability?: unknown }).ability;
    if (!isScorestreakId(ability)) {
      client.send("scorestreak:error", { reason: "unknown-ability" });
      return;
    }
    const result = this.scorestreaks.activate(client.sessionId, ability, now);
    if (!result.ok) client.send("scorestreak:error", result);
  }

  private handleEquip(client: Client, payload: unknown): void {
    if (this.state.phase !== "live" || this.shuttingDown) return;
    const now = Date.now();
    if (!this.consumeCombatMessage(client.sessionId, now)) return;
    const player = this.state.players.get(client.sessionId);
    if (!player) {
      recordInvalidMessage("equip");
      return;
    }
    if (player.health <= 0 || this.reloading.has(client.sessionId)) return;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      recordInvalidMessage("equip");
      return;
    }
    const requested = (payload as EquipPayload).weaponId;
    if (typeof requested !== "string" || !Object.prototype.hasOwnProperty.call(WEAPONS, requested)) {
      recordInvalidMessage("equip");
      return;
    }
    const weaponId = requested as WeaponId;
    if (player.weaponId === weaponId) return;
    player.weaponId = weaponId;
    player.ammo = player.ammoByWeapon.get(weaponId) ?? WEAPONS[weaponId].magazine;
    this.replayRecorder.recordEvent({ tick: this.serverTick, type: "equip", playerId: player.sessionId, weaponId });
    client.send("equipped", { weaponId });
    this.broadcast("feed", { text: player.name + " equipped " + WEAPONS[weaponId].label, kind: "weapon" });
  }

  private handleShoot(client: Client, payload: unknown): void {
    if (this.state.phase !== "live" || this.shuttingDown) return;
    const now = Date.now();
    if (!this.consumeCombatMessage(client.sessionId, now)) return;
    const shooter = this.state.players.get(client.sessionId);
    if (!shooter) {
      recordInvalidMessage("shoot");
      return;
    }
    if (shooter.health <= 0 || this.reloading.has(client.sessionId)) return;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      recordInvalidMessage("shoot");
      return;
    }

    const aim = payload as AimPayload;
    const sequence = aim.sequence;
    if (typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence <= 0) {
      recordInvalidMessage("shoot_sequence");
      return;
    }
    const previousSequence = this.lastShotSequence.get(client.sessionId) ?? 0;
    if (sequence <= previousSequence) {
      recordInvalidMessage("shoot_sequence");
      return;
    }
    this.lastShotSequence.set(client.sessionId, sequence);

    const yaw = aim.yaw;
    const pitch = aim.pitch;
    if (typeof yaw !== "number" || typeof pitch !== "number"
      || !Number.isFinite(yaw) || !Number.isFinite(pitch)
      || Math.abs(yaw) > 1_000_000 || pitch < -1.38 || pitch > 1.38) {
      recordInvalidMessage("shoot_aim");
      return;
    }
    const shotTimestamp = validateShotTimestamp(aim.clientTimestamp, now);
    if (shotTimestamp === null) {
      recordInvalidMessage("shoot_timestamp");
      return;
    }

    this.capturePlayerHistory(now);
    const shooterSnapshot = this.playerHistory.get(client.sessionId)?.getAt(shotTimestamp);
    const shooterLife = this.lifeGeneration.get(client.sessionId) ?? 0;
    if (!shooterSnapshot || !shooterSnapshot.alive || shooterSnapshot.lifeId !== shooterLife) {
      recordInvalidMessage("shoot_history");
      return;
    }

    const weapon = WEAPONS[shooter.weaponId as WeaponId] ?? WEAPONS.assaultRifle;
    const previousShot = this.lastShotAt.get(client.sessionId) ?? 0;
    if (now - previousShot < weapon.fireIntervalMs || shooter.ammo <= 0) return;
    this.lastShotAt.set(client.sessionId, now);
    shooter.ammo -= 1;
    shooter.ammoByWeapon.set(weapon.id, shooter.ammo);
    client.send("shotAck", { ammo: shooter.ammo, weaponId: weapon.id });

    const normalizedYaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
    const origin = { x: shooterSnapshot.x, y: shooterSnapshot.y + 0.52, z: shooterSnapshot.z };
    const random = createSeededRandom(hashShotSeed(this.spreadSecret, shooter.sessionId, sequence));
    const damageByTarget = new Map<PlayerState, number>();
    for (let pellet = 0; pellet < weapon.pellets; pellet += 1) {
      const pelletYaw = normalizedYaw + (random() - 0.5) * weapon.spread;
      const pelletPitch = clamp(pitch + (random() - 0.5) * weapon.spread, -1.35, 1.35);
      const direction = directionFromYawPitch(pelletYaw, pelletPitch);
      let nearestBlocker = weapon.range;
      // Static map geometry is deliberately never rewound.
      for (const blocker of this.blockers) {
        const distance = rayAabbIntersection(origin, direction, blocker, weapon.range);
        if (distance !== null && distance < nearestBlocker) nearestBlocker = distance;
      }

      let nearest: PlayerState | null = null;
      let nearestDistance = nearestBlocker;
      for (const target of this.state.players.values()) {
        if (target.sessionId === shooter.sessionId || target.health <= 0) continue;
        const targetSnapshot = this.playerHistory.get(target.sessionId)?.getAt(shotTimestamp);
        const targetLife = this.lifeGeneration.get(target.sessionId) ?? 0;
        if (!targetSnapshot || !targetSnapshot.alive || targetSnapshot.lifeId !== targetLife) continue;
        if (target.spawnProtectionUntil > shotTimestamp) continue;
        if (this.state.mode === "tdm" && targetSnapshot.team === shooterSnapshot.team) continue;

        const distance = raySphereIntersection(
          origin, direction, targetSnapshot.hitboxCenter, targetSnapshot.hitboxRadius, weapon.range
        );
        if (distance !== null && distance < nearestDistance) {
          nearest = target;
          nearestDistance = distance;
        }
      }
      if (nearest) damageByTarget.set(nearest, (damageByTarget.get(nearest) ?? 0) + weapon.damage);
    }

    this.broadcast("shot", {
      sessionId: shooter.sessionId,
      x: shooterSnapshot.x, y: shooterSnapshot.y, z: shooterSnapshot.z,
      yaw: normalizedYaw, pitch, weaponId: weapon.id, hit: damageByTarget.size > 0
    });
    this.replayRecorder.recordEvent({ tick: this.serverTick, type: "shot", playerId: shooter.sessionId, weaponId: weapon.id, x: shooterSnapshot.x, y: shooterSnapshot.y, z: shooterSnapshot.z, yaw: normalizedYaw, pitch, hit: damageByTarget.size > 0 });
    let totalDamage = 0;
    let killed = false;
    for (const [target, requestedDamage] of damageByTarget) {
      if (this.state.phase !== "live") break;
      const mitigatedDamage = Math.max(1, Math.round(requestedDamage * this.scorestreaks.getDamageMultiplier(target.sessionId, now)));
      const actualDamage = Math.min(target.health, mitigatedDamage);
      target.health = Math.max(0, target.health - mitigatedDamage);
      this.replayRecorder.recordEvent({ tick: this.serverTick, type: "damage", attackerId: shooter.sessionId, targetId: target.sessionId, amount: actualDamage, remainingHealth: target.health });
      totalDamage += actualDamage;
      const victimClient = this.clients.find((candidate) => candidate.sessionId === target.sessionId);
      victimClient?.send("damage", {
        damage: actualDamage,
        origin: { x: shooterSnapshot.x, y: shooterSnapshot.y, z: shooterSnapshot.z }
      });
      if (target.health === 0) {
        killed = true;
        this.registerKill(shooter, target, weapon.id, actualDamage);
      }
    }
    this.capturePlayerHistory(Date.now());
    if (totalDamage > 0) client.send("hit", { damage: totalDamage, killed });
  }
  private registerKill(shooter: PlayerState, target: PlayerState, weaponId: WeaponId, damage: number): void {
    if (this.state.phase !== "live") return;
    const weaponLabel = WEAPONS[weaponId].label;
    shooter.kills += 1;
    target.deaths += 1;
    this.replayRecorder.recordEvent({ tick: this.serverTick, type: "kill", attackerId: shooter.sessionId, victimId: target.sessionId, weaponId, damage });
    this.replayRecorder.recordEvent({ tick: this.serverTick, type: "death", playerId: target.sessionId, attackerId: shooter.sessionId, weaponId });
    this.scorestreaks.awardKill(shooter.sessionId);
    this.scorestreaks.resetOnDeath(target.sessionId);
    target.vx = 0; target.vy = 0; target.vz = 0;
    target.grounded = true; target.jumpHeld = false;
    target.spawnProtectionUntil = 0;
    this.activeInputs.set(target.sessionId, neutralMovementInput(target.lastProcessedInput, target.yaw));
    this.lastInputAt.set(target.sessionId, 0);
    this.jumpWasDown.set(target.sessionId, false);
    this.reloading.delete(target.sessionId);
    this.clearReloadTimer(target.sessionId);
    this.pendingRespawns.set(target.sessionId, Date.now() + MATCH.respawnDelayMs);

    if (this.state.mode === "tdm") {
      if (shooter.team === 0) this.state.redScore += 1;
      else this.state.blueScore += 1;
    }
    this.broadcast("feed", { attacker: shooter.name, victim: target.name, weapon: weaponLabel, kind: "kill" });

    if (this.state.mode === "tdm") {
      if (this.state.redScore >= this.scoreLimit) this.finishMatch("score_limit", "RED TEAM");
      else if (this.state.blueScore >= this.scoreLimit) this.finishMatch("score_limit", "BLUE TEAM");
    } else if (shooter.kills >= this.scoreLimit) {
      this.finishMatch("score_limit", shooter.name);
    }
  }

  private handleReload(client: Client): void {
    if (this.state.phase !== "live" || this.shuttingDown) return;
    const now = Date.now();
    if (!this.consumeCombatMessage(client.sessionId, now)) return;
    const player = this.state.players.get(client.sessionId);
    if (!player) {
      recordInvalidMessage("reload");
      return;
    }
    if (this.state.phase !== "live" || player.health <= 0 || this.reloading.has(client.sessionId)) return;
    const weapon = WEAPONS[player.weaponId as WeaponId] ?? WEAPONS.assaultRifle;
    if (player.ammo === weapon.magazine) return;

    this.clearReloadTimer(client.sessionId);
    this.reloading.add(client.sessionId);
    this.replayRecorder.recordEvent({ tick: this.serverTick, type: "reload", playerId: player.sessionId, weaponId: weapon.id });
    this.broadcast("reload", { sessionId: client.sessionId, weaponId: weapon.id });
    const reloadTimer = this.clock.setTimeout(() => {
      this.reloadTimers.delete(client.sessionId);
      const current = this.state.players.get(client.sessionId);
      if (current && this.state.phase === "live" && current.health > 0) {
        const currentWeapon = WEAPONS[current.weaponId as WeaponId] ?? WEAPONS.assaultRifle;
        current.ammo = currentWeapon.magazine;
        current.ammoByWeapon.set(current.weaponId, current.ammo);
      }
      this.reloading.delete(client.sessionId);
    }, weapon.reloadMs);
    this.reloadTimers.set(client.sessionId, reloadTimer);
  }

  private clearReloadTimer(sessionId: string): void {
    const timer = this.reloadTimers.get(sessionId);
    timer?.clear?.();
    this.reloadTimers.delete(sessionId);
  }

  private finishMatch(reason: MatchEndReason, winnerOverride?: string): void {
    if (!this.transitionTo("finished")) return;
    this.scorestreaks.resetMatch();
    const now = Date.now();
    const scoreboard = Array.from(this.state.players.values())
      .map((player) => ({
        sessionId: player.sessionId,
        name: player.name,
        kills: player.kills,
        deaths: player.deaths,
        team: player.team,
        health: player.health,
        connected: player.connected
      }))
      .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || a.name.localeCompare(b.name));

    const winner = winnerOverride ?? this.determineTimeoutWinner(scoreboard);
    const reasonLabel = reason === "score_limit" ? "SCORE LIMIT" : "TIME LIMIT";
    this.state.winner = winner;
    this.state.endReason = reason;
    this.state.matchSummary = winner === "DRAW"
      ? "MATCH DRAW · " + reasonLabel
      : winner + " WINS · " + reasonLabel;
    this.state.finishedAt = now;
    this.state.phaseEndsAt = 0;

    for (const row of scoreboard) {
      const entry = new ScoreboardEntryState();
      entry.sessionId = row.sessionId;
      entry.name = row.name;
      entry.kills = row.kills;
      entry.deaths = row.deaths;
      entry.team = row.team;
      entry.health = row.health;
      entry.connected = row.connected;
      this.state.finalScoreboard.push(entry);
    }

    this.lock();
    this.pendingRespawns.clear();
    this.reloading.clear();
    for (const timer of this.reloadTimers.values()) timer?.clear?.();
    this.reloadTimers.clear();
    for (const player of this.state.players.values()) {
      player.vx = 0; player.vy = 0; player.vz = 0;
      player.grounded = true; player.jumpHeld = false;
      this.activeInputs.set(
        player.sessionId,
        neutralMovementInput(player.lastProcessedInput, player.yaw)
      );
      this.lastInputAt.set(player.sessionId, 0);
      this.jumpWasDown.set(player.sessionId, false);
    }
    this.state.inviteCode = "";
    void removePrivateRoom(this.roomId).catch(() => undefined);
    this.captureReplayFrame();
    this.replayRecorder.recordEvent({ tick: this.serverTick, type: "matchEnd", winner });
    this.flushReplayChunk(true, winner);
    const eligibleVoters = Array.from(this.state.players.values())
      .filter((player) => player.connected)
      .map((player) => player.sessionId);
    this.mapVoting.start(eligibleVoters);
    this.broadcast("matchEnd", this.buildMatchEndPayload());
    this.broadcast("map-vote:update", this.mapVoting.snapshot());
    this.mapVoteTimer = this.clock.setTimeout(() => this.resolveMapVote(), MAP_VOTE_DURATION_MS);
    this.resolveMapVoteIfComplete();
    this.clock.setTimeout(() => {
      if (this.state.phase === "finished") void this.disconnect();
    }, POST_MATCH_ROOM_LIFETIME_MS);
  }

  private resolveMapVoteIfComplete(): void {
    if (!this.mapVoting.isOpen) return;
    const snapshot = this.mapVoting.snapshot();
    if (snapshot.totalVotes >= snapshot.voterCount) this.resolveMapVote();
  }

  private resolveMapVote(): void {
    if (!this.mapVoting.isOpen) return;
    this.mapVoteTimer?.clear?.();
    this.mapVoteTimer = null;
    const snapshot = this.mapVoting.resolve();
    this.broadcast("map-vote:result", snapshot);
    logEvent("map_vote_resolved", {
      selectedMapId: snapshot.selectedMapId,
      totalVotes: snapshot.totalVotes,
      voterCount: snapshot.voterCount
    });
  }

  private determineTimeoutWinner(
    scoreboard: Array<{
      sessionId: string;
      name: string;
      kills: number;
      deaths: number;
      team: number;
      health: number;
      connected: boolean;
    }>
  ): string {
    if (this.state.mode === "tdm") {
      if (this.state.redScore === this.state.blueScore) return "DRAW";
      return this.state.redScore > this.state.blueScore ? "RED TEAM" : "BLUE TEAM";
    }
    const leader = scoreboard[0];
    if (!leader) return "DRAW";
    if (scoreboard[1] && scoreboard[1].kills === leader.kills) return "DRAW";
    return leader.name;
  }

  private buildMatchEndPayload(): MatchEndPayload {
    return {
      winner: this.state.winner,
      reason: this.state.endReason as MatchEndReason,
      summary: this.state.matchSummary,
      mode: this.state.mode === "tdm" ? "tdm" : "ffa",
      redScore: this.state.redScore,
      blueScore: this.state.blueScore,
      finalScoreboard: Array.from(this.state.finalScoreboard).map((entry) => ({
        sessionId: entry.sessionId,
        name: entry.name,
        kills: entry.kills,
        deaths: entry.deaths,
        team: entry.team,
        health: entry.health,
        connected: entry.connected
      }))
    };
  }

}
