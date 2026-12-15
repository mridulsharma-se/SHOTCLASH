import { randomBytes, timingSafeEqual } from "node:crypto";
import type { ArenaMapId } from "../../shared/gameConfig.js";

export interface PrivateRoomInfo {
  roomId: string;
  mode: "ffa" | "tdm";
  mapId: ArenaMapId;
  maxPlayers: number;
  scoreLimit: number;
  matchSeconds: number;
  /** Server-only credential used by the room creator; never expose through HTTP. */
  hostAccessToken: string;
}

const roomsByCode = new Map<string, PrivateRoomInfo>();
const codesByRoom = new Map<string, string>();

export function registerPrivateRoom(info: PrivateRoomInfo): string {
  const existing = codesByRoom.get(info.roomId);
  if (existing) roomsByCode.delete(existing);
  let code = "";
  do {
    code = randomBytes(3).toString("hex").toUpperCase();
  } while (roomsByCode.has(code));
  roomsByCode.set(code, info);
  codesByRoom.set(info.roomId, code);
  return code;
}

export function findPrivateRoom(code: string): PrivateRoomInfo | undefined {
  return roomsByCode.get(code.trim().toUpperCase());
}

/**
 * A private room ID is not an invitation. Only the creator's one-time
 * in-memory access token or the six-character invite code can authorize a join.
 */
export function isPrivateRoomAuthorized(
  roomId: string,
  credentials: { inviteCode?: unknown; hostAccessToken?: unknown }
): boolean {
  const code = codesByRoom.get(roomId);
  if (!code) return false;
  const room = roomsByCode.get(code);
  if (!room || room.roomId !== roomId) return false;

  const inviteCode = typeof credentials.inviteCode === "string"
    ? credentials.inviteCode.trim().toUpperCase()
    : "";
  if (inviteCode.length === 6 && inviteCode === code) return true;

  const hostToken = typeof credentials.hostAccessToken === "string"
    ? credentials.hostAccessToken
    : "";
  if (!hostToken || hostToken.length !== room.hostAccessToken.length) return false;

  const supplied = Buffer.from(hostToken);
  const expected = Buffer.from(room.hostAccessToken);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export function removePrivateRoom(roomId: string): void {
  const code = codesByRoom.get(roomId);
  if (!code) return;
  roomsByCode.delete(code);
  codesByRoom.delete(roomId);
}
