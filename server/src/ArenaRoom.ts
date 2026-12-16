import { randomBytes } from "node:crypto";
import { Room, type Client } from "@colyseus/core";
import { MapSchema, Schema, StateView, defineTypes, type as schemaType, view } from "@colyseus/schema";
import type { SpectatorSnapshot, SpectatorTarget } from "../../shared/spectator.js";
import { SpectatorHistoryBuffer, canReceiveLivePlayerEvent, canSpectatePlayer, createKillcamPayload } from "./SpectatorService.js";
import { ARENA, MOVEMENT, WEAPONS, clamp, type ArenaMapId, type WeaponId } from "../../shared/gameConfig.js";
import { neutralMovementInput, parseMovementInput, simulateMovementStep, type MovementInput } from "../../shared/movement.js";
import { directionFromYawPitch, rayAabbIntersection, raySphereIntersection } from "../../shared/combat.js";
import { getArenaBlockers, getArenaSpawn, type ArenaAabb } from "../../shared/arenaGeometry.js";
import { registerPrivateRoom, removePrivateRoom } from "./inviteCodes.js";

const SHUTDOWN_DRAIN_MS = 8_000;
import { createSeededRandom, hashShotSeed, PlayerHistoryBuffer, validateShotTimestamp, type HistoricalPlayerSnapshot } from "./lagCompensation.js";

class PlayerState extends Schema {
  @schemaType("string") sessionId = "";
  @schemaType("string") name = "Rookie";
  @view() @schemaType("number") x = 0;
  @view() @schemaType("number") y = 0.92;
  @view() @schemaType("number") z = 0;
  @view() @schemaType("number") yaw = 0;
  @view() @schemaType("number") vx = 0;
  @view() @schemaType("number") vy = 0;
  @view() @schemaType("number") vz = 0;
  @view() @schemaType("boolean") grounded = true;
  @view() @schemaType("boolean") jumpHeld = false;
  @view() @schemaType("number") lastProcessedInput = 0;
  @view() @schemaType("number") serverTick = 0;
  @view() @schemaType("number") health = 100;
  @schemaType("boolean") alive = true;
  @view() @schemaType("number") ammo = WEAPONS.assaultRifle.magazine;
  ammoByWeapon = new Map<string, number>();
  @view() @schemaType("string") weaponId = "assaultRifle";
  @schemaType("number") kills = 0;
  @schemaType("number") deaths = 0;
  @schemaType("number") team = 0;
  @schemaType("boolean") connected = true;
}

class ArenaState extends Schema {
  declare players: MapSchema<PlayerState>;
  declare mode: string;
  declare phase: string;
  declare remainingSeconds: number;
  declare redScore: number;
  declare blueScore: number;
  declare inviteCode: string;
  declare maxPlayers: number;
  declare scoreLimit: number;
  declare mapId: string;

  constructor() {
    super();
    this.players = new MapSchema<PlayerState>();
    this.mode = "ffa";
    this.phase = "live";
    this.remainingSeconds = ARENA.matchSeconds;
    this.redScore = 0;
    this.blueScore = 0;
    this.inviteCode = "";
    this.maxPlayers = ARENA.maxPlayers;
    this.scoreLimit = ARENA.scoreLimit;
    this.mapId = "industrial";
  }
}

defineTypes(ArenaState, {
  players: { map: PlayerState },
  mode: "string",
  phase: "string",
  remainingSeconds: "number",
  redScore: "number",
  blueScore: "number",
  inviteCode: "string",
  maxPlayers: "number",
  scoreLimit: "number",
  mapId: "string"
});

type MovementInputPayload = MovementInput;
type AimPayload = { yaw?: unknown; pitch?: unknown; sequence?: unknown; clientTimestamp?: unknown };
type EquipPayload = { weaponId?: unknown };

