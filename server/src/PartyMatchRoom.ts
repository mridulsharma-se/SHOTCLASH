import { matchMaker, type Client } from "@colyseus/core";
import { ArenaRoom } from "./ArenaRoom.js";
import type { PartyRoom } from "./PartyRoom.js";

/** A party-only arena room; existing public and private room handlers are untouched. */
export class PartyMatchRoom extends ArenaRoom {
  private partyRoomIds: string[] = [];
  private readonly partyTeams = new Map<string, number>();
  private readonly partyTeamCounts: [number, number] = [0, 0];
  private readonly sessionPartyIds = new Map<string, string>();
  private readonly partyMembers = new Map<string, Set<string>>();

  protected override chatPartyId(sessionId: string): string | undefined { return this.sessionPartyIds.get(sessionId); }
  async onCreate(options: {
    mode?: string;
    privateRoom?: boolean;
    mapId?: string;
    partyRoomIds?: unknown;
    settings?: { maxPlayers?: unknown; scoreLimit?: unknown; matchMinutes?: unknown };
  }): Promise<void> {
    await super.onCreate(options);
    this.partyRoomIds = Array.isArray(options?.partyRoomIds)
      ? options.partyRoomIds.filter((value): value is string => typeof value === "string")
      : [];
    await this.setPrivate(true);
  }

  async onAuth(_client: Client, options: { inviteCode?: string; partyId?: string }): Promise<boolean> {
    return this.canAcceptJoin(_client)
      && typeof options?.partyId === "string"
      && this.partyRoomIds.includes(options.partyId);
  }

  override onJoin(client: Client, options: { name?: string; partyId?: string }): void {
    if (!options.partyId || !this.partyRoomIds.includes(options.partyId)) {
      client.error(4003, "This seat is not reserved for your party.");
      client.leave(4003, "Unreserved party match seat");
      return;
    }
    super.onJoin(client, options);
    if (!this.state.players.has(client.sessionId)) return;
    if (this.state.mode !== "tdm") { this.sessionPartyIds.set(client.sessionId, options.partyId); return; }

    let team = this.partyTeams.get(options.partyId);
    if (team === undefined) {
      team = this.partyTeamCounts[0] <= this.partyTeamCounts[1] ? 0 : 1;
      this.partyTeams.set(options.partyId, team);
    }

    if (!this.assignPlayerToTeam(client.sessionId, team)) {
      client.error(4003, "No safe team spawn is currently available.");
      client.leave(4003, "No safe team spawn available");
      return;
    }
    this.partyTeamCounts[team] += 1;
    this.sessionPartyIds.set(client.sessionId, options.partyId);
    const members = this.partyMembers.get(options.partyId) ?? new Set<string>();
    members.add(client.sessionId);
    this.partyMembers.set(options.partyId, members);
  }

  override onLeave(client: Client): void {
    const partyId = this.sessionPartyIds.get(client.sessionId);
    const player = this.state.players.get(client.sessionId);
    if (partyId && player && this.state.mode === "tdm") {
      this.partyTeamCounts[player.team] = Math.max(0, this.partyTeamCounts[player.team] - 1);
      const members = this.partyMembers.get(partyId);
      members?.delete(client.sessionId);
      if (!members || members.size === 0) {
        this.partyMembers.delete(partyId);
        this.partyTeams.delete(partyId);
      }
    }
    this.sessionPartyIds.delete(client.sessionId);
    super.onLeave(client);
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
