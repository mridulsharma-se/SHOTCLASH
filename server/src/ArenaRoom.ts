import { Room, type Client } from "colyseus";
import { MapSchema, Schema, defineTypes } from "@colyseus/schema";
import { ARENA, WEAPONS, clamp } from "../../shared/gameConfig.js";
import { directionFromYawPitch, raySphereIntersection } from "../../shared/combat.js";

class PlayerState extends Schema {
  sessionId = "";
  name = "Rookie";
  x = 0;
  y = 0.92;
  z = 0;
  yaw = 0;
  health = 100;
  ammo = WEAPONS.assaultRifle.magazine;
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

export class ArenaRoom extends Room<ArenaState> {
  maxClients = ARENA.maxPlayers;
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
    if (!player || this.state.phase !== "live" || !payload) return;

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

  private handleShoot(client: Client, payload: AimPayload): void {
    const shooter = this.state.players.get(client.sessionId);
    if (!shooter || this.state.phase !== "live" || this.reloading.has(client.sessionId)) return;
    if (!payload || !Number.isFinite(payload.yaw) || !Number.isFinite(payload.pitch)) return;

    const now = Date.now();
    const weapon = WEAPONS.assaultRifle;
    const previousShot = this.lastShotAt.get(client.sessionId) ?? 0;
    if (now - previousShot < weapon.fireIntervalMs || shooter.ammo <= 0) return;

    this.lastShotAt.set(client.sessionId, now);
    shooter.ammo -= 1;
    client.send("shotAck", { ammo: shooter.ammo });
    this.broadcast("shot", { sessionId: shooter.sessionId, yaw: payload.yaw, pitch: payload.pitch });

    const yaw = payload.yaw;
    const pitch = clamp(payload.pitch, -1.35, 1.35);
    const origin = { x: shooter.x, y: shooter.y + 0.52, z: shooter.z };
    const direction = directionFromYawPitch(yaw, pitch);
    let nearest: PlayerState | null = null;
    let nearestDistance = weapon.range;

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
      current.ammo = weapon.magazine;
      this.broadcast("respawn", { sessionId: current.sessionId });
    }, 1800);
  }

  private handleReload(client: Client): void {
    const player = this.state.players.get(client.sessionId);
    if (!player || player.ammo === WEAPONS.assaultRifle.magazine || this.reloading.has(client.sessionId)) return;

    this.reloading.add(client.sessionId);
    this.broadcast("reload", { sessionId: client.sessionId });
    this.clock.setTimeout(() => {
      const current = this.state.players.get(client.sessionId);
      if (current) current.ammo = WEAPONS.assaultRifle.magazine;
      this.reloading.delete(client.sessionId);
    }, WEAPONS.assaultRifle.reloadMs);
  }
}
