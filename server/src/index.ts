import { createServer } from "node:http";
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

  response.writeHead(404, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ error: "Not found" }));
});
const gameServer = new Server({
  transport: new WebSocketTransport({ server: httpServer })
});

gameServer.define("ffa", ArenaRoom);
gameServer.define("tdm", ArenaRoom);
gameServer.define("private", ArenaRoom);

gameServer.listen(port).then(() => {
  console.log("SHOTCLASH game server listening on port " + port);
}).catch((error: unknown) => {
  console.error("Failed to start SHOTCLASH server", error);
  process.exitCode = 1;
});
