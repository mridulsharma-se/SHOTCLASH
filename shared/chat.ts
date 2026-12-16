export type ChatChannel = "global" | "team" | "party";
export interface ChatMessage { id: string; senderId: string; name: string; channel: ChatChannel; text: string; timestamp: number }
export interface ChatPeer { sessionId: string; name: string; connected: boolean; team?: number; alive?: boolean; partyId?: string }
export type ChatReason = "spam" | "harassment" | "other";
