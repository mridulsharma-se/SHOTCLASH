import { randomBytes } from "node:crypto";
import { matchMaker } from "@colyseus/core";
import type { ArenaMapId } from "../../shared/gameConfig.js";

export interface PrivateRoomInfo {
  roomId: string;
  mode: "ffa" | "tdm";
  mapId: ArenaMapId;
  maxPlayers: number;
  scoreLimit: number;
  matchSeconds: number;
}

type StoredPrivateRoomInfo = PrivateRoomInfo & { expiresAt: number };

const INVITES_HASH = "shotclash:private-invites";
const ROOMS_HASH = "shotclash:private-invite-rooms";
const INVITE_TTL_MS = 60 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 32;

export async function registerPrivateRoom(info: PrivateRoomInfo): Promise<string> {
  const presence = matchMaker.presence;
  const previousCode = await presence.hget(ROOMS_HASH, info.roomId);
  if (previousCode) await presence.hdel(INVITES_HASH, previousCode);

  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
    const code = randomBytes(3).toString("hex").toUpperCase();
    const stored: StoredPrivateRoomInfo = { ...info, expiresAt: Date.now() + INVITE_TTL_MS };
    // hset returns true only when a field is new, preventing another process from overwriting an invite.
    const inserted = await presence.hset(INVITES_HASH, code, JSON.stringify(stored));
    if (!inserted) continue;
    try {
      await presence.hset(ROOMS_HASH, info.roomId, code);
      return code;
    } catch (error) {
      await presence.hdel(INVITES_HASH, code);
      throw error;
    }
  }
  throw new Error("Unable to allocate a unique private invite code.");
}

export async function findPrivateRoom(code: string): Promise<PrivateRoomInfo | undefined> {
  const normalizedCode = code.trim().toUpperCase();
  const presence = matchMaker.presence;
  const storedValue = await presence.hget(INVITES_HASH, normalizedCode);
  if (!storedValue) return undefined;
  try {
    const stored = JSON.parse(storedValue) as StoredPrivateRoomInfo;
    if (typeof stored.expiresAt !== "number" || stored.expiresAt <= Date.now()) {
      const currentRoomCode = await presence.hget(ROOMS_HASH, stored.roomId);
      await presence.hdel(INVITES_HASH, normalizedCode);
      if (currentRoomCode === normalizedCode) await presence.hdel(ROOMS_HASH, stored.roomId);
      return undefined;
    }
    const { expiresAt: _expiresAt, ...info } = stored;
    return info;
  } catch {
    await presence.hdel(INVITES_HASH, normalizedCode);
    return undefined;
  }
}

export async function updatePrivateRoomMap(roomId: string, mapId: ArenaMapId): Promise<void> {
  const presence = matchMaker.presence;
  const code = await presence.hget(ROOMS_HASH, roomId);
  if (!code) return;
  const storedValue = await presence.hget(INVITES_HASH, code);
  if (!storedValue) return;
  try {
    const stored = JSON.parse(storedValue) as StoredPrivateRoomInfo;
    if (typeof stored.expiresAt !== "number" || stored.expiresAt <= Date.now()) return;
    stored.mapId = mapId;
    await presence.hset(INVITES_HASH, code, JSON.stringify(stored));
  } catch {
    await presence.hdel(INVITES_HASH, code);
  }
}

export async function removePrivateRoom(roomId: string): Promise<void> {
  const presence = matchMaker.presence;
  const code = await presence.hget(ROOMS_HASH, roomId);
  if (!code) return;
  await Promise.all([
    presence.hdel(INVITES_HASH, code),
    presence.hdel(ROOMS_HASH, roomId)
  ]);
}
