import { randomUUID } from "node:crypto";
import type { ChatChannel, ChatMessage, ChatPeer, ChatReason } from "../../shared/chat.js";

type Client = { sessionId: string; send(type: string, payload: unknown): void };
type Context = { peers(): ChatPeer[]; clients(): Iterable<Client>; channels(): ChatChannel[]; restrictDead(): boolean };
const clean = (s: string) => s.normalize("NFKC").replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim();
export const filterProfanity = (s: string) => s.replace(/\b(?:fuck(?:ing|er)?|shit|bitch|asshole|cunt|motherfucker)\b/gi, word => "*".repeat(word.length));
export function canReceive(sender: ChatPeer, target: ChatPeer, channel: ChatChannel, restrictDead: boolean): boolean {
  if (!sender.connected || !target.connected) return false;
  if (restrictDead && sender.alive === false && target.alive !== false) return false;
  if (channel === "team") return sender.team !== undefined && sender.team === target.team;
  if (channel === "party") return !!sender.partyId && sender.partyId === target.partyId;
  return channel === "global";
}
export class ChatService {
  private attempts = new Map<string, number[]>();
  private repeats = new Map<string, Map<string, number>>();
  private evidence = new Map<string, { message: ChatMessage; recipients: Set<string> }>();
  private reports = new Map<string, number>();
  constructor(private context: Context, private now = Date.now, private reportSink: (report: unknown) => void = report => console.warn(JSON.stringify({ event: "chat_report", report }))) {}
  private error(client: Client, message: string) { client.send("chat:error", { message }); }
  private permit(id: string, limit: number, window: number) {
    const now = this.now();
    const times = (this.attempts.get(id) ?? []).filter(t => now - t < window);
    if (times.length >= limit) return false;
    times.push(now); this.attempts.set(id, times); return true;
  }
  send(client: Client, payload: unknown) {
    if (!this.permit("send:" + client.sessionId, 4, 5000)) return this.error(client, "Chat rate limit reached.");
    const peers = this.context.peers();
    const sender = peers.find(p => p.sessionId === client.sessionId && p.connected);
    if (!sender || !payload || typeof payload !== "object") return this.error(client, "Invalid chat message.");
    const { channel, text } = payload as Record<string, unknown>;
    if (typeof channel !== "string" || !this.context.channels().includes(channel as ChatChannel) || typeof text !== "string" || text.length > 240) return this.error(client, "Invalid channel or message.");
    if (channel === "party" && !sender.partyId) return this.error(client, "You are not in a party.");
    const normalized = clean(text);
    if (!normalized || normalized.length > 240) return this.error(client, "Enter a valid message.");
    const now = this.now();
    const key = normalized.toLowerCase();
    const recent = this.repeats.get(client.sessionId) ?? new Map<string, number>();
    for (const [k,t] of recent) if (now - t >= 15000) recent.delete(k);
    if (recent.has(key)) return this.error(client, "Repeated message blocked.");
    recent.set(key, now); this.repeats.set(client.sessionId, recent);
    const message: ChatMessage = { id: randomUUID(), senderId: sender.sessionId, name: filterProfanity(clean(sender.name)), channel: channel as ChatChannel, text: filterProfanity(normalized), timestamp: now };
    const recipients = new Set(peers.filter(p => canReceive(sender, p, message.channel, this.context.restrictDead())).map(p => p.sessionId));
    this.evidence.set(message.id, { message, recipients });
    if (this.evidence.size > 500) this.evidence.delete(this.evidence.keys().next().value!);
    for (const target of this.context.clients()) if (recipients.has(target.sessionId)) target.send("chat:message", message);
  }
  report(client: Client, payload: unknown) {
    if (!this.permit("report:" + client.sessionId, 3, 60000)) return this.error(client, "Report rate limit reached.");
    if (!this.context.peers().some(p => p.sessionId === client.sessionId && p.connected) || !payload || typeof payload !== "object") return this.error(client, "Invalid report.");
    const { messageId, reason } = payload as Record<string, unknown>;
    if (typeof messageId !== "string" || messageId.length > 64 || !["spam","harassment","other"].includes(reason as string)) return this.error(client, "Invalid report.");
    const entry = this.evidence.get(messageId);
    if (!entry || !entry.recipients.has(client.sessionId) || entry.message.senderId === client.sessionId) return this.error(client, "Message cannot be reported.");
    const now = this.now();
    const key = client.sessionId + ":" + messageId;
    for (const [k,t] of this.reports) if (now - t > 600000) this.reports.delete(k);
    if (this.reports.has(key)) return this.error(client, "Already reported.");
    this.reports.set(key, now);
    if (this.reports.size > 2000) this.reports.delete(this.reports.keys().next().value!);
    this.reportSink({ reporterId: client.sessionId, reason: reason as ChatReason, message: entry.message, timestamp: now });
    client.send("chat:notice", { message: "Report submitted." });
  }
  remove(id: string) { this.attempts.delete("send:" + id); this.attempts.delete("report:" + id); this.repeats.delete(id); }
}
