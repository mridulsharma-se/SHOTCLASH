import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@colyseus/sdk";

const redisUrl = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const serverEntry = fileURLToPath(new URL("../dist-server/server/src/index.js", import.meta.url));
const ports = [2567, 2568];
const children = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function startServer(port) {
  const child = spawn(process.execPath, [serverEntry], {
    env: {
      ...process.env, NODE_ENV: "development", HOST: "127.0.0.1",
      PORT: String(port), PUBLIC_SERVER_URL: "http://127.0.0.1:" + port,
      REDIS_URL: redisUrl, SHOTCLASH_REPLICA_COUNT: "2"
    },
    stdio: "inherit"
  });
  children.push(child);
  return child;
}

async function waitForCondition(condition, label) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for " + label);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function waitForReady(port) {
  const url = "http://127.0.0.1:" + port;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { if ((await fetch(url + "/health/ready")).ok) return; }
    catch { /* The child process may still be booting. */ }
    await delay(250);
  }
  throw new Error("Timed out waiting for Redis-backed server on port " + port);
}

async function stopServer(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(false), 18000); });
  const stopped = await Promise.race([exited.then(() => true), timeout]);
  clearTimeout(timer);
  if (!stopped) {
    child.kill("SIGKILL");
    await exited;
    throw new Error("Redis-backed test server did not shut down gracefully.");
  }
}

const baseOne = "http://127.0.0.1:" + ports[0];
const baseTwo = "http://127.0.0.1:" + ports[1];
const clientOne = new Client(baseOne);
const clientTwo = new Client(baseTwo);
let publicRoomOne;
let publicRoomTwo;
let privateHost;
let privateGuest;

try {
  startServer(ports[0]);
  startServer(ports[1]);
  await Promise.all(ports.map(waitForReady));

  publicRoomOne = await clientOne.joinOrCreate("ffa", { name: "ClusterOne", mode: "ffa", mapId: "industrial" });
  publicRoomTwo = await clientTwo.joinOrCreate("ffa", { name: "ClusterTwo", mode: "ffa", mapId: "industrial" });
  assert.equal(publicRoomOne.roomId, publicRoomTwo.roomId,
    "both processes should discover and join the same shared matchmaking room");

  privateHost = await clientOne.create("private", {
    name: "ClusterHost", mode: "tdm", privateRoom: true, mapId: "cargo",
    settings: { maxPlayers: 4, scoreLimit: 10, matchMinutes: 3 }
  });
  const privateRoomId = privateHost.roomId;
  await waitForCondition(() => /^[A-F0-9]{6}$/.test(String(privateHost?.state?.inviteCode ?? "")), "private invite code");
  const inviteCode = privateHost.state.inviteCode;
  assert.match(inviteCode, /^[A-F0-9]{6}$/);

  const lookup = await fetch(baseTwo + "/api/invite/" + inviteCode);
  assert.equal(lookup.status, 200, "a different process should resolve the private invite");
  const invite = await lookup.json();
  assert.equal(invite.roomId, privateRoomId);

  privateGuest = await clientTwo.joinById(invite.roomId, { name: "ClusterGuest", inviteCode });
  assert.equal(privateGuest.roomId, privateRoomId,
    "private-room seat reservation should route to the owning process");

  const reconnectToken = privateHost.reconnectionToken;
  privateHost.reconnection.enabled = false;
  await privateHost.leave(false);
  privateHost = undefined;
  await delay(300);
  privateHost = await clientTwo.reconnect(reconnectToken);
  assert.equal(privateHost.roomId, privateRoomId,
    "Redis presence should route a reconnection reservation to the room owner");

  console.log("SHOTCLASH Redis matchmaking, invite lookup, private join and cross-process reconnect checks passed.");
} finally {
  await privateGuest?.leave();
  await privateHost?.leave();
  await publicRoomTwo?.leave();
  await publicRoomOne?.leave();
  await Promise.all(children.map(stopServer));
}
