import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@colyseus/sdk";
import { Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { ArenaRoom } from "../server/src/ArenaRoom.js";
import { getArenaBlockers, getArenaSpawnCandidates, isPlayerPositionBlocked } from "../shared/arenaGeometry.js";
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

async function waitForPlayers(room: any, count: number, timeoutMs = 5000): Promise<any> {
  await waitFor(() => room?.state?.players?.size === count, timeoutMs);
  return room.state as any;
}

async function waitForLive(room: any): Promise<void> {
  await waitFor(() => room.state?.phase === "live");
}

async function waitForInviteGone(code: string): Promise<void> {
  const startedAt = Date.now();
  while (await findPrivateRoom(code)) {
    if (Date.now() - startedAt > 5000) throw new Error("Private invite was not invalidated.");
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
    gameServer.define("gungame", ArenaRoom).filterBy(["mapId"]);
    gameServer.define("ctf", ArenaRoom).filterBy(["mapId"]);
    gameServer.define("hardpoint", ArenaRoom).filterBy(["mapId"]);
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
      const stateA = await waitForPlayers(roomA, 2);
      const stateB = await waitForPlayers(roomB, 2);
      await waitForLive(roomA);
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
      await waitForPlayers(roomC, 3);
      await waitFor(() => stateA.players.size === 3 && stateB.players.size === 3);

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
      const state = await waitForPlayers(room, 1);
      await waitForLive(room);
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
      const state = await waitForPlayers(room, 1);
      await waitForLive(room);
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

  it("preserves the same player, match state, input sequence and TDM team across reconnection", async () => {
    const clientA = new Client(serverUrl);
    const clientB = new Client(serverUrl);
    const clientC = new Client(serverUrl);
    let roomA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let roomB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;
    let roomC: any;
    let resumed: any;
    try {
      roomA = await clientA.joinOrCreate("tdm", { name: "Reconnect", mode: "tdm", mapId: "industrial" });
      roomB = await clientB.joinOrCreate("tdm", { name: "Observer", mode: "tdm", mapId: "industrial" });
      const stateB = await waitForPlayers(roomB, 2);
      await waitForLive(roomA);
      const sessionId = roomA.sessionId;
      const originalTeam = stateB.players.get(sessionId)?.team;
      const token = roomA.reconnectionToken;
      roomA.send("input", { sequence: 1, forward: 1, strafe: 0, jump: false, sprint: false, yaw: 0 });
      await waitFor(() => stateB.players.get(sessionId)?.lastProcessedInput >= 1);
      roomA.send("equip", { weaponId: "sniper" });
      await waitFor(() => stateB.players.get(sessionId)?.weaponId === "sniper");

      (roomA as any).reconnection.enabled = false;
      await roomA.leave(false);
      roomA = undefined;
      await waitFor(() => stateB.players.get(sessionId)?.connected === false);

      roomC = await clientC.joinById(roomB.roomId, { name: "New Teammate" });
      await waitFor(() => stateB.players.size === 3);
      expect(stateB.players.get(roomC.sessionId)?.team).toBe(0);

      resumed = await clientA.reconnect(token);
      await waitFor(() => stateB.players.get(sessionId)?.connected === true);
      expect(resumed.sessionId).toBe(sessionId);
      expect(stateB.players.size).toBe(3);
      expect(stateB.players.get(sessionId)?.weaponId).toBe("sniper");
      expect(stateB.players.get(sessionId)?.team).toBe(originalTeam);
      expect(stateB.players.get(sessionId)?.lastProcessedInput).toBeGreaterThanOrEqual(1);

      resumed.send("input", { sequence: 2, forward: 0, strafe: 1, jump: false, sprint: false, yaw: 0 });
      await waitFor(() => stateB.players.get(sessionId)?.lastProcessedInput >= 2);
      expect(stateB.players.size).toBe(3);
      expect(stateB.players.get(sessionId)?.lastProcessedInput).toBe(2);
    } finally {
      await resumed?.leave();
      await roomA?.leave();
      await roomB?.leave();
      await roomC?.leave();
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
      const stateB = await waitForPlayers(roomB, 2);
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
      const stateA = await waitForPlayers(roomA, 3);
      await waitForLive(roomA);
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
      const state = await waitForPlayers(roomA, 3);
      await waitForLive(roomA);

      // Build sprint speed in the clear east-west lane, away from central cover.
      await moveWithInput(roomC, roomC.sessionId, 1, -Math.PI / 2, 1200);
      const historicalX = state.players.get(roomC.sessionId)?.x;
      expect(historicalX).toBeGreaterThan(25.5);
      const shotTimestamp = Date.now();

      // Continue along the same lane so the present-time target is outside the historical ray.
      await moveWithInput(roomC, roomC.sessionId, 1, -Math.PI / 2, 150);
      expect(state.players.get(roomC.sessionId)?.x).toBeGreaterThan(historicalX + 0.8);
      sendShot(roomA, -Math.PI / 2, 0, shotTimestamp);
      await waitFor(() => state.players.get(roomC!.sessionId)?.health < 100);
      expect(state.players.get(roomC.sessionId)?.health).toBe(66);
    } finally {
      await roomA?.leave();
      await roomB?.leave();
      await roomC?.leave();
    }
  }, 25000);

  it("rejects future, expired and replayed shots and enforces weapon cadence", async () => {
    const clientA = new Client(serverUrl), clientB = new Client(serverUrl);
    let roomA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let roomB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;
    try {
      roomA = await clientA.joinOrCreate("ffa", { name: "Shooter", mode: "ffa", mapId: "industrial" });
      roomB = await clientB.joinOrCreate("ffa", { name: "Target", mode: "ffa", mapId: "industrial" });
      const state = await waitForPlayers(roomA, 2);
      await waitForLive(roomA);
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
      const state = await waitForPlayers(room, 1);
      await waitForLive(room);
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
      const state = await waitForPlayers(roomA, 2);
      await waitForLive(roomA);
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
      const state = await waitForPlayers(roomA, 2);
      await waitForLive(roomA);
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
      const state = await waitForPlayers(roomA, 3);
      await waitForLive(roomA);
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
      const state = await waitForPlayers(roomA, 2);
      await waitForLive(roomA);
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
      const state = await waitForPlayers(roomA, 3);
      await waitForLive(roomA);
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
      privateGuest = await clientB.joinById(privateHost.roomId, {
        name: "Guest",
        inviteCode: privateStateHost.inviteCode
      });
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

  it("blocks movement and shooting until the room reaches LIVE", async () => {
    const shooterClient = new Client(serverUrl);
    const targetClient = new Client(serverUrl);
    let shooter: any, target: any;
    try {
      shooter = await shooterClient.create("ffa", { name: "Waiting Shooter", mode: "ffa" });
      target = await targetClient.joinById(shooter.roomId, { name: "Waiting Target" });
      const state = shooter.state as any;
      await waitFor(() => state.players.size === 2 && state.phase === "starting");
      const player = state.players.get(shooter.sessionId);
      const before = { x: player.x, z: player.z, ammo: player.ammo };
      shooter.send("input", { sequence: 1, forward: 1, strafe: 0, jump: false, sprint: true, yaw: 0 });
      shooter.send("shoot", { yaw: -Math.PI / 2, pitch: 0, sequence: 1, clientTimestamp: Date.now() });
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(player.x).toBe(before.x);
      expect(player.z).toBe(before.z);
      expect(player.ammo).toBe(before.ammo);
      await waitForLive(shooter);
      shooter.send("input", { sequence: 2, forward: 1, strafe: 0, jump: false, sprint: true, yaw: 0 });
      await waitFor(() => state.players.get(shooter.sessionId).z < before.z);
    } finally {
      await shooter?.leave();
      await target?.leave();
    }
  }, 15000);

  it("balances uneven TDM teams by the smaller occupied roster", async () => {
    const clients = Array.from({ length: 6 }, () => new Client(serverUrl));
    const rooms: any[] = [];
    try {
      rooms.push(await clients[0]!.create("tdm", { name: "P1", mode: "tdm" }));
      for (let index = 1; index < 5; index += 1) {
        rooms.push(await clients[index]!.joinById(rooms[0]!.roomId, { name: "P" + (index + 1) }));
      }
      const state = rooms[0]!.state as any;
      await waitFor(() => state.players.size === 5);
      const counts = [0, 0];
      state.players.forEach((player: any) => { counts[player.team] += 1; });
      expect(counts).toEqual([3, 2]);

      rooms.push(await clients[5]!.joinById(rooms[0]!.roomId, { name: "P6" }));
      await waitFor(() => state.players.size === 6);
      const balanced = [0, 0];
      state.players.forEach((player: any) => { balanced[player.team] += 1; });
      expect(balanced).toEqual([3, 3]);
    } finally {
      await Promise.all(rooms.map((room) => room.leave()));
    }
  }, 20000);

  it("rebalances TDM after a permanent leave", async () => {
    const clients = Array.from({ length: 4 }, () => new Client(serverUrl));
    let roomA: any, roomB: any, roomC: any, roomD: any;
    try {
      roomA = await clients[0]!.create("tdm", { name: "Red A", mode: "tdm" });
      roomB = await clients[1]!.joinById(roomA.roomId, { name: "Blue" });
      roomC = await clients[2]!.joinById(roomA.roomId, { name: "Red B" });
      const state = roomA.state as any;
      await waitFor(() => state.players.size === 3);
      expect(state.players.get(roomA.sessionId).team).toBe(0);
      expect(state.players.get(roomB.sessionId).team).toBe(1);
      expect(state.players.get(roomC.sessionId).team).toBe(0);

      await roomA.leave();
      roomA = undefined;
      await waitFor(() => state.players.size === 2);
      roomD = await clients[3]!.joinById(roomB.roomId, { name: "New Red" });
      await waitFor(() => state.players.size === 3);
      expect(state.players.get(roomD.sessionId).team).toBe(0);
      const counts = [0, 0];
      state.players.forEach((player: any) => { counts[player.team] += 1; });
      expect(Math.abs(counts[0] - counts[1])).toBe(1);
    } finally {
      await Promise.all([roomA, roomB, roomC, roomD].filter(Boolean).map((room) => room.leave()));
    }
  }, 20000);

  it("keeps eight-player rooms full and rejects a ninth seat", async () => {
    const clients = Array.from({ length: 9 }, () => new Client(serverUrl));
    const rooms: any[] = [];
    try {
      const host = await clients[0]!.create("ffa", { name: "Host", mode: "ffa" });
      rooms.push(host);
      for (let index = 1; index < 8; index += 1) {
        rooms.push(await clients[index]!.joinById(host.roomId, { name: "Player " + (index + 1) }));
      }
      const state = host.state as any;
      await waitFor(() => state.players.size === 8);
      expect(state.maxPlayers).toBe(8);
      await expect(clients[8]!.joinById(host.roomId, { name: "Ninth" })).rejects.toThrow();
      expect(state.players.size).toBe(8);
    } finally {
      await Promise.all(rooms.map((room) => room.leave()));
    }
  }, 20000);

  it("rejects blocked spawn candidates and keeps full CARGO-02 spawns separated", async () => {
    const candidates = getArenaSpawnCandidates("cargo", "tdm", 0);
    expect(candidates.some((candidate) =>
      isPlayerPositionBlocked({ x: candidate.x, y: 0.92, z: candidate.z }, getArenaBlockers("cargo"))
    )).toBe(true);

    const clients = Array.from({ length: 8 }, () => new Client(serverUrl));
    const rooms: any[] = [];
    try {
      const host = await clients[0]!.create("tdm", { name: "Cargo 1", mode: "tdm", mapId: "cargo" });
      rooms.push(host);
      for (let index = 1; index < 8; index += 1) {
        rooms.push(await clients[index]!.joinById(host.roomId, { name: "Cargo " + (index + 1) }));
      }
      const state = host.state as any;
      await waitFor(() => state.players.size === 8);
      const positions: Array<{ x: number; z: number }> = [];
      state.players.forEach((player: any) => {
        expect(isPlayerPositionBlocked(
          { x: player.x, y: player.y, z: player.z },
          getArenaBlockers("cargo")
        )).toBe(false);
        for (const position of positions) {
          expect(Math.hypot(position.x - player.x, position.z - player.z)).toBeGreaterThanOrEqual(2.2);
        }
        positions.push({ x: player.x, z: player.z });
      });
    } finally {
      await Promise.all(rooms.map((room) => room.leave()));
    }
  }, 20000);

  it("finishes a private match once, locks the room, preserves results and expires its invite", async () => {
    const shooterClient = new Client(serverUrl);
    const targetClient = new Client(serverUrl);
    const lateClient = new Client(serverUrl);
    let shooterRoom: any, targetRoom: any;
    try {
      shooterRoom = await shooterClient.create("private", {
        name: "Shooter",
        mode: "ffa",
        privateRoom: true,
        mapId: "industrial",
        settings: { maxPlayers: 4, scoreLimit: 5, matchMinutes: 3 }
      });
      const state = shooterRoom.state as any;
      await waitFor(() => /^[A-F0-9]{6}$/.test(state.inviteCode));
      const inviteCode = state.inviteCode;
      await expect(lateClient.joinById(shooterRoom.roomId, {
        name: "Bad Code",
        inviteCode: "NOT-VALID"
      })).rejects.toThrow();

      targetRoom = await targetClient.joinById(shooterRoom.roomId, { name: "Target", inviteCode });
      await waitFor(() => state.players.size === 2);
      await waitForLive(shooterRoom);
      await movePlayerTo(targetRoom, targetRoom.sessionId, -12, -18, -Math.PI / 2);
      await waitFor(() => state.players.get(targetRoom.sessionId)?.spawnProtectionUntil <= Date.now());
      shooterRoom.send("equip", { weaponId: "sniper" });
      await waitFor(() => state.players.get(shooterRoom.sessionId)?.weaponId === "sniper");

      for (let kill = 1; kill <= 5; kill += 1) {
        if (kill > 1) {
          await waitFor(() => state.players.get(targetRoom.sessionId)?.health === 100);
          await movePlayerTo(targetRoom, targetRoom.sessionId, -12, -18, -Math.PI / 2);
          await waitFor(() => state.players.get(targetRoom.sessionId)?.spawnProtectionUntil <= Date.now());
        }
        sendShot(shooterRoom, -Math.PI / 2, 0);
        await waitFor(() => state.players.get(shooterRoom.sessionId)?.kills === kill, 10000);
      }

      await waitFor(() => state.phase === "finished");
      expect(state.winner).toBe("Shooter");
      expect(state.matchSummary).toContain("SCORE LIMIT");
      expect(state.finalScoreboard.length).toBe(2);
      await waitForInviteGone(inviteCode);
      expect(await findPrivateRoom(inviteCode)).toBeUndefined();
      await expect(lateClient.joinById(shooterRoom.roomId, { name: "Late", inviteCode })).rejects.toThrow();
      expect(state.phase).toBe("finished");
    } finally {
      await shooterRoom?.leave();
      await targetRoom?.leave();
    }
  }, 45000);

  it("invalidates private invites when an empty room is disposed", async () => {
    const client = new Client(serverUrl);
    let room: any;
    try {
      room = await client.create("private", {
        name: "Temporary Host",
        mode: "ffa",
        privateRoom: true,
        mapId: "cargo"
      });
      const inviteDeadline = Date.now() + 5000;
      while (!/^[A-F0-9]{6}$/.test((room.state as any).inviteCode ?? "") && Date.now() < inviteDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      const code = (room.state as any).inviteCode as string;
      expect(code).toMatch(/^[A-F0-9]{6}$/);
      expect(await findPrivateRoom(code)).toBeDefined();
      await room.leave();
      room = undefined;
      await waitForInviteGone(code);
    } finally {
      await room?.leave();
    }
  }, 15000);

  it("starts Gun Game players on one server-selected weapon and rejects manual switching", async () => {
    const clientA = new Client(serverUrl);
    const clientB = new Client(serverUrl);
    let roomA: Awaited<ReturnType<typeof clientA.joinOrCreate>> | undefined;
    let roomB: Awaited<ReturnType<typeof clientB.joinOrCreate>> | undefined;
    try {
      roomA = await clientA.joinOrCreate("gungame", { name: "LadderOne", mode: "gungame", mapId: "industrial" });
      roomB = await clientB.joinOrCreate("gungame", { name: "LadderTwo", mode: "gungame", mapId: "industrial" });
      const state = roomA.state as any;
      await waitFor(() => state.players.size === 2);
      await waitForLive(roomA);
      expect(state.mode).toBe("gungame");
      expect(state.players.get(roomA.sessionId)?.weaponId).toBe("assaultRifle");
      expect(state.players.get(roomB.sessionId)?.weaponId).toBe("assaultRifle");
      roomA.send("equip", { weaponId: "sniper" });
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(state.players.get(roomA.sessionId)?.weaponId).toBe("assaultRifle");
      expect(JSON.parse(state.modeStateJson).mode).toBe("gungame");
    } finally {
      await roomA?.leave();
      await roomB?.leave();
    }
  }, 20000);

  it("balances Capture the Flag teams and synchronizes both home flags", async () => {
    const clients = [new Client(serverUrl), new Client(serverUrl), new Client(serverUrl)];
    const rooms: any[] = [];
    try {
      for (let index = 0; index < clients.length; index += 1) {
        rooms.push(await clients[index]!.joinOrCreate("ctf", {
          name: "Flag" + index, mode: "ctf", mapId: "cargo"
        }));
      }
      const state = rooms[0]!.state as any;
      await waitFor(() => state.players.size === 3);
      const teams = Array.from(state.players.values()).map((player: any) => player.team);
      expect(teams.filter((team: number) => team === 0)).toHaveLength(2);
      expect(teams.filter((team: number) => team === 1)).toHaveLength(1);
      const hud = JSON.parse(state.modeStateJson);
      expect(hud.mode).toBe("ctf");
      expect(hud.flags.red.status).toBe("home");
      expect(hud.flags.blue.status).toBe("home");
    } finally {
      for (const room of rooms) await room?.leave();
    }
  }, 20000);

  it("awards Hardpoint score from server-validated player presence", async () => {
    const client = new Client(serverUrl);
    let room: Awaited<ReturnType<typeof client.joinOrCreate>> | undefined;
    try {
      const hardpointRoom = await client.joinOrCreate("hardpoint", { name: "Controller", mode: "hardpoint", mapId: "industrial" });
      room = hardpointRoom;
      await waitFor(() => (hardpointRoom.state as any)?.players?.size === 1);
      const state = hardpointRoom.state as any;
      await waitForLive(hardpointRoom);
      const player = state.players.get(hardpointRoom.sessionId);
      expect(player.team).toBe(0);
      await movePlayerTo(hardpointRoom, hardpointRoom.sessionId, -24, 0, 0);
      await waitFor(() => state.redScore >= 1, 7000);
      await waitFor(() => JSON.parse(state.modeStateJson).controllingTeam === 0, 2000);
      expect(state.blueScore).toBe(0);
      const hud = JSON.parse(state.modeStateJson);
      expect(hud.mode).toBe("hardpoint");
      expect(hud.controllingTeam).toBe(0);
    } finally {
      await room?.leave();
    }
  }, 25000);

});
