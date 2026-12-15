import { randomBytes, randomInt } from "node:crypto";
import { Room, type Client } from "@colyseus/core";
import { ArraySchema, MapSchema, Schema, defineTypes } from "@colyseus/schema";
import { ARENA, ARENA_MAP_IDS, MATCH, MOVEMENT, WEAPONS, clamp, isArenaMapId, type ArenaMapId, type MatchEndReason, type MatchPhase, type WeaponId } from "../../shared/gameConfig.js";
import { neutralMovementInput, parseMovementInput, simulateMovementStep, type MovementInput } from "../../shared/movement.js";
import { directionFromYawPitch, rayAabbIntersection, raySphereIntersection } from "../../shared/combat.js";
import { getArenaBlockers, getArenaSpawnCandidates, isPlayerPositionBlocked, type ArenaAabb, type ArenaSpawn } from "../../shared/arenaGeometry.js";
import { findPrivateRoom, registerPrivateRoom, removePrivateRoom, updatePrivateRoomMap } from "./inviteCodes.js";

const SHUTDOWN_DRAIN_MS = 8_000;
import { allowWithinRollingWindow, createSeededRandom, hashShotSeed, PlayerHistoryBuffer, validateShotTimestamp, type HistoricalPlayerSnapshot } from "./lagCompensation.js";
import { chooseMapFromVotes, MapRotation, MapVoteSession } from "./mapVoting.js";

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

