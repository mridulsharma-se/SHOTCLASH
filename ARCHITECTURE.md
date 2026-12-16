# SHOTCLASH Architecture

## Runtime layout

- `client/src`: React menus and HUD, Three.js rendering, local fixed-step movement prediction, offline Training Range/Bot Skirmish, and the Colyseus client.
- `server/src`: Colyseus room lifecycle and match state machine, authoritative 60 Hz movement, balanced team assignment, bounded combat history, validated hitscan, server-owned ammunition/damage, safe respawns and final results.
- `shared`: weapon definitions, arena constants, map collision AABBs and spawns, deterministic movement simulation, combat math, and training-range configuration.
- `tests`: deterministic movement/combat-history tests, map-spawn/collision regressions, multi-client Colyseus integration/load tests, Playwright Chromium E2E and viewport visual regression.

## Movement authority boundary

Multiplayer movement is input-authoritative, not position-authoritative.

1. The client samples WASD, jump, sprint, and yaw on its fixed 60 Hz simulation step. It sends a compact input packet containing normalized `forward`/`strafe` axes, boolean jump/sprint state, yaw, and a monotonically increasing `sequence`. It never sends a requested position or velocity.
2. The server accepts only finite, well-formed input packets with a strictly increasing sequence. Duplicate, stale, malformed, and implausibly large sequence jumps are discarded. The newest accepted held-input state is consumed by a controlled 60 Hz room tick. A short input timeout switches stalled or disconnected clients to neutral input.
3. The server is the sole owner of multiplayer position, velocity, grounded/jump state, gravity, acceleration, sprint limits, collision resolution, and respawn position. It simulates movement using `shared/movement.ts` and the selected map's shared AABB blockers. The client cannot command a teleport, set velocity, choose a jump impulse, or bypass cover by submitting coordinates.
4. Movement constants (`MOVEMENT`) and the deterministic step function are shared by client prediction and server simulation. The server stores authoritative position, velocity, grounded/jump-held state, `lastProcessedInput`, and `serverTick` in the Colyseus player schema.
5. The local client predicts immediately at 60 Hz using the same movement step, keeps a bounded history of unacknowledged inputs, and reconciles against newer authoritative server ticks. It discards inputs through `lastProcessedInput`, restores the authoritative movement state, then replays the remaining inputs. This preserves responsive controls without weakening server validation.
6. Remote players are rendered from a bounded buffer of authoritative snapshots, interpolated approximately 100 ms behind the newest received state. Older/out-of-order snapshots are ignored; local reconciliation also rejects stale server ticks.

The simulation uses a fixed 1/60-second timestep, acceleration/deceleration, normalized diagonal input, sprint speed limits, jump-edge detection, gravity, vertical floor/cover collision, and horizontal capsule-vs-AABB sliding. INDUSTRIAL-01 and CARGO-02 use their own collision sets from `shared/arenaGeometry.ts`. Rapier remains part of the client scene/arena setup, but the local player's movement is driven by the shared deterministic controller so prediction and server collision rules match.

The server owns weapon cadence, ammunition, reload timing, spread, hitscan, damage, kills, deaths, and respawns. Each shot includes finite aim angles, a monotonically increasing per-session shot sequence, and a client wall-clock timestamp. The server records authoritative position, yaw, team/life state, and hitbox snapshots on the fixed movement tick and lifecycle transitions. Per-player history is bounded to 24 snapshots and 300 ms. The server accepts at most 200 ms of rewind, rejects future timestamps beyond a 25 ms clock-skew tolerance, and clamps tolerated future values to receipt time. Shooter and target hitboxes are interpolated at the validated shot time; current static map blockers are always checked and are never rewound. Duplicate/out-of-order shots are rejected, malformed/excessive combat messages are limited to 30 per rolling second per player, and pellet spread is deterministic from a per-room secret that clients cannot choose. The server applies all damage and kill outcomes; clients never report authoritative hits or damage. This remains a stronger authority boundary, not a complete anti-cheat system: production hardening can still add latency/clock telemetry, server-side aim plausibility checks, broader abuse telemetry, and monitoring.

## Networking and reconnection

