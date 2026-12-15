import { randomUUID } from "node:crypto";
import type { Client } from "@colyseus/core";
import {
  CHAT_CHANNELS, CHAT_MESSAGE_MAX_LENGTH, CHAT_REPORT_REASONS,
  type ChatChannel, type ChatErrorCode, type ChatMessage, type ChatReportReason
} from "../../shared/chat.js";
import { partyChatHub, type PartyChatHub } from "./PartyChatHub.js";
import { playerReportService, type ChatReportService } from "./ChatReportService.js";

export type ChatPlayerState = { name: string; team: number; health: number; connected: boolean };
export interface ChatRoomLike {
  roomId: string;
  clients: Client[];
  state: { mode: string; phase: string; players: { get(sessionId: string): ChatPlayerState | undefined } };
  onMessage(type: string, handler: (client: Client, payload: unknown) => void): void;
}
export type ChatServiceOptions = {
  now?: () => number; spectatorIsolation?: boolean; partyHub?: PartyChatHub; reportService?: ChatReportService;
};

const MESSAGE_WINDOW_MS = 5000;
const MAX_MESSAGES_PER_WINDOW = 5;
const DUPLICATE_WINDOW_MS = 8000;
const REPORT_WINDOW_MS = 60_000;
const MAX_REPORTS_PER_WINDOW = 2;
const PROFANITY_PATTERN = /\b(?:fuck(?:ing|ed|er|ers)?|shit(?:ty|ting)?|bitch(?:es)?|asshole|bastard|dick|piss|crap)\b/gi;
type RecentMessage = { normalizedText: string; createdAt: number };
const REPORT_REASON_SET = new Set<string>(CHAT_REPORT_REASONS);
const CHANNEL_SET = new Set<string>(CHAT_CHANNELS);

export function sanitizeChatText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.normalize("NFKC").replace(/[\u0000-\u001F\u007F-\u009F]/g, " ").replace(/[\u200B-\u200F\uFEFF]/g, "").replace(/\s+/g, " ").trim();
  return !normalized || normalized.length > CHAT_MESSAGE_MAX_LENGTH ? null : normalized;
}
export function filterChatProfanity(value: string): string {
  return value.replace(PROFANITY_PATTERN, (word) => "*".repeat(Math.max(3, word.length)));
}

export class ChatService {
  private readonly messageWindows = new Map<string, number[]>();
  private readonly reportWindows = new Map<string, number[]>();
  private readonly recentMessages = new Map<string, RecentMessage>();
  private readonly subscriptions = new Map<string, () => void>();
  private readonly now: () => number;
  private readonly spectatorIsolation: boolean;
  private readonly partyHub: PartyChatHub;
  private readonly reportService: ChatReportService;
  private registered = false;

  constructor(private readonly room: ChatRoomLike, options: ChatServiceOptions = {}) {
    this.now = options.now ?? Date.now;
    this.spectatorIsolation = options.spectatorIsolation ?? true;
    this.partyHub = options.partyHub ?? partyChatHub;
    this.reportService = options.reportService ?? playerReportService;
  }

  register(): void {
    if (this.registered) return;
    this.registered = true;
    this.room.onMessage("chat:send", (client, payload) => this.handleSend(client, payload));
    this.room.onMessage("chat:report", (client, payload) => this.handleReport(client, payload));
    this.room.onMessage("chat:sync", (client) => this.handleSync(client));
  }

  attach(client: Client, displayName: string): void {
    this.detach(client.sessionId);
    this.subscriptions.set(client.sessionId, this.partyHub.subscribe(
      client.sessionId, displayName,
      (message) => client.send("chat:message", message),
      (membership) => client.send("chat:membership", membership)
    ));
  }
  detach(sessionId: string): void {
    this.subscriptions.get(sessionId)?.();
    this.subscriptions.delete(sessionId);
  }
  removePlayer(sessionId: string): void {
    this.detach(sessionId);
    this.partyHub.unregisterSession(sessionId);
    this.messageWindows.delete(sessionId);
    this.reportWindows.delete(sessionId);
    this.recentMessages.delete(sessionId);
  }
  dispose(): void {
    for (const id of Array.from(this.subscriptions.keys())) this.removePlayer(id);
    this.messageWindows.clear();
    this.reportWindows.clear();
    this.recentMessages.clear();
  }

  private handleSync(client: Client): void {
    if (this.room.state.players.get(client.sessionId)) {
      client.send("chat:membership", this.partyHub.getMembership(client.sessionId));
    }
  }

