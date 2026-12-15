import { matchMaker, type Client } from "@colyseus/core";
import { getArenaSpawn } from "../../shared/arenaGeometry.js";
import type { ArenaMapId } from "../../shared/gameConfig.js";
import { ArenaRoom } from "./ArenaRoom.js";
import type { PartyRoom } from "./PartyRoom.js";

/** A party-only arena room; existing public and private room handlers are untouched. */
export class PartyMatchRoom extends ArenaRoom {
  private partyRoomIds: string[] = [];
  private readonly partyMemberSessionIds = new Set<string>();
  private readonly partyTeams = new Map<string, number>();
  private readonly partyTeamCounts: [number, number] = [0, 0];

  async onCreate(options: {
    mode?: string;
    privateRoom?: boolean;
    mapId?: string;
    partyRoomIds?: unknown;
    partyMemberSessionIds?: unknown;
    settings?: { maxPlayers?: unknown; scoreLimit?: unknown; matchMinutes?: unknown };
  }): Promise<void> {
    await super.onCreate(options);
    this.partyRoomIds = Array.isArray(options?.partyRoomIds)
      ? options.partyRoomIds.filter((value): value is string => typeof value === "string")
      : [];
    if (Array.isArray(options?.partyMemberSessionIds)) {
      for (const sessionId of options.partyMemberSessionIds) {
        if (typeof sessionId === "string") this.partyMemberSessionIds.add(sessionId);
      }
    }
    await this.setPrivate(true);
  }

  onAuth(client: Client, options: { partyId?: string }): boolean {
    return typeof options?.partyId === "string"
      && this.partyRoomIds.includes(options.partyId)
      && this.partyMemberSessionIds.has(client.sessionId);
  }

  override onJoin(client: Client, options: { name?: string; partyId?: string }): void {
    if (!options.partyId || !this.partyRoomIds.includes(options.partyId)
      || !this.partyMemberSessionIds.has(client.sessionId)) {
      client.error(4003, "This seat is not reserved for your party.");
      client.leave(4003, "Unreserved party match seat");
      return;
    }
    super.onJoin(client, options);
    if (this.state.mode !== "tdm" || !options.partyId) return;

    let team = this.partyTeams.get(options.partyId);
    if (team === undefined) {
      team = this.partyTeamCounts[0] <= this.partyTeamCounts[1] ? 0 : 1;
      this.partyTeams.set(options.partyId, team);
    }

    const player = this.state.players.get(client.sessionId);
    if (!player) return;
    const ordinal = this.state.players.size - 1;
    const spawn = getArenaSpawn(this.state.mapId as ArenaMapId, "tdm", ordinal, team);
    player.team = team;
    player.x = spawn.x;
    player.y = 0.92;
    player.z = spawn.z;
    player.yaw = Math.atan2(spawn.x, spawn.z);
    player.vx = 0;
    player.vy = 0;
    player.vz = 0;
    player.grounded = true;
    player.jumpHeld = false;
    this.partyTeamCounts[team] += 1;
  }

  override async onDispose(): Promise<void> {
    await super.onDispose();
    await Promise.all(this.partyRoomIds.map((partyRoomId) =>
      matchMaker.remoteRoomCall<PartyRoom>(
        partyRoomId,
        "handleMatchRoomDisposed",
        [this.roomId]
      ).catch(() => undefined)
    ));
  }
}
