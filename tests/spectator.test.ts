import { describe, expect, it } from "vitest";
import { SpectatorHistoryBuffer, canReceiveLivePlayerEvent, canSpectatePlayer, createKillcamPayload } from "../server/src/SpectatorService.js";

const viewer = { sessionId: "viewer", name: "Downed", team: 0, health: 0, connected: true };
const teammate = { sessionId: "mate", name: "Ally", team: 0, health: 100, connected: true };
const enemy = { sessionId: "enemy", name: "Opponent", team: 1, health: 100, connected: true };

describe("server-authoritative spectator policy", () => {
  it("allows a dead TDM player to spectate a living connected teammate", () => {
    expect(canSpectatePlayer(viewer, teammate, "tdm", "live")).toBe(true);
  });

  it("rejects enemy, FFA, living-viewer and finished-match targets", () => {
    expect(canSpectatePlayer(viewer, enemy, "tdm", "live")).toBe(false);
    expect(canSpectatePlayer(viewer, teammate, "ffa", "live")).toBe(false);
    expect(canSpectatePlayer({ ...viewer, health: 100 }, teammate, "tdm", "live")).toBe(false);
    expect(canSpectatePlayer(viewer, teammate, "tdm", "finished")).toBe(false);
  });

  it("rejects dead or disconnected teammate targets", () => {
    expect(canSpectatePlayer(viewer, { ...teammate, health: 0 }, "tdm", "live")).toBe(false);
    expect(canSpectatePlayer(viewer, { ...teammate, connected: false }, "tdm", "live")).toBe(false);
  });
});

describe("spectator event visibility", () => {
  it("does not send enemy combat events to dead spectators", () => {
    expect(canReceiveLivePlayerEvent(viewer, enemy, "ffa", "live")).toBe(false);
    expect(canReceiveLivePlayerEvent(viewer, enemy, "tdm", "live")).toBe(false);
    expect(canReceiveLivePlayerEvent(viewer, teammate, "tdm", "live")).toBe(true);
    expect(canReceiveLivePlayerEvent({ ...viewer, health: 100 }, enemy, "ffa", "live")).toBe(true);
    expect(canReceiveLivePlayerEvent(viewer, enemy, "ffa", "finished")).toBe(true);
  });
});

describe("spectator snapshot history", () => {
  it("keeps a bounded recent window and returns frames in chronological order", () => {
    const history = new SpectatorHistoryBuffer();
    for (let index = 0; index <= 180; index += 1) {
      history.record({
        timestamp: index * 50, sessionId: "attacker", name: "Rival",
        x: index, y: 0.92, z: -index, yaw: 0.1, pitch: 0,
        team: 1, weaponId: "assaultRifle", alive: true, serverTick: index, lifeId: 0
      });
    }
    const frames = history.getWindow("attacker", 6_000, 9_000, 10);
    expect(frames.length).toBe(10);
    expect(frames[0]!.timestamp).toBeLessThan(frames[frames.length - 1]!.timestamp);
    expect(frames[frames.length - 1]!.timestamp).toBe(9_000);
  });

  it("builds a killcam from only the server-recorded attacker timeline", () => {
    const history = new SpectatorHistoryBuffer();
    for (let index = 0; index <= 80; index += 1) {
      history.record({
        timestamp: index * 50, sessionId: "attacker", name: "Rival",
        x: index / 10, y: 0.92, z: -index / 10, yaw: 0.2, pitch: -0.1,
        team: 1, weaponId: "sniper", alive: true, serverTick: index, lifeId: index < 60 ? 0 : 1
      });
    }
    const payload = createKillcamPayload({
      history,
      attacker: { sessionId: "attacker", name: "Rival", team: 1, health: 100, connected: true },
      attackerLifeId: 1,
      victim: { sessionId: "victim", name: "Downed", team: 0, health: 0, connected: true },
      weaponId: "sniper",
      weaponLabel: "LONGSHOT 7",
      damage: 100,
      now: 4_000
    });
    expect(payload.attackerName).toBe("Rival");
    expect(payload.weaponLabel).toBe("LONGSHOT 7");
    expect(payload.damage).toBe(100);
    expect(payload.frames.length).toBeGreaterThan(1);
    expect(payload.frames.every((frame) => frame.sessionId === "attacker")).toBe(true);
    expect(payload.frames.every((frame) => frame.lifeId === 1 && frame.alive)).toBe(true);
  });
});