  private handleSend(client: Client, payload: unknown): void {
    const player = this.room.state.players.get(client.sessionId);
    if (!player || player.connected === false) {
      this.reject(client, "PLAYER_UNAVAILABLE", "You are no longer connected to this match.");
      return;
    }
    if (this.room.state.phase !== "live") {
      this.reject(client, "CHANNEL_UNAVAILABLE", "Match chat is closed.");
      return;
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      this.reject(client, "INVALID_MESSAGE", "Invalid chat message.");
      return;
    }
    const input = payload as Record<string, unknown>;
    if (typeof input.channel !== "string" || !CHANNEL_SET.has(input.channel)) {
      this.reject(client, "INVALID_MESSAGE", "Choose a valid chat channel.");
      return;
    }
    const channel = input.channel as ChatChannel;
    const text = sanitizeChatText(input.message);
    if (!text) {
      this.reject(client, "INVALID_MESSAGE", "Messages must contain 1–180 characters.");
      return;
    }
    if (channel === "team" && this.room.state.mode !== "tdm") {
      this.reject(client, "CHANNEL_UNAVAILABLE", "Team chat is available in Team Deathmatch.");
      return;
    }
    if (channel === "party" && !this.partyHub.getPartyId(client.sessionId)) {
      this.reject(client, "PARTY_REQUIRED", "Join a party before using party chat.");
      return;
    }

    const now = this.now();
    if (!this.consumeWindow(this.messageWindows, client.sessionId, now, MESSAGE_WINDOW_MS, MAX_MESSAGES_PER_WINDOW)) {
      this.reject(client, "RATE_LIMITED", "Slow down. You can send 5 messages every 5 seconds.");
      return;
    }
    const filteredText = filterChatProfanity(text);
    const normalizedText = filteredText.toLocaleLowerCase().replace(/\s+/g, " ").trim();
    const previous = this.recentMessages.get(client.sessionId);
    if (previous?.normalizedText === normalizedText && now - previous.createdAt < DUPLICATE_WINDOW_MS) {
      this.reject(client, "DUPLICATE_MESSAGE", "That message was already sent. Please don't repeat it.");
      return;
    }
    this.recentMessages.set(client.sessionId, { normalizedText, createdAt: now });

    const message: ChatMessage = {
      id: randomUUID(), channel, senderSessionId: client.sessionId, senderName: player.name,
      text: filteredText, createdAt: now, ...(channel === "team" ? { team: player.team } : {})
    };
    if (channel === "party") {
      const delivered = this.partyHub.publish(client.sessionId, message, (recipientSessionId) => {
        const recipientPlayer = this.room.state.players.get(recipientSessionId);
        return !recipientPlayer || (recipientPlayer.health > 0) === (player.health > 0);
      });
      if (!delivered) {
        this.reject(client, "PARTY_REQUIRED", "Your party connection is unavailable.");
      }
      return;
    }
    for (const recipient of this.room.clients) {
      const target = this.room.state.players.get(recipient.sessionId);
      if (!target || target.connected === false) continue;
      if (channel === "team" && target.team !== player.team) continue;
      if (this.spectatorIsolation && (target.health > 0) !== (player.health > 0)) continue;
      recipient.send("chat:message", message);
    }
  }

  private handleReport(client: Client, payload: unknown): void {
    const reporter = this.room.state.players.get(client.sessionId);
    if (!reporter || reporter.connected === false || !payload || typeof payload !== "object" || Array.isArray(payload)) {
      this.reject(client, "INVALID_REPORT", "This player report could not be submitted.");
      return;
    }
    const input = payload as Record<string, unknown>;
    const targetSessionId = input.targetSessionId;
    const channel = input.channel;
    const reason = input.reason;
    const details = input.details === undefined || input.details === "" ? "" : sanitizeChatText(input.details);
    if (typeof targetSessionId !== "string" || targetSessionId.length < 1 || targetSessionId.length > 64
      || targetSessionId === client.sessionId
      || typeof channel !== "string" || !CHANNEL_SET.has(channel)
      || typeof reason !== "string" || !REPORT_REASON_SET.has(reason)
      || (input.details !== undefined && input.details !== "" && details === null)) {
      this.reject(client, "INVALID_REPORT", "Choose a valid player and report reason.");
      return;
    }
    const targetInRoom = this.room.state.players.get(targetSessionId);
    const reporterParty = this.partyHub.getPartyId(client.sessionId);
    const targetParty = this.partyHub.getPartyId(targetSessionId);
    const targetIsValid = channel === "party"
      ? Boolean(reporterParty && reporterParty === targetParty)
      : channel === "team"
        ? this.room.state.mode === "tdm" && Boolean(targetInRoom && targetInRoom.team === reporter.team)
        : Boolean(targetInRoom);
    if (!targetIsValid) {
      this.reject(client, "INVALID_REPORT", "That player is no longer available to report.");
      return;
    }
    const now = this.now();
    if (!this.consumeWindow(this.reportWindows, client.sessionId, now, REPORT_WINDOW_MS, MAX_REPORTS_PER_WINDOW)) {
      this.reject(client, "REPORT_RATE_LIMITED", "You can submit up to 2 reports per minute.");
      return;
    }
    this.reportService.submit({
      roomId: this.room.roomId, reporterSessionId: client.sessionId, reportedSessionId: targetSessionId,
      reportedName: targetInRoom?.name ?? this.partyHub.getDisplayName(targetSessionId) ?? "Unknown player",
      channel: channel as ChatChannel, reason: reason as ChatReportReason, details: details ?? "", createdAt: now
    });
    client.send("chat:report:ack", { targetSessionId, createdAt: now });
  }

  private consumeWindow(windows: Map<string, number[]>, sessionId: string, now: number, windowMs: number, limit: number): boolean {
    const timestamps = (windows.get(sessionId) ?? []).filter((timestamp) => now - timestamp < windowMs);
    if (timestamps.length >= limit) {
      windows.set(sessionId, timestamps);
      return false;
    }
    timestamps.push(now);
    windows.set(sessionId, timestamps);
    return true;
  }
  private reject(client: Client, code: ChatErrorCode, message: string): void {
    client.send("chat:error", { code, message });
  }
}
export { partyChatHub };