Colyseus 0.18 exposes public FFA/TDM rooms and private rooms joined by six-character invite codes. Public matchmaking is filtered by selected map ID. Private rooms are hidden from listings; the creator is the host and joins without a code, while every later guest must present the currently registered invite code through asynchronous onAuth validation. Player state is synchronized through Schema; the movement acknowledgement and server tick travel with the authoritative player state. On unexpected drops the server reserves the same player seat for 25 seconds, marks the player disconnected, clears held input, and preserves match state, team identity and sequence history. The SDK automatically retries temporary drops; successful reconnection resumes the same session/player instead of creating a duplicate. Permanent leave cleanup removes the player and all per-session movement/combat state. The client keeps its input sequence alive through a reconnect and resumes sending from the next sequence. The client uses `VITE_GAME_SERVER_URL`; the server listens on `PORT`.

## Match lifecycle and team assignment

Each arena room follows a one-way WAITING → STARTING → LIVE → FINISHED state machine. The first player starts a short countdown, controlled by the server clock. Movement, shooting, equipping and reloading are rejected until LIVE. At LIVE, the server establishes an absolute match deadline and derives the remaining time from that deadline. FFA kill limits, TDM team-score limits and timeouts use a single guarded finish transition; FFA kill ties and equal TDM scores at timeout resolve as a draw.

TDM teams are assigned by counting occupied roster seats rather than total room population. A disconnected player reserves their existing team during the 25-second reconnection window; reconnecting restores the same player and team, while permanent departure removes the seat so later joins balance the smaller team. Team identity is unchanged by death and respawn.

Spawn selection iterates deterministic map-specific candidates, rejects the shared map blocker AABBs, and avoids living players within the configured minimum separation. Respawns are scheduled by the server, retry if no safe candidate is available, reset health, all weapon magazines and movement input, increment the player's life generation, and apply temporary spawn protection. These checks are shared by INDUSTRIAL-01 and CARGO-02.

At match completion, the server locks the room, freezes movement, clears pending respawns/reloads, invalidates the private invite, and stores a stable final scoreboard and summary in room state. Connected clients receive a match-end event and can review the final scores. Existing players can leave normally; the room disconnects after the post-match retention period, while empty rooms use Colyseus auto-disposal. Server shutdown remains a separate drain path and does not reopen the match state machine.

## Party and squad lifecycle

- `server/src/PartyService.ts` owns typed party records, eight-character unique invite codes, membership indexes, readiness, leader permissions, connection state, leadership transfer, and matchmaking queue validation. Invite codes are atomically reserved in shared Colyseus presence so they remain unique across replicas; party state is transient and authoritative on the process hosting its Colyseus party room.
- `server/src/PartyRoom.ts` is a dedicated private Colyseus lobby. Its schema publishes the invite code, leader, mode/map, phase, roster, readiness, and connection status. Invite codes are checked in `onAuth` before a seat is admitted. Every state-changing action is validated against the sender's server-issued party-room session ID. Only the leader may change squad settings, kick members, cancel matchmaking, or start a search; every member must be connected and ready before launch.
- Squads are capped at four players, matching a half-team in the eight-player arena. A party search groups compatible FFA/TDM and map selections, reserves all party seats in a dedicated `party-ffa`/`party-tdm` room before sending any seat reservation, then each client consumes its own server-issued Colyseus reservation. These rooms are private to the party matchmaker and are not eligible for existing public or private room matchmaking.
- The existing `ffa`, `tdm`, and `private` room definitions and their join flows are unchanged. Party invites use a separate `/api/party/:code` lookup; party-room metadata allows invite lookup to find the owning room across Colyseus processes. Party match disposal notifies the originating party lobbies so their members can ready up again.
- If the leader disconnects or leaves, leadership transfers to the earliest joined connected member (or the earliest remaining member if everyone is disconnected). A disconnected member remains reserved for the normal 25-second party reconnection window; an interrupted search is cancelled and the squad must ready up again.
- The queue batches compatible parties on the party-room host process and waits up to nine seconds before deploying a lone squad. In a multi-replica deployment, party invite lookup and room seat reservations use Colyseus' shared driver, but queue aggregation is currently process-local; cross-replica queue coordination is a production follow-up.

## Rendering, maps, and collision contract

Three.js renders INDUSTRIAL-01 or CARGO-02 and the first-person weapons. The selected map ID selects matching visual geometry and shared gameplay blocker volumes. The local controller and server both use the same AABB movement collision function; hitscan occlusion uses those same blockers. The renderer caps device pixel ratio to reduce GPU load and resizes with the viewport.

