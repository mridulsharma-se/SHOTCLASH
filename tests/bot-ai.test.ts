import { describe, expect, it } from "vitest";
import { ARENA_BLOCKERS, CARGO_BLOCKERS } from "../shared/arenaGeometry.js";
import {
  chooseSafeSpawn,
  createNavigationGrid,
  findPath,
  getBotDifficultyProfile,
  getBotHitChance,
  getWeaponForDistance,
  hasLineOfSight,
  isAttackReady,
  isRespawnReady,
  isPointWalkable,
  nextBotRandom,
  type BotDifficulty
} from "../client/src/game/BotAI.js";

describe("offline bot navigation", () => {
  it("routes around central INDUSTRIAL-01 cover without crossing blocked cells", () => {
    const grid = createNavigationGrid(ARENA_BLOCKERS);
    const path = findPath(grid, -8, 0, 8, 0);
    expect(path.length).toBeGreaterThan(0);
    expect(path.length / 2).toBeGreaterThan(6);
    let detoursAroundCover = false;
    for (let index = 0; index < path.length; index += 2) {
      const x = path[index]!;
      const z = path[index + 1]!;
      expect(isPointWalkable(x, z, ARENA_BLOCKERS)).toBe(true);
      if (Math.abs(z) > 0.1) detoursAroundCover = true;
    }
    expect(detoursAroundCover).toBe(true);
  });

  it("routes around CARGO-02 container lanes using cargo-specific blockers", () => {
    const grid = createNavigationGrid(CARGO_BLOCKERS);
    const path = findPath(grid, -25, 0, 25, 0);
    expect(path.length).toBeGreaterThan(0);
    for (let index = 0; index < path.length; index += 2) {
      expect(isPointWalkable(path[index]!, path[index + 1]!, CARGO_BLOCKERS)).toBe(true);
    }
  });
});

describe("map-aware bot line of sight", () => {
  it("blocks a shot through the central industrial cover", () => {
    expect(hasLineOfSight({ x: -8, z: 0 }, { x: 8, z: 0 }, ARENA_BLOCKERS)).toBe(false);
  });

  it("allows a clear sightline along the open industrial perimeter", () => {
    expect(hasLineOfSight({ x: -25, z: 25 }, { x: 25, z: 25 }, ARENA_BLOCKERS)).toBe(true);
  });

  it("blocks sight through the cargo container row", () => {
    expect(hasLineOfSight({ x: -25, z: 0 }, { x: 25, z: 0 }, CARGO_BLOCKERS)).toBe(false);
  });
});

describe("bot attack timing and difficulty", () => {
  it("does not respawn a bot before its deadline", () => {
    expect(isRespawnReady(3199, 3200)).toBe(false);
    expect(isRespawnReady(3200, 3200)).toBe(true);
  });

  it("does not fire before the attack cooldown or while reloading", () => {
    expect(isAttackReady(999, 1000)).toBe(false);
    expect(isAttackReady(1000, 1000)).toBe(true);
    expect(isAttackReady(1800, 1000, 1801)).toBe(false);
    expect(isAttackReady(1801, 1000, 1801)).toBe(true);
  });

  it("makes EASY slower and less accurate than NORMAL and HARD", () => {
    const levels: BotDifficulty[] = ["EASY", "NORMAL", "HARD"];
    const profiles = levels.map(getBotDifficultyProfile);
    expect(profiles[0]!.reactionMs).toBeGreaterThan(profiles[1]!.reactionMs);
    expect(profiles[1]!.reactionMs).toBeGreaterThan(profiles[2]!.reactionMs);
    expect(profiles[0]!.accuracy).toBeLessThan(profiles[1]!.accuracy);
    expect(profiles[1]!.accuracy).toBeLessThan(profiles[2]!.accuracy);
    expect(getBotHitChance(profiles[0]!, 12, 30, false))
      .toBeLessThan(getBotHitChance(profiles[2]!, 12, 30, false));
  });

  it("selects a sensible weapon for each engagement distance", () => {
    expect(getWeaponForDistance(4)).toBe("shotgun");
    expect(getWeaponForDistance(10)).toBe("smg");
    expect(getWeaponForDistance(18)).toBe("assaultRifle");
    expect(getWeaponForDistance(26)).toBe("sniper");
  });

  it("uses a deterministic per-bot random stream", () => {
    const first = { rngState: 0x12345678 };
    const second = { rngState: 0x12345678 };
    expect(nextBotRandom(first)).toBe(nextBotRandom(second));
    expect(nextBotRandom(first)).toBe(nextBotRandom(second));
    expect(first.rngState).toBe(second.rngState);
  });
});

describe("safe bot respawning", () => {
  it("chooses a clear spawn away from the player and existing bots", () => {
    const candidates = [
      { x: -25, z: -25 },
      { x: 25, z: -25 },
      { x: 25, z: 25 },
      { x: -25, z: 25 },
      { x: 0, z: 0 }
    ];
    const player = { x: -25, z: -25 };
    const existingBot = { x: 25, z: -25 };
    const spawn = chooseSafeSpawn(candidates, ARENA_BLOCKERS, [player, existingBot], 8);
    expect(spawn).not.toBeNull();
    expect(isPointWalkable(spawn!.x, spawn!.z, ARENA_BLOCKERS)).toBe(true);
    expect(Math.hypot(spawn!.x - player.x, spawn!.z - player.z)).toBeGreaterThanOrEqual(8);
    expect(Math.hypot(spawn!.x - existingBot.x, spawn!.z - existingBot.z)).toBeGreaterThanOrEqual(8);
  });

  it("never chooses a cargo spawn inside a container blocker", () => {
    const spawn = chooseSafeSpawn(
      [{ x: -16, z: -14 }, { x: -25, z: 0 }, { x: 25, z: 25 }],
      CARGO_BLOCKERS,
      [{ x: 25, z: 0 }],
      8
    );
    expect(spawn).not.toBeNull();
    expect(isPointWalkable(spawn!.x, spawn!.z, CARGO_BLOCKERS)).toBe(true);
  });
});
