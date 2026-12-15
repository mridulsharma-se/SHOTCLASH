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
  console.log("SHOTCLASH container smoke checks passed.");
} finally {
  await guestRoom?.leave();
  await hostRoom?.leave();
}