- INDUSTRIAL-01 retains its original central-cover layout. Perimeter pipes, service cabinets, extraction fans, cable trays, suspended hoist, hazard bands, and aisle markings are presentation-only; they do not add player or hitscan blockers.
- CARGO-02 is a freight-yard layout with four symmetric double-stacked container rows. Upper tiers are intentional solid cover and have matching AABBs in `shared/arenaGeometry.ts`, so movement and hitscan occlusion agree.
- Cargo corrugation, roof ribs, corner castings, door panels, locking rods, serial stencils, paint bands, dock bumpers, and crane details are visual dressing only. Repeated rib and hardware geometry uses `THREE.InstancedMesh`; floor markings are thin decals above the floor, not colliders.
- `getArenaSpawnCandidates(mapId, mode, team)` in `shared/arenaGeometry.ts` supplies deterministic map-aware alternatives. The room validates each candidate against the matching blocker set and active-player separation before use; TDM candidates remain on mirrored team lanes.
- Any future solid cover must be reflected in the rendered arena, the matching map AABBs, and a regression test. Decorative dressing remains non-collidable unless deliberately promoted to gameplay cover.

## Combat and offline modes

The server owns weapon ammunition and cadence, checks hits against server-known player positions and shared blocker volumes, applies damage, and owns kills/deaths/respawns. A small Web Audio synthesizer creates local weapon reports, reload clicks, hit confirms, and footsteps. Remote shot events carry shooter position so clients can spatialize gunfire with Web Audio HRTF panners. The client simulates short-lived brass shell casings and impact sparks.

The offline Training Range and Bot Skirmish bypass the room connection entirely. They use the same local movement controller and shared map collision volumes. Bot Skirmish runs three local AI opponents with waypoint/A* navigation, collision-aware movement around arena cover, line-of-sight detection, tactical cover seeking, difficulty-based aiming and firing, and respawns. Training targets and bots use shared weapon definitions, fire intervals, magazines, spread, and reload timings.

## Scorestreak authority

The multiplayer room owns a dedicated `ScorestreakService`. Server-validated eliminations award 100 streak points; objective-mode code can award a fixed 150 points through the server-only `awardObjectivePoints` integration hook. Points are capped at 1,000, consumed on activation, and reset on death and match completion. Death clears active effects but preserves ability cooldowns. A shared eight-second activation lockout, per-ability cooldowns, live-match checks, alive-player checks, and server-owned costs prevent client-side point injection and rapid reuse.

Recon Pulse sends exact, short-lived enemy coordinates only to the activating player. Tactical Scan sends approximate bearings and distance bands for enemies inside its radius. Supply Drop restores the active weapon magazine and brings other weapon slots to at least half capacity. Emergency Support applies a server-side 35% damage reduction for seven seconds; activation/end notifications are replicated while damage mitigation remains authoritative. The HUD exposes point progress, cooldown/active states, dedicated buttons and Z/X/C/V shortcuts. Offline training modes remain unchanged.

## Asset provenance

Current arena props, map dressing, seeded floor/wall relief textures, brushed-metal surfaces and practice targets are original project assets authored in `client/src/game/GameEngine.ts` and `client/src/game/IndustrialDressing.ts`. The five first-person weapon GLBs are original Blender assets loaded through `WeaponAssetLoader`. Remote players and offline bots use original red/blue rigged soldier GLBs through `CharacterAssets`, with a procedural fallback when a model is missing or fails to load. The character templates are cloned with `SkeletonUtils.clone()` and each instance owns its mixer/actions; model geometry/materials are shared until engine disposal. A GLTF smoke test checks independent skeletons/mixers across simultaneous player clones and verifies shared resources are not released until template disposal. Record every later GLB, texture, font, or sound in `ASSET_CREDITS.md` with its author, source, licence, and modifications. The Blender generators live at `tools/blender/generate_weapon_pack.py` and `tools/blender/generate_character_pack.py`; feature-branch CI re-imports and validates generated weapon and character GLBs before committing them.


## Match replay

Live FFA/TDM rooms record an authoritative replay stream through server/src/replay/ReplayRecorder.ts. ArenaRoom captures quantized player snapshots every six 60 Hz simulation ticks (10 samples/second) and flushes compact chunks to connected clients once per second. Combat events are timestamped on the same server tick: shots, reload/equip, damage, kills, deaths, respawns, joins/leaves, reconnects, and match completion. Snapshot frames also retain team scores and the match clock.

The versioned shared format stores positions in centimetres and angles in milliradians, plus velocity, health, ammunition, weapon, team and connection/alive flags. It deliberately excludes meshes, materials, particles, audio buffers, and rendered frames. The client rebases recordings to the first chunk it receives, which makes a late joiner's local recording self-contained from their join point. IndexedDB stores each received chunk independently so ongoing matches do not rewrite the entire recording. The replay library validates imports, supports JSON export/import, and bounds recordings to 15 minutes and 32 players.

