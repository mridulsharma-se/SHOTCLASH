import assert from "node:assert/strict";
import { Client } from "@colyseus/sdk";

const baseUrl = process.env.SHOTCLASH_SMOKE_URL ?? "http://127.0.0.1:2567";
const hostClient = new Client(baseUrl);
let hostRoom;
let guestRoom;

try {
  const live = await fetch(baseUrl + "/health/live");
  assert.equal(live.status, 200, "liveness endpoint should return 200");
  const ready = await fetch(baseUrl + "/health/ready");
  assert.equal(ready.status, 200, "readiness endpoint should return 200 after startup");
  const frontend = await fetch(baseUrl + "/");
  assert.equal(frontend.status, 200, "frontend should be served");
  assert.match(await frontend.text(), /id="root"/, "frontend HTML should contain the app root");

  hostRoom = await hostClient.create("private", {
    name: "DockerHost", mode: "ffa", privateRoom: true, mapId: "industrial",
    settings: { maxPlayers: 4, scoreLimit: 5, matchMinutes: 3 }
  });
  const inviteDeadline = Date.now() + 5000;
  while (!/^[A-F0-9]{6}$/.test(hostRoom.state.inviteCode ?? "") && Date.now() < inviteDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const inviteCode = hostRoom.state.inviteCode;
  assert.match(inviteCode, /^[A-F0-9]{6}$/, "private room should create a six-character invite");
  const inviteResponse = await fetch(baseUrl + "/api/invite/" + inviteCode);
  assert.equal(inviteResponse.status, 200, "private invite lookup should return 200");
  const invite = await inviteResponse.json();
  assert.equal(invite.roomId, hostRoom.roomId, "invite lookup should resolve the correct room");

  guestRoom = await new Client(baseUrl).joinById(invite.roomId, { name: "DockerGuest", inviteCode });
  assert.equal(guestRoom.roomId, hostRoom.roomId, "guest should connect through the WebSocket transport");

  const playerDeadline = Date.now() + 10_000;
  while (hostRoom.state.players.size < 2 && Date.now() < playerDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(hostRoom.state.players.size, 2, "both WebSocket clients should be present in the same room");
  const liveDeadline = Date.now() + 12_000;
  while (hostRoom.state.phase !== "live" && Date.now() < liveDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(hostRoom.state.phase, "live", "server should transition the match to LIVE before movement");

  hostRoom.send("input", { sequence: 1, forward: 0, strafe: 0, jump: false, sprint: false, yaw: 0 });
  const inputDeadline = Date.now() + 5_000;
  while ((hostRoom.state.players.get(hostRoom.sessionId)?.lastProcessedInput ?? 0) < 1 && Date.now() < inputDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok((hostRoom.state.players.get(hostRoom.sessionId)?.lastProcessedInput ?? 0) >= 1,
    "server should process a real WebSocket movement message");

  const metricsResponse = await fetch(baseUrl + "/metrics");
  assert.equal(metricsResponse.status, 200, "JSON metrics endpoint should return 200");
  const metrics = await metricsResponse.json();
  assert.ok(metrics.activeRooms >= 1, "metrics should report the active private room");
  assert.ok(metrics.connectedPlayers >= 2, "metrics should report both connected players");
  for (const key of ["serverTickRate", "averageRoomTickRate", "simulationTickDriftMs", "messageThroughputPerSecond", "networkLatencyMs", "cpuPercent", "memoryBytes", "reconnectionFrequency", "invalidMessageCount"]) {
    assert.ok(key in metrics, "metrics should include " + key);
  }
  assert.equal(typeof metrics.networkLatencyMs.average, "number", "average network latency should be measured");

  const prometheusResponse = await fetch(baseUrl + "/metrics/prometheus");
  assert.equal(prometheusResponse.status, 200, "Prometheus metrics endpoint should return 200");
  assert.match(await prometheusResponse.text(), /shotclash_active_rooms/);
  console.log("SHOTCLASH container and WebSocket smoke checks passed.");
} finally {
  await guestRoom?.leave();
  await hostRoom?.leave();
}
