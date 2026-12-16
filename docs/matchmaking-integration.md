# Public matchmaking and server browser

## What is included

- \`client/src/network/MatchmakingService.ts\` wraps the existing Colyseus matchmaker.
- Public discovery uses the existing \`ffa\` and \`tdm\` room definitions.
- The browser normalizes room ID, mode, map, player count, capacity, open slots and match phase.
- \`quickMatch()\` prefers waiting rooms with open slots and then attempts the next candidate if a listing became stale.
- Direct room joins report full, unavailable and generic join failures separately.
- Optional \`MatchmakingQueueAdapter\` methods define the future ranked-queue seam. Ranked queue is explicitly unavailable until a real server-side adapter is configured.
- \`ArenaRoom\` publishes its map, mode, phase and capacity as Colyseus room metadata. Colyseus supplies live \`clients\` and \`maxClients\` values in room listings.

## Client integration

A reusable React browser is provided at `client/src/components/ServerBrowser.tsx`. Render it from the menu and pass the existing matchmaking service plus the same room-attachment callback used by the game boot flow:

```tsx
<ServerBrowser
  matchmaking={matchmaking}
  playerName={nickname}
  onJoined={(room) => attachRoomAndStartGame(room)}
/>
```

The existing DEPLOY NOW path in `App.tsx` now uses `quickMatch()` rather than `joinOrCreate()`. The existing private create, private invite join, and party reservation branches remain unchanged.

Create one service alongside the existing Colyseus client instance:

\`\`\`ts
import { Client } from "@colyseus/sdk";
import { MatchmakingService } from "./network/MatchmakingService.js";
import { ServerBrowser } from "./components/ServerBrowser.js";

const client = new Client(SERVER_URL);
const matchmaking = new MatchmakingService(client);

const rooms = await matchmaking.listPublicRooms({
  modes: ["ffa", "tdm"],
  joinableOnly: true
});

// Quick Match joins an existing listed room; it never creates a room.
const room = await matchmaking.quickMatch({
  mode: "ffa",
  name: nickname
});

// A public browser row can join by its room ID.
const selectedRoom = await matchmaking.joinPublicRoom(roomId, nickname);
\`\`\`

Refresh \`listPublicRooms()\` on demand and at a modest interval (for example, every 5–10 seconds while the browser is visible). Stop polling when the menu is hidden or the player enters a match. Treat room listings as snapshots: always handle join rejection because a room can fill between discovery and joining.

## Existing private-room compatibility

Do not replace the existing private invite flow. Continue to use its existing \`joinOrCreate("private", ...)\` creation path and \`joinById(..., { inviteCode })\` invitation path. The matchmaking service intentionally does not call \`joinOrCreate\`, does not query the private room type, and only discovers \`ffa\` and \`tdm\`.

Party rooms and party match reservations remain separate and should continue using the existing party service.

## Ranked queue rollout

The queue interface is an integration seam, not a local simulation of a ranked queue. To enable it, implement a server-authoritative adapter that:
1. creates and validates queue tickets on the server;
2. groups compatible players by mode, region and rating;
3. reserves seats in a match room before notifying clients;
4. expires stale tickets and removes disconnected players;
5. authenticates ticket ownership for status and cancellation requests.

Pass that adapter through \`MatchmakingOptions.queue\` only after its server endpoints and authentication are deployed. Until then, \`enqueueRanked()\` returns \`QUEUE_UNAVAILABLE\`.

## Validation

Run:

\`\`\`sh
npm run typecheck
npm run test -- tests/matchmaking.test.ts
npm run test
\`\`\`

The tests cover public room filtering, quick join, stale/full room fallback, disconnected-room errors, queue-adapter readiness and the guarantee that matchmaking does not invoke \`joinOrCreate\`.