client/src/game/ReplayPlayer.ts reconstructs positions and angles deterministically between snapshots, applies server-tick combat events during forward playback, and supports seek, pause, rewind, and 0.25×–4× speed. The Three.js adapter only applies reconstructed state to the existing arena scene; it does not serialize rendering data. First- and third-person perspectives share the same replay clock. Offline Training Range and Bot Skirmish do not use the Colyseus room recorder and are not included in this multiplayer replay stream.


## Replay validation

Run `npm test -- tests/replay.test.ts` for focused replay format, quantization, interpolation, seeking, timeline, and import-validation coverage. `npm run build` runs the repository typecheck and production server/client builds.

## Future expansion

- Server-side aim plausibility checks, latency/clock telemetry, and production anti-cheat monitoring.
- Server-side aim plausibility checks, telemetry, and production anti-cheat monitoring.
- Persistent identities, progression, cosmetics, and PostgreSQL.
- Production hosting, monitoring, and additional automated network-condition testing.


## Production deployment and process boundaries

The default production topology is one persistent Node.js process/container using Colyseus LocalPresence and LocalDriver. When REDIS_URL is configured, the server selects RedisPresence and RedisDriver, and the private invite registry is stored in shared Presence hashes with atomic invite-code reservation and a reverse room index.

Multiple replicas require the same REDIS_URL on every process, SHOTCLASH_REPLICA_COUNT set to the actual count, and a unique PUBLIC_SERVER_URL per process. Each room's WebSocket must reach the process that owns that room, using the room's advertised publicAddress/direct process routing or an equivalent supported load-balancer strategy. The application fails fast when a replica count above one is declared without Redis and a public address. CI starts two Redis-backed server processes and verifies shared matchmaking, private invite lookup/join, and cross-process reconnection. Validate routing with the real production load balancer before increasing replicas.

Colyseus handles SIGTERM and SIGINT. The server marks readiness false before draining; Colyseus excludes the process from matchmaking and locks its rooms. Each room sends a shutdown summary to connected clients, stops accepting gameplay actions, retains the scoreboard during an eight-second drain window, then disconnects. Colyseus subsequently disposes rooms and closes the transport. Match state is not durably persisted: the summary is delivered to connected clients, not written to a database.

See DEPLOYMENT.md for the operational configuration and reverse-proxy example.


## Observability and performance

The Colyseus process owns a bounded in-memory telemetry collector in server/src/telemetry.ts. Room creation/disposal and player join/drop/reconnect/leave update room and connection gauges. Each authoritative movement tick records actual-vs-target interval drift. Incoming room messages update throughput counters; malformed, stale, or rate-limited inputs update the invalid-message counter. A server-issued nonce ping is echoed by each game client, allowing the server to measure round-trip latency with its own monotonic clock and publish average/p50/p95 samples.

The HTTP server exposes /health/live, /health/ready, /metrics (JSON), and /metrics/prometheus. Readiness becomes true only after gameServer.listen resolves and becomes false before shutdown draining. Metrics deliberately omit invite codes, auth tokens, session identifiers, player names, and raw message payloads. Structured lifecycle logs are emitted as JSON.

In development, PerformanceOverlay is attached to the client game loop and toggled with F3. It samples frame times and reads WebGLRenderer.info after rendering for draw calls, triangles, points, lines, geometries, textures, and programs. Browser JS heap is shown only when the browser exposes performance.memory; the overlay logs start/peak/end heap observations plus current/peak WebGL resource counts on disposal. The standard Three.js WebGLRenderer does not expose GPU execution time or VRAM bytes, so those values are reported as unavailable rather than inferred.

## Automated QA pipeline

Vitest covers deterministic shared logic, server multiplayer behavior, telemetry, and an eight-client/two-room load profile with join/leave, sustained movement/fire, and a simulated disconnect/reconnect. Playwright launches Chromium and creates separate browser contexts for multiplayer checks. It exercises authoritative hitscan/kill updates and room reconnects. Visual captures are made at 1366×768 and 1920×1080. GitHub Actions stores the first visual baseline as a named artifact and downloads it on later runs for pixel-diff comparison; Playwright traces, screenshots, and HTML reports are uploaded for diagnosis. The container smoke stage checks liveness/readiness, JSON and Prometheus metrics, static client delivery, private invite creation/join, and a real WebSocket movement round-trip.
