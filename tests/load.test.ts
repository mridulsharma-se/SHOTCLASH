import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@colyseus/sdk";
import { Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { ArenaRoom } from "../server/src/ArenaRoom.js";
import { getTelemetrySnapshot } from "../server/src/telemetry.js";

let gameServer: Server | undefined;
let serverUrl = "";
const shotSequences = new WeakMap<object, number>();

async function getFreePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const address = probe.address() as AddressInfo;
  await new Promise<void>((resolve, reject) => {
    probe.close((error) => error ? reject(error) : resolve());
  });
  return address.port;
}

async function waitFor(condition: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for load-test state.");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function sendSustainedShots(room: any, count: number): Promise<void> {
  for (let shot = 0; shot < count; shot += 1) {
    const before = room.state.players.get(room.sessionId)?.ammo ?? 0;
    const deadline = Date.now() + 4_000;
    while ((room.state.players.get(room.sessionId)?.ammo ?? before) >= before) {
      const sequence = (shotSequences.get(room) ?? 0) + 1;
      shotSequences.set(room, sequence);
      room.send("shoot", { yaw: 0, pitch: 0, sequence, clientTimestamp: Date.now() });
      if (Date.now() >= deadline) throw new Error("Server did not process sustained firing input.");
      await new Promise((resolve) => setTimeout(resolve, 35));
    }
  }
}

describe("multiplayer load profile", () => {
  beforeAll(async () => {
    const port = await getFreePort();
    gameServer = new Server({
      transport: new WebSocketTransport({ server: createHttpServer() })
    });
    gameServer.define("ffa", ArenaRoom).filterBy(["mapId"]);
    gameServer.define("tdm", ArenaRoom).filterBy(["mapId"]);
    gameServer.define("private", ArenaRoom);
    await gameServer.listen(port);
    serverUrl = "http://127.0.0.1:" + port;
  }, 15_000);

  afterAll(async () => {
    await gameServer?.gracefullyShutdown(false);
  }, 15_000);

  it("profiles eight clients, multiple rooms, room churn, movement, firing and network recovery", async () => {
    const clients = Array.from({ length: 13 }, () => new Client(serverUrl));
    const rooms: any[] = [];
    const firstRoom = await clients[0]!.create("ffa", {
      name: "Load-0", mode: "ffa", mapId: "industrial"
    });
    rooms.push(firstRoom);

    try {
      for (let index = 1; index < 8; index += 1) {
        rooms.push(await clients[index]!.joinById(firstRoom.roomId, { name: "Load-" + index }));
      }
      await waitFor(() => firstRoom.state.players.size === 8);
      await waitFor(() => firstRoom.state.phase === "live");
      expect(firstRoom.state.players.size).toBe(8);
      const firstRoomObserver = rooms[1]!;

      const secondRoom = await clients[8]!.create("ffa", {
        name: "Cargo-0", mode: "ffa", mapId: "cargo"
      });
      rooms.push(secondRoom);
      for (let index = 9; index < 12; index += 1) {
        rooms.push(await clients[index]!.joinById(secondRoom.roomId, { name: "Cargo-" + index }));
      }
      await waitFor(() => secondRoom.state.players.size === 4);
      await waitFor(() => secondRoom.state.phase === "live");
      expect(secondRoom.state.players.size).toBe(4);
      expect(firstRoom.roomId).not.toBe(secondRoom.roomId);

      for (const room of rooms) {
        room.send("input", { sequence: 1, forward: 1, strafe: 0, jump: false, sprint: true, yaw: 0 });
      }
      await waitFor(() => rooms.every((room) =>
        (room.state.players.get(room.sessionId)?.lastProcessedInput ?? 0) >= 1
      ));
      for (let sequence = 2; sequence <= 30; sequence += 1) {
        for (const room of rooms) {
          room.send("input", {
            sequence,
            forward: sequence % 2 === 0 ? 1 : 0,
            strafe: sequence % 2 === 0 ? 0 : 1,
            jump: false,
            sprint: true,
            yaw: 0
          });
        }
      }
      await waitFor(() => rooms.every((room) =>
        (room.state.players.get(room.sessionId)?.lastProcessedInput ?? 0) >= 30
      ));

      for (const room of rooms) await sendSustainedShots(room, 3);
      // Shot acknowledgements and schema replication are asynchronous; wait
      // for the server-authoritative ammo values before asserting the load profile.
      await waitFor(() => rooms.every((room) =>
        (room.state.players.get(room.sessionId)?.ammo ?? 30) <= 27
      ), 20000);
      expect(rooms.every((room) =>
        (room.state.players.get(room.sessionId)?.ammo ?? 30) <= 27
      )).toBe(true);

      const reconnectingRoom = rooms[0]!;
      const reconnectingSessionId = reconnectingRoom.sessionId;
      const reconnectToken = reconnectingRoom.reconnectionToken;
      (reconnectingRoom as any).reconnection.enabled = false;
      await reconnectingRoom.leave(false);
      rooms[0] = undefined;
      await waitFor(() => firstRoomObserver.state.players.get(reconnectingSessionId)?.connected === false);
      const resumedRoom = await clients[0]!.reconnect(reconnectToken);
      rooms[0] = resumedRoom;
      await waitFor(() => firstRoomObserver.state.players.get(reconnectingSessionId)?.connected === true);
      expect(resumedRoom.sessionId).toBe(reconnectingSessionId);
      resumedRoom.send("input", {
        sequence: 31, forward: 0, strafe: 1, jump: false, sprint: false, yaw: 0
      });
      await waitFor(() => (firstRoomObserver.state.players.get(reconnectingSessionId)?.lastProcessedInput ?? 0) >= 31);

      const firstRoomId = firstRoom.roomId;
      const departingRoom = rooms[7]!;
      await departingRoom.leave();
      rooms[7] = undefined;
      await waitFor(() => firstRoomObserver.state.players.size === 7);
      const replacement = await clients[7]!.joinById(firstRoomId, { name: "Replacement" });
      rooms[7] = replacement;
      await waitFor(() => firstRoomObserver.state.players.size === 8);

      const baselineRoomCount = getTelemetrySnapshot().activeRooms;
      for (let cycle = 0; cycle < 3; cycle += 1) {
        const transientRoom = await clients[12]!.create("private", {
          name: "Lifecycle-" + cycle, privateRoom: true, mode: "ffa", mapId: "industrial"
        });
        await transientRoom.leave();
        await waitFor(() => getTelemetrySnapshot().activeRooms === baselineRoomCount);
      }

      expect(getTelemetrySnapshot().activeRooms).toBeGreaterThanOrEqual(2);
      expect(getTelemetrySnapshot().connectedPlayers).toBeGreaterThanOrEqual(12);
    } finally {
      await Promise.all(rooms.filter(Boolean).map((room) => room.leave().catch(() => undefined)));
    }
  }, 75_000);
});