class MapVoteOptionState extends Schema {
  declare votes: number;
  declare rotationRank: number;
  constructor() { super(); this.votes = 0; this.rotationRank = 0; }
}
defineTypes(MapVoteOptionState, { votes: "number", rotationRank: "number" });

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
  declare mapVoteOptions: MapSchema<MapVoteOptionState>;
  declare mapVoteSeconds: number;
  declare recentMaps: ArraySchema<string>;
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
    this.mapVoteOptions = new MapSchema<MapVoteOptionState>();
    this.mapVoteSeconds = 0;
    this.recentMaps = new ArraySchema<string>();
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
  mapVoteOptions: { map: MapVoteOptionState },
  mapVoteSeconds: "number",
  recentMaps: ["string"],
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
  private serverTick = 0;
  private readonly reloading = new Set<string>();
  private readonly pendingRespawns = new Map<string, number>();
  private readonly reloadTimers = new Map<string, any>();
  private blockers: readonly ArenaAabb[] = getArenaBlockers("industrial");
  private scoreLimit: number = ARENA.scoreLimit;
  private matchSeconds: number = ARENA.matchSeconds;
  private readonly mapVoteDurationMs = 15_000;
  private readonly mapVoteSession = new MapVoteSession();
  private mapRotation!: MapRotation;
  private mapVoteEndsAt = 0;
  private startAt = 0;
  private matchEndsAt = 0;
  private spawnSequence = 0;
  private readonly spawnSequenceByTeam: [number, number] = [0, 0];
  private privateRoom = false;
  private hostSessionId: string | null = null;
  private shuttingDown = false;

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
    this.state.mapId = isArenaMapId(options?.mapId) ? options.mapId : "industrial";
    this.blockers = getArenaBlockers(this.state.mapId as ArenaMapId);
    this.mapRotation = new MapRotation(this.state.mapId as ArenaMapId);
    this.state.recentMaps.push(this.state.mapId);
    await this.setMetadata({ mode: this.state.mode, mapId: this.state.mapId });
    this.maxClients = clampInteger(settings.maxPlayers, 2, ARENA.maxPlayers, ARENA.maxPlayers);
    this.scoreLimit = clampInteger(settings.scoreLimit, 5, 50, ARENA.scoreLimit);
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
        mapId: this.state.mapId as ArenaMapId,
        maxPlayers: this.maxClients,
        scoreLimit: this.scoreLimit,
        matchSeconds: this.matchSeconds
      });
    }
    this.onMessage("input", (client, payload: MovementInputPayload) => {
      this.handleInput(client, payload);
    });
    this.onMessage("shoot", (client, payload: unknown) => {
      this.handleShoot(client, payload);
    });
    this.onMessage("reload", (client) => {
      this.handleReload(client);
    });
    this.onMessage("equip", (client, payload: unknown) => {
      this.handleEquip(client, payload);
    });
    this.onMessage("mapVote", (client, payload: unknown) => {
      this.handleMapVote(client, payload);
    });

    this.clock.setInterval(() => this.simulateMovementTick(), 1000 / MOVEMENT.tickRate);
    this.clock.setInterval(() => this.tickMatch(), 100);
  }


  onAuth(client: Client, options: any): boolean | Promise<boolean> {
    return this.authorizeJoin(client, options);
  }

  private async authorizeJoin(
    client: Client,
    options: { inviteCode?: string }
  ): Promise<boolean> {
    const existingPlayer = this.state.players.get(client.sessionId);
    if (!this.canAcceptJoin(client)) return false;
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
    return code.length === 6
      && code === this.state.inviteCode
      && registered?.roomId === this.roomId;
  }

  onJoin(client: Client, options: { name?: string }): void {
    if ((this.state.phase === "finished" && this.state.mapVoteSeconds <= 0) || this.shuttingDown) return;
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
    this.lifeGeneration.set(client.sessionId, 0);
    player.serverTick = this.serverTick;
    this.lastReceivedInputSequence.set(client.sessionId, 0);
    this.activeInputs.set(client.sessionId, neutralMovementInput(0, player.yaw));
    this.lastInputAt.set(client.sessionId, Date.now());
    this.jumpWasDown.set(client.sessionId, false);
    this.capturePlayerHistory(Date.now());
    if (this.state.phase === "finished" && this.state.mapVoteSeconds > 0) {
      this.mapVoteSession.addPlayer(client.sessionId);
      this.sendMapVoteSnapshot(client);
      this.broadcastMapVoteUpdate();
    }
    if (this.state.phase === "waiting") this.startMatchCountdown();
    client.send("joined", { sessionId: client.sessionId, team });
    this.broadcast("feed", { text: player.name + " entered the arena", kind: "join" });
  }

  onBeforeShutdown(): void {
    const summary = this.createMatchSummary();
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
    this.clock.clear();
    this.playerHistory.clear();
    this.lifeGeneration.clear();
    this.lastShotAt.clear();
    this.lastShotSequence.clear();
    this.lastInputAt.clear();
    this.lastReceivedInputSequence.clear();
    this.activeInputs.clear();
    this.jumpWasDown.clear();
    this.reloading.clear();
    for (const timer of this.reloadTimers.values()) timer?.clear?.();
    this.reloadTimers.clear();
    this.pendingRespawns.clear();
    this.combatMessageWindows.clear();
    this.mapVoteSession.reset();
    try {
      await removePrivateRoom(this.roomId);
    } catch {
      // Disposal must still release timers and per-session state if presence is unavailable.
    }
  }

  onDrop(client: Client): void {
    const player = this.state.players.get(client.sessionId);
    if (player) {
      player.connected = false;
      this.activeInputs.set(client.sessionId, neutralMovementInput(player.lastProcessedInput, player.yaw));
      this.lastInputAt.set(client.sessionId, 0);
      this.jumpWasDown.set(client.sessionId, false);
      player.jumpHeld = false;
      player.vx = 0; player.vy = 0; player.vz = 0;
      this.broadcast("feed", { text: player.name + " connection interrupted · reconnecting", kind: "leave" });
    }
    void this.allowReconnection(client, MATCH.reconnectWindowSeconds).catch(() => undefined);
  }

  onReconnect(client: Client): void {
    const player = this.state.players.get(client.sessionId);
    if (player) {
      player.connected = true;
      this.activeInputs.set(client.sessionId, neutralMovementInput(player.lastProcessedInput, player.yaw));
      this.lastInputAt.set(client.sessionId, 0);
      this.jumpWasDown.set(client.sessionId, false);
      player.jumpHeld = false;
      this.broadcast("feed", { text: player.name + " reconnected", kind: "join" });
      if (this.state.phase === "finished") {
        client.send("matchEnd", this.buildMatchEndPayload());
        if (this.state.mapVoteSeconds > 0) this.sendMapVoteSnapshot(client);
      }
    }
  }

  onLeave(client: Client): void {
    const player = this.state.players.get(client.sessionId);
    if (player) {
      this.broadcast("feed", { text: player.name + " left the arena", kind: "leave" });
    }
    this.state.players.delete(client.sessionId);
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
    const removedVote = this.mapVoteSession.removePlayer(client.sessionId);
    if (removedVote) {
      const option = this.state.mapVoteOptions.get(removedVote);
      if (option) option.votes = this.mapVoteSession.getCount(removedVote);
    }
    if (this.state.mapVoteSeconds > 0) this.broadcastMapVoteUpdate();
  }

  private consumeCombatMessage(sessionId: string, now: number): boolean {
    const timestamps = this.combatMessageWindows.get(sessionId) ?? [];
    const allowed = allowWithinRollingWindow(timestamps, now);
    if (allowed) this.combatMessageWindows.set(sessionId, timestamps);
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

  private cleanName(value: unknown): string {
    if (typeof value !== "string") return "Rookie";
    const cleaned = value.replace(/[^a-zA-Z0-9 _-]/g, "").trim().slice(0, 16);
    return cleaned || "Rookie";
  }

  protected canAcceptJoin(client: Client): boolean {
    const existingPlayer = this.state.players.get(client.sessionId);
    if (this.shuttingDown) return false;
    if (this.state.phase === "finished" && this.state.mapVoteSeconds <= 0) return Boolean(existingPlayer && !existingPlayer.connected);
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
    return true;
  }

  private tickMatch(): void {
    if (this.shuttingDown) return;
    const now = Date.now();
    if (this.state.phase === "finished" && this.state.mapVoteSeconds > 0) {
      const remaining = Math.max(0, Math.ceil((this.mapVoteEndsAt - now) / 1000));
      if (remaining !== this.state.mapVoteSeconds) {
        this.state.mapVoteSeconds = remaining;
        this.broadcastMapVoteUpdate();
      }
      if (remaining === 0) this.resolveMapVote();
      return;
    }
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
      this.capturePlayerHistory(now);
      this.broadcast("respawn", { sessionId });
    }
  }



  private handleInput(client: Client, payload: MovementInputPayload): void {
    const player = this.state.players.get(client.sessionId);
    if (!player || this.state.phase !== "live" || this.shuttingDown) return;
    const input = parseMovementInput(payload);
    if (!input) return;
    const previousSequence = this.lastReceivedInputSequence.get(client.sessionId) ?? 0;
    if (input.sequence <= previousSequence) return;
    if (input.sequence - previousSequence > MOVEMENT.maxSequenceGap) return;
    this.lastReceivedInputSequence.set(client.sessionId, input.sequence);
    this.activeInputs.set(client.sessionId, input);
    this.lastInputAt.set(client.sessionId, Date.now());
  }

  private simulateMovementTick(): void {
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
  }

  private handleEquip(client: Client, payload: unknown): void {
    if (this.state.phase !== "live" || this.shuttingDown) return;
    const now = Date.now();
    if (!this.consumeCombatMessage(client.sessionId, now)) return;
    const player = this.state.players.get(client.sessionId);
    if (!player || this.state.phase !== "live" || player.health <= 0 || this.reloading.has(client.sessionId)) return;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
    const requested = (payload as EquipPayload).weaponId;
    if (typeof requested !== "string" || !Object.prototype.hasOwnProperty.call(WEAPONS, requested)) return;
    const weaponId = requested as WeaponId;
    if (player.weaponId === weaponId) return;
    player.weaponId = weaponId;
    player.ammo = player.ammoByWeapon.get(weaponId) ?? WEAPONS[weaponId].magazine;
    client.send("equipped", { weaponId });
    this.broadcast("feed", { text: player.name + " equipped " + WEAPONS[weaponId].label, kind: "weapon" });
  }

  private handleShoot(client: Client, payload: unknown): void {
    if (this.state.phase !== "live" || this.shuttingDown) return;
    const now = Date.now();
    if (!this.consumeCombatMessage(client.sessionId, now)) return;
    const shooter = this.state.players.get(client.sessionId);
    if (!shooter || this.state.phase !== "live" || shooter.health <= 0 || this.reloading.has(client.sessionId)) return;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;

    const aim = payload as AimPayload;
    const sequence = aim.sequence;
    if (typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence <= 0) return;
    const previousSequence = this.lastShotSequence.get(client.sessionId) ?? 0;
    if (sequence <= previousSequence) return;
    this.lastShotSequence.set(client.sessionId, sequence);

    const yaw = aim.yaw;
    const pitch = aim.pitch;
    if (typeof yaw !== "number" || typeof pitch !== "number"
      || !Number.isFinite(yaw) || !Number.isFinite(pitch)
      || Math.abs(yaw) > 1_000_000 || pitch < -1.38 || pitch > 1.38) return;
    const shotTimestamp = validateShotTimestamp(aim.clientTimestamp, now);
    if (shotTimestamp === null) return;

    this.capturePlayerHistory(now);
    const shooterSnapshot = this.playerHistory.get(client.sessionId)?.getAt(shotTimestamp);
    const shooterLife = this.lifeGeneration.get(client.sessionId) ?? 0;
    if (!shooterSnapshot || !shooterSnapshot.alive || shooterSnapshot.lifeId !== shooterLife) return;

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
    let totalDamage = 0;
    let killed = false;
    for (const [target, requestedDamage] of damageByTarget) {
      if (this.state.phase !== "live") break;
      const actualDamage = Math.min(target.health, requestedDamage);
      target.health = Math.max(0, target.health - requestedDamage);
      totalDamage += actualDamage;
      const victimClient = this.clients.find((candidate) => candidate.sessionId === target.sessionId);
      victimClient?.send("damage", {
        damage: actualDamage,
        origin: { x: shooterSnapshot.x, y: shooterSnapshot.y, z: shooterSnapshot.z }
      });
      if (target.health === 0) {
        killed = true;
        this.registerKill(shooter, target, weapon.label);
      }
    }
    this.capturePlayerHistory(Date.now());
    if (totalDamage > 0) client.send("hit", { damage: totalDamage, killed });
  }
  private registerKill(shooter: PlayerState, target: PlayerState, weaponLabel: string): void {
    if (this.state.phase !== "live") return;
    shooter.kills += 1;
    target.deaths += 1;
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
    if (!player || this.state.phase !== "live" || player.health <= 0 || this.reloading.has(client.sessionId)) return;
    const weapon = WEAPONS[player.weaponId as WeaponId] ?? WEAPONS.assaultRifle;
    if (player.ammo === weapon.magazine) return;

    this.clearReloadTimer(client.sessionId);
    this.reloading.add(client.sessionId);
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
    this.state.mapVoteSeconds = Math.ceil(this.mapVoteDurationMs / 1000);
    this.mapVoteEndsAt = now + this.mapVoteDurationMs;
    this.mapVoteSession.start(ARENA_MAP_IDS, Array.from(this.state.players.keys()));
    this.state.mapVoteOptions.clear();
    this.mapRotation.getRotationOrder(ARENA_MAP_IDS).forEach((mapId, rotationRank) => {
      const option = new MapVoteOptionState();
      option.rotationRank = rotationRank;
      this.state.mapVoteOptions.set(mapId, option);
    });
    this.broadcast("matchEnd", this.buildMatchEndPayload());
    this.broadcastMapVoteUpdate();
    this.clock.setTimeout(() => {
      if (this.state.phase === "finished") void this.disconnect();
    }, MATCH.postMatchRoomLifetimeMs);
  }

  private handleMapVote(client: Client, payload: unknown): void {
    if (this.state.phase !== "finished" || this.state.mapVoteSeconds <= 0) {
      client.send("mapVoteRejected", { reason: "Voting is closed." });
      return;
    }
    const player = this.state.players.get(client.sessionId);
    if (!player || !player.connected) {
      client.send("mapVoteRejected", { reason: "You are not an active voter." });
      return;
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      client.send("mapVoteRejected", { reason: "Invalid map vote." });
      return;
    }
    const requestedMapId = (payload as { mapId?: unknown }).mapId;
    if (!isArenaMapId(requestedMapId) || !this.state.mapVoteOptions.has(requestedMapId)) {
      client.send("mapVoteRejected", { reason: "That map is not available in this vote." });
      return;
    }
    const result = this.mapVoteSession.castVote(client.sessionId, requestedMapId);
    if (!result.accepted) {
      const reason = result.reason === "already-voted" ? "You have already voted. Votes cannot be changed."
        : result.reason === "not-eligible" ? "You are not eligible for this vote."
        : "That map is not available in this vote.";
      client.send("mapVoteRejected", { reason, mapId: this.mapVoteSession.getVote(client.sessionId) });
      return;
    }
    const option = this.state.mapVoteOptions.get(requestedMapId);
    if (option) option.votes = this.mapVoteSession.getCount(requestedMapId);
    client.send("mapVoteAccepted", { mapId: requestedMapId });
    this.broadcastMapVoteUpdate();
  }

  private createMapVoteSnapshot() {
    return {
      options: Array.from(this.state.mapVoteOptions.entries()).map(([mapId, option]) => ({
        mapId: mapId as ArenaMapId, votes: option.votes, rotationRank: option.rotationRank
      })),
      secondsRemaining: this.state.mapVoteSeconds,
      votesCast: this.mapVoteSession.getVotesCast(),
      eligibleVoters: this.state.players.size,
      recentMaps: Array.from(this.state.recentMaps) as ArenaMapId[]
    };
  }

  private sendMapVoteSnapshot(client: Client): void {
    if (this.state.mapVoteSeconds <= 0) return;
    client.send("mapVoteUpdate", this.createMapVoteSnapshot());
    const currentVote = this.mapVoteSession.getVote(client.sessionId);
    if (currentVote) client.send("mapVoteAccepted", { mapId: currentVote, restored: true });
  }

  private broadcastMapVoteUpdate(): void {
    if (this.state.mapVoteSeconds > 0) this.broadcast("mapVoteUpdate", this.createMapVoteSnapshot());
  }

  private resolveMapVote(): void {
    if (this.state.phase !== "finished" || this.state.mapVoteSeconds > 0) return;
    if (this.state.players.size === 0) {
      this.mapVoteSession.reset();
      this.state.mapVoteOptions.clear();
      return;
    }
    const options = Array.from(this.state.mapVoteOptions.entries()).map(([mapId, option]) => ({
      mapId: mapId as ArenaMapId, votes: option.votes
    }));
    const previousMapId = this.state.mapId as ArenaMapId;
    const nextMapId = chooseMapFromVotes(options, this.mapRotation.getRotationOrder(ARENA_MAP_IDS), (max) => randomInt(max));
    this.state.mapId = nextMapId;
    this.blockers = getArenaBlockers(nextMapId);
    this.mapRotation.record(nextMapId);
    this.state.recentMaps.push(nextMapId);
    while (this.state.recentMaps.length > 5) this.state.recentMaps.shift();
    this.pendingRespawns.clear();
    this.reloading.clear();
    for (const timer of this.reloadTimers.values()) timer?.clear?.();
    this.reloadTimers.clear();
    while (this.state.finalScoreboard.length > 0) this.state.finalScoreboard.pop();
    this.state.winner = ""; this.state.endReason = ""; this.state.matchSummary = "";
    this.state.startedAt = 0; this.state.finishedAt = 0;
    this.state.remainingSeconds = this.matchSeconds;
    this.state.redScore = 0; this.state.blueScore = 0; this.state.phaseEndsAt = 0;
    this.startAt = 0; this.matchEndsAt = 0;
    this.spawnSequence = 0; this.spawnSequenceByTeam[0] = 0; this.spawnSequenceByTeam[1] = 0;
    for (const player of this.state.players.values()) player.health = 0;
    const now = Date.now();
    let ordinal = 0;
    for (const player of this.state.players.values()) {
      const candidates = getArenaSpawnCandidates(nextMapId, this.state.mode === "tdm" ? "tdm" : "ffa", player.team);
      const spawn = this.findSafeSpawn(player.team, player.sessionId) ?? candidates[ordinal % Math.max(1, candidates.length)];
      if (spawn) { player.x = spawn.x; player.y = MOVEMENT.groundY; player.z = spawn.z; player.yaw = Math.atan2(spawn.x, spawn.z); }
      player.vx = 0; player.vy = 0; player.vz = 0; player.grounded = true; player.jumpHeld = false;
      player.health = 100; player.kills = 0; player.deaths = 0; player.spawnProtectionUntil = now + MATCH.spawnProtectionMs;
      for (const [weaponId, config] of Object.entries(WEAPONS)) player.ammoByWeapon.set(weaponId, config.magazine);
      const equippedWeapon = player.weaponId as WeaponId;
      player.ammo = WEAPONS[equippedWeapon]?.magazine ?? WEAPONS.assaultRifle.magazine;
      player.ammoByWeapon.set(equippedWeapon, player.ammo);
      player.lastProcessedInput = this.lastReceivedInputSequence.get(player.sessionId) ?? player.lastProcessedInput;
      player.serverTick = this.serverTick;
      this.lifeGeneration.set(player.sessionId, (this.lifeGeneration.get(player.sessionId) ?? 0) + 1);
      this.activeInputs.set(player.sessionId, neutralMovementInput(player.lastProcessedInput, player.yaw));
      this.lastInputAt.set(player.sessionId, now); this.jumpWasDown.set(player.sessionId, false);
      this.lastShotAt.delete(player.sessionId); this.lastShotSequence.delete(player.sessionId);
      this.combatMessageWindows.delete(player.sessionId);
      ordinal += 1;
    }
    this.mapVoteSession.reset(); this.state.mapVoteOptions.clear(); this.state.mapVoteSeconds = 0; this.mapVoteEndsAt = 0;
    this.state.phase = "waiting";
    this.capturePlayerHistory(now);
    void this.setMetadata({ mode: this.state.mode, mapId: nextMapId }).catch(() => undefined);
    if (this.state.inviteCode) void updatePrivateRoomMap(this.roomId, nextMapId).catch(() => undefined);
    this.startMatchCountdown();
    this.broadcast("mapSelected", { mapId: nextMapId, previousMapId, recentMaps: Array.from(this.state.recentMaps) });
    this.broadcast("feed", { text: "Next deployment: " + nextMapId, kind: "map" });
  }

  private broadcastMapVoteUpdate(): void {
    if (this.state.mapVoteSeconds > 0) this.broadcast("mapVoteUpdate", this.createMapVoteSnapshot());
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
