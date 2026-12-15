# SHOTCLASH Matchmaking

This document describes the public server browser, Quick Match flow, private-room boundary, and the ranked queue foundation.

## Public room model

Colyseus remains the authoritative matchmaker and room allocator.

| Room type | Visibility | Purpose |
| --- | --- | --- |
| ffa | Public | Free For All matches |
| tdm | Public | Team Deathmatch matches |
| private | Private | Invite-only FFA or TDM rooms |

The public room types are defined in server/src/index.ts with:

- filterBy(["mode", "mapId"]) so FFA/TDM and map variants never mix.
- sortBy({ clients: -1 }) so Quick Match fills the most populated compatible room first.
- ArenaRoom metadata containing isPublic, mode, mapId, status, maxPlayers, scoreLimit, and matchSeconds.

A finished match updates its listing status and locks the room. Colyseus automatically locks rooms at capacity and makes a slot available again when a player leaves.

## Browser and Quick Match

The React menu renders client/src/matchmaking/PublicServerBrowser.tsx. It polls the server-filtered GET /api/public-rooms endpoint every five seconds. The endpoint uses the Colyseus matchmaker to return only public, unlocked, non-full, non-unlisted rooms with isPublic metadata; private invite rooms and party lobbies are never exposed. The browser displays:

- Mode and match status.
- Map.
- Current players and room capacity.
- Remaining open slots.
- A direct Join Arena action.

The mode filter is derived from the modes returned by the public listing, so future public room types appear automatically. FFA and TDM are currently joinable; a future mode is shown but its Join button stays disabled until the game client supports it.

PublicMatchmakingService owns the client-side matchmaking behavior:

1. List rooms from the two public room types.
2. Filter to the requested mode, map, and rooms with free capacity.
3. Try the fullest compatible room first.
4. If a room fills, locks, or disappears between listing and joining, try the next candidate.
5. Fall back to Colyseus joinOrCreate(), which atomically reserves a compatible room or creates one.

A room selected from the browser is revalidated against a fresh public listing before joinById(). A stale room card therefore fails cleanly instead of attempting to join a closed room.

The public Quick Match path uses the same service. Existing public FFA/TDM joinOrCreate() behavior is preserved as its final fallback.

## Private invite rooms

Private rooms continue to use the separate private room type and are also marked private in Colyseus matchmaking. They are not returned by public room listings.

Private access is checked server-side in ArenaRoom.onAuth():

- The creator receives a cryptographically random 256-bit host access token generated in the browser and registered only in the server-side invite registry. Invite-protected private rooms explicitly opt into this check; party match rooms retain their separate party-ID authorization.
- A guest must present the six-character invite code returned by the invite validation endpoint.
- A room ID alone is not sufficient to enter a private room.
- The invite API returns only the room ID, mode, and map; it never returns the host token.
- Invite registry entries are removed when the room is disposed.

The host token is intentionally not persisted to local storage. A host who leaves and loses their in-memory session should use the invite code to rejoin.

## Failure handling

- **Full room:** a stale join attempt is retried against the next compatible candidate.
- **Room closed or server disconnected:** the browser continues to show its last known list and reports refresh errors; Quick Match falls back to joinOrCreate().
- **No compatible room:** Quick Match creates one using the selected mode and map.
- **Invalid browser selection:** the service rejects the selection after a fresh listing check.
- **Private room ID:** never accepted by the public browser service; private joins require invite validation and the invite code is sent again to server-side room authorization.

## Ranked queue foundation

server/src/matchmakingQueue.ts contains an isolated RankedMatchmakingQueue core for a future authenticated ranked mode.

It provides:

- Typed FFA/TDM queue tickets with account ID, region, rating, and optional map preference.
- Duplicate-ticket prevention and owner-only cancellation.
- Queue counts by mode and region.
- Rating-window widening as the oldest ticket waits.
- Complete match grouping and one-time match consumption.

Example server-side use after account identity and rating verification:

~~~ts
const ticket = rankedQueue.enqueue({
  playerId: verifiedAccount.id,
  mode: "tdm",
  rating: verifiedAccount.rating,
  region: verifiedAccount.region,
  mapPreference: "cargo"
});

const readyMatches = rankedQueue.createReadyMatches();
for (const match of readyMatches) {
  // Pass the match to the authoritative Colyseus room-allocation adapter.
}
~~~

The queue is intentionally not exposed as an anonymous HTTP endpoint and is not wired to the public Quick Match button. SHOTCLASH does not yet have account authentication or a trusted rating source; accepting client-supplied player IDs or ratings would allow queue spoofing and rating manipulation. The current queue implementation is in-memory and single-process. Before production ranked deployment, connect it to verified account/rating services, persistent/shared storage (such as Redis), disconnect/timeout handling, and an authoritative room-allocation adapter.

## Validation

Run from the repository root:

~~~bash
npm install
npm run typecheck
npm run test
npm run build
~~~

The matchmaking tests cover public listing metadata, private-room discoverability and authorization, Quick Match join/fallback behavior, ticket cancellation, duplicate prevention, rating widening, mode/region isolation, and one-time match consumption.
