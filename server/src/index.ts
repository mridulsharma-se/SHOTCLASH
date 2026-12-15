import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { Server } from "@colyseus/core";
import { ArenaRoom } from "./ArenaRoom.js";
import { findPrivateRoom } from "./inviteCodes.js";

const port = Number(process.env.PORT ?? 2567);
const distRoot = resolve(process.cwd(), "dist");
const indexPath = resolve(distRoot, "index.html");
const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".glb": "model/gltf-binary",
  ".wasm": "application/wasm"
};

// Register application HTTP routes through Colyseus' supported Express hook.
// This keeps custom routes and Colyseus matchmaking on one request pipeline.
const gameServer = new Server({
  express: (app) => {
    app.use((request, response, next) => {
      response.setHeader("Access-Control-Allow-Origin", "*");
      response.setHeader("Cache-Control", "no-store");
      if (request.method === "OPTIONS") {
        response.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
        response.status(204).end();
        return;
      }
      next();
    });

    app.get("/health", (_request, response) => {
      response.status(200).json({ status: "ok", service: "shotclash" });
    });

    app.get("/api/invite/:code", (request, response) => {
      const code = String(request.params.code ?? "").toUpperCase();
      if (!/^[A-Z0-9]{6}$/.test(code)) {
        response.status(400).json({ error: "Invite codes must contain six letters or numbers." });
        return;
      }
      const invite = findPrivateRoom(code);
      if (!invite) {
        response.status(404).json({ error: "Invite code not found or room closed." });
        return;
      }
      response.status(200).json(invite);
    });

    // Serve the built SPA without intercepting Colyseus matchmaking endpoints.
    app.use((request, response, next) => {
      if (request.method !== "GET"
        || request.path.startsWith("/matchmake")
        || request.path.startsWith("/api/")
        || request.path.startsWith("/health")) {
        next();
        return;
      }

      let decodedPath = request.path;
      try {
        decodedPath = decodeURIComponent(request.path);
      } catch {
        response.status(400).json({ error: "Invalid path" });
        return;
      }

      const requestedPath = resolve(distRoot, "." + decodedPath);
      if (requestedPath !== distRoot && !requestedPath.startsWith(distRoot + sep)) {
        response.status(403).json({ error: "Forbidden" });
        return;
      }

      const filePath = existsSync(requestedPath) && statSync(requestedPath).isFile()
        ? requestedPath
        : indexPath;
      if (!existsSync(filePath) || !statSync(filePath).isFile()) {
        next();
        return;
      }

      const extension = extname(filePath).toLowerCase();
      response.setHeader("Content-Type", contentTypes[extension] ?? "application/octet-stream");
      response.setHeader(
        "Cache-Control",
        filePath === indexPath ? "no-store" : "public, max-age=31536000, immutable"
      );
      createReadStream(filePath).pipe(response);
    });
  }
});

gameServer.define("ffa", ArenaRoom).filterBy(["mapId"]);
gameServer.define("tdm", ArenaRoom).filterBy(["mapId"]);
gameServer.define("private", ArenaRoom);

gameServer.listen(port).then(() => {
  console.log("SHOTCLASH game server listening on port " + port);
}).catch((error: unknown) => {
  console.error("Failed to start SHOTCLASH server", error);
  process.exitCode = 1;
});
