import { useEffect, useRef, useState } from "react";
import type { Room } from "@colyseus/sdk";
import type { ChatChannel, ChatMessage, ChatReason } from "../../shared/chat.js";
import "./chat.css";
export function ChatPanel({ room, channels, inGame = false }: { room: Room; channels: ChatChannel[]; inGame?: boolean }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [muted, setMuted] = useState<string[]>([]);
  const [channel, setChannel] = useState<ChatChannel>(channels[0]);
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState("");
  const [open, setOpen] = useState(!inGame);
  const [report, setReport] = useState<ChatMessage | null>(null);
  const [reason, setReason] = useState<ChatReason>("harassment");
  const field = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const a = room.onMessage("chat:message", (m: ChatMessage) => setMessages(old => [...old.slice(-99), m]));
    const b = room.onMessage("chat:error", (m: {message: string}) => setNotice(m.message));
    const c = room.onMessage("chat:notice", (m: {message: string}) => setNotice(m.message));
    return () => { a(); b(); c(); };
  }, [room]);
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }, [messages, channel, open]);
  const selected = channels.includes(channel) ? channel : channels[0];
  const toggle = () => { if (!open && document.pointerLockElement) document.exitPointerLock(); setOpen(v => !v); };
  useEffect(() => {
    if (!inGame) return;
    const key = (e: KeyboardEvent) => {
      if (e.code !== "Enter" || e.repeat || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLButtonElement || e.target instanceof HTMLSelectElement) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (document.pointerLockElement) document.exitPointerLock();
      setOpen(true); requestAnimationFrame(() => field.current?.focus());
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [inGame]);
  const send = () => { if (!draft.trim() || !selected) return; room.send("chat:send", { channel: selected, text: draft }); setDraft(""); setNotice(""); };
  return <aside className={"sc-chat " + (inGame ? "sc-chat-game" : "")} aria-label="Communication" onKeyDown={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
    <button type="button" onClick={toggle} aria-expanded={open}>CHAT {open ? "−" : "+"}</button>
    {open && <div className="sc-chat-body">
      <div className="sc-chat-tabs">{channels.map(c => <button type="button" key={c} aria-pressed={selected === c} onClick={() => setChannel(c)}>{c.toUpperCase()}</button>)}</div>
      <div className="sc-chat-log" role="log" ref={log}>{messages.filter(m => m.channel === selected && !muted.includes(m.senderId)).map(m => <div key={m.id}>
        <time>{new Date(m.timestamp).toLocaleTimeString([], {hour:"2-digit", minute:"2-digit"})}</time> <strong>{m.name}</strong>: {m.text}
        {m.senderId !== room.sessionId && <span className="sc-chat-actions"><button type="button" onClick={() => setMuted(v => [...v, m.senderId])}>Mute</button><button type="button" onClick={() => setReport(m)}>Report</button></span>}
      </div>)}</div>
      {muted.length > 0 && <button type="button" onClick={() => setMuted([])}>Unmute all ({muted.length})</button>}
      {report && <div><span>Report {report.name}</span><select value={reason} onChange={e => setReason(e.target.value as ChatReason)}><option value="harassment">Harassment</option><option value="spam">Spam</option><option value="other">Other</option></select><button type="button" onClick={() => { room.send("chat:report", { messageId: report.id, reason }); setReport(null); }}>Submit</button><button type="button" onClick={() => setReport(null)}>Cancel</button></div>}
      <form onSubmit={e => {e.preventDefault(); send();}}><input ref={field} aria-label="Chat message" maxLength={240} value={draft} onChange={e => setDraft(e.target.value)} placeholder="Type a message…" /><button type="submit">Send</button></form>
      <div role="status">{notice}</div>
    </div>}
  </aside>;
}
