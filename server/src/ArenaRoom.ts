import { Room, type Client } from "@colyseus/core";
import { MapSchema, Schema, defineTypes } from "@colyseus/schema";
import { ARENA, WEAPONS, clamp, type WeaponId } from "../../shared/gameConfig.js";
import { directionFromYawPitch, rayAabbIntersection, raySphereIntersection } from "../../shared/combat.js";
import { getArenaBlockers, isPlayerPositionBlocked, type ArenaAabb } from "../../shared/arenaGeometry.js";
import { registerPrivateRoom, removePrivateRoom } from "./inviteCodes.js";

class PlayerState extends Schema {
  declare sessionId: string;
  declare name: string;
  declare x: number;
  declare y: number;
  declare z: number;
  declare yaw: number;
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

type MovePayload = { x: number; y: number; z: number; yaw: number };
type AimPayload = { yaw: number; pitch: number };
type EquipPayload = { weaponId?: unknown };

export class ArenaRoom extends Room<{ state: ArenaState }> {
  state = new ArenaState();
  maxClients: number = ARENA.maxPlayers;
  maxMessagesPerSecond = 60;
  private readonly lastShotAt = new Map<string, number>();
  private readonly lastMoveAt = new Map<string, number>();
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
      this.state.inviteCode = registerPrivateRoom({
        roomId: this.roomId,
        mode: this.state.mode as "ffa" | "tdm",
        mapId: this.state.mapId as "industrial" | "cargo",
        maxPlayers: this.maxClients,
        scoreLimit: this.scoreLimit,
        matchSeconds: this.matchSeconds
      });
    }
    this.onMessage("move", (client, payload: MovePayload) => {
      this.handleMove(client, payload);
    });
    this.onMessage("shoot", (client, payload: AimPayload) => {
      this.handleShoot(client, payload);
    });
    this.onMessage("reload", (client) => {
      this.handleReload(client);
    });
    this.onMessage("equip", (client, payload: EquipPayload) => {
      this.handleEquip(client, payload);
    });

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
    this.lastMoveAt.set(client.sessionId, Date.now());
    client.send("joined", { sessionId: client.sessionId });
    this.broadcast("feed", { text: player.name + " entered the arena", kind: "join" });
  }

  onDispose(): void {
    removePrivateRoom(this.roomId);
  }

  onDrop(client: Client): void {
    const player = this.state.players.get(client.sessionId);
    if (player) {
      player.connected = false;
      this.broadcast("feed", { text: player.name + " connection interrupted · reconnecting", kind: "leave" });
    }
    void this.allowReconnection(client, 25);
  }

  onReconnect(client: Client): void {
    const player = this.state.players.get(client.sessionId);
    if (player) {
      player.connected = true;
      this.broadcast("feed", { text: player.name + " reconnected", kind: "join" });
    }
  }

  onLeave(client: Client): void {
    const player = this.state.players.get(client.sessionId);
    if (player) {
      this.broadcast("feed", { text: player.name + " left the arena", kind: "leave" });
    }
    this.state.players.delete(client.sessionId);
    this.lastShotAt.delete(client.sessionId);
    this.lastMoveAt.delete(client.sessionId);
    this.reloading.delete(client.sessionId);
  }

  private cleanName(value: unknown): string {
    if (typeof value !== "string") return "Rookie";
    const cleaned = value.replace(/[^a-zA-Z0-9 _-]/g, "").trim().slice(0, 16);
    return cleaned || "Rookie";
  }

  private getSpawn(ordinal: number, team = ordinal % 2): { x: number; z: number } {
    if (this.state.mode === "tdm") {
      const teamLanes = [-16, -5, 5, 16];
      return { x: team === 0 ? -22 : 22, z: teamLanes[ordinal % teamLanes.length] ?? 0 };
    }
    const spawns = [
      { x: -18, z: -18 }, { x: 18, z: 18 },
      { x: 18, z: -18 }, { x: -18, z: 18 },
      { x: 0, z: -22 }, { x: 0, z: 22 },
      { x: -22, z: 0 }, { x: 22, z: 0 }
    ];
    return spawns[ordinal % spawns.length] ?? { x: 0, z: 0 };
  }

  private handleMove(client: Client, payload: MovePayload): void {
    const player = this.state.players.get(client.sessionId);
    if (!player || this.state.phase !== "live" || !payload || player.health <= 0) return;
    const values = [payload.x, payload.y, payload.z, payload.yaw];
    if (!values.every(Number.isFinite)) return;

    const now = Date.now();
    const previousMoveAt = this.lastMoveAt.get(client.sessionId) ?? now - 50;
    const elapsedSeconds = clamp((now - previousMoveAt) / 1000, 0.01, 0.2);
    this.lastMoveAt.set(client.sessionId, now);

    const dx = payload.x - player.x;
    const dz = payload.z - player.z;
    const horizontalDistance = Math.hypot(dx, dz);
    const maxHorizontalDelta = 9.5 * elapsedSeconds + 0.08;
    const horizontalScale = horizontalDistance > maxHorizontalDelta ? maxHorizontalDelta / horizontalDistance : 1;
    const requestedVertical = payload.y - player.y;
    const maxVerticalDelta = 6.8 * elapsedSeconds + 0.04;
    const verticalDelta = clamp(requestedVertical, -maxVerticalDelta, maxVerticalDelta);
    const speedClamped = horizontalDistance > maxHorizontalDelta || Math.abs(requestedVertical) > maxVerticalDelta;

    const candidateX = clamp(player.x + dx * horizontalScale, -ARENA.halfExtent + 1, ARENA.halfExtent - 1);
    const candidateY = clamp(player.y + verticalDelta, 0.82, 2.25);
    const candidateZ = clamp(player.z + dz * horizontalScale, -ARENA.halfExtent + 1, ARENA.halfExtent - 1);
    let nextX = player.x;
    let nextZ = player.z;
    let nextY = candidateY;
    const blocked = isPlayerPositionBlocked({ x: candidateX, y: candidateY, z: candidateZ }, this.blockers);

    if (!blocked) {
      nextX = candidateX;
      nextZ = candidateZ;
    } else {
      const xFirst = Math.abs(dx) >= Math.abs(dz);
      if (xFirst) {
        if (!isPlayerPositionBlocked({ x: candidateX, y: candidateY, z: player.z }, this.blockers)) nextX = candidateX;
        if (!isPlayerPositionBlocked({ x: nextX, y: candidateY, z: candidateZ }, this.blockers)) nextZ = candidateZ;
      } else {
        if (!isPlayerPositionBlocked({ x: player.x, y: candidateY, z: candidateZ }, this.blockers)) nextZ = candidateZ;
        if (!isPlayerPositionBlocked({ x: candidateX, y: candidateY, z: nextZ }, this.blockers)) nextX = candidateX;
      }
      if (isPlayerPositionBlocked({ x: nextX, y: candidateY, z: nextZ })) {
        nextX = player.x;
        nextZ = player.z;
      }
      if (isPlayerPositionBlocked({ x: nextX, y: candidateY, z: nextZ })) nextY = player.y;
    }

    player.x = nextX;
    player.y = nextY;
    player.z = nextZ;
    player.yaw = payload.yaw;
    if (blocked || speedClamped) {
      client.send("moveCorrection", { x: player.x, y: player.y, z: player.z, yaw: player.yaw });
    }
  }

  private handleEquip(client: Client, payload: EquipPayload): void {
    const player = this.state.players.get(client.sessionId);
    if (!player || player.health <= 0 || this.reloading.has(client.sessionId)) return;
    const requested = payload?.weaponId;
    if (typeof requested !== "string" || !Object.prototype.hasOwnProperty.call(WEAPONS, requested)) return;
    const weaponId = requested as WeaponId;
    if (player.weaponId === weaponId) return;
    player.weaponId = weaponId;
    player.ammo = player.ammoByWeapon.get(weaponId) ?? WEAPONS[weaponId].magazine;
    client.send("equipped", { weaponId });
    this.broadcast("feed", { text: player.name + " equipped " + WEAPONS[weaponId].label, kind: "weapon" });
  }

  private handleShoot(client: Client, payload: AimPayload): void {
    const shooter = this.state.players.get(client.sessionId);
    if (!shooter || this.state.phase !== "live" || shooter.health <= 0 || this.reloading.has(client.sessionId)) return;
    if (!payload || !Number.isFinite(payload.yaw) || !Number.isFinite(payload.pitch)) return;
    const weapon = WEAPONS[shooter.weaponId as WeaponId] ?? WEAPONS.assaultRifle;
    const now = Date.now();
    const previousShot = this.lastShotAt.get(client.sessionId) ?? 0;
    if (now - previousShot < weapon.fireIntervalMs || shooter.ammo <= 0) return;
    this.lastShotAt.set(client.sessionId, now);
    shooter.ammo -= 1;
    shooter.ammoByWeapon.set(weapon.id, shooter.ammo);
    client.send("shotAck", { ammo: shooter.ammo, weaponId: weapon.id });

    const origin = { x: shooter.x, y: shooter.y + 0.52, z: shooter.z };
    const damageByTarget = new Map<PlayerState, number>();
    for (let pellet = 0; pellet < weapon.pellets; pellet += 1) {
      const yaw = payload.yaw + (Math.random() - 0.5) * weapon.spread;
      const pitch = clamp(payload.pitch + (Math.random() - 0.5) * weapon.spread, -1.35, 1.35);
      const direction = directionFromYawPitch(yaw, pitch);
      let nearestBlocker = weapon.range;
      for (const blocker of this.blockers) {
        const distance = rayAabbIntersection(origin, direction, blocker, weapon.range);
        if (distance !== null && distance < nearestBlocker) nearestBlocker = distance;
      }
      let nearest: PlayerState | null = null;
      let nearestDistance = nearestBlocker;
      for (const target of this.state.players.values()) {
        if (target.sessionId === shooter.sessionId || target.health <= 0) continue;
        if (this.state.mode === "tdm" && target.team === shooter.team) continue;
        const distance = raySphereIntersection(origin, direction,
          { x: target.x, y: target.y + 0.35, z: target.z }, 0.72, weapon.range);
        if (distance !== null && distance < nearestDistance) { nearest = target; nearestDistance = distance; }
      }
      if (nearest) damageByTarget.set(nearest, (damageByTarget.get(nearest) ?? 0) + weapon.damage);
    }

    this.broadcast("shot", { sessionId: shooter.sessionId, x: shooter.x, y: shooter.y, z: shooter.z, yaw: payload.yaw, pitch: payload.pitch, weaponId: weapon.id, hit: damageByTarget.size > 0 });
    let totalDamage = 0;
    let killed = false;
    for (const [target, requestedDamage] of damageByTarget) {
      const actualDamage = Math.min(target.health, requestedDamage);
      target.health = Math.max(0, target.health - requestedDamage);
      totalDamage += actualDamage;
      if (target.health === 0) { killed = true; this.registerKill(shooter, target, weapon.label); }
    }
    if (totalDamage > 0) client.send("hit", { damage: totalDamage, killed });
  }

  private registerKill(shooter: PlayerState, target: PlayerState, weaponLabel: string): void {
    shooter.kills += 1;
    target.deaths += 1;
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
      current.x = spawn.x; current.y = 0.92; current.z = spawn.z;
      current.yaw = Math.atan2(spawn.x, spawn.z);
      current.health = 100;
      current.ammo = WEAPONS[current.weaponId as WeaponId].magazine;
      current.ammoByWeapon.set(current.weaponId, current.ammo);
      this.broadcast("respawn", { sessionId: current.sessionId });
    }, 1800);
  }

  private handleReload(client: Client): void {
    const player = this.state.players.get(client.sessionId);
    if (!player || player.health <= 0 || this.reloading.has(client.sessionId)) return;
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
