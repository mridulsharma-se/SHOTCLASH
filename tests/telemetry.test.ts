import { describe, expect, it } from "vitest";
import {
  getTelemetrySnapshot,
  recordInvalidMessage,
  recordLatency,
  recordMessage,
  recordReconnect,
  recordRoomCreated,
  recordRoomDisposed,
  recordTick,
  removePlayer,
  setPlayerConnected
} from "../server/src/telemetry.js";

describe("server telemetry", () => {
  it("tracks room, player, tick, message, latency, reconnect and invalid-message metrics", () => {
    const roomId = "telemetry-test-room";
    const sessionId = "telemetry-test-player";
    const before = getTelemetrySnapshot();
    recordRoomCreated(roomId);
    setPlayerConnected(roomId, sessionId, true);
    recordTick(roomId, 17.5, 1000 / 60);
    recordMessage("input");
    recordLatency(37);
    recordReconnect();
    recordInvalidMessage("test-invalid");

    const current = getTelemetrySnapshot();
    expect(current.activeRooms).toBe(before.activeRooms + 1);
    expect(current.connectedPlayers).toBe(before.connectedPlayers + 1);
    expect(current.serverTickRate).toBeGreaterThan(0);
    expect(current.averageRoomTickRate).toBeGreaterThan(0);
    expect(current.simulationTickDriftMs).toBeGreaterThan(0);
    expect(current.messageThroughputPerSecond).toBeGreaterThan(0);
    expect(current.totalMessages).toBe(before.totalMessages + 1);
    expect(current.invalidMessageCount).toBe(before.invalidMessageCount + 1);
    expect(current.reconnectionFrequency.total).toBe(before.reconnectionFrequency.total + 1);
    expect(current.networkLatencyMs.samples).toBeGreaterThan(0);
    expect(current.networkLatencyMs.average).toBeGreaterThan(0);
    expect(current.memoryBytes.rss).toBeGreaterThan(0);

    setPlayerConnected(roomId, sessionId, false);
    removePlayer(roomId, sessionId);
    recordRoomDisposed(roomId);
    expect(getTelemetrySnapshot().activeRooms).toBe(before.activeRooms);
  });
});
