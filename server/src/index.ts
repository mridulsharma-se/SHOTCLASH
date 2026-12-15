import type { IncomingMessage, ServerResponse } from "node:http";
import { Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { existsSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { ArenaRoom } from "./ArenaRoom.js";
import { findPrivateRoom } from "./inviteCodes.js";

type ExpressRequest = IncomingMessage & {
  params: Record<string, string>;
  path: string;
};
type ExpressResponse = ServerResponse & {
  status(code: number): ExpressResponse;
  json(body: unknown): ExpressResponse;
  sendFile(path: string, callback?: (error?: Error) => void): ExpressResponse;
};
type Next = (error?: unknown) => void;

const port = Number(process.env.PORT ?? 2567);
const distRoot = resolve(process.cwd(), "dist");
const indexPath = resolve(distRoot, "index.html");

type RouteRequest = {
  method: string;
  path: string;
  params: Record<string, string>;
};
type RouteResponse = {
  headersSent: boolean;
  setHeader(name: string, value: string): void;
  status(code: number): RouteResponse;
  json(body: unknown): void;
  sendFile(path: string, callback?: (error?: Error) => void): void;
  destroy(error?: Error): void;
};
type RouteNext = (error?: Error) => void;

const gameServer = new Server({
  transport: new WebSocketTransport(),
  express: (app) => {
    app.disable("x-powered-by");

    app.get("/health", (_request: RouteRequest, response: RouteResponse) => {
      response.setHeader("Access-Control-Allow-Origin", "*");
      response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      response.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
      response.setHeader("Cache-Control", "no-store");
      response.status(200).json({ ok: true, service: "shotclash-server" });
    });

    app.get("/api/invite/:code", (request: RouteRequest, response: RouteResponse) => {
      response.setHeader("Access-Control-Allow-Origin", "*");
      response.setHeader("Cache-Control", "no-store");
      const invite = findPrivateRoom(request.params.code);
      if (!invite) {
        response.status(404).json({ error: "Invite code is invalid or the room has closed." });
        return;
      }
      response.status(200).json({ roomId: invite.roomId, mode: invite.mode, mapId: invite.mapId });
    });

    // Keep Colyseus' own matchmaker and health routes for its router.
    app.get(/^\/(?!matchmake(?:\/|$)|health$|api\/invite(?:\/|$)|__healthcheck$|__cloudstats$).*/, (request: RouteRequest, response: RouteResponse, next: RouteNext) => {
      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent(request.path);
      } catch {
        response.status(400).json({ error: "Invalid URL path." });
        return;
      }

      const requestedPath = resolve(distRoot, `.${decodedPath}`);
      if (requestedPath !== distRoot && !requestedPath.startsWith(distRoot + sep)) {
        response.status(403).json({ error: "Forbidden." });
        return;
      }

      const filePath = existsSync(requestedPath) && statSync(requestedPath).isFile()
        ? requestedPath
        : indexPath;
      if (!existsSync(filePath) || !statSync(filePath).isFile()) {
        response.status(404).json({ error: "Client build not found. Run npm run build first." });
        return;
      }

      response.setHeader("Access-Control-Allow-Origin", "*");
      response.setHeader("Cache-Control", filePath === indexPath ? "no-store" : "public, max-age=31536000, immutable");
      response.sendFile(filePath, (error?: Error) => {
        if (!error) return;
        if (response.headersSent) {
          response.destroy(error);
          return;
        }
        next(error);
      });
    });
  }
});

gameServer.define("ffa", ArenaRoom).filterBy(["mode", "mapId"]);
gameServer.define("tdm", ArenaRoom).filterBy(["mode", "mapId"]);
gameServer.define("private", ArenaRoom);

gameServer.onShutdown(() => {
  console.log("SHOTCLASH server shut down.");
});

gameServer.listen(port).then(() => {
  console.log(`SHOTCLASH server listening on :${port}`);
}).catch((error: unknown) => {
  console.error("SHOTCLASH server failed to start:", error);
  process.exitCode = 1;
});
