import {
  CTF_FLAG_BASES,
  type FlagHudState,
  type GameModeContext,
  type ModePlayer,
  type ObjectiveLocation,
  type ServerGameMode,
  type TeamId
} from "../../../shared/gameModes.js";

interface MutableFlag {
  team: TeamId;
  status: "home" | "carried" | "dropped";
  x: number;
  z: number;
  carrierSessionId: string | null;
}

const PICKUP_RADIUS = 2.8;
const CAPTURE_RADIUS = 3.8;

export class CaptureTheFlagMode implements ServerGameMode {
  readonly id = "ctf" as const;
  readonly teamBased = true;
  private readonly bases: { red: ObjectiveLocation; blue: ObjectiveLocation };
  private readonly flags: Record<"red" | "blue", MutableFlag>;
  private readonly captures: [number, number] = [0, 0];
  private winner: string | null = null;

  constructor(private readonly context: GameModeContext, readonly captureLimit = 3) {
    this.bases = CTF_FLAG_BASES[context.mapId];
    this.flags = {
      red: this.createFlag(0, this.bases.red),
      blue: this.createFlag(1, this.bases.blue)
    };
  }

  private createFlag(team: TeamId, base: { x: number; z: number }): MutableFlag {
    return { team, status: "home", x: base.x, z: base.z, carrierSessionId: null };
  }

  private flag(team: TeamId): MutableFlag {
    return team === 0 ? this.flags.red : this.flags.blue;
  }

  private base(team: TeamId): { x: number; z: number } {
    return team === 0 ? this.bases.red : this.bases.blue;
  }

  private distance(a: { x: number; z: number }, b: { x: number; z: number }): number {
    return Math.hypot(a.x - b.x, a.z - b.z);
  }

  private resetFlag(flag: MutableFlag): void {
    const base = this.base(flag.team);
    flag.status = "home";
    flag.x = base.x;
    flag.z = base.z;
    flag.carrierSessionId = null;
  }

  private dropFlagForPlayer(sessionId: string, x: number, z: number): void {
    for (const flag of [this.flags.red, this.flags.blue]) {
      if (flag.status !== "carried" || flag.carrierSessionId !== sessionId) continue;
      flag.status = "dropped";
      flag.x = x;
      flag.z = z;
      flag.carrierSessionId = null;
      this.context.broadcast("feed", { text: "A flag was dropped", kind: "objective" });
    }
  }

  onPlayerJoin(_player: ModePlayer): void {}

  onPlayerDisconnect(player: ModePlayer): void {
    this.dropFlagForPlayer(player.sessionId, player.x, player.z);
  }

  onPlayerLeave(player: ModePlayer): void {
    this.dropFlagForPlayer(player.sessionId, player.x, player.z);
  }

  onPlayerDeath(player: ModePlayer): void {
    this.dropFlagForPlayer(player.sessionId, player.x, player.z);
  }

  onElimination(_killer: ModePlayer, _victim: ModePlayer): void {}

  tick(_deltaMs: number): void {
    if (this.winner) return;
    for (const player of this.context.getPlayers()) {
      if (!player.connected || player.health <= 0) continue;
      const ownFlag = this.flag(player.team);
      const enemyFlag = this.flag(player.team === 0 ? 1 : 0);

      if (ownFlag.status === "dropped" && this.distance(player, ownFlag) <= PICKUP_RADIUS) {
        this.resetFlag(ownFlag);
        this.context.broadcast("feed", {
          text: player.name + " returned the team flag",
          kind: "objective"
        });
      }

      if (enemyFlag.status !== "carried" && this.distance(player, enemyFlag) <= PICKUP_RADIUS) {
        enemyFlag.status = "carried";
        enemyFlag.carrierSessionId = player.sessionId;
        this.context.broadcast("feed", {
          text: player.name + " stole the enemy flag",
          kind: "objective"
        });
      }

      const isCarryingEnemyFlag = enemyFlag.status === "carried"
        && enemyFlag.carrierSessionId === player.sessionId;
      if (isCarryingEnemyFlag && ownFlag.status === "home"
        && this.distance(player, this.base(player.team)) <= CAPTURE_RADIUS) {
        this.captures[player.team] += 1;
        this.context.addTeamScore(player.team, 1);
        this.resetFlag(enemyFlag);
        this.context.broadcast("feed", {
          text: player.name + " captured the flag for " + (player.team === 0 ? "RED" : "BLUE"),
          kind: "objective"
        });
        if (this.captures[player.team] >= this.captureLimit) {
          const winner = player.team === 0 ? "RED TEAM" : "BLUE TEAM";
          this.winner = winner;
          this.context.finish(winner);
          return;
        }
      }
    }
  }

  private flagHud(flag: MutableFlag): FlagHudState {
    const carrier = flag.carrierSessionId ? this.context.getPlayer(flag.carrierSessionId) : undefined;
    return {
      team: flag.team,
      status: flag.status,
      x: carrier?.x ?? flag.x,
      z: carrier?.z ?? flag.z,
      carrierName: carrier?.name ?? ""
    };
  }

  getHudState() {
    return {
      mode: "ctf" as const,
      flags: {
        red: this.flagHud(this.flags.red),
        blue: this.flagHud(this.flags.blue)
      },
      captureLimit: this.captureLimit
    };
  }

  getWinner(): string | null {
    return this.winner;
  }
}
