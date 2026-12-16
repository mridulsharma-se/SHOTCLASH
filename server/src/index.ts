import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import express from "express";
import { Server, matchMaker } from "@colyseus/core";
import { RedisDriver } from "@colyseus/redis-driver";
import { RedisPresence } from "@colyseus/redis-presence";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { ArenaRoom } from "./ArenaRoom.js";
import { PartyRoom } from "./PartyRoom.js";
import { PartyMatchRoom } from "./PartyMatchRoom.js";
import { MAX_PARTY_MEMBERS, partyService } from "./PartyService.js";
import { findPrivateRoom } from "./inviteCodes.js";
import { getTelemetrySnapshot, logEvent, recordInvalidMessage, renderPrometheusMetrics } from "./telemetry.js";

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

// Colyseus matchmaker routes bypass the custom Express middleware, so apply the
// same exact-origin policy through its supported CORS hook as well.
matchMaker.controller.getCorsHeaders = (headers) => {
  const origin = headers.get("origin");
  if (!origin) return { "Access-Control-Allow-Origin": "*", "Vary": "Origin" };
  const allowed = isOriginAllowed(origin, headers.get("host") ?? undefined);
  return {
    "Access-Control-Allow-Origin": allowed ? origin : "null",
    "Vary": "Origin"
  };
};

const publicServerUrl = process.env.PUBLIC_SERVER_URL?.trim() || undefined;
const publicAddress = publicServerUrl ? (() => {
  const parsedPublicUrl = new URL(publicServerUrl);
  if (isProduction && parsedPublicUrl.protocol !== "https:") {
    throw new Error("PUBLIC_SERVER_URL must use https:// in production.");
  }
  if (parsedPublicUrl.username || parsedPublicUrl.password || parsedPublicUrl.search || parsedPublicUrl.hash) {
    throw new Error("PUBLIC_SERVER_URL must not contain credentials, query parameters, or fragments.");
  }
  // Colyseus publicAddress is an advertised host/path, not a URL with a scheme.
  return parsedPublicUrl.host + parsedPublicUrl.pathname.replace(/\/$/, "");
})() : undefined;
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be an integer between 1 and 65535.");
if (!Number.isInteger(replicaCount) || replicaCount < 1) throw new Error("SHOTCLASH_REPLICA_COUNT must be a positive integer.");
if (replicaCount > 1 && !redisUrl) throw new Error("Multiple replicas require REDIS_URL for shared Colyseus presence, driver, and invite lookup.");
if (replicaCount > 1 && !publicServerUrl) throw new Error("Multiple replicas require a unique PUBLIC_SERVER_URL for this process.");

let serverInitialized = false;
let shuttingDown = false;
const distRoot = resolve(process.cwd(), "dist");
const indexPath = resolve(distRoot, "index.html");

