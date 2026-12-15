import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@colyseus/sdk";
import { Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { ArenaRoom } from "../server/src/ArenaRoom.js";
import { isPlayerPositionBlocked } from "../shared/arenaGeometry.js";
import { findPrivateRoom } from "../server/src/inviteCodes.js";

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

const shotSequences = new WeakMap<object, number>();

function createShotPayload(
  room: any, yaw: number, pitch = 0, clientTimestamp = Date.now()
): { yaw: number; pitch: number; sequence: number; clientTimestamp: number } {
  const sequence = (shotSequences.get(room) ?? 0) + 1;
  shotSequences.set(room, sequence);
  return { yaw, pitch, sequence, clientTimestamp };
}

function sendShot(room: any, yaw: number, pitch = 0, clientTimestamp = Date.now()) {
  const payload = createShotPayload(room, yaw, pitch, clientTimestamp);
  room.send("shoot", payload);
  return payload;
}

const movementSequences = new WeakMap<object, Map<string, number>>();

function sendMovementInput(
  room: any,
  sessionId: string,
  input: { forward: number; strafe: number; jump: boolean; sprint: boolean; yaw: number }
): void {
  let sequences = movementSequences.get(room);
  if (!sequences) {
    sequences = new Map<string, number>();
    movementSequences.set(room, sequences);
  }
  const processed = room.state?.players?.get(sessionId)?.lastProcessedInput ?? 0;
  const sequence = Math.max(sequences.get(sessionId) ?? 0, processed) + 1;
  sequences.set(sessionId, sequence);
  room.send("input", { sequence, ...input });
}

async function moveWithInput(
  room: any, sessionId: string, forward: number, yaw: number, durationMs: number
): Promise<void> {
  const endAt = Date.now() + durationMs;
  while (Date.now() < endAt) {
    if (!room.state?.players?.get(sessionId)) throw new Error("Moving test player disconnected.");
    sendMovementInput(room, sessionId, { forward, strafe: 0, jump: false, sprint: true, yaw });
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function driveUntilZ(room: any, sessionId: string, targetZ: number): Promise<void> {
  const startZ = room.state?.players?.get(sessionId)?.z;
  if (!Number.isFinite(startZ)) throw new Error("Lag-compensation test target did not spawn.");
  const direction = targetZ > startZ ? 1 : -1;
  const forward = direction > 0 ? -1 : 1; // yaw 0: forward is -Z, backward is +Z.
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const player = room.state?.players?.get(sessionId);
    if (player && (direction > 0 ? player.z >= targetZ : player.z <= targetZ)) return;
    sendMovementInput(room, sessionId, { forward, strafe: 0, jump: false, sprint: true, yaw: 0 });
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const player = room.state?.players?.get(sessionId);
  throw new Error(
    "Timed out accelerating test target to lag-compensation position: " +
    JSON.stringify({ targetZ, z: player?.z, vz: player?.vz, ack: player?.lastProcessedInput })
  );
}

async function movePlayerTo(room: any, sessionId: string, x: number, z: number, yaw: number): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const player = room.state?.players?.get(sessionId);
    if (!player) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      continue;
    }
    if (Math.hypot(player.x - x, player.z - z) < 0.18) {
      sendMovementInput(room, sessionId, { forward: 0, strafe: 0, jump: false, sprint: false, yaw });
      await new Promise((resolve) => setTimeout(resolve, 50));
      return;
    }
    const dx = x - player.x;
    const dz = z - player.z;
    const movementYaw = Math.atan2(-dx, -dz);
    sendMovementInput(room, sessionId, { forward: 1, strafe: 0, jump: false, sprint: true, yaw: movementYaw });
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Timed out moving a test player into position.");
}

describe("Colyseus multiplayer rooms", () => {
  beforeAll(async () => {
    const port = await getFreePort();
    const httpServer = createHttpServer();
    gameServer = new Server({
      transport: new WebSocketTransport({ server: httpServer })
    });
    gameServer.define("ffa", ArenaRoom).filterBy(["mapId"]);
    gameServer.define("tdm", ArenaRoom).filterBy(["mapId"]);
    gameServer.define("private", ArenaRoom);
    await gameServer.listen(port);
    serverUrl = "http://127.0.0.1:" + port;
  }, 15000);

  afterAll(async () => {
    await gameServer?.gracefullyShutdown(false);
  }, 15000);

  it("joins FFA players, validates movement speed, switches weapons and confirms hitscan kills", async () => {
    const clientA = new Client(serverUrl);
    const clientB = new Client(serverUrl);
    const clientC = new Client(serverUrl);
    let roomA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let roomB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;
    let roomC: Awaited<ReturnType<typeof clientC.joinOrCreate>> | undefined;

    try {
      roomA = await clientA.joinOrCreate("ffa", { name: "Alpha", mode: "ffa", mapId: "industrial" });
      roomB = await clientB.joinOrCreate("ffa", { name: "Bravo", mode: "ffa", mapId: "industrial" });
      const stateA = roomA.state as any;
      const stateB = roomB.state as any;

      await waitFor(() => stateA.players?.size === 2 && stateB.players?.size === 2);
      expect(stateA.mode).toBe("ffa");

      const beforeMove = stateB.players.get(roomB.sessionId);
      const beforeX = beforeMove.x;
      const beforeZ = beforeMove.z;
      // Extra client-supplied coordinates are ignored by the strict input parser.
      roomB.send("input", {
        sequence: 1, forward: 0, strafe: 0, jump: false, sprint: false, yaw: 0,
        x: 25, y: 0.92, z: 0
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const afterLegacyPosition = stateB.players.get(roomB.sessionId);
      expect(Math.hypot(afterLegacyPosition.x - beforeX, afterLegacyPosition.z - beforeZ)).toBeLessThan(0.05);
      roomB.send("input", {
        sequence: 2, forward: 0, strafe: 1, jump: false, sprint: false, yaw: 0
      });
      await waitFor(() => stateA.players.size === 2 && stateB.players.get(roomB!.sessionId)?.x !== beforeX);
      const afterMove = stateB.players.get(roomB.sessionId);
      expect(Math.hypot(afterMove.x - beforeX, afterMove.z - beforeZ)).toBeLessThanOrEqual(2.1);

      roomC = await clientC.joinOrCreate("ffa", { name: "Charlie", mode: "ffa", mapId: "industrial" });
      const stateC = roomC.state as any;
      await waitFor(() => stateA.players.size === 3 && stateC.players.size === 3);

      roomA.send("equip", { weaponId: "sniper" });
      await waitFor(() => stateA.players.get(roomA!.sessionId)?.weaponId === "sniper");
      expect(stateA.players.get(roomA.sessionId)?.ammo).toBe(5);

      roomA.send("equip", { weaponId: "assaultRifle" });
      await waitFor(() => stateA.players.get(roomA!.sessionId)?.weaponId === "assaultRifle");

      for (let shot = 0; shot < 3; shot += 1) {
        sendShot(roomA, -Math.PI / 2, 0);
        await new Promise((resolve) => setTimeout(resolve, 130));
      }
      await waitFor(() => stateA.players.get(roomC!.sessionId)?.health === 0);
      expect(stateA.players.get(roomA.sessionId)?.kills).toBe(1);
      expect(stateA.players.get(roomA.sessionId)?.ammo).toBe(27);
    } finally {
      await roomA?.leave();
      await roomB?.leave();
      await roomC?.leave();
    }
  }, 15000);

  it("ignores duplicate, stale, and out-of-order inputs while tolerating a dropped packet", async () => {
    const client = new Client(serverUrl);
    let room: Awaited<ReturnType<typeof client.joinOrCreate>> | undefined;
    try {
      room = await client.joinOrCreate("ffa", { name: "Sequencer", mode: "ffa", mapId: "industrial" });
      const state = room.state as any;
      await waitFor(() => state?.players?.size === 1);
      const initialZ = state.players.get(room.sessionId).z;
      room.send("input", { sequence: 1, forward: 1, strafe: 0, jump: false, sprint: false, yaw: 0 });
      await waitFor(() => state.players.get(room!.sessionId)?.lastProcessedInput >= 1);
      room.send("input", { sequence: 3, forward: 1, strafe: 0, jump: false, sprint: true, yaw: 0 });
      // Sequence 2 is intentionally lost; a delayed 2 and duplicate 3 must not roll state back.
      room.send("input", { sequence: 2, forward: -1, strafe: 0, jump: false, sprint: false, yaw: 0 });
      room.send("input", { sequence: 3, forward: -1, strafe: 0, jump: false, sprint: false, yaw: 0 });
      await waitFor(() => state.players.get(room!.sessionId)?.lastProcessedInput >= 3);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const player = state.players.get(room.sessionId);
      expect(player.lastProcessedInput).toBe(3);
      expect(player.z).toBeLessThan(initialZ);
      expect(Math.hypot(player.vx, player.vz)).toBeLessThanOrEqual(9.1 + 0.05);
      expect(isPlayerPositionBlocked({ x: player.x, y: player.y, z: player.z })).toBe(false);

      room.send("input", { sequence: 5000, forward: -1, strafe: 0, jump: false, sprint: false, yaw: 0 });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(state.players.get(room.sessionId).lastProcessedInput).toBe(3);
    } finally {
      await room?.leave();
    }
  }, 15000);

  it("rejects movement through solid industrial cover", async () => {
    const client = new Client(serverUrl);
    let room: Awaited<ReturnType<typeof client.joinOrCreate>> | undefined;
    try {
      room = await client.joinOrCreate("ffa", { name: "Runner", mode: "ffa", mapId: "industrial" });
      const state = room.state as any;
      await waitFor(() => state?.players?.size === 1);
      const initialPlayer = state.players.get(room.sessionId);
      const yawToCover = Math.atan2(initialPlayer.x, initialPlayer.z);
      let sequence = 0;
      for (let attempt = 0; attempt < 60; attempt += 1) {
        room.send("input", {
          sequence: ++sequence, forward: 1, strafe: 0, jump: false, sprint: true, yaw: yawToCover
        });
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const player = state.players.get(room.sessionId);
      expect(Math.hypot(player.x + 18, player.z + 18)).toBeGreaterThan(1);
      expect(Math.hypot(player.x, player.z)).toBeGreaterThan(5.5);
      expect(isPlayerPositionBlocked({ x: player.x, y: player.y, z: player.z })).toBe(false);
    } finally { await room?.leave(); }
  }, 20000);

  it("preserves the same player, match state, and input sequence across reconnection", async () => {
    const clientA = new Client(serverUrl);
    const clientB = new Client(serverUrl);
    let roomA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let roomB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;
    let resumed: any;
    try {
      roomA = await clientA.joinOrCreate("ffa", { name: "Reconnect", mode: "ffa", mapId: "industrial" });
      roomB = await clientB.joinOrCreate("ffa", { name: "Observer", mode: "ffa", mapId: "industrial" });
      const stateB = roomB.state as any;
      await waitFor(() => stateB.players?.size === 2);
      const sessionId = roomA.sessionId;
      const token = roomA.reconnectionToken;
      roomA.send("input", { sequence: 1, forward: 1, strafe: 0, jump: false, sprint: false, yaw: 0 });
      await waitFor(() => stateB.players.get(sessionId)?.lastProcessedInput >= 1);
      roomA.send("equip", { weaponId: "sniper" });
      await waitFor(() => stateB.players.get(sessionId)?.weaponId === "sniper");

      (roomA as any).reconnection.enabled = false;
      await roomA.leave(false);
      roomA = undefined;
      await waitFor(() => stateB.players.get(sessionId)?.connected === false);

      resumed = await clientA.reconnect(token);
      await waitFor(() => stateB.players.get(sessionId)?.connected === true);
      expect(resumed.sessionId).toBe(sessionId);
      expect(stateB.players.size).toBe(2);
      expect(stateB.players.get(sessionId)?.weaponId).toBe("sniper");
      expect(stateB.players.get(sessionId)?.lastProcessedInput).toBeGreaterThanOrEqual(1);

      resumed.send("input", { sequence: 2, forward: 0, strafe: 1, jump: false, sprint: false, yaw: 0 });
      await waitFor(() => stateB.players.get(sessionId)?.lastProcessedInput >= 2);
      expect(stateB.players.size).toBe(2);
      expect(stateB.players.get(sessionId)?.lastProcessedInput).toBe(2);
    } finally {
      await resumed?.leave();
      await roomA?.leave();
      await roomB?.leave();
    }
  }, 20000);

  it("removes a permanently departed player without duplicating the remaining player", async () => {
    const clientA = new Client(serverUrl);
    const clientB = new Client(serverUrl);
    let roomA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let roomB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;
    try {
      roomA = await clientA.joinOrCreate("ffa", { name: "Leaving", mode: "ffa", mapId: "industrial" });
      roomB = await clientB.joinOrCreate("ffa", { name: "Staying", mode: "ffa", mapId: "industrial" });
      const stateB = roomB.state as any;
      await waitFor(() => stateB.players?.size === 2);
      const leavingSessionId = roomA.sessionId;
      await roomA.leave();
      roomA = undefined;
      await waitFor(() => !stateB.players.has(leavingSessionId));
      expect(stateB.players.size).toBe(1);
      expect(stateB.players.has(roomB.sessionId)).toBe(true);
    } finally {
      await roomA?.leave();
      await roomB?.leave();
    }
  }, 15000);

  it("applies eight shotgun pellets while consuming one shell", async () => {
    const clientA = new Client(serverUrl), clientB = new Client(serverUrl), clientC = new Client(serverUrl);
    let roomA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let roomB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;
    let roomC: Awaited<ReturnType<typeof clientC.joinOrCreate>> | undefined;
    try {
      roomA = await clientA.joinOrCreate("ffa", { name: "Shooter", mode: "ffa", mapId: "industrial" });
      roomB = await clientB.joinOrCreate("ffa", { name: "Observer", mode: "ffa", mapId: "industrial" });
      roomC = await clientC.joinOrCreate("ffa", { name: "Target", mode: "ffa", mapId: "industrial" });
      const stateA = roomA.state as any;
      await waitFor(() => stateA?.players?.size === 3);
      await movePlayerTo(roomC, roomC.sessionId, -12, -18, -Math.PI / 2);

      roomA.send("equip", { weaponId: "shotgun" });
      await waitFor(() => stateA.players.get(roomA!.sessionId)?.weaponId === "shotgun");
      sendShot(roomA, -Math.PI / 2, 0);
      await waitFor(() => stateA.players.get(roomC!.sessionId)?.health < 100);
      expect(stateA.players.get(roomC.sessionId)?.health).toBe(4);
      expect(stateA.players.get(roomA.sessionId)?.ammo).toBe(5);
    } finally {
      await roomA?.leave();
      await roomB?.leave();
      await roomC?.leave();
    }
  }, 25000);


  it("rewinds a moving target at the validated shot time", async () => {
    const clientA = new Client(serverUrl), clientB = new Client(serverUrl), clientC = new Client(serverUrl);
    let roomA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let roomB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;
    let roomC: Awaited<ReturnType<typeof clientC.joinOrCreate>> | undefined;
    try {
      roomA = await clientA.joinOrCreate("ffa", { name: "Shooter", mode: "ffa", mapId: "industrial" });
      roomB = await clientB.joinOrCreate("ffa", { name: "Observer", mode: "ffa", mapId: "industrial" });
      roomC = await clientC.joinOrCreate("ffa", { name: "Runner", mode: "ffa", mapId: "industrial" });
      await waitFor(() => (roomA?.state as any)?.players?.size === 3);
      const state = roomA.state as any;
      await movePlayerTo(roomC, roomC.sessionId, 18, -26.5, 0);
      await driveUntilZ(roomC, roomC.sessionId, -18.2);

      const shotTimestamp = Date.now();
      await moveWithInput(roomC, roomC.sessionId, -1, 0, 150);
      expect(state.players.get(roomC.sessionId)?.z).toBeGreaterThan(-17.2);
      sendShot(roomA, -Math.PI / 2, 0, shotTimestamp);
      await waitFor(() => state.players.get(roomC!.sessionId)?.health < 100);
      expect(state.players.get(roomC.sessionId)?.health).toBe(66);
    } finally {
      await roomA?.leave();
      await roomB?.leave();
      await roomC?.leave();
    }
  }, 35000);

  it("rejects future, expired and replayed shots and enforces weapon cadence", async () => {
    const clientA = new Client(serverUrl), clientB = new Client(serverUrl);
    let roomA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let roomB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;
    try {
      roomA = await clientA.joinOrCreate("ffa", { name: "Shooter", mode: "ffa", mapId: "industrial" });
      roomB = await clientB.joinOrCreate("ffa", { name: "Target", mode: "ffa", mapId: "industrial" });
      const state = roomA.state as any;
      await waitFor(() => state.players.size === 2);
      sendShot(roomA, -Math.PI / 2, 0, Date.now() + 1000);
      sendShot(roomA, -Math.PI / 2, 0, Date.now() - 201);
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(state.players.get(roomA.sessionId)?.ammo).toBe(30);

      const first = sendShot(roomA, -Math.PI / 2, 0);
      await waitFor(() => state.players.get(roomA!.sessionId)?.ammo === 29);
      roomA.send("shoot", first);
      sendShot(roomA, -Math.PI / 2, 0);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(state.players.get(roomA.sessionId)?.ammo).toBe(29);

      await new Promise((resolve) => setTimeout(resolve, 140));
      sendShot(roomA, -Math.PI / 2, 0);
      await waitFor(() => state.players.get(roomA!.sessionId)?.ammo === 28);
      sendShot(roomA, -Math.PI / 2, 1.5);
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(state.players.get(roomA.sessionId)?.ammo).toBe(28);
    } finally {
      await roomA?.leave();
      await roomB?.leave();
    }
  }, 20000);

  it("rate-limits malformed combat messages before processing later valid shots", async () => {
    const client = new Client(serverUrl);
    let room: Awaited<ReturnType<typeof client.joinOrCreate>> | undefined;
    try {
      room = await client.joinOrCreate("ffa", { name: "SpamTest", mode: "ffa", mapId: "industrial" });
      await waitFor(() => (room?.state as any)?.players?.size === 1);
      const state = room.state as any;
      for (let index = 0; index < 40; index += 1) sendShot(room, 0, 1.5);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(state.players.get(room.sessionId)?.ammo).toBe(30);
      await new Promise((resolve) => setTimeout(resolve, 1050));
      sendShot(room, 0, 0);
      await waitFor(() => state.players.get(room!.sessionId)?.ammo === 29);
    } finally {
      await room?.leave();
    }
  }, 20000);

  it("blocks historical shots through INDUSTRIAL-01 cover", async () => {
    const clientA = new Client(serverUrl), clientB = new Client(serverUrl);
    let roomA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let roomB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;
    try {
      roomA = await clientA.joinOrCreate("ffa", { name: "Shooter", mode: "ffa", mapId: "industrial" });
      roomB = await clientB.joinOrCreate("ffa", { name: "BehindCover", mode: "ffa", mapId: "industrial" });
      const state = roomA.state as any;
      await waitFor(() => state.players.size === 2);
      sendShot(roomA, -3 * Math.PI / 4, 0);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(state.players.get(roomB.sessionId)?.health).toBe(100);
      expect(state.players.get(roomA.sessionId)?.ammo).toBe(29);
    } finally {
      await roomA?.leave();
      await roomB?.leave();
    }
  }, 20000);

  it("uses CARGO-02 container blockers for historical hitscan occlusion", async () => {
    const clientA = new Client(serverUrl), clientB = new Client(serverUrl);
    let roomA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let roomB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;
    try {
      roomA = await clientA.joinOrCreate("ffa", { name: "CargoShooter", mode: "ffa", mapId: "cargo" });
      roomB = await clientB.joinOrCreate("ffa", { name: "CargoTarget", mode: "ffa", mapId: "cargo" });
      const state = roomA.state as any;
      await waitFor(() => state.players.size === 2);
      sendShot(roomA, -Math.PI / 2, 0);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(state.players.get(roomB.sessionId)?.health).toBe(100);
      expect(state.players.get(roomA.sessionId)?.ammo).toBe(29);
    } finally {
      await roomA?.leave();
      await roomB?.leave();
    }
  }, 20000);

  it("preserves TDM friendly-fire rules after historical target resolution", async () => {
    const clientA = new Client(serverUrl), clientB = new Client(serverUrl), clientC = new Client(serverUrl);
    let roomA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let roomB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;
    let roomC: Awaited<ReturnType<typeof clientC.joinOrCreate>> | undefined;
    try {
      roomA = await clientA.joinOrCreate("tdm", { name: "RedOne", mode: "tdm", mapId: "industrial" });
      roomB = await clientB.joinOrCreate("tdm", { name: "Blue", mode: "tdm", mapId: "industrial" });
      roomC = await clientC.joinOrCreate("tdm", { name: "RedTwo", mode: "tdm", mapId: "industrial" });
      const state = roomA.state as any;
      await waitFor(() => state?.players?.size === 3);
      expect(state.players.get(roomA.sessionId)?.team).toBe(state.players.get(roomC.sessionId)?.team);
      sendShot(roomA, Math.PI, 0);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(state.players.get(roomC.sessionId)?.health).toBe(100);
      expect(state.players.get(roomA.sessionId)?.ammo).toBe(29);
    } finally {
      await roomA?.leave();
      await roomB?.leave();
      await roomC?.leave();
    }
  }, 20000);

  it("does not refill ammunition before the weapon reload timer completes", async () => {
    const clientA = new Client(serverUrl), clientB = new Client(serverUrl);
    let roomA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let roomB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;
    try {
      roomA = await clientA.joinOrCreate("ffa", { name: "Reloading", mode: "ffa", mapId: "industrial" });
      roomB = await clientB.joinOrCreate("ffa", { name: "Target", mode: "ffa", mapId: "industrial" });
      const state = roomA.state as any;
      await waitFor(() => state.players.size === 2);
      roomA.send("equip", { weaponId: "shotgun" });
      await waitFor(() => state.players.get(roomA!.sessionId)?.weaponId === "shotgun");
      sendShot(roomA, -Math.PI / 2, 0);
      await waitFor(() => state.players.get(roomA!.sessionId)?.ammo === 5);
      roomA.send("reload");
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(state.players.get(roomA.sessionId)?.ammo).toBe(5);
      sendShot(roomA, -Math.PI / 2, 0);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(state.players.get(roomA.sessionId)?.ammo).toBe(5);
      await waitFor(() => state.players.get(roomA!.sessionId)?.ammo === 6, 2500);
      sendShot(roomA, -Math.PI / 2, 0);
      await waitFor(() => state.players.get(roomA!.sessionId)?.ammo === 5);
    } finally {
      await roomA?.leave();
      await roomB?.leave();
    }
  }, 10000);

  it("enforces weapon-specific hitscan range independently of map cover", async () => {
    const clientA = new Client(serverUrl), clientB = new Client(serverUrl), clientC = new Client(serverUrl);
    let roomA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let roomB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;
    let roomC: Awaited<ReturnType<typeof clientC.joinOrCreate>> | undefined;
    try {
      roomA = await clientA.joinOrCreate("ffa", { name: "Shooter", mode: "ffa", mapId: "industrial" });
      roomB = await clientB.joinOrCreate("ffa", { name: "Observer", mode: "ffa", mapId: "industrial" });
      roomC = await clientC.joinOrCreate("ffa", { name: "DistantTarget", mode: "ffa", mapId: "industrial" });
      const state = roomA.state as any;
      await waitFor(() => state.players.size === 3);
      roomA.send("equip", { weaponId: "shotgun" });
      await waitFor(() => state.players.get(roomA!.sessionId)?.weaponId === "shotgun");
      sendShot(roomA, -Math.PI / 2, 0);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(state.players.get(roomC.sessionId)?.health).toBe(100);
      expect(state.players.get(roomA.sessionId)?.ammo).toBe(5);
    } finally {
      await roomA?.leave();
      await roomB?.leave();
      await roomC?.leave();
    }
  }, 20000);

  it("keeps public matchmaking separated by selected map", async () => {
    const clientA = new Client(serverUrl);
    const clientB = new Client(serverUrl);
    let cargoRoom: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let industrialRoom: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;
    try {
      cargoRoom = await clientA.joinOrCreate("ffa", { name: "Cargo", mode: "ffa", mapId: "cargo" });
      industrialRoom = await clientB.joinOrCreate("ffa", { name: "Industrial", mode: "ffa", mapId: "industrial" });
      expect(cargoRoom.roomId).not.toBe(industrialRoom.roomId);
      await waitFor(() => (cargoRoom!.state as any).mapId === "cargo" && (industrialRoom!.state as any).mapId === "industrial");
      expect((cargoRoom.state as any).mapId).toBe("cargo");
      expect((industrialRoom.state as any).mapId).toBe("industrial");
    } finally {
      await cargoRoom?.leave();
      await industrialRoom?.leave();
    }
  }, 20000);

  it("creates TDM teams and joins a configurable private TDM room by invite", async () => {
    const clientA = new Client(serverUrl);
    const clientB = new Client(serverUrl);
    let tdmA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let tdmB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;
    let privateHost: Awaited<ReturnType<typeof clientA.create>> | undefined;
    let privateGuest: Awaited<ReturnType<typeof clientB.joinById>> | undefined;

    try {
      tdmA = await clientA.joinOrCreate("tdm", { name: "Red", mode: "tdm", mapId: "industrial" });
      tdmB = await clientB.joinOrCreate("tdm", { name: "Blue", mode: "tdm", mapId: "industrial" });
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

      privateHost = await clientA.create("private", {
        name: "Host", mode: "tdm", privateRoom: true, mapId: "cargo",
        settings: { maxPlayers: 4, scoreLimit: 10, matchMinutes: 3 }
      });
      const privateStateHost = privateHost.state as any;
      await waitFor(() => typeof privateStateHost.inviteCode === "string" && /^[A-F0-9]{6}$/.test(privateStateHost.inviteCode));
      expect(privateStateHost.inviteCode).toMatch(/^[A-F0-9]{6}$/);
      await expect(findPrivateRoom(privateStateHost.inviteCode)).resolves.toMatchObject({
        roomId: privateHost.roomId, mode: "tdm", mapId: "cargo",
        maxPlayers: 4, scoreLimit: 10, matchSeconds: 180
      });
      privateGuest = await clientB.joinById(privateHost.roomId, { name: "Guest" });
      const privateStateGuest = privateGuest.state as any;
      await waitFor(() => privateStateHost.players.size === 2 && privateStateGuest.players.size === 2);

      expect(privateStateHost.mode).toBe("tdm");
      expect(privateStateHost.mapId).toBe("cargo");
      expect(privateStateHost.maxPlayers).toBe(4);
      expect(privateStateHost.scoreLimit).toBe(10);
      expect(privateStateHost.remainingSeconds).toBe(180);
      expect(privateStateHost.players.get(privateHost.sessionId)?.team).not.toBe(
        privateStateHost.players.get(privateGuest.sessionId)?.team
      );
    } finally {
      await privateHost?.leave();
      await privateGuest?.leave();
      await tdmA?.leave();
      await tdmB?.leave();
    }
  }, 20000);

  it("validates, replicates and enforces custom private-room rules without changing invite joins", async () => {
    const clientA = new Client(serverUrl);
    const clientB = new Client(serverUrl);
    let host: Awaited<ReturnType<typeof clientA.create>> | undefined;
    let guest: Awaited<ReturnType<typeof clientB.joinById>> | undefined;
    try {
      host = await clientA.create("private", {
        name: "RulesHost", mode: "ffa", privateRoom: true, mapId: "cargo",
        rules: {
          startingHealth: 150, respawnDelayMs: 0, friendlyFire: true, allowedWeapons: ["pistol"],
          headshotOnly: true, infiniteAmmo: true, lowGravity: true, movementSpeedMultiplier: 1.25,
          matchDurationSeconds: 480, scoreLimit: 7, maxPlayers: 4, customModifiers: { clientOnlyHack: true }
        }
      });
      const hostState = host.state as any;
      await waitFor(() => hostState.players.size === 1 && hostState.rules?.allowedWeapons?.length === 1);
      expect(hostState.rules.startingHealth).toBe(150);
      expect(hostState.rules.respawnDelayMs).toBe(0);
      expect(hostState.rules.friendlyFire).toBe(true);
      expect(Array.from(hostState.rules.allowedWeapons)).toEqual(["pistol"]);
      expect(hostState.rules.headshotOnly).toBe(true);
      expect(hostState.rules.infiniteAmmo).toBe(true);
      expect(hostState.rules.lowGravity).toBe(true);
      expect(hostState.rules.movementSpeedMultiplier).toBe(1.25);
      expect(hostState.rules.matchDurationSeconds).toBe(480);
      expect(hostState.scoreLimit).toBe(7);
      expect(hostState.maxPlayers).toBe(4);
      expect(hostState.remainingSeconds).toBe(480);
      expect(hostState.players.get(host.sessionId)?.health).toBe(150);
      expect(hostState.players.get(host.sessionId)?.weaponId).toBe("pistol");
      expect(hostState.rules.customModifiers.size).toBe(0);
      expect(await findPrivateRoom(hostState.inviteCode)).toMatchObject({
        roomId: host.roomId, mode: "ffa", mapId: "cargo", maxPlayers: 4, scoreLimit: 7, matchSeconds: 480
      });

      guest = await clientB.joinById(host.roomId, { name: "RulesGuest" });
      const guestState = guest.state as any;
      await waitFor(() => hostState.players.size === 2 && guestState.players.size === 2);
      expect(guestState.rules.startingHealth).toBe(150);
      expect(guestState.rules.infiniteAmmo).toBe(true);
      expect(Array.from(guestState.rules.allowedWeapons)).toEqual(["pistol"]);
      expect(guestState.players.get(guest.sessionId)?.health).toBe(150);
      expect(guestState.players.get(guest.sessionId)?.weaponId).toBe("pistol");

      host.send("updateRules", { startingHealth: 1, infiniteAmmo: false });
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(hostState.rules.startingHealth).toBe(150);
      expect(hostState.rules.infiniteAmmo).toBe(true);

      host.send("equip", { weaponId: "sniper" });
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(hostState.players.get(host.sessionId)?.weaponId).toBe("pistol");

      let shotAccepted = false;
      host.onMessage("shot", () => { shotAccepted = true; });
      sendShot(host, 0, 0);
      await waitFor(() => shotAccepted);
      expect(hostState.players.get(host.sessionId)?.ammo).toBe(12);
    } finally {
      await host?.leave();
      await guest?.leave();
    }
  });

});
