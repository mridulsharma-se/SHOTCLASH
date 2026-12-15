import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@colyseus/sdk";
import { matchMaker, Server } from "@colyseus/core";
import express from "express";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { ArenaRoom } from "../server/src/ArenaRoom.js";
import { RankedMatchmakingQueue } from "../server/src/matchmakingQueue.js";
import { PublicMatchmakingService } from "../client/src/matchmaking/PublicMatchmakingService.js";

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
      throw new Error("Timed out waiting for matchmaking state.");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("Colyseus public matchmaking and server browser", () => {
  beforeAll(async () => {
    const port = await getFreePort();
    const app = express();
    app.get("/api/public-rooms", (_request, response, next) => {
      void (async () => {
        const rooms = await matchMaker.query(
          { locked: false, private: false },
          { clients: -1 }
        );
        response.json(rooms
          .filter((room) => {
            const metadata = room.metadata as { isPublic?: boolean; status?: string } | undefined;
            const maxClients = typeof room.maxClients === "number" ? room.maxClients : Number.MAX_SAFE_INTEGER;
            return room.name !== "private"
              && room.locked !== true
              && room.private !== true
              && room.unlisted !== true
              && metadata?.isPublic === true
              && metadata.status !== "finished"
              && metadata.status !== "shutting-down"
              && room.clients < maxClients;
          })
          .map((room) => ({
            roomId: room.roomId,
            name: room.name,
            clients: room.clients,
            maxClients: room.maxClients,
            locked: room.locked,
            private: room.private,
            unlisted: room.unlisted,
            metadata: room.metadata
          })));
      })().catch(next);
    });
    gameServer = new Server({
      transport: new WebSocketTransport({ server: createHttpServer(app) })
    });
    gameServer.define("ffa", ArenaRoom).filterBy(["mode", "mapId"]).sortBy({ clients: -1 });
    gameServer.define("tdm", ArenaRoom).filterBy(["mode", "mapId"]).sortBy({ clients: -1 });
    gameServer.define("private", ArenaRoom);
    await gameServer.listen(port);
    serverUrl = "http://127.0.0.1:" + port;
  }, 15000);

  afterAll(async () => {
    await gameServer?.gracefullyShutdown(false);
  }, 15000);

  it("lists public rooms with typed metadata and never lists private invite rooms", async () => {
    const publicClient = new Client(serverUrl);
    const privateHostClient = new Client(serverUrl);
    const browserClient = new Client(serverUrl);
    const guestClient = new Client(serverUrl);
    let publicRoom: Awaited<ReturnType<typeof publicClient.joinOrCreate>> | undefined;
    let privateHost: Awaited<ReturnType<typeof privateHostClient.create>> | undefined;
    let privateGuest: Awaited<ReturnType<typeof guestClient.joinById>> | undefined;

    try {
      publicRoom = await publicClient.joinOrCreate("ffa", {
        name: "PublicPilot", mode: "ffa", mapId: "industrial"
      });
      privateHost = await privateHostClient.create("private", {
        name: "PrivateHost",
        mode: "tdm",
        mapId: "cargo",
        privateRoom: true,
        inviteProtected: true,
        hostAccessToken: "a".repeat(64)
      });
      await waitFor(() => Boolean((privateHost!.state as any).inviteCode));

      const listingResponse = await fetch(serverUrl + "/api/public-rooms");
      const publicRooms = await listingResponse.json() as Array<{
        roomId: string; clients: number; maxClients: number;
        metadata: Record<string, unknown>;
      }>;
      const listed = publicRooms.find((room) => room.roomId === publicRoom!.roomId);

      expect(listed).toBeDefined();
      if (!listed) throw new Error("The public room was not returned by the server browser.");
      expect(listed.clients).toBe(1);
      expect(listed.maxClients).toBe(8);
      expect(listed.metadata).toMatchObject({
        isPublic: true,
        mode: "ffa",
        mapId: "industrial",
        status: "live"
      });
      expect(publicRooms.some((room) => room.roomId === privateHost!.roomId)).toBe(false);

      await expect(
        browserClient.joinById(privateHost.roomId, { name: "RoomIdOnlyIntruder" })
      ).rejects.toThrow();

      const inviteCode = (privateHost.state as any).inviteCode as string;
      privateGuest = await guestClient.joinById(privateHost.roomId, {
        name: "InvitedGuest",
        inviteCode
      });
      await waitFor(() => (privateHost!.state as any).players.size === 2);
      expect((privateGuest.state as any).mode).toBe("tdm");
      expect((privateGuest.state as any).mapId).toBe("cargo");
    } finally {
      await privateGuest?.leave();
      await privateHost?.leave();
      await publicRoom?.leave();
    }
  }, 20000);

  it("Quick Match joins the most populated compatible public room", async () => {
    const firstHostClient = new Client(serverUrl);
    const secondHostClient = new Client(serverUrl);
    const secondGuestClient = new Client(serverUrl);
    const joiningClient = new Client(serverUrl);
    let firstRoom: Awaited<ReturnType<typeof firstHostClient.create>> | undefined;
    let secondRoom: Awaited<ReturnType<typeof secondHostClient.create>> | undefined;
    let secondGuest: Awaited<ReturnType<typeof secondGuestClient.joinById>> | undefined;
    let joinedRoom: Awaited<ReturnType<typeof joiningClient.joinById>> | undefined;

    try {
      firstRoom = await firstHostClient.create("tdm", {
        name: "FirstTDMHost", mode: "tdm", mapId: "cargo"
      });
      secondRoom = await secondHostClient.create("tdm", {
        name: "SecondTDMHost", mode: "tdm", mapId: "cargo"
      });
      secondGuest = await secondGuestClient.joinById(secondRoom.roomId, { name: "SecondTDMGuest" });

      const matchmaking = new PublicMatchmakingService(joiningClient, serverUrl);
      joinedRoom = await matchmaking.quickMatch({
        name: "QuickJoiner", mode: "tdm", mapId: "cargo"
      });

      expect(joinedRoom.roomId).toBe(secondRoom.roomId);
      await waitFor(() => (secondRoom!.state as any).players.size === 3);
      expect((firstRoom.state as any).players.size).toBe(1);
    } finally {
      await joinedRoom?.leave();
      await secondGuest?.leave();
      await secondRoom?.leave();
      await firstRoom?.leave();
    }
  }, 15000);

  it("Quick Match creates a new compatible room when no listing is available", async () => {
    const client = new Client(serverUrl);
    let room: Awaited<ReturnType<typeof client.joinOrCreate>> | undefined;
    try {
      const matchmaking = new PublicMatchmakingService(client, serverUrl);
      room = await matchmaking.quickMatch({
        name: "FreshMatch",
        mode: "ffa",
        mapId: "cargo"
      });
      await waitFor(() => (room!.state as any).mode === "ffa" && (room!.state as any).mapId === "cargo");
      expect((room.state as any).mode).toBe("ffa");
      expect((room.state as any).mapId).toBe("cargo");
    } finally {
      await room?.leave();
    }
  }, 15000);

  it("revalidates a selected public room before joining it", async () => {
    const privateHostClient = new Client(serverUrl);
    const browserClient = new Client(serverUrl);
    let privateHost: Awaited<ReturnType<typeof privateHostClient.create>> | undefined;
    try {
      privateHost = await privateHostClient.create("private", {
        name: "HiddenHost",
        mode: "ffa",
        mapId: "industrial",
        privateRoom: true,
        inviteProtected: true,
        hostAccessToken: "b".repeat(64)
      });
      const matchmaking = new PublicMatchmakingService(browserClient, serverUrl);
      await expect(
        matchmaking.joinListedRoom(privateHost.roomId, "Unauthorized", "ffa", "industrial")
      ).rejects.toThrow(/public server|public room|available/i);
    } finally {
      await privateHost?.leave();
    }
  }, 15000);
});

