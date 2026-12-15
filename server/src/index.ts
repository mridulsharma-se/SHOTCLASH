import { createServer } from "node:http";
import { Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { ArenaRoom } from "./ArenaRoom.js";

const port = Number(process.env.PORT ?? 2567);
const httpServer = createServer();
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
