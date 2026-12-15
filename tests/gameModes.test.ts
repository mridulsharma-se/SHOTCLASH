import { describe, expect, it } from "vitest";
import type { ArenaMapId } from "../shared/gameConfig.js";
import type { GameModeContext, ModePlayer, TeamId } from "../shared/gameModes.js";
import { CaptureTheFlagMode } from "../server/src/modes/CaptureTheFlagMode.js";
import { GunGameMode } from "../server/src/modes/GunGameMode.js";
import { HardpointMode } from "../server/src/modes/HardpointMode.js";

function player(sessionId: string, name: string, team: TeamId, x: number, z: number): ModePlayer {
  return { sessionId, name, team, x, z, health: 100, connected: true };
}

function createHarness(mapId: ArenaMapId = "industrial") {
  const players = new Map<string, ModePlayer>();
  const weapons = new Map<string, string>();
  const scores: [number, number] = [0, 0];
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  let winner: string | null = null;
  const context: GameModeContext = {
    mapId,
    getPlayers: () => Array.from(players.values()),
    getPlayer: (sessionId) => players.get(sessionId),
    setWeapon: (sessionId, weaponId) => { weapons.set(sessionId, weaponId); },
    addTeamScore: (team, points) => { scores[team] += points; },
    broadcast: (type, payload) => { events.push({ type, payload }); },
    finish: (name) => { winner = name; }
  };
  return { context, players, weapons, scores, events, getWinner: () => winner };
}

describe("SHOTCLASH additional game modes", () => {
  it("starts every Gun Game player on the same weapon and advances only the killer", () => {
    const harness = createHarness();
    const red = player("red", "Red", 0, -10, 0);
    const blue = player("blue", "Blue", 1, 10, 0);
    harness.players.set(red.sessionId, red);
    harness.players.set(blue.sessionId, blue);
    const mode = new GunGameMode(harness.context);

    mode.onPlayerJoin(red);
    mode.onPlayerJoin(blue);
    expect(harness.weapons.get(red.sessionId)).toBe("assaultRifle");
    expect(harness.weapons.get(blue.sessionId)).toBe("assaultRifle");

    mode.onElimination(red, blue);
    mode.onPlayerDeath(red);
    expect(harness.weapons.get(red.sessionId)).toBe("smg");
    const hud = mode.getHudState();
    expect(hud.mode).toBe("gungame");
    if (hud.mode === "gungame") {
      expect(hud.players.find((entry) => entry.sessionId === red.sessionId)?.stage).toBe(1);
    }
    expect(harness.weapons.get(blue.sessionId)).toBe("assaultRifle");
    expect(harness.getWinner()).toBeNull();
  });

  it("requires an elimination with the final weapon to win Gun Game", () => {
    const harness = createHarness();
    const red = player("red", "Red", 0, -10, 0);
    const blue = player("blue", "Blue", 1, 10, 0);
    harness.players.set(red.sessionId, red);
    harness.players.set(blue.sessionId, blue);
    const mode = new GunGameMode(harness.context);
    mode.onPlayerJoin(red);
    mode.onPlayerJoin(blue);

    for (let kill = 0; kill < 4; kill += 1) mode.onElimination(red, blue);
    expect(harness.weapons.get(red.sessionId)).toBe("pistol");
    expect(mode.getWinner()).toBeNull();

    mode.onElimination(red, blue);
    expect(mode.getWinner()).toBe("Red");
    expect(harness.getWinner()).toBe("Red");
  });

  it("captures an enemy flag only after returning to base with the home flag safe", () => {
    const harness = createHarness();
    const red = player("red", "Red", 0, 25, 0);
    const blue = player("blue", "Blue", 1, 25, 12);
    harness.players.set(red.sessionId, red);
    harness.players.set(blue.sessionId, blue);
    const mode = new CaptureTheFlagMode(harness.context);

    mode.onPlayerJoin(red);
    mode.onPlayerJoin(blue);
    mode.tick(16);
    const firstHud = mode.getHudState();
    expect(firstHud.mode).toBe("ctf");
    if (firstHud.mode === "ctf") {
      expect(firstHud.flags.blue.status).toBe("carried");
      expect(firstHud.flags.blue.carrierName).toBe("Red");
    }

    red.x = -25;
    red.z = 0;
    mode.tick(16);
    expect(harness.scores[0]).toBe(1);
    const capturedHud = mode.getHudState();
    if (capturedHud.mode === "ctf") expect(capturedHud.flags.blue.status).toBe("home");
  });

  it("drops a carried flag on death and lets the defending team return it", () => {
    const harness = createHarness();
    const red = player("red", "Red", 0, 25, 0);
    const blue = player("blue", "Blue", 1, 25, 12);
    harness.players.set(red.sessionId, red);
    harness.players.set(blue.sessionId, blue);
    const mode = new CaptureTheFlagMode(harness.context);

    mode.onPlayerJoin(red);
    mode.onPlayerJoin(blue);
    mode.tick(16);
    mode.onPlayerDeath(red);
    red.health = 0;
    const droppedHud = mode.getHudState();
    expect(droppedHud.mode).toBe("ctf");
    if (droppedHud.mode === "ctf") expect(droppedHud.flags.blue.status).toBe("dropped");

    blue.x = 25;
    blue.z = 0;
    mode.tick(16);
    const returnedHud = mode.getHudState();
    if (returnedHud.mode === "ctf") expect(returnedHud.flags.blue.status).toBe("home");
  });

  it("awards Hardpoint points only to an uncontested team and rotates the objective", () => {
    const harness = createHarness();
    const red = player("red", "Red", 0, -24, 0);
    const blue = player("blue", "Blue", 1, 24, 0);
    harness.players.set(red.sessionId, red);
    harness.players.set(blue.sessionId, blue);
    const mode = new HardpointMode(harness.context);

    mode.tick(1000);
    expect(harness.scores[0]).toBe(1);
    expect(harness.scores[1]).toBe(0);

    blue.x = -24;
    blue.z = 0;
    mode.tick(1000);
    expect(harness.scores[0]).toBe(1);
    const contestedHud = mode.getHudState();
    expect(contestedHud.mode).toBe("hardpoint");
    if (contestedHud.mode === "hardpoint") expect(contestedHud.contested).toBe(true);

    blue.x = 24;
    blue.z = 0;
    mode.tick(1000);
    expect(harness.scores[0]).toBe(2);

    blue.x = 24;
    blue.z = 20;
    mode.tick(60_000);
    const rotatedHud = mode.getHudState();
    if (rotatedHud.mode === "hardpoint") {
      expect(rotatedHud.pointIndex).toBe(1);
      expect(rotatedHud.pointCount).toBeGreaterThan(1);
    }
  });
  it("resets partial Hardpoint hold time when control changes teams", () => {
    const harness = createHarness();
    const red = player("red", "Red", 0, -24, 0);
    const blue = player("blue", "Blue", 1, 24, 0);
    harness.players.set(red.sessionId, red);
    harness.players.set(blue.sessionId, blue);
    const mode = new HardpointMode(harness.context);

    mode.tick(600);
    red.x = 24;
    red.z = 20;
    blue.x = -24;
    blue.z = 0;
    mode.tick(600);
    expect(harness.scores[0]).toBe(0);
    expect(harness.scores[1]).toBe(0);

    mode.tick(400);
    expect(harness.scores[0]).toBe(0);
    expect(harness.scores[1]).toBe(1);
  });

});
