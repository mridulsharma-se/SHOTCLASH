import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@colyseus/sdk";
import { Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { ArenaRoom } from "../server/src/ArenaRoom.js";

let gameServer: Server | undefined;
let serverUrl = "";

async function getFreePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => resolve());
  });
  const address = probe.address() as AddressInfo;
  const port = address.port;
  await new Promise<void>((resolve, reject) => {
    probe.close((error) => error ? reject(error) : resolve());
  });
  return port;
}

async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const startedAt = Date.now();
  while (!condition()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error("Timed out waiting for multiplayer state synchronization.");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function movePlayerTo(
  room: any,
  sessionId: string,
  x: number,
  z: number,
  yaw: number
): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const player = room.state.players.get(sessionId);
    if (!player) throw new Error("Player disappeared during movement test.");
    if (Math.abs(player.x - x) < 0.05 && Math.abs(player.z - z) < 0.05) break;
    room.send("move", { x, y: 0.92, z, yaw });
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await waitFor(() => {
    const player = room.state.players.get(sessionId);
    return Boolean(player && Math.abs(player.x - x) < 0.05 && Math.abs(player.z - z) < 0.05);
  });
}

describe("Colyseus multiplayer rooms", () => {
  beforeAll(async () => {
    const port = await getFreePort();
    const httpServer = createHttpServer();
    gameServer = new Server({
      transport: new WebSocketTransport({ server: httpServer })
    });
    gameServer.define("ffa", ArenaRoom);
    gameServer.define("tdm", ArenaRoom);
    gameServer.define("private", ArenaRoom);
    await gameServer.listen(port);
    serverUrl = "http://127.0.0.1:" + port;
  }, 15000);

  afterAll(async () => {
    await gameServer?.gracefullyShutdown(false);
  }, 15000);

  it("joins two players into one FFA room and synchronizes weapon changes", async () => {
    const clientA = new Client(serverUrl);
    const clientB = new Client(serverUrl);
    let roomA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let roomB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;

    try {
      roomA = await clientA.joinOrCreate("ffa", { name: "Alpha", mode: "ffa" });
      roomB = await clientB.joinOrCreate("ffa", { name: "Bravo", mode: "ffa" });
      const stateA = roomA.state as any;
      const stateB = roomB.state as any;

      await waitFor(() => stateA.players.size === 2 && stateB.players.size === 2);
      expect(stateA.mode).toBe("ffa");
      expect(stateA.players.size).toBe(2);

      roomA.send("equip", { weaponId: "sniper" });
      await waitFor(() => stateA.players.get(roomA!.sessionId)?.weaponId === "sniper");
      expect(stateA.players.get(roomA.sessionId)?.ammo).toBe(5);

      roomA.send("equip", { weaponId: "assaultRifle" });
      await waitFor(() => stateA.players.get(roomA!.sessionId)?.weaponId === "assaultRifle");
      const beforeTeleport = stateA.players.get(roomA.sessionId);
      const beforeTeleportX = beforeTeleport.x;
      const beforeTeleportZ = beforeTeleport.z;
      roomA.send("move", { x: 25, y: 0.92, z: 0, yaw: Math.PI / 2 });
      await waitFor(() => stateA.players.get(roomA!.sessionId)?.x !== beforeTeleportX);
      const afterTeleport = stateA.players.get(roomA.sessionId);
      expect(Math.hypot(afterTeleport.x - beforeTeleportX, afterTeleport.z - beforeTeleportZ)).toBeLessThanOrEqual(0.7);
      await movePlayerTo(roomA, roomA.sessionId, 25, 0, Math.PI / 2);
      await movePlayerTo(roomB, roomB.sessionId, 15, 0, 0);

      for (let shot = 0; shot < 3; shot += 1) {
        roomA.send("shoot", { yaw: Math.PI / 2, pitch: 0 });
        await new Promise((resolve) => setTimeout(resolve, 130));
      }
      await waitFor(() => stateA.players.get(roomB!.sessionId)?.health === 0);
      expect(stateA.players.get(roomA.sessionId)?.kills).toBe(1);
      expect(stateA.players.get(roomA.sessionId)?.ammo).toBe(27);
    } finally {
      await roomA?.leave();
      await roomB?.leave();
    }
  }, 15000);

  it("creates TDM teams and lets a second client join a private room by ID", async () => {
    const clientA = new Client(serverUrl);
    const clientB = new Client(serverUrl);
    let tdmA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let tdmB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;
    let privateHost: Awaited<ReturnType<typeof clientA.create>> | undefined;
    let privateGuest: Awaited<ReturnType<typeof clientB.joinById>> | undefined;

    try {
      tdmA = await clientA.joinOrCreate("tdm", { name: "Red", mode: "tdm" });
      tdmB = await clientB.joinOrCreate("tdm", { name: "Blue", mode: "tdm" });
      const tdmStateA = tdmA.state as any;
      const tdmStateB = tdmB.state as any;
      await waitFor(() => tdmStateA.players.size === 2 && tdmStateB.players.size === 2);

      expect(tdmStateA.mode).toBe("tdm");
      expect(tdmStateA.players.get(tdmA.sessionId)?.team).not.toBe(
        tdmStateA.players.get(tdmB.sessionId)?.team
      );

      await tdmA.leave();
      await tdmB.leave();
      tdmA = undefined;
      tdmB = undefined;

      privateHost = await clientA.create("private", { name: "Host", mode: "ffa" });
      privateGuest = await clientB.joinById(privateHost.roomId, { name: "Guest" });
      const privateStateHost = privateHost.state as any;
      const privateStateGuest = privateGuest.state as any;
      await waitFor(() => privateStateHost.players.size === 2 && privateStateGuest.players.size === 2);

      expect(privateStateHost.mode).toBe("ffa");
      expect(privateStateHost.players.size).toBe(2);
    } finally {
      await privateHost?.leave();
      await privateGuest?.leave();
      await tdmA?.leave();
      await tdmB?.leave();
    }
  }, 20000);
});
