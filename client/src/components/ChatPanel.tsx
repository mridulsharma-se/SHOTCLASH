import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { Room } from "@colyseus/sdk";
import { CHAT_REPORT_REASONS, type ChatChannel, type ChatMembership, type ChatMessage, type ChatReportReason } from "../../../shared/chat.js";
import "./ChatPanel.css";

export type ChatPanelPlayer = { sessionId: string; name: string; team: number; health: number; connected: boolean };
type ChatPanelProps = {
  room: Room; players: ChatPanelPlayer[]; messages: ChatMessage[]; membership: ChatMembership;
  status: string; onStatusChange: (status: string) => void; localSessionId: string;
  mode: "ffa" | "tdm"; open: boolean; enabled: boolean; onOpenChange: (open: boolean) => void;
};

function readMutedPlayers(): string[] {
  try {
    const stored = window.localStorage.getItem("shotclash.chat.muted");
    const parsed: unknown = stored ? JSON.parse(stored) : [];
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string").slice(0, 100) : [];
  } catch { return []; }
}
function formatTimestamp(timestamp: number): string {
  return Number.isFinite(timestamp)
    ? new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : "--:--";
}

export function ChatPanel({
  room, players, messages, membership, status, onStatusChange, localSessionId,
  mode, open, enabled, onOpenChange
}: ChatPanelProps) {
  const [channel, setChannel] = useState<ChatChannel>("global");
  const [mutedIds, setMutedIds] = useState<string[]>(readMutedPlayers);
  const [unread, setUnread] = useState(0);
  const [draft, setDraft] = useState("");
  const [reporting, setReporting] = useState<ChatMessage | null>(null);
  const [reportReason, setReportReason] = useState<ChatReportReason>("harassment");
  const [reportDetails, setReportDetails] = useState("");
  const [showMuted, setShowMuted] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const openRef = useRef(open);
  const lastSeenMessageId = useRef<string | null>(null);
  const initializedMessages = useRef(false);
  const lastSent = useRef<{ text: string; at: number } | null>(null);

  useEffect(() => { openRef.current = open; }, [open]);
  useEffect(() => {
    if (!initializedMessages.current) {
      initializedMessages.current = true;
      if (messages.length > 0) lastSeenMessageId.current = messages[messages.length - 1]!.id;
      return;
    }
    if (messages.length === 0) { lastSeenMessageId.current = null; return; }
    const newestId = messages[messages.length - 1]!.id;
    if (newestId === lastSeenMessageId.current) return;
    const previousIndex = lastSeenMessageId.current
      ? messages.findIndex((message) => message.id === lastSeenMessageId.current) : -1;
    const unseen = previousIndex >= 0 ? messages.slice(previousIndex + 1) : messages.slice(-1);
    if (!openRef.current) {
      const incoming = unseen.filter((message) => message.senderSessionId !== localSessionId).length;
      if (incoming > 0) setUnread((current) => Math.min(99, current + incoming));
    }
    lastSeenMessageId.current = newestId;
  }, [messages, localSessionId]);
  useEffect(() => {
    try { window.localStorage.setItem("shotclash.chat.muted", JSON.stringify(mutedIds)); } catch { /* Storage may be unavailable. */ }
  }, [mutedIds]);
  useEffect(() => {
    if (open) { setUnread(0); inputRef.current?.focus(); }
  }, [open]);
  useEffect(() => {
    if (open) endRef.current?.scrollIntoView({ block: "end" });
  }, [messages, channel, open]);
  useEffect(() => {
    if (!membership.partyId && channel === "party") setChannel("global");
  }, [membership.partyId, channel]);

  const visibleMessages = useMemo(() => messages.filter((message) => message.channel === channel
    && (!mutedIds.includes(message.senderSessionId) || message.senderSessionId === localSessionId)),
  [messages, channel, mutedIds, localSessionId]);
  const mutedPlayers = useMemo(() => mutedIds.map((sessionId) => ({
    sessionId,
    name: messages.find((message) => message.senderSessionId === sessionId)?.senderName
      ?? players.find((player) => player.sessionId === sessionId)?.name ?? "Unknown player"
  })), [mutedIds, messages, players]);

  const sendMessage = (event: FormEvent): void => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    const normalized = text.toLocaleLowerCase().replace(/\s+/g, " ");
    const now = Date.now();
    if (lastSent.current?.text === normalized && now - lastSent.current.at < 1500) {
      onStatusChange("Please don't send the same message repeatedly.");
      return;
    }
    lastSent.current = { text: normalized, at: now };
    room.send("chat:send", { channel, message: text });
    setDraft("");
    onStatusChange("");
  };
  const mutePlayer = (sessionId: string, name: string): void => {
    setMutedIds((current) => current.includes(sessionId) ? current : [...current, sessionId].slice(-100));
    onStatusChange(name + " muted for this account.");
  };
  const submitReport = (event: FormEvent): void => {
    event.preventDefault();
    if (!reporting) return;
    room.send("chat:report", {
      targetSessionId: reporting.senderSessionId, channel: reporting.channel,
      reason: reportReason, details: reportDetails.trim()
    });
    onStatusChange("Submitting report…");
    setReporting(null);
  };
  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    event.stopPropagation();
    if (event.key === "Escape") { event.preventDefault(); onOpenChange(false); }
  };

  if (!enabled) return null;
  return (
    <div className="chat-root">
      {!open ? (
        <button className="chat-toggle" type="button" onClick={() => onOpenChange(true)} aria-expanded="false">
          <span className="chat-toggle-dot" /> COMMS
          {unread > 0 && <b className="chat-unread">{unread > 9 ? "9+" : unread}</b>}
          <kbd>ENTER</kbd>
        </button>
      ) : (
        <section className="chat-window" role="dialog" aria-label="In-game communication">
          <header className="chat-header">
            <div><b>ARENA COMMS</b><span>{membership.partyId ? "PARTY LINKED" : "MATCH CHANNELS"}</span></div>
            <div className="chat-header-actions">
              {mutedIds.length > 0 && <button type="button" onClick={() => setShowMuted((current) => !current)}>MUTED {mutedIds.length}</button>}
              <button type="button" className="chat-close" onClick={() => onOpenChange(false)} aria-label="Close chat">×</button>
            </div>
          </header>
          <nav className="chat-tabs" aria-label="Chat channels">
            <button type="button" className={channel === "global" ? "active" : ""} aria-pressed={channel === "global"} onClick={() => { setChannel("global"); onStatusChange(""); }}>GLOBAL</button>
            <button type="button" className={channel === "team" ? "active" : ""} aria-pressed={channel === "team"} disabled={mode !== "tdm"} onClick={() => { setChannel("team"); onStatusChange(""); }}>TEAM</button>
            <button type="button" className={channel === "party" ? "active" : ""} aria-pressed={channel === "party"} disabled={!membership.partyId} title={membership.partyId ? "Party-only channel" : "Join a party to unlock party chat"} onClick={() => { setChannel("party"); onStatusChange(""); }}>PARTY{membership.partyId ? " · " + membership.memberCount : ""}</button>
          </nav>
          {showMuted && <div className="chat-muted-list">
            <div className="chat-muted-title">MUTED PLAYERS</div>
            {mutedPlayers.map((player) => <div className="chat-muted-row" key={player.sessionId}>
              <span>{player.name}</span><button type="button" onClick={() => setMutedIds((current) => current.filter((id) => id !== player.sessionId))}>UNMUTE</button>
            </div>)}
          </div>}
          <div className="chat-messages" aria-live="polite" aria-relevant="additions text">
            {visibleMessages.length === 0
              ? <div className="chat-empty"><b>NO MESSAGES YET</b><span>{channel === "party" ? "Party messages appear here." : "Keep comms clear. Share useful callouts."}</span></div>
              : visibleMessages.map((message) => <article className={"chat-message" + (message.senderSessionId === localSessionId ? " own" : "")} key={message.id}>
                <div className="chat-message-meta">
                  <b>{message.senderName}</b>
                  <time dateTime={new Date(message.createdAt).toISOString()}>{formatTimestamp(message.createdAt)}</time>
                  {message.senderSessionId !== localSessionId && <details className="chat-message-actions">
                    <summary aria-label={"Actions for " + message.senderName}>•••</summary>
                    <div>
                      <button type="button" onClick={() => mutePlayer(message.senderSessionId, message.senderName)}>MUTE</button>
                      <button type="button" onClick={() => { setReporting(message); setReportReason("harassment"); }}>REPORT</button>
                    </div>
                  </details>}
                </div>
                <p>{message.text}</p>
              </article>)}
            <div ref={endRef} />
          </div>
          {status && <div className="chat-status" role="status" aria-live="polite">{status}</div>}
          <form className="chat-compose" onSubmit={sendMessage}>
            <input ref={inputRef} value={draft} onChange={(event) => setDraft(event.target.value)}
              onKeyDown={handleInputKeyDown} maxLength={180}
              placeholder={channel === "team" ? "Message your team…" : channel === "party" ? "Message your party…" : "Message everyone…"}
              aria-label="Write a chat message" />
            <button type="submit" disabled={!draft.trim()}>SEND</button>
          </form>
          {reporting && <div className="chat-report-backdrop">
            <form className="chat-report-card" onSubmit={submitReport}>
              <b>REPORT {reporting.senderName.toUpperCase()}</b>
              <label>REASON
                <select value={reportReason} onChange={(event) => setReportReason(event.target.value as ChatReportReason)}>
                  {CHAT_REPORT_REASONS.map((reason) => <option value={reason} key={reason}>{reason.replace("_", " ").toUpperCase()}</option>)}
                </select>
              </label>
              <label>DETAILS <small>OPTIONAL · 180 CHARACTERS</small>
                <textarea value={reportDetails} maxLength={180} onChange={(event) => setReportDetails(event.target.value)} />
              </label>
              <div><button type="button" onClick={() => setReporting(null)}>CANCEL</button><button type="submit">SUBMIT REPORT</button></div>
            </form>
          </div>}
        </section>
      )}
    </div>
  );
}
