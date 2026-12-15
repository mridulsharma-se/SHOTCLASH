import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { Server, matchMaker } from "@colyseus/core";
import { RedisDriver } from "@colyseus/redis-driver";
import { RedisPresence } from "@colyseus/redis-presence";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { ArenaRoom } from "./ArenaRoom.js";
import { PartyRoom } from "./PartyRoom.js";
import { PartyMatchRoom } from "./PartyMatchRoom.js";
import { partyService } from "./PartyService.js";
import { findPrivateRoom } from "./inviteCodes.js";

const port = Number(process.env.PORT ?? 2567);
const host = process.env.HOST ?? "0.0.0.0";
const isProduction = process.env.NODE_ENV === "production";
const redisUrl = process.env.REDIS_URL?.trim() || undefined;
const replicaCount = Number(process.env.SHOTCLASH_REPLICA_COUNT ?? 1);
const configuredOrigins = (process.env.CORS_ORIGINS ?? "").split(",").map((origin) => origin.trim()).filter(Boolean);

function normalizeOrigin(origin: string): string | undefined {
  try { return new URL(origin).origin; } catch { return undefined; }
}
const normalizedOrigins = configuredOrigins.map(normalizeOrigin);
if (normalizedOrigins.some((origin) => !origin)) {
  throw new Error("CORS_ORIGINS must contain valid full origins such as https://play.example.com.");
}
const allowedOrigins = new Set(normalizedOrigins as string[]);

function isOriginAllowed(origin: string | undefined, requestHost?: string): boolean {
  if (!origin) return true;
  const normalizedOrigin = normalizeOrigin(origin);
  if (!normalizedOrigin) return false;
  if (allowedOrigins.has(normalizedOrigin)) return true;
  if (requestHost) {
    try {
      if (new URL(normalizedOrigin).host.toLowerCase() === requestHost.toLowerCase()) return true;
    } catch { return false; }
  }
  return !isProduction && allowedOrigins.size === 0;
}

const publicServerUrl = process.env.PUBLIC_SERVER_URL?.trim() || undefined;
if (publicServerUrl) {
  const parsedPublicUrl = new URL(publicServerUrl);
  if (isProduction && parsedPublicUrl.protocol !== "https:") {
    throw new Error("PUBLIC_SERVER_URL must use https:// in production.");
  }
}
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be an integer between 1 and 65535.");
if (!Number.isInteger(replicaCount) || replicaCount < 1) throw new Error("SHOTCLASH_REPLICA_COUNT must be a positive integer.");
if (replicaCount > 1 && !redisUrl) throw new Error("Multiple replicas require REDIS_URL for shared Colyseus presence, driver, and invite lookup.");
if (replicaCount > 1 && !publicServerUrl) throw new Error("Multiple replicas require a unique PUBLIC_SERVER_URL for this process.");

let serverInitialized = false;
let shuttingDown = false;

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}

