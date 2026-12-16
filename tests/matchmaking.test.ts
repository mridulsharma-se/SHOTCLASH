import { describe, expect, it, vi } from "vitest";
import { MatchmakingService, MatchmakingError, type MatchmakingQueueAdapter } from "../client/src/network/MatchmakingService.js";

function availableRoom(overrides: Record<string, unknown> = {}) {
  return {
    roomId: "room-1",
    name: "ffa",
    clients: 3,
    maxClients: 8,
    metadata: { mode: "ffa", mapId: "industrial", phase: "waiting" },
    ...overrides
  };
}

function mockClient(rooms: Record<string, unknown[]>, join: (id: string) => Promise<unknown> = async (id) => ({ roomId: id })) {
  return {
    getAvailableRooms: vi.fn(async (mode: string) => rooms[mode] ?? []),
    joinById: vi.fn(join),
    joinOrCreate: vi.fn()
  };
}

describe("MatchmakingService", () => {
  it("browses and filters public rooms with capacity and status metadata", async () => {
    const client = mockClient({
      ffa: [availableRoom(), availableRoom({ roomId: "full", clients: 8 })],
      tdm: [availableRoom({ roomId: "tdm-1", metadata: { mode: "tdm", mapId: "cargo", phase: "live" } })]
    });
    const service = new MatchmakingService(client as any);

    const rooms = await service.listPublicRooms({ modes: ["ffa", "tdm"], joinableOnly: true });
    expect(rooms).toHaveLength(2);
    expect(rooms.map((room) => room.roomId)).toEqual(["room-1", "tdm-1"]);
    expect(rooms[1].mapId).toBe("cargo");
    expect(rooms[1].status).toBe("live");
    expect(rooms.every((room) => room.openSlots > 0)).toBe(true);
  });

  it("quick matches by joining a listed public room and never calls joinOrCreate", async () => {
    const client = mockClient({ ffa: [availableRoom()] });
    const service = new MatchmakingService(client as any);
    const room = await service.quickMatch({ mode: "ffa", name: "Tester" });

    expect(room).toEqual({ roomId: "room-1" });
    expect(client.joinById).toHaveBeenCalledWith("room-1", { name: "Tester" });
    expect(client.joinOrCreate).not.toHaveBeenCalled();
  });

  it("skips a stale full room and joins the next available room", async () => {
    const client = mockClient(
      { ffa: [availableRoom(), availableRoom({ roomId: "room-2", clients: 2 })] },
      async (id) => {
        if (id === "room-1") throw new Error("room is full");
        return { roomId: id };
      }
    );
    const service = new MatchmakingService(client as any);

    await expect(service.quickMatch({ mode: "ffa" })).resolves.toEqual({ roomId: "room-2" });
    expect(client.joinById).toHaveBeenCalledTimes(2);
  });

  it("reports no rooms and failed joins with typed errors", async () => {
    const empty = new MatchmakingService(mockClient({}) as any);
    await expect(empty.quickMatch()).rejects.toMatchObject<Partial<MatchmakingError>>({ code: "NO_PUBLIC_ROOMS" });

    const broken = new MatchmakingService(mockClient(
      { ffa: [availableRoom()] },
      async () => { throw new Error("authentication rejected"); }
    ) as any);
    await expect(broken.quickMatch({ mode: "ffa" })).rejects.toMatchObject({ code: "JOIN_FAILED" });
  });

  it("maps unavailable room errors for direct browser joins", async () => {
    const client = mockClient({}, async () => { throw new Error("room not found"); });
    const service = new MatchmakingService(client as any);
    await expect(service.joinPublicRoom("gone")).rejects.toMatchObject({ code: "SERVER_UNAVAILABLE" });
  });

  it("exposes a future ranked queue adapter without pretending it is enabled", async () => {
    const service = new MatchmakingService(mockClient({}) as any);
    await expect(service.enqueueRanked("ffa")).rejects.toMatchObject({ code: "QUEUE_UNAVAILABLE" });

    const queue: MatchmakingQueueAdapter = {
      enqueue: vi.fn(async (mode) => ({ id: "ticket-1", mode, createdAt: 123, status: "queued" as const })),
      cancel: vi.fn(async () => undefined),
      getTicket: vi.fn(async () => ({ id: "ticket-1", mode: "ffa" as const, createdAt: 123, status: "queued" as const }))
    };
    const queued = new MatchmakingService(mockClient({}) as any, { queue, now: () => 123 });
    await expect(queued.enqueueRanked("ffa")).resolves.toMatchObject({ id: "ticket-1", status: "queued" });
    await queued.cancelRankedQueue();
    expect(queue.cancel).toHaveBeenCalledWith("ticket-1");
  });
});