export class ArenaRoom extends Room<{ state: ArenaState }> {
  state = new ArenaState();
  maxClients: number = ARENA.maxPlayers;
  maxMessagesPerSecond = 120;
  private readonly spreadSecret = randomBytes(16).toString("hex");
  private readonly lastShotAt = new Map<string, number>();
  private readonly lastShotSequence = new Map<string, number>();
  private readonly playerHistory = new Map<string, PlayerHistoryBuffer>();
  private readonly spectatorHistory = new SpectatorHistoryBuffer();
  private readonly playerAim = new Map<string, { yaw: number; pitch: number }>();
  private readonly lastAimAt = new Map<string, number>();
  private readonly viewsBySession = new Map<string, StateView>();
  private readonly spectatorTargetByViewer = new Map<string, string>();
  private readonly spectatorRosterSentAt = new Map<string, number>();
  private readonly lifeGeneration = new Map<string, number>();
  private readonly combatMessageWindows = new Map<string, number[]>();
  private readonly lastInputAt = new Map<string, number>();
  private readonly lastReceivedInputSequence = new Map<string, number>();
  private readonly activeInputs = new Map<string, MovementInput>();
  private readonly jumpWasDown = new Map<string, boolean>();
  private serverTick = 0;
  private readonly reloading = new Set<string>();
  private blockers: readonly ArenaAabb[] = getArenaBlockers("industrial");
  private scoreLimit: number = ARENA.scoreLimit;
  private matchSeconds: number = ARENA.matchSeconds;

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
    this.state.mode = options?.mode === "tdm" ? "tdm" : "ffa";
    this.state.mapId = options?.mapId === "cargo" ? "cargo" : "industrial";
    this.blockers = getArenaBlockers(this.state.mapId as "industrial" | "cargo");
    await this.setMetadata({ mapId: this.state.mapId });
    this.maxClients = clampInteger(settings.maxPlayers, 2, ARENA.maxPlayers, ARENA.maxPlayers);
    this.scoreLimit = clampInteger(settings.scoreLimit, 5, 50, ARENA.scoreLimit);
    this.matchSeconds = clampInteger(settings.matchMinutes, 3, 15, 5) * 60;
    this.state.maxPlayers = this.maxClients;
    this.state.scoreLimit = this.scoreLimit;
    this.state.remainingSeconds = this.matchSeconds;
    if (options?.privateRoom === true) {
      this.state.inviteCode = await registerPrivateRoom({
        roomId: this.roomId,
        mode: this.state.mode as "ffa" | "tdm",
        mapId: this.state.mapId as "industrial" | "cargo",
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
    this.onMessage("aim", (client, payload: unknown) => {
      this.handleAim(client, payload);
    });
    this.onMessage("spectator:select", (client, payload: unknown) => {
      this.handleSpectatorSelect(client, payload);
    });

    this.clock.setInterval(() => this.simulateMovementTick(), 1000 / MOVEMENT.tickRate);
    this.clock.setInterval(() => this.updateSpectatorFeeds(), 100);

    this.clock.setInterval(() => {
      if (this.state.phase !== "live") return;
      this.state.remainingSeconds = Math.max(0, this.state.remainingSeconds - 1);
      let winnerName: string | null = null;
      if (this.state.mode === "tdm") {
        if (this.state.redScore >= this.scoreLimit) winnerName = "RED TEAM";
        else if (this.state.blueScore >= this.scoreLimit) winnerName = "BLUE TEAM";
      } else {
        const winner = Array.from(this.state.players.values()).find(
          (player) => player.kills >= this.scoreLimit
        );
        winnerName = winner?.name ?? null;
      }
      if (this.state.remainingSeconds === 0 && !winnerName) {
        if (this.state.mode === "tdm") {
          winnerName = this.state.redScore === this.state.blueScore
            ? "DRAW"
            : this.state.redScore > this.state.blueScore ? "RED TEAM" : "BLUE TEAM";
        } else {
          const leader = Array.from(this.state.players.values())
            .sort((a, b) => b.kills - a.kills)[0];
          winnerName = leader?.name ?? "No winner";
        }
      }
      if (winnerName) {
        this.state.phase = "finished";
        this.spectatorTargetByViewer.clear();
        this.syncPlayerVisibility();
        this.broadcast("matchEnd", { winner: winnerName });
      }
    }, 1000);
  }

  onJoin(client: Client, options: { name?: string }): void {
    const player = new PlayerState();
    const ordinal = this.state.players.size;
    const team = ordinal % 2;
    const spawn = this.getSpawn(ordinal, team);
    player.sessionId = client.sessionId;
    player.name = this.cleanName(options?.name);
    player.x = spawn.x;
    player.y = 0.92;
    player.z = spawn.z;
    player.yaw = Math.atan2(spawn.x, spawn.z);
    player.team = team;
    player.connected = true;
    for (const [weaponId, config] of Object.entries(WEAPONS)) {
      player.ammoByWeapon.set(weaponId, config.magazine);
    }
    this.state.players.set(client.sessionId, player);
    const playerView = new StateView();
    client.view = playerView;
    this.viewsBySession.set(client.sessionId, playerView);
    this.playerAim.set(client.sessionId, { yaw: player.yaw, pitch: 0 });
    this.syncPlayerVisibility();
    this.lifeGeneration.set(client.sessionId, 0);
    player.serverTick = this.serverTick;
    this.lastReceivedInputSequence.set(client.sessionId, 0);
    this.activeInputs.set(client.sessionId, neutralMovementInput(0, player.yaw));
    this.lastInputAt.set(client.sessionId, Date.now());
    this.jumpWasDown.set(client.sessionId, false);
    this.capturePlayerHistory(Date.now());
    client.send("joined", { sessionId: client.sessionId });
    this.sendVisiblePlayerEvent("feed", { text: player.name + " entered the arena", kind: "join" }, player);
  }

  onBeforeShutdown(): void {
    const summary = this.createMatchSummary();
    this.state.phase = "shutting-down";
    this.broadcast("server-shutdown", {
      message: "The game server is restarting. This match is closing shortly.",
      summary
    });
    this.clock.setTimeout(() => {
      void this.disconnect();
    }, SHUTDOWN_DRAIN_MS);
  }

  async onDispose(): Promise<void> {
    await removePrivateRoom(this.roomId);
    this.playerHistory.clear();
    this.spectatorHistory.clear();
    this.playerAim.clear();
    this.lastAimAt.clear();
    this.viewsBySession.clear();
    this.spectatorTargetByViewer.clear();
    this.spectatorRosterSentAt.clear();
    this.lifeGeneration.clear();
    this.lastShotAt.clear();
    this.lastShotSequence.clear();
    this.lastInputAt.clear();
    this.lastReceivedInputSequence.clear();
    this.activeInputs.clear();
    this.jumpWasDown.clear();
    this.reloading.clear();
    this.combatMessageWindows.clear();
  }

  onDrop(client: Client): void {
    const player = this.state.players.get(client.sessionId);
    if (player) {
      player.connected = false;
      this.activeInputs.set(client.sessionId, neutralMovementInput(player.lastProcessedInput, player.yaw));
      this.lastInputAt.set(client.sessionId, 0);
      this.jumpWasDown.set(client.sessionId, false);
      player.jumpHeld = false;
      this.sendVisiblePlayerEvent("feed", { text: player.name + " connection interrupted · reconnecting", kind: "leave" }, player);
      this.refreshAllSpectatorRosters();
    }
    void this.allowReconnection(client, 25).catch(() => undefined);
  }

  onReconnect(client: Client): void {
    const player = this.state.players.get(client.sessionId);
    if (player) {
      player.connected = true;
      const playerView = this.viewsBySession.get(client.sessionId) ?? new StateView();
      client.view = playerView;
      this.viewsBySession.set(client.sessionId, playerView);
      this.activeInputs.set(client.sessionId, neutralMovementInput(player.lastProcessedInput, player.yaw));
      this.lastInputAt.set(client.sessionId, 0);
      this.sendVisiblePlayerEvent("feed", { text: player.name + " reconnected", kind: "join" }, player);
      this.syncPlayerVisibility();
      this.refreshAllSpectatorRosters(true);
    }
  }

  onLeave(client: Client): void {
    const player = this.state.players.get(client.sessionId);
    if (player) {
      this.sendVisiblePlayerEvent("feed", { text: player.name + " left the arena", kind: "leave" }, player);
    }
    if (player) {
      for (const view of this.viewsBySession.values()) {
        if (view.has(player)) view.remove(player);
      }
    }
    this.viewsBySession.delete(client.sessionId);
    this.spectatorTargetByViewer.delete(client.sessionId);
    for (const [viewerId, targetId] of this.spectatorTargetByViewer) {
      if (targetId === client.sessionId) this.spectatorTargetByViewer.delete(viewerId);
    }
    this.playerAim.delete(client.sessionId);
    this.lastAimAt.delete(client.sessionId);
    this.spectatorRosterSentAt.delete(client.sessionId);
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
    this.spectatorHistory.remove(client.sessionId);
    this.syncPlayerVisibility();
    this.refreshAllSpectatorRosters();
  }

  private consumeCombatMessage(sessionId: string, now: number): boolean {
    const timestamps = this.combatMessageWindows.get(sessionId) ?? [];
    while (timestamps.length > 0 && now - timestamps[0]! >= 1000) timestamps.shift();
    if (timestamps.length >= 30) return false;
    timestamps.push(now);
    this.combatMessageWindows.set(sessionId, timestamps);
    return true;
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
      const aim = this.playerAim.get(player.sessionId) ?? { yaw: player.yaw, pitch: 0 };
      this.spectatorHistory.record({
        timestamp,
        sessionId: player.sessionId,
        name: player.name,
        x: player.x, y: player.y, z: player.z,
        yaw: aim.yaw, pitch: aim.pitch,
        team: player.team,
        weaponId: player.weaponId as WeaponId,
        alive: player.health > 0,
        serverTick: this.serverTick,
        lifeId: this.lifeGeneration.get(player.sessionId) ?? 0
      });
    }
  }

  private createMatchSummary() {
    const scoreboard = Array.from(this.state.players.values()).map((player) => ({
      sessionId: player.sessionId,
      name: player.name,
      kills: player.kills,
      deaths: player.deaths,
      health: -1,
      alive: player.alive,
      team: player.team,
      connected: player.connected
    }));
    scoreboard.sort((a, b) =>
      b.kills - a.kills || a.deaths - b.deaths || a.name.localeCompare(b.name)
    );

    let winner = "No winner";
    if (this.state.mode === "tdm") {
      winner = this.state.redScore === this.state.blueScore
        ? "DRAW"
        : this.state.redScore > this.state.blueScore ? "RED TEAM" : "BLUE TEAM";
    } else {
      winner = scoreboard[0]?.name ?? "No winner";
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

  private sendVisiblePlayerEvent(eventName: string, payload: unknown, subject: PlayerState): void {
    for (const client of this.clients) {
      const viewer = this.state.players.get(client.sessionId);
      if (!viewer || canReceiveLivePlayerEvent(viewer, subject, this.state.mode, this.state.phase)) {
        client.send(eventName, payload);
      }
    }
  }

  private handleAim(client: Client, payload: unknown): void {
    const now = Date.now();
    const player = this.state.players.get(client.sessionId);
    if (!player || this.state.phase !== "live" || player.health <= 0) return;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
    const aim = payload as AimPayload;
    if (typeof aim.yaw !== "number" || typeof aim.pitch !== "number"
      || !Number.isFinite(aim.yaw) || !Number.isFinite(aim.pitch)
      || Math.abs(aim.yaw) > 1_000_000 || aim.pitch < -1.38 || aim.pitch > 1.38) return;
    if (now - (this.lastAimAt.get(client.sessionId) ?? 0) < 30) return;
    this.lastAimAt.set(client.sessionId, now);
    this.playerAim.set(client.sessionId, {
      yaw: Math.atan2(Math.sin(aim.yaw), Math.cos(aim.yaw)),
      pitch: aim.pitch
    });
  }

  private syncPlayerVisibility(): void {
    for (const viewer of this.state.players.values()) {
      const view = this.viewsBySession.get(viewer.sessionId);
      if (!view) continue;
      for (const target of this.state.players.values()) {
        const visible = this.state.phase === "finished"
          || viewer.health > 0
          || viewer.sessionId === target.sessionId
          || (this.state.mode === "tdm" && viewer.team === target.team);
        if (visible && !view.has(target)) view.add(target);
        else if (!visible && view.has(target)) view.remove(target);
      }
    }
  }

  private getSpectatorTargets(viewer: PlayerState): SpectatorTarget[] {
    if (this.state.mode !== "tdm" || this.state.phase !== "live" || viewer.health > 0) return [];
    return Array.from(this.state.players.values())
      .filter((target) => canSpectatePlayer(viewer, target, this.state.mode, this.state.phase))
      .map((target) => ({ sessionId: target.sessionId, name: target.name, team: target.team }));
  }

  private refreshSpectatorRoster(viewerSessionId: string, forceSelection = false): void {
    const viewer = this.state.players.get(viewerSessionId);
    const client = this.clients.find((candidate) => candidate.sessionId === viewerSessionId);
    if (!viewer || !client) return;
    const targets = this.getSpectatorTargets(viewer);
    client.send("spectator:roster", { targets });
    this.spectatorRosterSentAt.set(viewerSessionId, Date.now());
    const selectedId = this.spectatorTargetByViewer.get(viewerSessionId);
    const selected = targets.find((target) => target.sessionId === selectedId);
    if (selected) {
      if (forceSelection) client.send("spectator:selected", { target: selected });
      return;
    }
    this.spectatorTargetByViewer.delete(viewerSessionId);
    const next = targets[0] ?? null;
    if (next) this.spectatorTargetByViewer.set(viewerSessionId, next.sessionId);
    client.send("spectator:selected", { target: next });
  }

  private refreshAllSpectatorRosters(forceSelection = false): void {
    for (const viewer of this.state.players.values()) {
      if (viewer.health <= 0) this.refreshSpectatorRoster(viewer.sessionId, forceSelection);
    }
  }

  private handleSpectatorSelect(client: Client, payload: unknown): void {
    const viewer = this.state.players.get(client.sessionId);
    if (!viewer || !payload || typeof payload !== "object" || Array.isArray(payload)) return;
    const targetSessionId = (payload as { targetSessionId?: unknown }).targetSessionId;
    if (typeof targetSessionId !== "string" || targetSessionId.length > 64) return;
    const target = this.state.players.get(targetSessionId);
    if (!target || !canSpectatePlayer(viewer, target, this.state.mode, this.state.phase)) {
      client.send("spectator:selectionRejected", { targetSessionId });
      this.refreshSpectatorRoster(client.sessionId);
      return;
    }
    this.spectatorTargetByViewer.set(client.sessionId, target.sessionId);
    client.send("spectator:selected", {
      target: { sessionId: target.sessionId, name: target.name, team: target.team }
    });
  }

  private updateSpectatorFeeds(): void {
    if (this.state.phase !== "live") return;
    const now = Date.now();
    for (const [viewerSessionId, targetSessionId] of this.spectatorTargetByViewer) {
      const viewer = this.state.players.get(viewerSessionId);
      const target = this.state.players.get(targetSessionId);
      const client = this.clients.find((candidate) => candidate.sessionId === viewerSessionId);
      if (!viewer || viewer.health > 0 || !client) {
        this.spectatorTargetByViewer.delete(viewerSessionId);
        continue;
      }
      if (!target || !canSpectatePlayer(viewer, target, this.state.mode, this.state.phase)) {
        this.spectatorTargetByViewer.delete(viewerSessionId);
        this.refreshSpectatorRoster(viewerSessionId);
        continue;
      }
      const aim = this.playerAim.get(target.sessionId) ?? { yaw: target.yaw, pitch: 0 };
      const frame: SpectatorSnapshot = {
        timestamp: now,
        sessionId: target.sessionId,
        name: target.name,
        x: target.x, y: target.y, z: target.z,
        yaw: aim.yaw, pitch: aim.pitch,
        team: target.team,
        weaponId: target.weaponId as WeaponId,
        alive: target.health > 0,
        serverTick: this.serverTick,
        lifeId: this.lifeGeneration.get(target.sessionId) ?? 0
      };
      client.send("spectator:frame", frame);
    }
    for (const viewer of this.state.players.values()) {
      if (viewer.health <= 0 && now - (this.spectatorRosterSentAt.get(viewer.sessionId) ?? 0) >= 1_000) {
        this.refreshSpectatorRoster(viewer.sessionId);
      }
    }
  }

  private cleanName(value: unknown): string {
    if (typeof value !== "string") return "Rookie";
    const cleaned = value.replace(/[^a-zA-Z0-9 _-]/g, "").trim().slice(0, 16);
    return cleaned || "Rookie";
  }

  private getSpawn(ordinal: number, team = ordinal % 2): { x: number; z: number } {
    return getArenaSpawn(
      this.state.mapId as ArenaMapId,
      this.state.mode === "tdm" ? "tdm" : "ffa",
      ordinal,
      team
    );
  }

  private handleInput(client: Client, payload: MovementInputPayload): void {
    const player = this.state.players.get(client.sessionId);
    if (!player || this.state.phase !== "live") return;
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
    if (this.state.phase !== "live") return;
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
    this.sendVisiblePlayerEvent("feed", { text: player.name + " equipped " + WEAPONS[weaponId].label, kind: "weapon" }, player);
  }

  private handleShoot(client: Client, payload: unknown): void {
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
    const normalizedYaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
    this.playerAim.set(shooter.sessionId, { yaw: normalizedYaw, pitch });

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

    this.sendVisiblePlayerEvent("shot", {
      sessionId: shooter.sessionId,
      x: shooterSnapshot.x, y: shooterSnapshot.y, z: shooterSnapshot.z,
      yaw: normalizedYaw, pitch, weaponId: weapon.id, hit: damageByTarget.size > 0
    }, shooter);
    let totalDamage = 0;
    let killed = false;
    for (const [target, requestedDamage] of damageByTarget) {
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
        this.registerKill(shooter, target, weapon.label, actualDamage);
      }
    }
    this.capturePlayerHistory(Date.now());
    if (totalDamage > 0) client.send("hit", { damage: totalDamage, killed });
  }
  private registerKill(shooter: PlayerState, target: PlayerState, weaponLabel: string, damage: number): void {
    shooter.kills += 1;
    target.deaths += 1;
    target.alive = false;
    if (this.state.mode === "tdm") {
      if (shooter.team === 0) this.state.redScore += 1;
      else this.state.blueScore += 1;
    }
    this.sendVisiblePlayerEvent("feed", { attacker: shooter.name, victim: target.name, weapon: weaponLabel, kind: "kill" }, shooter);
    const now = Date.now();
    const victimClient = this.clients.find((candidate) => candidate.sessionId === target.sessionId);
    const killcam = createKillcamPayload({
      history: this.spectatorHistory,
      attacker: shooter,
      attackerLifeId: this.lifeGeneration.get(shooter.sessionId) ?? 0,
      victim: target,
      weaponId: shooter.weaponId as WeaponId,
      weaponLabel,
      damage,
      now
    });
    victimClient?.send("killcam", killcam);
    this.syncPlayerVisibility();
    this.refreshAllSpectatorRosters();
    const targetSessionId = target.sessionId;
    this.clock.setTimeout(() => {
      const current = this.state.players.get(targetSessionId);
      if (!current) return;
      const spawn = this.getSpawn(current.deaths + this.state.players.size, current.team);
      current.x = spawn.x; current.y = MOVEMENT.groundY; current.z = spawn.z;
      current.vx = 0; current.vy = 0; current.vz = 0;
      current.grounded = true; current.jumpHeld = false;
      current.lastProcessedInput = this.lastReceivedInputSequence.get(targetSessionId) ?? current.lastProcessedInput;
      current.serverTick = this.serverTick;
      current.yaw = Math.atan2(spawn.x, spawn.z);
      this.playerAim.set(current.sessionId, { yaw: current.yaw, pitch: 0 });
      this.activeInputs.set(targetSessionId, neutralMovementInput(current.lastProcessedInput, current.yaw));
      this.lastInputAt.set(targetSessionId, 0);
      this.jumpWasDown.set(targetSessionId, false);
      current.health = 100;
      current.alive = true;
      this.spectatorTargetByViewer.delete(targetSessionId);
      this.spectatorRosterSentAt.delete(targetSessionId);
      this.lifeGeneration.set(current.sessionId, (this.lifeGeneration.get(current.sessionId) ?? 0) + 1);
      current.ammo = WEAPONS[current.weaponId as WeaponId].magazine;
      current.ammoByWeapon.set(current.weaponId, current.ammo);
      this.capturePlayerHistory(Date.now());
      this.syncPlayerVisibility();
      if (this.state.phase === "live") {
        this.clients.find((candidate) => candidate.sessionId === targetSessionId)?.send("spectator:end", {});
      }
      this.refreshAllSpectatorRosters();
      this.sendVisiblePlayerEvent("respawn", { sessionId: current.sessionId }, current);
    }, 4500);
  }

  private handleReload(client: Client): void {
    const now = Date.now();
    if (!this.consumeCombatMessage(client.sessionId, now)) return;
    const player = this.state.players.get(client.sessionId);
    if (!player || this.state.phase !== "live" || player.health <= 0 || this.reloading.has(client.sessionId)) return;
    const weapon = WEAPONS[player.weaponId as WeaponId] ?? WEAPONS.assaultRifle;
    if (player.ammo === weapon.magazine) return;

    this.reloading.add(client.sessionId);
    this.sendVisiblePlayerEvent("reload", { sessionId: client.sessionId, weaponId: weapon.id }, player);
    this.clock.setTimeout(() => {
      const current = this.state.players.get(client.sessionId);
      if (current) {
        current.ammo = WEAPONS[current.weaponId as WeaponId].magazine;
        current.ammoByWeapon.set(current.weaponId, current.ammo);
      }
      this.reloading.delete(client.sessionId);
    }, weapon.reloadMs);
  }
}
