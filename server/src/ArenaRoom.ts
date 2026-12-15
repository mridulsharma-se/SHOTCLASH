import { randomBytes } from "node:crypto";
import { Room, type Client } from "@colyseus/core";
import { MapSchema, Schema, defineTypes } from "@colyseus/schema";
import { ARENA, MOVEMENT, WEAPONS, clamp, type ArenaMapId, type WeaponId } from "../../shared/gameConfig.js";
import { neutralMovementInput, parseMovementInput, simulateMovementStep, type MovementInput } from "../../shared/movement.js";
import { directionFromYawPitch, rayAabbIntersection, raySphereIntersection } from "../../shared/combat.js";
import { getArenaBlockers, getArenaSpawn, type ArenaAabb } from "../../shared/arenaGeometry.js";
import { registerPrivateRoom, removePrivateRoom } from "./inviteCodes.js";
import { ScorestreakService } from "./ScorestreakService.js";
import { SCORESTREAK_POINTS, isScorestreakId } from "../../shared/scorestreaks.js";

const SHUTDOWN_DRAIN_MS = 8_000;
import { allowWithinRollingWindow, createSeededRandom, hashShotSeed, PlayerHistoryBuffer, validateShotTimestamp, type HistoricalPlayerSnapshot } from "./lagCompensation.js";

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
  connected: "boolean"
});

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
    this.onMessage("scorestreak:activate", (client, payload: unknown) => {
      this.handleScorestreakActivate(client, payload);
    });
    this.onMessage("scorestreak:sync", (client) => {
      this.scorestreaks.sync(client.sessionId);
    });

    this.clock.setInterval(() => this.simulateMovementTick(), 1000 / MOVEMENT.tickRate);
    this.clock.setInterval(() => this.scorestreaks.tick(), SCORESTREAK_POINTS.intelUpdateMs);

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
        this.scorestreaks.resetMatch();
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
    this.scorestreaks.registerPlayer(client.sessionId);
    this.lifeGeneration.set(client.sessionId, 0);
    player.serverTick = this.serverTick;
    this.lastReceivedInputSequence.set(client.sessionId, 0);
    this.activeInputs.set(client.sessionId, neutralMovementInput(0, player.yaw));
    this.lastInputAt.set(client.sessionId, Date.now());
    this.jumpWasDown.set(client.sessionId, false);
    this.capturePlayerHistory(Date.now());
    client.send("joined", { sessionId: client.sessionId });
    this.broadcast("feed", { text: player.name + " entered the arena", kind: "join" });
  }

  onBeforeShutdown(): void {
    this.scorestreaks.resetMatch();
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
    this.scorestreaks.dispose();
    await removePrivateRoom(this.roomId);
    this.playerHistory.clear();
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
      this.broadcast("feed", { text: player.name + " connection interrupted · reconnecting", kind: "leave" });
    }
    void this.allowReconnection(client, 25).catch(() => undefined);
  }

  onReconnect(client: Client): void {
    const player = this.state.players.get(client.sessionId);
    if (player) {
      player.connected = true;
      this.activeInputs.set(client.sessionId, neutralMovementInput(player.lastProcessedInput, player.yaw));
      this.lastInputAt.set(client.sessionId, 0);
      this.broadcast("feed", { text: player.name + " reconnected", kind: "join" });
      this.scorestreaks.sync(client.sessionId);
    }
  }

  onLeave(client: Client): void {
    const player = this.state.players.get(client.sessionId);
    if (player) {
      this.broadcast("feed", { text: player.name + " left the arena", kind: "leave" });
    }
    this.scorestreaks.removePlayer(client.sessionId);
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
    if (this.state.phase !== "live" || !payload || typeof payload !== "object" || Array.isArray(payload)) return;
    const ability = (payload as { ability?: unknown }).ability;
    if (!isScorestreakId(ability)) {
      client.send("scorestreak:error", { reason: "unknown-ability" });
      return;
    }
    const result = this.scorestreaks.activate(client.sessionId, ability, now);
    if (!result.ok) client.send("scorestreak:error", result);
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
    this.broadcast("feed", { text: player.name + " equipped " + WEAPONS[weaponId].label, kind: "weapon" });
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
      const mitigatedDamage = Math.max(1, Math.round(requestedDamage * this.scorestreaks.getDamageMultiplier(target.sessionId, now)));
      const actualDamage = Math.min(target.health, mitigatedDamage);
      target.health = Math.max(0, target.health - mitigatedDamage);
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
    shooter.kills += 1;
    target.deaths += 1;
    this.scorestreaks.awardKill(shooter.sessionId);
    this.scorestreaks.resetOnDeath(target.sessionId);
    if (this.state.mode === "tdm") {
      if (shooter.team === 0) this.state.redScore += 1;
      else this.state.blueScore += 1;
    }
    this.broadcast("feed", { attacker: shooter.name, victim: target.name, weapon: weaponLabel, kind: "kill" });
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
      this.activeInputs.set(targetSessionId, neutralMovementInput(current.lastProcessedInput, current.yaw));
      this.lastInputAt.set(targetSessionId, 0);
      this.jumpWasDown.set(targetSessionId, false);
      current.health = 100;
      this.lifeGeneration.set(current.sessionId, (this.lifeGeneration.get(current.sessionId) ?? 0) + 1);
      current.ammo = WEAPONS[current.weaponId as WeaponId].magazine;
      current.ammoByWeapon.set(current.weaponId, current.ammo);
      this.capturePlayerHistory(Date.now());
      this.broadcast("respawn", { sessionId: current.sessionId });
    }, 1800);
  }

  private handleReload(client: Client): void {
    const now = Date.now();
    if (!this.consumeCombatMessage(client.sessionId, now)) return;
    const player = this.state.players.get(client.sessionId);
    if (!player || this.state.phase !== "live" || player.health <= 0 || this.reloading.has(client.sessionId)) return;
    const weapon = WEAPONS[player.weaponId as WeaponId] ?? WEAPONS.assaultRifle;
    if (player.ammo === weapon.magazine) return;

    this.reloading.add(client.sessionId);
    this.broadcast("reload", { sessionId: client.sessionId, weaponId: weapon.id });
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
