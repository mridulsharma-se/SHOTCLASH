import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, type Room } from "@colyseus/sdk";
import { Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { PartyRoom } from "../server/src/PartyRoom.js";
import { PartyMatchRoom } from "../server/src/PartyMatchRoom.js";
import { partyChatHub } from "../server/src/PartyChatHub.js";
import {
  MAX_PARTY_MEMBERS,
  PartyService,
  PartyServiceError,
  type PartyInviteCodeStore,
  type PartySeatReservation
} from "../server/src/PartyService.js";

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

async function waitFor(condition: () => boolean, timeoutMs = 7000): Promise<void> {
  const startedAt = Date.now();
  while (!condition()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error("Timed out waiting for party state synchronization.");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function createMember(sessionId: string, name = sessionId) {
  return { sessionId, name };
}

function createMemoryInviteStore(): PartyInviteCodeStore {
  const codes = new Map<string, string>();
  return {
    reserve: async (code, roomId) => {
      if (codes.has(code)) return false;
      codes.set(code, roomId);
      return true;
    },
    release: async (code, roomId) => {
      if (codes.get(code) === roomId) codes.delete(code);
    }
  };
}

function makeReservation(roomId: string, sessionId: string): PartySeatReservation {
  return {
    name: "party-ffa",
    roomId,
    room: { name: "party-ffa", roomId, clients: 0, maxClients: 8 },
    sessionId,
    reconnectionToken: "test-reconnection-token"
  } as unknown as PartySeatReservation;
}

describe("PartyService", () => {
  it("creates unique invite codes and enforces party capacity and invite validation", async () => {
    const service = new PartyService({
      create: async () => makeReservation("match", "reserved"),
      joinById: async () => makeReservation("match", "reserved"),
      lock: async () => undefined
    }, createMemoryInviteStore());
    await service.createParty("party-a", "ffa", "industrial");
    service.addLeader("party-a", createMember("a"));
    await service.createParty("party-b", "tdm", "cargo");
    service.addLeader("party-b", createMember("party-b-leader"));

    const partyA = service.getSnapshot("party-a")!;
    const partyB = service.getSnapshot("party-b")!;
    expect(partyA.inviteCode).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(partyB.inviteCode).not.toBe(partyA.inviteCode);
    expect(service.findPartyByInviteCode(partyA.inviteCode)?.roomId).toBe("party-a");
    expect(() => service.joinParty("party-a", "INVALID0", createMember("x"))).toThrow(PartyServiceError);

    service.joinParty("party-a", partyA.inviteCode, createMember("b"));
    service.joinParty("party-a", partyA.inviteCode, createMember("c"));
    service.joinParty("party-a", partyA.inviteCode, createMember("d"));
    expect(service.getSnapshot("party-a")?.members).toHaveLength(MAX_PARTY_MEMBERS);
    expect(() => service.joinParty("party-a", partyA.inviteCode, createMember("e"))).toThrow(/full/i);
    expect(service.findPartyByInviteCode(partyA.inviteCode)).toBeUndefined();
  });

  it("restricts leader actions, tracks readiness, and transfers leadership on disconnect", async () => {
    const service = new PartyService({
      create: async () => makeReservation("match", "reserved"),
      joinById: async () => makeReservation("match", "reserved"),
      lock: async () => undefined
    }, createMemoryInviteStore());
    await service.createParty("party", "ffa", "industrial");
    service.addLeader("party", createMember("leader"));
    const code = service.getSnapshot("party")!.inviteCode;
    service.joinParty("party", code, createMember("member"));

    expect(() => service.updateSettings("party", "member", "tdm", "cargo")).toThrow(/leader/i);
    expect(() => service.kickMember("party", "member", "leader")).toThrow(/leader/i);
    service.setReady("party", "leader", true);
    service.setReady("party", "member", true);
    expect(service.getSnapshot("party")?.members.every((member) => member.ready)).toBe(true);

    service.setConnection("party", "leader", false);
    const snapshot = service.getSnapshot("party")!;
    expect(snapshot.leaderSessionId).toBe("member");
    expect(snapshot.members.find((member) => member.sessionId === "leader")?.connected).toBe(false);
  });

  it("reassigns leadership to the first returning connected member if the interim leader is still offline", async () => {
    const service = new PartyService({
      create: async () => makeReservation("match", "reserved"),
      joinById: async () => makeReservation("match", "reserved"),
      lock: async () => undefined
    }, createMemoryInviteStore());
    await service.createParty("party", "ffa", "industrial");
    service.addLeader("party", createMember("leader"));
    const code = service.getSnapshot("party")!.inviteCode;
    service.joinParty("party", code, createMember("wing-one"));
    service.joinParty("party", code, createMember("wing-two"));

    service.setConnection("party", "wing-one", false);
    service.setConnection("party", "wing-two", false);
    service.setConnection("party", "leader", false);
    expect(service.getSnapshot("party")?.leaderSessionId).toBe("wing-one");

    service.setConnection("party", "wing-two", true);
    expect(service.getSnapshot("party")?.leaderSessionId).toBe("wing-two");
  });

  it("cancels matchmaking when a squad member disconnects and requires everyone to ready again", async () => {
    const service = new PartyService({
      create: async () => makeReservation("match", "reserved"),
      joinById: async () => makeReservation("match", "reserved"),
      lock: async () => undefined
    }, createMemoryInviteStore());
    await service.createParty("party", "ffa", "cargo");
    service.addLeader("party", createMember("leader"));
    const code = service.getSnapshot("party")!.inviteCode;
    service.joinParty("party", code, createMember("member"));
    service.setReady("party", "leader", true);
    service.setReady("party", "member", true);
    service.startMatchmaking("party", "leader", {
      onStateChanged: () => undefined,
      onMatchFound: () => undefined,
      onMatchmakingError: () => undefined
    });
    expect(service.getSnapshot("party")?.phase).toBe("searching");

    service.setConnection("party", "member", false);
    const snapshot = service.getSnapshot("party")!;
    expect(snapshot.phase).toBe("lobby");
    expect(snapshot.members.every((member) => !member.ready)).toBe(true);
  });

  it("reserves all queued party members together and returns the party to lobby after match disposal", async () => {
    let nextSession = 0;
    const createCalls: string[] = [];
    const joinCalls: string[] = [];
    const service = new PartyService({
      create: async (roomName) => {
        createCalls.push(roomName);
        return makeReservation("party-match-1", "seat-" + ++nextSession);
      },
      joinById: async (roomId) => {
        joinCalls.push(roomId);
        return makeReservation(roomId, "seat-" + ++nextSession);
      },
      lock: async () => undefined
    }, createMemoryInviteStore());
    const deliveries = new Map<string, PartySeatReservation>();
    const callbacks = {
      onStateChanged: () => undefined,
      onMatchFound: (sessionId: string, reservation: PartySeatReservation) => deliveries.set(sessionId, reservation),
      onMatchmakingError: (message: string) => { throw new Error(message); }
    };

    for (const [roomId, members] of [
      ["party-one", ["one-leader", "one-wing"]],
      ["party-two", ["two-leader", "two-wing"]]
    ] as const) {
      await service.createParty(roomId, "tdm", "cargo");
      service.addLeader(roomId, createMember(members[0]));
      const code = service.getSnapshot(roomId)!.inviteCode;
      service.joinParty(roomId, code, createMember(members[1]));
      for (const sessionId of members) service.setReady(roomId, sessionId, true);
    }

    expect(() => service.startMatchmaking("party-one", "one-wing", callbacks)).toThrow(/leader/i);
    service.startMatchmaking("party-one", "one-leader", callbacks);
    service.startMatchmaking("party-two", "two-leader", callbacks);

    await waitFor(() => deliveries.size === 4);
    for (const [sessionId, reservation] of deliveries) {
      const expectedParty = sessionId.startsWith("one-") ? "party-one" : "party-two";
      expect(partyChatHub.getPartyId(reservation.sessionId)).toBe(expectedParty);
    }
    expect(createCalls).toEqual(["party-tdm"]);
    expect(joinCalls).toEqual(["party-match-1", "party-match-1", "party-match-1"]);
    expect(Array.from(deliveries.values()).every((reservation) => reservation.roomId === "party-match-1")).toBe(true);
    expect(service.getSnapshot("party-one")?.phase).toBe("inMatch");
    expect(service.getSnapshot("party-two")?.phase).toBe("inMatch");

    service.onMatchRoomDisposed("party-match-1");
    for (const reservation of deliveries.values()) expect(partyChatHub.getPartyId(reservation.sessionId)).toBeNull();
    expect(service.getSnapshot("party-one")?.phase).toBe("lobby");
    expect(service.getSnapshot("party-two")?.phase).toBe("lobby");
  });
});

describe("Colyseus party rooms", () => {
  let gameServer: Server | undefined;
  let serverUrl = "";

  beforeAll(async () => {
    const port = await getFreePort();
    const httpServer = createHttpServer();
    gameServer = new Server({ transport: new WebSocketTransport({ server: httpServer }) });
    gameServer.define("party", PartyRoom);
    gameServer.define("party-ffa", PartyMatchRoom);
    gameServer.define("party-tdm", PartyMatchRoom);
    await gameServer.listen(port);
    serverUrl = "http://127.0.0.1:" + port;
  }, 15000);

  afterAll(async () => {
    await gameServer?.gracefullyShutdown(false);
  }, 15000);

  it("rejects invalid invite codes and enforces leader-only member removal", async () => {
    const leaderClient = new Client(serverUrl);
    const memberClient = new Client(serverUrl);
    const outsiderClient = new Client(serverUrl);
    let leaderRoom: Room | undefined;
    let memberRoom: Room | undefined;

    try {
      leaderRoom = await leaderClient.create("party", { name: "SquadLead", mode: "tdm", mapId: "cargo" });
      await waitFor(() => Boolean((leaderRoom!.state as any).inviteCode));
      const inviteCode = (leaderRoom.state as any).inviteCode as string;
      await expect(outsiderClient.joinById(leaderRoom.roomId, {
        name: "Intruder",
        inviteCode: "00000000"
      })).rejects.toThrow();

      memberRoom = await memberClient.joinById(leaderRoom.roomId, {
        name: "Wingman",
        inviteCode
      });
      await waitFor(() => (leaderRoom!.state as any).members.size === 2);
      const memberSessionId = memberRoom!.sessionId;
      leaderRoom!.send("party:kick", { sessionId: memberSessionId });
      await waitFor(() => (leaderRoom!.state as any).members.size === 1);
      memberRoom = undefined;
      expect((leaderRoom!.state as any).leaderSessionId).toBe(leaderRoom!.sessionId);
    } finally {
      await memberRoom?.leave().catch(() => undefined);
      await leaderRoom?.leave().catch(() => undefined);
    }
  }, 20000);

  it("keeps two ready squads together and assigns TDM squads to opposing teams", async () => {
    const clients = Array.from({ length: 4 }, () => new Client(serverUrl));
    const partyRooms: Array<Room | undefined> = [];
    const matchRooms: Array<Room | undefined> = [];
    const reservations = new Map<number, any>();

    try {
      const partyOne = await clients[0]!.create("party", { name: "Alpha", mode: "tdm", mapId: "industrial" });
      await waitFor(() => Boolean((partyOne.state as any).inviteCode));
      partyRooms[0] = partyOne;
      const codeOne = (partyOne.state as any).inviteCode as string;
      const wingOne = await clients[1]!.joinById(partyOne.roomId, { name: "Bravo", inviteCode: codeOne });
      partyRooms[1] = wingOne;

      const partyTwo = await clients[2]!.create("party", { name: "Charlie", mode: "tdm", mapId: "industrial" });
      await waitFor(() => Boolean((partyTwo.state as any).inviteCode));
      partyRooms[2] = partyTwo;
      const codeTwo = (partyTwo.state as any).inviteCode as string;
      const wingTwo = await clients[3]!.joinById(partyTwo.roomId, { name: "Delta", inviteCode: codeTwo });
      partyRooms[3] = wingTwo;

      await waitFor(() => (partyOne.state as any).members.size === 2 && (partyTwo.state as any).members.size === 2);
      for (const room of partyRooms) room!.send("party:ready", { ready: true });
      await waitFor(() => (partyOne.state as any).members.size === 2
        && Array.from((partyOne.state as any).members.values()).every((member: any) => member.ready)
        && Array.from((partyTwo.state as any).members.values()).every((member: any) => member.ready));

      for (let index = 0; index < partyRooms.length; index += 1) {
        partyRooms[index]!.onMessage("party:matchFound", (reservation: any) => {
          reservations.set(index, reservation);
        });
      }
      partyOne.send("party:startMatchmaking");
      await waitFor(() => (partyOne.state as any).phase === "searching");
      partyTwo.send("party:startMatchmaking");

      await waitFor(() => reservations.size === 4, 10000);
      expect(partyChatHub.getPartyId(reservations.get(0).sessionId)).toBe(partyOne.roomId);
      expect(partyChatHub.getPartyId(reservations.get(1).sessionId)).toBe(partyOne.roomId);
      expect(partyChatHub.getPartyId(reservations.get(2).sessionId)).toBe(partyTwo.roomId);
      expect(partyChatHub.getPartyId(reservations.get(3).sessionId)).toBe(partyTwo.roomId);
      for (let index = 0; index < clients.length; index += 1) {
        matchRooms[index] = await clients[index]!.consumeSeatReservation(reservations.get(index));
      }
      const matchRoomId = matchRooms[0]!.roomId;
      expect(matchRooms.every((room) => room?.roomId === matchRoomId)).toBe(true);
      const outsider = new Client(serverUrl);
      await expect(outsider.joinById(matchRoomId, {
        name: "Intruder",
        partyId: "not-in-this-squad"
      })).rejects.toThrow();
      await waitFor(() => (matchRooms[0]!.state as any).players.size === 4);
      expect((matchRooms[0]!.state as any).maxPlayers).toBe(8);
      expect((matchRooms[0]!.state as any).mode).toBe("tdm");
      const players = (matchRooms[0]!.state as any).players;
      const alphaTeam = players.get(reservations.get(0).sessionId).team;
      const bravoTeam = players.get(reservations.get(1).sessionId).team;
      const charlieTeam = players.get(reservations.get(2).sessionId).team;
      const deltaTeam = players.get(reservations.get(3).sessionId).team;
      expect(alphaTeam).toBe(bravoTeam);
      expect(charlieTeam).toBe(deltaTeam);
      expect(alphaTeam).not.toBe(charlieTeam);
    } finally {
      for (const room of matchRooms) await room?.leave().catch(() => undefined);
      for (const room of partyRooms) await room?.leave().catch(() => undefined);
    }
  }, 30000);
});
