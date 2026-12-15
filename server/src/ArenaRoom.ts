import { Room, type Client } from "colyseus";
import { MapSchema, Schema, defineTypes } from "@colyseus/schema";
import { ARENA, WEAPONS, clamp, type WeaponId } from "../../shared/gameConfig.js";
import { directionFromYawPitch, rayAabbIntersection, raySphereIntersection } from "../../shared/combat.js";
import { ARENA_BLOCKERS } from "../../shared/arenaGeometry.js";

class PlayerState extends Schema {
  sessionId = "";
  name = "Rookie";
  x = 0;
  y = 0.92;
  z = 0;
  yaw = 0;
  health = 100;
  ammo = WEAPONS.assaultRifle.magazine;
  ammoByWeapon = new MapSchema<number>();
  weaponId = "assaultRifle";
  kills = 0;
  deaths = 0;
  team = 0;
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
  team: "number"
});

class ArenaState extends Schema {
  players = new MapSchema<PlayerState>();
  phase = "live";
  remainingSeconds: number = ARENA.matchSeconds;
  redScore = 0;
  blueScore = 0;
}

defineTypes(ArenaState, {
  players: { map: PlayerState },
  phase: "string",
  remainingSeconds: "number",
  redScore: "number",
  blueScore: "number"
});

type MovePayload = { x: number; y: number; z: number; yaw: number };
type AimPayload = { yaw: number; pitch: number };
type EquipPayload = { weaponId?: unknown };

export class ArenaRoom extends Room<ArenaState> {
  maxClients = ARENA.maxPlayers;
  maxMessagesPerSecond = 60;
  private readonly lastShotAt = new Map<string, number>();
  private readonly reloading = new Set<string>();

  onCreate(): void {
    this.setState(new ArenaState());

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
      const winner = Array.from(this.state.players.values()).find(
        (player) => player.kills >= ARENA.scoreLimit
      );
      if (winner || this.state.remainingSeconds === 0) {
        this.state.phase = "finished";
        this.broadcast("matchEnd", {
          winner: winner?.name ?? "Time expired",
          kills: winner?.kills ?? 0
        });
      }
    }, 1000);
  }

  onJoin(client: Client, options: { name?: string }): void {
    const player = new PlayerState();
    const ordinal = this.state.players.size;
    const spawn = this.getSpawn(ordinal);
    player.sessionId = client.sessionId;
    player.name = this.cleanName(options?.name);
    player.x = spawn.x;
    player.y = 0.92;
    player.z = spawn.z;
    player.yaw = Math.atan2(spawn.x, spawn.z);
    player.team = ordinal % 2;
    for (const [weaponId, config] of Object.entries(WEAPONS)) {
      player.ammoByWeapon.set(weaponId, config.magazine);
    }
    this.state.players.set(client.sessionId, player);
    client.send("joined", { sessionId: client.sessionId });
    this.broadcast("feed", { text: player.name + " entered the arena", kind: "join" });
  }

  onLeave(client: Client): void {
    const player = this.state.players.get(client.sessionId);
    if (player) {
      this.broadcast("feed", { text: player.name + " left the arena", kind: "leave" });
    }
    this.state.players.delete(client.sessionId);
    this.lastShotAt.delete(client.sessionId);
    this.reloading.delete(client.sessionId);
  }

  private cleanName(value: unknown): string {
    if (typeof value !== "string") return "Rookie";
    const cleaned = value.replace(/[^a-zA-Z0-9 _-]/g, "").trim().slice(0, 16);
    return cleaned || "Rookie";
  }

  private getSpawn(ordinal: number): { x: number; z: number } {
    const spawns = [
      { x: -18, z: -18 },
      { x: 18, z: 18 },
      { x: 18, z: -18 },
      { x: -18, z: 18 },
      { x: 0, z: -22 },
      { x: 0, z: 22 },
      { x: -22, z: 0 },
      { x: 22, z: 0 }
    ];
    return spawns[ordinal % spawns.length] ?? { x: 0, z: 0 };
  }

  private handleMove(client: Client, payload: MovePayload): void {
    const player = this.state.players.get(client.sessionId);
    if (!player || this.state.phase !== "live" || !payload || player.health <= 0) return;

    const values = [payload.x, payload.y, payload.z, payload.yaw];
    if (!values.every(Number.isFinite)) return;

    const dx = payload.x - player.x;
    const dy = payload.y - player.y;
    const dz = payload.z - player.z;
    const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);

    const maxDelta = 1.15;
    const scale = distance > maxDelta ? maxDelta / distance : 1;
    player.x = clamp(player.x + dx * scale, -ARENA.halfExtent + 1, ARENA.halfExtent - 1);
    player.y = clamp(player.y + dy * scale, 0.82, 8);
    player.z = clamp(player.z + dz * scale, -ARENA.halfExtent + 1, ARENA.halfExtent - 1);
    player.yaw = payload.yaw;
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

    const yaw = payload.yaw + (Math.random() - 0.5) * weapon.spread;
    const pitch = clamp(payload.pitch + (Math.random() - 0.5) * weapon.spread, -1.35, 1.35);
    const origin = { x: shooter.x, y: shooter.y + 0.52, z: shooter.z };
    const direction = directionFromYawPitch(yaw, pitch);

    let nearestBlocker = weapon.range;
    for (const blocker of ARENA_BLOCKERS) {
      const distance = rayAabbIntersection(origin, direction, blocker, weapon.range);
      if (distance !== null && distance < nearestBlocker) nearestBlocker = distance;
    }

    let nearest: PlayerState | null = null;
    let nearestDistance = nearestBlocker;
    for (const target of this.state.players.values()) {
      if (target.sessionId === shooter.sessionId || target.health <= 0) continue;
      const distance = raySphereIntersection(
        origin,
        direction,
        { x: target.x, y: target.y + 0.35, z: target.z },
        0.72,
        weapon.range
      );
      if (distance !== null && distance < nearestDistance) {
        nearest = target;
        nearestDistance = distance;
      }
    }

    this.broadcast("shot", {
      sessionId: shooter.sessionId,
      yaw: payload.yaw,
      pitch: payload.pitch,
      weaponId: weapon.id,
      hit: nearest !== null
    });

    if (!nearest) return;

    nearest.health = Math.max(0, nearest.health - weapon.damage);
    client.send("hit", { damage: weapon.damage, killed: nearest.health === 0 });
    if (nearest.health > 0) return;

    shooter.kills += 1;
    nearest.deaths += 1;
    if (shooter.team === 0) this.state.redScore += 1;
    else this.state.blueScore += 1;

    this.broadcast("feed", {
      attacker: shooter.name,
      victim: nearest.name,
      weapon: weapon.label,
      kind: "kill"
    });

    this.clock.setTimeout(() => {
      const current = this.state.players.get(nearest!.sessionId);
      if (!current) return;
      const spawn = this.getSpawn(current.deaths + this.state.players.size);
      current.x = spawn.x;
      current.y = 0.92;
      current.z = spawn.z;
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
