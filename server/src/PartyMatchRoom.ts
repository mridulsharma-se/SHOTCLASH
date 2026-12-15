import { matchMaker } from "@colyseus/core";
import { ArenaRoom } from "./ArenaRoom.js";
import type { PartyRoom } from "./PartyRoom.js";

/** A party-only arena room; existing public and private room handlers are untouched. */
export class PartyMatchRoom extends ArenaRoom {
  private partyRoomIds: string[] = [];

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

  override async onDispose(): Promise<void> {
    await super.onDispose();
    await Promise.all(this.partyRoomIds.map((partyRoomId) =>
      matchMaker.remoteRoomCall<PartyRoom, "handleMatchRoomDisposed">(
        partyRoomId,
        "handleMatchRoomDisposed",
        [this.roomId]
      ).catch(() => undefined)
    ));
  }
}
