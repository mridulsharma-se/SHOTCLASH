export const CHAT_MESSAGE_MAX_LENGTH = 180;
export const CHAT_CHANNELS = ["global", "team", "party"] as const;
export type ChatChannel = (typeof CHAT_CHANNELS)[number];
export const CHAT_REPORT_REASONS = ["harassment", "hate_speech", "spam", "cheating", "other"] as const;
export type ChatReportReason = (typeof CHAT_REPORT_REASONS)[number];
export type ChatMessage = {
  id: string; channel: ChatChannel; senderSessionId: string; senderName: string;
  text: string; createdAt: number; team?: number;
};
export type ChatMembership = { partyId: string | null; memberCount: number };
export type ChatErrorCode =
  | "INVALID_MESSAGE" | "RATE_LIMITED" | "DUPLICATE_MESSAGE" | "CHANNEL_UNAVAILABLE"
  | "PARTY_REQUIRED" | "PLAYER_UNAVAILABLE" | "INVALID_REPORT" | "REPORT_RATE_LIMITED";
export type ChatError = { code: ChatErrorCode; message: string };