async function handleHttpRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? "/", "http://localhost");
  const origin = typeof request.headers.origin === "string" ? request.headers.origin : undefined;
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Vary", "Origin");
  response.setHeader("X-Content-Type-Options", "nosniff");

  if (!isOriginAllowed(origin, request.headers.host)) {
    sendJson(response, 403, { error: "Origin not allowed." });
    return;
  }
  if (origin) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    response.setHeader("Access-Control-Max-Age", "600");
  }
  if (request.method === "OPTIONS") { response.writeHead(204); response.end(); return; }

  if (request.method === "GET" && (url.pathname === "/health/live" || url.pathname === "/health")) {
    sendJson(response, 200, { status: "ok", service: "shotclash", live: true });
    return;
  }
  if (request.method === "GET" && url.pathname === "/health/ready") {
    const ready = serverInitialized && !shuttingDown;
    sendJson(response, ready ? 200 : 503, {
      status: ready ? "ready" : "not_ready", service: "shotclash", ready, shuttingDown
    });
    return;
  }

  const partyInviteMatch = request.method === "GET" ? url.pathname.match(/^\\/api\\/party\\/([A-Za-z0-9]{8})$/) : null;
  if (partyInviteMatch) {
    if (!serverInitialized || shuttingDown) {
      sendJson(response, 503, { error: "The game server is not accepting party invites." });
      return;
    }
    const code = partyInviteMatch[1] ?? "";
    let party = partyService.findPartyByInviteCode(code);
    if (!party) {
      const matches = await matchMaker.query({
        name: "party",
        private: true,
        metadata: { inviteCode: code }
      });
      const room = matches[0];
      const metadata = room?.metadata as {
        memberCount?: number; maxMembers?: number; mode?: "ffa" | "tdm";
        mapId?: "industrial" | "cargo"; phase?: string;
      } | undefined;
      if (room && metadata?.phase === "lobby"
        && (metadata.memberCount ?? 4) < (metadata.maxMembers ?? 4)) {
        party = {
          roomId: room.roomId,
          memberCount: metadata.memberCount ?? 0,
          maxMembers: metadata.maxMembers ?? 4,
          mode: metadata.mode === "tdm" ? "tdm" : "ffa",
          mapId: metadata.mapId === "cargo" ? "cargo" : "industrial"
        };
      }
    }
    sendJson(response, party ? 200 : 404, party ?? { error: "Party invite code not found or party is no longer accepting members." });
    return;
  }

  const partyInviteMatch = request.method === "GET" ? url.pathname.match(/^\\/api\\/party\\/([A-Za-z0-9]{8})$/) : null;
  if (partyInviteMatch) {
    if (!serverInitialized || shuttingDown) {
      sendJson(response, 503, { error: "The game server is not accepting party invites." });
      return;
    }
    const code = partyInviteMatch[1] ?? "";
    let party = partyService.findPartyByInviteCode(code);
    if (!party) {
      const matches = await matchMaker.query({
        name: "party",
        private: true,
        metadata: { inviteCode: code }
      });
      const room = matches[0];
      const metadata = room?.metadata as {
        memberCount?: number; maxMembers?: number; mode?: "ffa" | "tdm";
        mapId?: "industrial" | "cargo"; phase?: string;
      } | undefined;
      if (room && metadata?.phase === "lobby"
        && (metadata.memberCount ?? 4) < (metadata.maxMembers ?? 4)) {
        party = {
          roomId: room.roomId,
          memberCount: metadata.memberCount ?? 0,
          maxMembers: metadata.maxMembers ?? 4,
          mode: metadata.mode === "tdm" ? "tdm" : "ffa",
          mapId: metadata.mapId === "cargo" ? "cargo" : "industrial"
        };
      }
    }
    sendJson(response, party ? 200 : 404, party ?? { error: "Party invite code not found or party is no longer accepting members." });
    return;
  }

  const inviteMatch = request.method === "GET" ? url.pathname.match(/^\/api\/invite\/([A-Za-z0-9]{6})$/) : null;
  if (inviteMatch) {
    if (!serverInitialized || shuttingDown) {
      sendJson(response, 503, { error: "The game server is not accepting invite lookups." });
      return;
    }
    const invite = await findPrivateRoom(inviteMatch[1] ?? "");
    sendJson(response, invite ? 200 : 404, invite ?? { error: "Invite code not found or room closed." });
    return;
  }

  if (request.method === "GET") {
    let decodedPath = url.pathname;
    try { decodedPath = decodeURIComponent(url.pathname); }
    catch { sendJson(response, 400, { error: "Invalid path." }); return; }

    const distRoot = resolve(process.cwd(), "dist");
    const requestedPath = resolve(distRoot, "." + decodedPath);
    if (requestedPath !== distRoot && !requestedPath.startsWith(distRoot + sep)) {
      sendJson(response, 403, { error: "Forbidden." });
      return;
    }
    const indexPath = resolve(distRoot, "index.html");
    const filePath = existsSync(requestedPath) && statSync(requestedPath).isFile() ? requestedPath : indexPath;
    if (existsSync(filePath) && statSync(filePath).isFile()) {
      const contentTypes: Record<string, string> = {
        ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg", ".webp": "image/webp", ".ico": "image/x-icon",
        ".woff2": "font/woff2", ".glb": "model/gltf-binary", ".wasm": "application/wasm"
      };
      const extension = extname(filePath).toLowerCase();
      response.writeHead(200, {
        "Content-Type": contentTypes[extension] ?? "application/octet-stream",
        "Cache-Control": filePath === indexPath ? "no-store" : "public, max-age=31536000, immutable"
      });
      createReadStream(filePath).pipe(response);
      return;
    }
  }
  sendJson(response, 404, { error: "Not found." });
}

const httpServer = createServer((request, response) => {
  void handleHttpRequest(request, response).catch((error: unknown) => {
    console.error("HTTP request failed", error);
    if (!response.headersSent) sendJson(response, 500, { error: "Internal server error." });
    else response.destroy(error instanceof Error ? error : undefined);
  });
});

const gameServer = new Server({
  transport: new WebSocketTransport({
    server: httpServer,
    verifyClient: (info, callback) => {
      if (shuttingDown) { callback(false, 503, "Server shutting down"); return; }
      if (isOriginAllowed(info.origin || undefined, info.req.headers.host)) callback(true);
      else callback(false, 403, "Origin not allowed");
    }
  }),
  ...(redisUrl ? { presence: new RedisPresence(redisUrl), driver: new RedisDriver(redisUrl) } : {}),
  ...(publicServerUrl ? { publicAddress: publicServerUrl } : {})
});

gameServer.define("ffa", ArenaRoom).filterBy(["mapId"]);
gameServer.define("tdm", ArenaRoom).filterBy(["mapId"]);
gameServer.define("private", ArenaRoom);

// Party lobbies and party-only match rooms are isolated from existing handlers.
gameServer.define("party", PartyRoom);
gameServer.define("party-ffa", PartyMatchRoom);
gameServer.define("party-tdm", PartyMatchRoom);

// Party lobbies and party-only match rooms are isolated from existing handlers.
gameServer.define("party", PartyRoom);
gameServer.define("party-ffa", PartyMatchRoom);
gameServer.define("party-tdm", PartyMatchRoom);

gameServer.onBeforeShutdown(() => {
  shuttingDown = true;
  serverInitialized = false;
  console.log("SHOTCLASH shutdown requested; readiness disabled and rooms draining.");
});
gameServer.onShutdown(() => {
  console.log("SHOTCLASH shutdown complete.");
});

gameServer.listen(port, host).then(() => {
  serverInitialized = true;
  console.log("SHOTCLASH game server listening on " + host + ":" + port);
  console.log(redisUrl ? "SHOTCLASH shared Redis presence/driver enabled." : "SHOTCLASH single-process in-memory mode.");
}).catch((error: unknown) => {
  serverInitialized = false;
  console.error("Failed to start SHOTCLASH server", error);
  process.exitCode = 1;
});
