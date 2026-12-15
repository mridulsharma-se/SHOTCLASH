import { ArenaRoom } from "./ArenaRoom.js";
import { partyService } from "./PartyService.js";

/** A party-only arena room; existing public and private room handlers are untouched. */
export class PartyMatchRoom extends ArenaRoom {
  async onCreate(options: {
    mode?: string;
    privateRoom?: boolean;
    mapId?: string;
    settings?: { maxPlayers?: unknown; scoreLimit?: unknown; matchMinutes?: unknown };
  }): Promise<void> {
    await super.onCreate(options);
    await this.setPrivate(true);
  }

  override onDispose(): void {
    super.onDispose();
    partyService.onMatchRoomDisposed(this.roomId);
  }
}
