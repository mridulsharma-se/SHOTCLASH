import { describe, expect, it } from "vitest";
import type { Client } from "@colyseus/core";
import { ChatService, filterChatProfanity, sanitizeChatText, type ChatRoomLike, type ChatPlayerState } from "../server/src/ChatService.js";
import { ChatReportService } from "../server/src/ChatReportService.js";
import { PartyChatHub } from "../server/src/PartyChatHub.js";
import type { ChatMessage } from "../shared/chat.js";

class FakeClient {
  readonly received: Array<{ type: string; payload: any }> = [];
  constructor(readonly sessionId: string) {}
  send(type: string, payload?: any): void { this.received.push({ type, payload }); }
  messages(type: string): any[] { return this.received.filter((entry) => entry.type === type).map((entry) => entry.payload); }
}
class FakeRoom implements ChatRoomLike {
  readonly roomId = "chat-test-room";
  readonly clients: Client[] = [];
  readonly state: { mode: string; phase: string; players: Map<string, ChatPlayerState> };
  private readonly handlers = new Map<string, (client: Client, payload: unknown) => void>();
  constructor(mode = "ffa") { this.state = { mode, phase: "live", players: new Map() }; }
  onMessage(type: string, handler: (client: Client, payload: unknown) => void): void { this.handlers.set(type, handler); }
  dispatch(client: FakeClient, type: string, payload: unknown): void { this.handlers.get(type)?.(client as unknown as Client, payload); }
  addPlayer(client: FakeClient, player: ChatPlayerState): void {
    this.clients.push(client as unknown as Client);
    this.state.players.set(client.sessionId, player);
  }
}
function setup(mode = "ffa") {
  const room = new FakeRoom(mode);
  const partyHub = new PartyChatHub();
  const reports = new ChatReportService(() => undefined);
  let now = 10_000;
  const service = new ChatService(room, { now: () => now, partyHub, reportService: reports });
  service.register();
  const alpha = new FakeClient("alpha"), bravo = new FakeClient("bravo"), charlie = new FakeClient("charlie");
  room.addPlayer(alpha, { name: "Alpha", team: 0, health: 100, connected: true });
  room.addPlayer(bravo, { name: "Bravo", team: 1, health: 100, connected: true });
  room.addPlayer(charlie, { name: "Charlie", team: 0, health: 100, connected: true });
  service.attach(alpha as unknown as Client, "Alpha");
  service.attach(bravo as unknown as Client, "Bravo");
  service.attach(charlie as unknown as Client, "Charlie");
  return { room, service, partyHub, reports, alpha, bravo, charlie, advance: (ms: number) => { now += ms; } };
}

