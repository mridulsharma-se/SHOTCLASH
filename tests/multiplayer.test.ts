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
    await gameServer?.gracefullyShutdown();
  }, 15000);

  it("joins two players into one FFA room and synchronizes weapon changes", async () => {
    const clientA = new Client(serverUrl);
    const clientB = new Client(serverUrl);
    let roomA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let roomB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;

    try {
      roomA = await clientA.joinOrCreate("ffa", { name: "Alpha", mode: "ffa" });
      roomB = await clientB.joinOrCreate("ffa", { name: "Bravo", mode: "ffa" });

      await waitFor(() => roomA!.state.players.size === 2 && roomB!.state.players.size === 2);
      expect(roomA.state.mode).toBe("ffa");
      expect(roomA.state.players.size).toBe(2);

      roomA.send("equip", { weaponId: "sniper" });
      await waitFor(() => roomA!.state.players.get(roomA!.sessionId)?.weaponId === "sniper");
      expect(roomA.state.players.get(roomA.sessionId)?.ammo).toBe(5);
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
      await waitFor(() => tdmA!.state.players.size === 2 && tdmB!.state.players.size === 2);

      expect(tdmA.state.mode).toBe("tdm");
      expect(tdmA.state.players.get(tdmA.sessionId)?.team).not.toBe(
        tdmA.state.players.get(tdmB.sessionId)?.team
      );

      await tdmA.leave();
      await tdmB.leave();
      tdmA = undefined;
      tdmB = undefined;

      privateHost = await clientA.create("private", { name: "Host", mode: "ffa" });
      privateGuest = await clientB.joinById(privateHost.roomId, { name: "Guest" });
      await waitFor(() => privateHost!.state.players.size === 2 && privateGuest!.state.players.size === 2);

      expect(privateHost.state.mode).toBe("ffa");
      expect(privateHost.state.players.size).toBe(2);
    } finally {
      await privateHost?.leave();
      await privateGuest?.leave();
      await tdmA?.leave();
      await tdmB?.leave();
    }
  }, 20000);
});
