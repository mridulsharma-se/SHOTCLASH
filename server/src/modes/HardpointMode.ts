import {
  HARDPOINT_LOCATIONS,
  type GameModeContext,
  type ModePlayer,
  type ObjectiveLocation,
  type ServerGameMode,
  type TeamId
} from "../../../shared/gameModes.js";

const ROTATION_MS = 60_000;
const CONTROL_RADIUS = 6.2;

export class HardpointMode implements ServerGameMode {
  readonly id = "hardpoint" as const;
  readonly teamBased = true;
  private readonly points: readonly ObjectiveLocation[];
  private pointIndex = 0;
  private rotationMsRemaining = ROTATION_MS;
  private scoreAccumulatorMs = 0;
  private scoringTeam: TeamId | null = null;
  private controllingTeam: TeamId | null = null;
  private contested = false;
  private readonly scores: [number, number] = [0, 0];
  private winner: string | null = null;

  constructor(private readonly context: GameModeContext, readonly scoreLimit = 100) {
    this.points = HARDPOINT_LOCATIONS[context.mapId];
  }

  onPlayerJoin(_player: ModePlayer): void {}
  onPlayerDisconnect(_player: ModePlayer): void {}
  onPlayerLeave(_player: ModePlayer): void {}
  onPlayerDeath(_player: ModePlayer): void {}
  onElimination(_killer: ModePlayer, _victim: ModePlayer): void {}

  private updateControl(): void {
    const point = this.points[this.pointIndex]!;
    let redPresent = false;
    let bluePresent = false;
    for (const player of this.context.getPlayers()) {
      if (!player.connected || player.health <= 0) continue;
      if (Math.hypot(player.x - point.x, player.z - point.z) > CONTROL_RADIUS) continue;
      if (player.team === 0) redPresent = true;
      else bluePresent = true;
    }
    this.contested = redPresent && bluePresent;
    this.controllingTeam = this.contested || (!redPresent && !bluePresent)
      ? null
      : redPresent ? 0 : 1;
  }

  private scoreFor(deltaMs: number): void {
    if (this.controllingTeam === null) {
      this.scoreAccumulatorMs = 0;
      this.scoringTeam = null;
      return;
    }
    if (this.scoringTeam !== this.controllingTeam) {
      this.scoreAccumulatorMs = 0;
      this.scoringTeam = this.controllingTeam;
    }
    this.scoreAccumulatorMs += deltaMs;
    while (this.scoreAccumulatorMs >= 1000 && !this.winner) {
      this.scoreAccumulatorMs -= 1000;
      const team = this.controllingTeam;
      this.scores[team] += 1;
      this.context.addTeamScore(team, 1);
      if (this.scores[team] >= this.scoreLimit) {
        const winner = team === 0 ? "RED TEAM" : "BLUE TEAM";
        this.winner = winner;
        this.context.finish(winner);
      }
    }
  }

  tick(deltaMs: number): void {
    if (this.winner || !Number.isFinite(deltaMs) || deltaMs <= 0) return;
    let remainingMs = deltaMs;
    while (remainingMs > 0 && !this.winner) {
      const elapsedMs = Math.min(remainingMs, this.rotationMsRemaining);
      this.updateControl();
      this.scoreFor(elapsedMs);
      this.rotationMsRemaining -= elapsedMs;
      remainingMs -= elapsedMs;

      if (this.rotationMsRemaining <= 0) {
        this.pointIndex = (this.pointIndex + 1) % this.points.length;
        this.rotationMsRemaining = ROTATION_MS;
        this.scoreAccumulatorMs = 0;
        this.scoringTeam = null;
        this.controllingTeam = null;
        this.contested = false;
        const nextPoint = this.points[this.pointIndex]!;
        this.context.broadcast("feed", {
          text: "HARDPOINT ROTATED · " + nextPoint.name,
          kind: "objective"
        });
      }
    }
  }

  getHudState() {
    const point = this.points[this.pointIndex]!;
    return {
      mode: "hardpoint" as const,
      pointIndex: this.pointIndex,
      pointCount: this.points.length,
      pointName: point.name,
      x: point.x,
      z: point.z,
      secondsUntilRotation: Math.ceil(this.rotationMsRemaining / 1000),
      controllingTeam: this.controllingTeam,
      contested: this.contested,
      scoreLimit: this.scoreLimit
    };
  }

  getWinner(): string | null {
    return this.winner;
  }
}
