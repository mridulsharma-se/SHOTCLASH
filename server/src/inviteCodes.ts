import { randomBytes } from "node:crypto";
import type { ArenaMapId } from "../../shared/gameConfig.js";

export interface PrivateRoomInfo {
  roomId: string;
  mode: "ffa" | "tdm";
  mapId: ArenaMapId;
  maxPlayers: number;
  scoreLimit: number;
  matchSeconds: number;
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

export function removePrivateRoom(roomId: string): void {
  const code = codesByRoom.get(roomId);
  if (!code) return;
  roomsByCode.delete(code);
  codesByRoom.delete(roomId);
}