const httpServer = createServer();
const gameServer = new Server({
  transport: new WebSocketTransport({ server: httpServer }),
  express: (app) => {
    // The Colyseus router is mounted after this middleware. Pass its paths through
    // untouched while applying the same origin policy to HTTP and matchmaking.
    app.use((request, response, next) => {
      const origin = typeof request.headers.origin === "string" ? request.headers.origin : undefined;
      response.setHeader("Vary", "Origin");
      response.setHeader("X-Content-Type-Options", "nosniff");
      if (!isOriginAllowed(origin, request.headers.host)) {
        response.status(403).json({ error: "Origin not allowed." });
        return;
      }
      if (origin) {
        response.setHeader("Access-Control-Allow-Origin", origin);
        response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        response.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
        response.setHeader("Access-Control-Max-Age", "600");
      }
      if (request.method === "OPTIONS") {
        response.status(204).end();
        return;
      }
      next();
    });

    app.get("/health/live", (_request, response) => {
      response.setHeader("Cache-Control", "no-store");
      response.status(200).json({ status: "ok", service: "shotclash", live: true });
    });
    app.get("/health", (_request, response) => {
      response.setHeader("Cache-Control", "no-store");
      response.status(200).json({ status: "ok", service: "shotclash", live: true });
    });
    app.get("/health/ready", (_request, response) => {
      response.setHeader("Cache-Control", "no-store");
      const ready = serverInitialized && !shuttingDown;
      response.status(ready ? 200 : 503).json({
        status: ready ? "ready" : "not_ready",
        service: "shotclash",
        ready,
        shuttingDown
      });
    });
    app.get("/metrics", (_request, response) => {
      response.setHeader("Cache-Control", "no-store");
      response.status(200).json(getTelemetrySnapshot());
    });
    app.get("/metrics/prometheus", (_request, response) => {
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
      response.status(200).send(renderPrometheusMetrics());
    });

    app.get("/api/party/:code", (request, response, next) => {
      void (async () => {
        if (!serverInitialized || shuttingDown) {
          response.status(503).json({ error: "The game server is not accepting party invites." });
          return;
        }
        const code = request.params.code ?? "";
        if (!/^[A-Za-z0-9]{8}$/.test(code)) {
          recordInvalidMessage("party_invite_code");
          response.status(400).json({ error: "Invalid party invite code." });
          return;
        }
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
            && (metadata.memberCount ?? MAX_PARTY_MEMBERS) < (metadata.maxMembers ?? MAX_PARTY_MEMBERS)) {
            party = {
              roomId: room.roomId,
              memberCount: metadata.memberCount ?? 0,
              maxMembers: metadata.maxMembers ?? MAX_PARTY_MEMBERS,
              mode: metadata.mode === "tdm" ? "tdm" : "ffa",
              mapId: metadata.mapId === "cargo" ? "cargo" : "industrial"
            };
          }
        }
        if (!party) recordInvalidMessage("party_invite_lookup");
        response.status(party ? 200 : 404).json(
          party ?? { error: "Party invite code not found or party is no longer accepting members." }
        );
      })().catch(next);
    });

    app.get("/api/public-rooms", (_request, response, next) => {
      void (async () => {
        if (!serverInitialized || shuttingDown) {
          response.status(503).json({ error: "Public matchmaking is not available." });
          return;
        }
        const rooms = await matchMaker.query({ locked: false, private: false }, { clients: -1 });
        const listings = rooms.filter((room) => {
          const meta = room.metadata as { isPublic?: boolean; status?: string } | undefined;
          return (room.name === "ffa" || room.name === "tdm") && room.private !== true
            && room.unlisted !== true && room.locked !== true && meta?.isPublic === true
            && meta.status !== "finished" && room.clients < (room.maxClients ?? 8);
        }).map((room) => ({
          roomId: room.roomId, name: room.name, clients: room.clients, maxClients: room.maxClients,
          locked: room.locked, private: room.private, unlisted: room.unlisted, metadata: room.metadata
        }));
        response.setHeader("Cache-Control", "no-store");
        response.json(listings);
      })().catch(next);
    });

    app.get("/api/invite/:code", (request, response, next) => {
      void (async () => {
        if (!serverInitialized || shuttingDown) {
          response.status(503).json({ error: "The game server is not accepting invite lookups." });
          return;
        }
        const code = request.params.code ?? "";
        if (!/^[A-Za-z0-9]{6}$/.test(code)) {
          recordInvalidMessage("private_invite_code");
          response.status(400).json({ error: "Invalid invite code." });
          return;
        }
        const invite = await findPrivateRoom(code);
        if (!invite) recordInvalidMessage("private_invite_lookup");
        response.status(invite ? 200 : 404).json(invite ?? { error: "Invite code not found or room closed." });
      })().catch(next);
    });

    app.get("/", (_request, response, next) => {
      if (existsSync(indexPath)) {
        response.sendFile(indexPath, (error) => { if (error) next(error); });
        return;
      }
      next();
    });

    app.use(express.static(distRoot, {
      setHeaders: (response, filePath) => {
        response.setHeader(
          "Cache-Control",
          filePath === indexPath ? "no-store" : "public, max-age=31536000, immutable"
        );
      }
    }));

    // SPA fallback only; never consume Colyseus matchmaker, API, or health routes.
    app.use((request, response, next) => {
      if (request.method === "GET"
        && !request.path.startsWith("/matchmake")
        && !request.path.startsWith("/api/")
        && !request.path.startsWith("/health")) {
        if (existsSync(indexPath)) {
          response.sendFile(indexPath, (error) => { if (error) next(error); });
          return;
        }
      }
      next();
    });
  },
  ...(redisUrl ? { presence: new RedisPresence(redisUrl), driver: new RedisDriver(redisUrl) } : {}),
  ...(publicAddress ? { publicAddress } : {})
});

gameServer.define("ffa", ArenaRoom).filterBy(["mapId"]);
gameServer.define("tdm", ArenaRoom).filterBy(["mapId"]);
gameServer.define("private", ArenaRoom);
gameServer.define("party", PartyRoom);
gameServer.define("party-ffa", PartyMatchRoom);
gameServer.define("party-tdm", PartyMatchRoom);

gameServer.onBeforeShutdown(() => {
  shuttingDown = true;
  serverInitialized = false;
  logEvent("server_shutdown_requested");
  console.log("SHOTCLASH shutdown requested; readiness disabled and rooms draining.");
});
gameServer.onShutdown(() => {
  logEvent("server_shutdown_complete");
  console.log("SHOTCLASH shutdown complete.");
});

gameServer.listen(port, host).then(() => {
  serverInitialized = true;
  logEvent("server_started", { host, port, redisEnabled: Boolean(redisUrl), replicaCount });
  console.log("SHOTCLASH game server listening on " + host + ":" + port);
  console.log(redisUrl ? "SHOTCLASH shared Redis presence/driver enabled." : "SHOTCLASH single-process in-memory mode.");
}).catch((error: unknown) => {
  serverInitialized = false;
  logEvent("server_start_failed");
  console.error("Failed to start SHOTCLASH server", error);
  process.exitCode = 1;
});
