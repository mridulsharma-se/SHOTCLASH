import { describe, expect, it } from "vitest";
import {
  ScorestreakService,
  type ScorestreakAdapter,
  type ScorestreakEnemy,
  type ScorestreakPlayer
} from "../server/src/ScorestreakService.js";

interface SentMessage {
  sessionId: string;
  message: string;
  payload: any;
}

function createHarness() {
  const players = new Map<string, ScorestreakPlayer>();
  const sent: SentMessage[] = [];
  const broadcasts: Array<{ message: string; payload: any }> = [];
  const refilled: string[] = [];
  const adapter: ScorestreakAdapter = {
    getPlayer: (sessionId) => players.get(sessionId),
    getEnemies: (sessionId): readonly ScorestreakEnemy[] => {
      const source = players.get(sessionId);
      if (!source) return [];
      return Array.from(players.values())
        .filter((player) => player.sessionId !== sessionId && player.health > 0
          && player.team !== source.team)
        .map((player) => ({ sessionId: player.sessionId, x: player.x, z: player.z }));
    },
    sendToPlayer: (sessionId, message, payload) => sent.push({ sessionId, message, payload }),
    broadcast: (message, payload) => broadcasts.push({ message, payload }),
    refillAmmo: (sessionId) => { refilled.push(sessionId); }
  };
  const service = new ScorestreakService(adapter);
  const addPlayer = (sessionId: string, team: number, x = 0, z = 0, yaw = 0): void => {
    players.set(sessionId, { sessionId, team, x, z, yaw, health: 100, name: sessionId });
    service.registerPlayer(sessionId, 0);
  };
  const awardKills = (sessionId: string, count: number, now = 100): void => {
    for (let index = 0; index < count; index += 1) service.awardKill(sessionId, now + index);
  };
  return { service, players, sent, broadcasts, refilled, addPlayer, awardKills };
}

describe("ScorestreakService", () => {
  it("awards kill and server-validated objective points with a hard cap", () => {
    const h = createHarness();
    h.addPlayer("alpha", 0);
    h.service.awardKill("alpha", 10);
    h.service.awardObjective("alpha", 11);
    h.awardKills("alpha", 20, 20);
    const updates = h.sent.filter((entry) => entry.message === "scorestreak:update");
    expect(updates.at(-1)?.payload.points).toBe(1000);
    expect(updates.at(-1)?.payload.maxPoints).toBe(1000);
  });

  it("reveals exact recon contacts only to the activating player", () => {
    const h = createHarness();
    h.addPlayer("alpha", 0, 0, 0, 0);
    h.addPlayer("bravo", 1, 8, -10, 0);
    h.awardKills("alpha", 3);
    expect(h.service.activate("alpha", "reconPulse", 1000)).toEqual({ ok: true });
    const recon = h.sent.filter((entry) => entry.message === "scorestreak:recon");
    expect(recon).toHaveLength(1);
    expect(recon[0]?.sessionId).toBe("alpha");
    expect(recon[0]?.payload.contacts).toEqual([{ sessionId: "bravo", x: 8, z: -10 }]);
    expect(h.sent.some((entry) => entry.sessionId === "bravo" && entry.message === "scorestreak:recon")).toBe(false);
  });

  it("limits tactical scan to nearby enemies and returns approximate bearings", () => {
    const h = createHarness();
    h.addPlayer("alpha", 0, 0, 0, 0);
    h.addPlayer("near", 1, 4, -4, 0);
    h.addPlayer("far", 1, 0, -25, 0);
    h.awardKills("alpha", 3);
    expect(h.service.activate("alpha", "tacticalScan", 1000)).toEqual({ ok: true });
    const scan = h.sent.find((entry) => entry.message === "scorestreak:scan");
    expect(scan?.payload.contacts).toHaveLength(1);
    expect(scan?.payload.contacts[0].distanceBand).toBe("near");
    expect(scan?.payload.contacts[0].bearing).toBeCloseTo(Math.PI / 4);
  });

  it("refills ammunition through the server adapter and consumes points", () => {
    const h = createHarness();
    h.addPlayer("alpha", 0);
    h.awardKills("alpha", 4);
    expect(h.service.activate("alpha", "supplyDrop", 1000)).toEqual({ ok: true });
    expect(h.refilled).toEqual(["alpha"]);
    const update = h.sent.filter((entry) => entry.message === "scorestreak:update").at(-1);
    expect(update?.payload.points).toBe(0);
  });

  it("applies temporary damage reduction and removes it on expiry", () => {
    const h = createHarness();
    h.addPlayer("alpha", 0);
    h.awardKills("alpha", 5);
    expect(h.service.activate("alpha", "emergencySupport", 1000)).toEqual({ ok: true });
    expect(h.service.getDamageMultiplier("alpha", 2000)).toBe(0.65);
    h.service.tick(8001);
    expect(h.service.getDamageMultiplier("alpha", 8001)).toBe(1);
    expect(h.broadcasts.some((entry) => entry.message === "scorestreak:effectEnd")).toBe(true);
  });

  it("rejects unavailable abilities and enforces both global and per-ability cooldowns", () => {
    const h = createHarness();
    h.addPlayer("alpha", 0);
    h.awardKills("alpha", 10);
    expect(h.service.activate("alpha", "tacticalScan", 1000)).toEqual({ ok: true });
    expect(h.service.activate("alpha", "supplyDrop", 2000)).toEqual({ ok: false, reason: "global-cooldown" });
    expect(h.service.activate("alpha", "tacticalScan", 10000)).toEqual({ ok: false, reason: "cooldown" });
    expect(h.service.activate("alpha", "supplyDrop", 10000)).toEqual({ ok: true });
  });

  it("resets unspent points and active effects on death but preserves cooldowns", () => {
    const h = createHarness();
    h.addPlayer("alpha", 0);
    h.awardKills("alpha", 5);
    expect(h.service.activate("alpha", "emergencySupport", 1000)).toEqual({ ok: true });
    h.service.awardKill("alpha", 2000);
    h.service.resetOnDeath("alpha", 2500);
    const update = h.sent.filter((entry) => entry.message === "scorestreak:update").at(-1);
    expect(update?.payload.points).toBe(0);
    expect(update?.payload.cooldownUntil.emergencySupport).toBe(71000);
    expect(h.service.getDamageMultiplier("alpha", 2500)).toBe(1);
  });

  it("replicates defensive-effect termination when an active player leaves", () => {
    const h = createHarness();
    h.addPlayer("alpha", 0);
    h.awardKills("alpha", 5);
    expect(h.service.activate("alpha", "emergencySupport", 1000)).toEqual({ ok: true });
    h.service.removePlayer("alpha", 2000);
    expect(h.broadcasts.some((entry) => entry.message === "scorestreak:effectEnd"
      && entry.payload.sessionId === "alpha" && entry.payload.ability === "emergencySupport")).toBe(true);
    expect(h.service.getDamageMultiplier("alpha", 2000)).toBe(1);
  });

  it("does not activate for dead or missing players", () => {
    const h = createHarness();
    h.addPlayer("alpha", 0);
    h.awardKills("alpha", 5);
    h.players.get("alpha")!.health = 0;
    expect(h.service.activate("alpha", "emergencySupport", 1000)).toEqual({ ok: false, reason: "dead" });
    expect(h.service.activate("missing", "reconPulse", 1000)).toEqual({ ok: false, reason: "player-not-found" });
  });
});