describe("chat input validation and moderation", () => {
  it("normalizes whitespace, rejects empty/oversized input, and filters profanity", () => {
    expect(sanitizeChatText("  hello   team  ")).toBe("hello team");
    expect(sanitizeChatText(" \n\t ")).toBeNull();
    expect(sanitizeChatText("x".repeat(181))).toBeNull();
    expect(filterChatProfanity("that was shit")).toBe("that was ****");
    expect(filterChatProfanity("classic aim")).toBe("classic aim");
  });
  it("broadcasts server-authored names/timestamps and filters profanity", () => {
    const { room, alpha, bravo, charlie } = setup();
    room.dispatch(alpha, "chat:send", { channel: "global", message: "nice shot, shit aim" });
    const a = alpha.messages("chat:message")[0] as ChatMessage;
    expect(a).toMatchObject({ channel: "global", senderSessionId: "alpha", senderName: "Alpha", text: "nice shot, **** aim", createdAt: 10_000 });
    expect(bravo.messages("chat:message")[0].id).toBe(a.id);
    expect(charlie.messages("chat:message")).toHaveLength(1);
  });
  it("rejects messages once the match is no longer live", () => {
    const { room, alpha } = setup();
    room.state.phase = "finished";
    room.dispatch(alpha, "chat:send", { channel: "global", message: "after the match" });
    expect(alpha.messages("chat:message")).toHaveLength(0);
    expect(alpha.messages("chat:error")[0].code).toBe("CHANNEL_UNAVAILABLE");
  });
  it("routes TDM team messages only to teammates and disables team chat in FFA", () => {
    const tdm = setup("tdm");
    tdm.room.dispatch(tdm.alpha, "chat:send", { channel: "team", message: "push left" });
    expect(tdm.alpha.messages("chat:message")).toHaveLength(1);
    expect(tdm.charlie.messages("chat:message")).toHaveLength(1);
    expect(tdm.bravo.messages("chat:message")).toHaveLength(0);
    const ffa = setup();
    ffa.room.dispatch(ffa.alpha, "chat:send", { channel: "team", message: "hello" });
    expect(ffa.alpha.messages("chat:error")[0].code).toBe("CHANNEL_UNAVAILABLE");
  });
  it("isolates dead and living players from each other's match chat", () => {
    const { room, alpha, bravo, charlie } = setup();
    room.state.players.set("bravo", { name: "Bravo", team: 1, health: 0, connected: true });
    room.state.players.set("charlie", { name: "Charlie", team: 0, health: 0, connected: true });
    room.dispatch(alpha, "chat:send", { channel: "global", message: "living callout" });
    expect(alpha.messages("chat:message")).toHaveLength(1);
    expect(bravo.messages("chat:message")).toHaveLength(0);
    room.dispatch(bravo, "chat:send", { channel: "global", message: "spectator callout" });
    expect(bravo.messages("chat:message")).toHaveLength(1);
    expect(charlie.messages("chat:message")).toHaveLength(1);
    expect(alpha.messages("chat:message")).toHaveLength(1);
  });
  it("blocks repeated messages and enforces a server-side sliding rate limit", () => {
    const { room, alpha, advance } = setup();
    room.dispatch(alpha, "chat:send", { channel: "global", message: "same message" });
    room.dispatch(alpha, "chat:send", { channel: "global", message: " SAME   MESSAGE " });
    expect(alpha.messages("chat:message")).toHaveLength(1);
    expect(alpha.messages("chat:error").at(-1).code).toBe("DUPLICATE_MESSAGE");
    advance(8001);
    for (let i = 0; i < 5; i += 1) room.dispatch(alpha, "chat:send", { channel: "global", message: "message " + i });
    room.dispatch(alpha, "chat:send", { channel: "global", message: "sixth message" });
    expect(alpha.messages("chat:error").at(-1).code).toBe("RATE_LIMITED");
  });
  it("routes party chat across rooms only for server-registered members", () => {
    const { room, service, partyHub, alpha, bravo, charlie } = setup();
    const remote: ChatMessage[] = [];
    partyHub.subscribe("remote-member", "Remote", (message) => remote.push(message), () => undefined);
    partyHub.setMembership("alpha", "squad_42", "Alpha");
    partyHub.setMembership("bravo", "squad_42", "Bravo");
    partyHub.setMembership("remote-member", "squad_42", "Remote");
    room.state.players.set("bravo", { name: "Bravo", team: 1, health: 0, connected: true });
    room.dispatch(alpha, "chat:send", { channel: "party", message: "regroup" });
    expect(alpha.messages("chat:message")).toHaveLength(1);
    expect(bravo.messages("chat:message")).toHaveLength(0);
    expect(charlie.messages("chat:message")).toHaveLength(0);
    expect(remote).toHaveLength(1);
    room.dispatch(charlie, "chat:send", { channel: "party", message: "spoofed" });
    expect(charlie.messages("chat:error")[0].code).toBe("PARTY_REQUIRED");
    service.dispose();
  });
  it("validates and records reports on the server", () => {
    const { room, reports, alpha } = setup();
    room.dispatch(alpha, "chat:report", { targetSessionId: "bravo", channel: "global", reason: "spam", details: "Repeated advertising" });
    expect(alpha.messages("chat:report:ack")).toHaveLength(1);
    expect(reports.getRecent()).toHaveLength(1);
    expect(reports.getRecent()[0]).toMatchObject({ reporterSessionId: "alpha", reportedSessionId: "bravo", reportedName: "Bravo", reason: "spam" });
  });
});
describe("party chat hub", () => {
  it("updates membership and removes a member from cross-room delivery", () => {
    const hub = new PartyChatHub();
    const a: ChatMessage[] = [], b: ChatMessage[] = [];
    const memberships: Array<{ partyId: string | null; memberCount: number }> = [];
    hub.subscribe("a", "A", (message) => a.push(message), (membership) => memberships.push(membership));
    hub.subscribe("b", "B", (message) => b.push(message), () => undefined);
    hub.setMembership("a", "party-1");
    hub.setMembership("b", "party-1");
    const message: ChatMessage = { id: "m1", channel: "party", senderSessionId: "a", senderName: "A", text: "hello", createdAt: 1 };
    expect(hub.publish("a", message)).toBe(true);
    hub.removeMembership("b");
    expect(hub.publish("a", { ...message, id: "m2" })).toBe(true);
    expect(a).toHaveLength(2);
    expect(b).toHaveLength(1);
    expect(memberships.some((entry) => entry.partyId === "party-1" && entry.memberCount === 1)).toBe(true);
  });
});