describe("RankedMatchmakingQueue", () => {
  function createQueue(playersPerMatch = 4, overrides: {
    baseRatingWindow?: number;
    ratingWindowGrowthPerSecond?: number;
    maxRatingWindow?: number;
  } = {}) {
    let nextId = 0;
    return new RankedMatchmakingQueue({
      playersPerMatch,
      baseRatingWindow: overrides.baseRatingWindow,
      ratingWindowGrowthPerSecond: overrides.ratingWindowGrowthPerSecond,
      maxRatingWindow: overrides.maxRatingWindow,
      createId: () => "queue-id-" + (++nextId)
    });
  }

  it("prevents duplicate tickets and supports owner-only cancellation", () => {
    const queue = createQueue();
    const ticket = queue.enqueue({ playerId: "account-1", mode: "ffa", rating: 1200 }, 1000);

    expect(() => queue.enqueue({ playerId: "account-1", mode: "tdm", rating: 1200 }, 1001))
      .toThrow(/active ranked/i);
    expect(queue.cancel(ticket.ticketId, "another-account")).toBe(false);
    expect(queue.cancel(ticket.ticketId, "account-1")).toBe(true);
    expect(queue.getTicket(ticket.ticketId)?.status).toBe("cancelled");
    expect(queue.getStats().queued).toBe(0);
  });

  it("forms one balanced match from compatible players and consumes it once", () => {
    const queue = createQueue(4);
    const tickets = [1490, 1500, 1510, 1520].map((rating, index) =>
      queue.enqueue({
        playerId: "player-" + index,
        mode: "tdm",
        region: "eu-west",
        rating,
        mapPreference: index < 3 ? "cargo" : "industrial"
      }, 1000 + index)
    );

    const matches = queue.createReadyMatches(2000);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      mode: "tdm",
      region: "eu-west",
      playerIds: ["player-0", "player-1", "player-2", "player-3"],
      averageRating: 1505,
      mapId: "cargo"
    });
    for (const ticket of tickets) {
      expect(queue.getTicket(ticket.ticketId)?.status).toBe("matched");
    }
    expect(queue.consumeMatch(matches[0]!.matchId)?.playerIds).toHaveLength(4);
    expect(queue.consumeMatch(matches[0]!.matchId)).toBeUndefined();
  });

  it("widens rating tolerance as the oldest ticket waits", () => {
    const queue = createQueue(4, {
      baseRatingWindow: 10,
      ratingWindowGrowthPerSecond: 10,
      maxRatingWindow: 100
    });
    [1000, 1040, 1035, 990].forEach((rating, index) => {
      queue.enqueue({ playerId: "widen-" + index, mode: "ffa", rating }, 1000 + index);
    });

    expect(queue.createReadyMatches(1500)).toHaveLength(0);
    expect(queue.createReadyMatches(6000)).toHaveLength(1);
  });

  it("keeps modes and regions in separate queues", () => {
    const queue = createQueue(2);
    queue.enqueue({ playerId: "a", mode: "ffa", region: "us", rating: 1000 });
    queue.enqueue({ playerId: "b", mode: "tdm", region: "us", rating: 1000 });
    queue.enqueue({ playerId: "c", mode: "ffa", region: "eu", rating: 1000 });

    expect(queue.createReadyMatches()).toHaveLength(0);
    expect(queue.getStats()).toMatchObject({
      queued: 3,
      byMode: { ffa: 2, tdm: 1 },
      byRegion: { us: 2, eu: 1 }
    });
  });
});
