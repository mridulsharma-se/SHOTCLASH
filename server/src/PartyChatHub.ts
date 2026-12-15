import type { ChatMembership, ChatMessage } from "../../shared/chat.js";

type Subscriber = {
  onMessage: (message: ChatMessage) => void;
  onMembership: (membership: ChatMembership) => void;
};

/** Process-wide party transport. PartyService must set membership only after server-side validation. */
export class PartyChatHub {
  private readonly memberships = new Map<string, string>();
  private readonly displayNames = new Map<string, string>();
  private readonly subscribers = new Map<string, Subscriber>();

  subscribe(sessionId: string, displayName: string, onMessage: (message: ChatMessage) => void,
    onMembership: (membership: ChatMembership) => void): () => void {
    const subscriber = { onMessage, onMembership };
    this.subscribers.set(sessionId, subscriber);
    this.displayNames.set(sessionId, displayName);
    onMembership(this.getMembership(sessionId));
    return () => {
      if (this.subscribers.get(sessionId) === subscriber) this.subscribers.delete(sessionId);
    };
  }

  setMembership(sessionId: string, partyId: string, displayName?: string): boolean {
    const normalized = typeof partyId === "string" ? partyId.trim() : "";
    if (!sessionId || !/^[a-zA-Z0-9_-]{1,80}$/.test(normalized)) return false;
    const previous = this.memberships.get(sessionId);
    this.memberships.set(sessionId, normalized);
    if (displayName?.trim()) this.displayNames.set(sessionId, displayName.trim().slice(0, 24));
    if (previous && previous !== normalized) this.notifyParty(previous);
    this.notifyParty(normalized);
    this.notifyMember(sessionId);
    return true;
  }

  removeMembership(sessionId: string): void {
    const partyId = this.memberships.get(sessionId);
    if (!partyId) return;
    this.memberships.delete(sessionId);
    this.notifyParty(partyId);
    this.notifyMember(sessionId);
  }

  unregisterSession(sessionId: string): void {
    this.removeMembership(sessionId);
    this.subscribers.delete(sessionId);
    this.displayNames.delete(sessionId);
  }

  getPartyId(sessionId: string): string | null { return this.memberships.get(sessionId) ?? null; }
  getDisplayName(sessionId: string): string | null { return this.displayNames.get(sessionId) ?? null; }

  getMembership(sessionId: string): ChatMembership {
    const partyId = this.getPartyId(sessionId);
    return partyId
      ? { partyId, memberCount: Array.from(this.memberships.values()).filter((id) => id === partyId).length }
      : { partyId: null, memberCount: 0 };
  }

  publish(senderSessionId: string, message: ChatMessage, shouldDeliver?: (recipientSessionId: string) => boolean): boolean {
    const partyId = this.memberships.get(senderSessionId);
    if (!partyId || message.channel !== "party" || message.senderSessionId !== senderSessionId) return false;
    for (const [memberId, memberPartyId] of this.memberships) {
      if (memberPartyId === partyId && (!shouldDeliver || shouldDeliver(memberId))) {
        this.subscribers.get(memberId)?.onMessage(message);
      }
    }
    return true;
  }

  private notifyMember(sessionId: string): void {
    this.subscribers.get(sessionId)?.onMembership(this.getMembership(sessionId));
  }
  private notifyParty(partyId: string): void {
    const ids = Array.from(this.memberships.entries()).filter(([, id]) => id === partyId).map(([sessionId]) => sessionId);
    const membership = { partyId, memberCount: ids.length };
    for (const id of ids) this.subscribers.get(id)?.onMembership(membership);
  }
  clear(): void { this.memberships.clear(); this.displayNames.clear(); this.subscribers.clear(); }
}
export const partyChatHub = new PartyChatHub();
