import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { ArenaRoom } from "./ArenaRoom.js";
import { findPrivateRoom } from "./inviteCodes.js";

const port = Number(process.env.PORT ?? 2567);
const httpServer = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Cache-Control", "no-store");

  if (request.method === "OPTIONS") {
    response.writeHead(204, { "Access-Control-Allow-Methods": "GET, OPTIONS" });
    response.end();
    return;
  }

  if (request.method === "GET" && url.pathname === "/health") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ status: "ok", service: "shotclash" }));
    return;
  }

  const inviteMatch = request.method === "GET" ? url.pathname.match(/^\/api\/invite\/([A-Za-z0-9]{6})$/) : null;
  if (inviteMatch) {
    const invite = findPrivateRoom(inviteMatch[1] ?? "");
    response.writeHead(invite ? 200 : 404, { "Content-Type": "application/json" });
    response.end(JSON.stringify(invite ? invite : { error: "Invite code not found or room closed." }));
    return;
  }

  if (request.method === "GET") {
    let decodedPath = url.pathname;
    try { decodedPath = decodeURIComponent(url.pathname); } catch {
      response.writeHead(400, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "Invalid path" }));
      return;
    }
    const distRoot = resolve(process.cwd(), "dist");
    const requestedPath = resolve(distRoot, "." + decodedPath);
    if (requestedPath !== distRoot && !requestedPath.startsWith(distRoot + sep)) {
      response.writeHead(403, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "Forbidden" }));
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

  response.writeHead(404, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ error: "Not found" }));
});
const gameServer = new Server({
  transport: new WebSocketTransport({ server: httpServer })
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
