import { WEAPONS } from "../../../shared/gameConfig.js";
import {
  GUN_GAME_WEAPON_ORDER,
  type GameModeContext,
  type ModePlayer,
  type ServerGameMode
} from "../../../shared/gameModes.js";

export class GunGameMode implements ServerGameMode {
  readonly id = "gungame" as const;
  readonly teamBased = false;
  private readonly stages = new Map<string, number>();
  private winner: string | null = null;

  constructor(private readonly context: GameModeContext) {}

  onPlayerJoin(player: ModePlayer): void {
    this.stages.set(player.sessionId, 0);
    this.context.setWeapon(player.sessionId, GUN_GAME_WEAPON_ORDER[0]!);
  }

  onPlayerDisconnect(_player: ModePlayer): void {}

  onPlayerLeave(player: ModePlayer): void {
    this.stages.delete(player.sessionId);
  }

  onPlayerDeath(_player: ModePlayer): void {}

  onElimination(killer: ModePlayer, _victim: ModePlayer): void {
    if (this.winner) return;
    const currentStage = this.stages.get(killer.sessionId) ?? 0;
    if (currentStage >= GUN_GAME_WEAPON_ORDER.length - 1) {
      this.winner = killer.name;
      this.context.broadcast("feed", {
        text: killer.name + " completed the weapon ladder",
        kind: "objective"
      });
      this.context.finish(killer.name);
      return;
    }

    const nextStage = currentStage + 1;
    const nextWeapon = GUN_GAME_WEAPON_ORDER[nextStage]!;
    this.stages.set(killer.sessionId, nextStage);
    this.context.setWeapon(killer.sessionId, nextWeapon);
    this.context.broadcast("feed", {
      text: killer.name + " advanced to " + WEAPONS[nextWeapon].label,
      kind: "weapon"
    });
  }

  tick(_deltaMs: number): void {}

  getHudState() {
    return {
      mode: "gungame" as const,
      weaponOrder: [...GUN_GAME_WEAPON_ORDER],
      players: this.context.getPlayers().map((player) => {
        const stage = this.stages.get(player.sessionId) ?? 0;
        return {
          sessionId: player.sessionId,
          name: player.name,
          stage,
          weaponId: GUN_GAME_WEAPON_ORDER[stage]!
        };
      }).sort((a, b) => b.stage - a.stage)
    };
  }

  getWinner(): string | null {
    return this.winner;
  }
}
