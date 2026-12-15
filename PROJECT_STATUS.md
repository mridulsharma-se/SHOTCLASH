# SHOTCLASH Project Status

Last updated: 2026-12-16

## Repository

- [x] Existing SHOTCLASH application and development branch inspected.
- [x] Bootstrap commit created on main.
- [x] Development branch created: feat/shotclash-complete-game.
- [ ] First playable milestone merged to main.

## Implemented in the development branch

- [x] Vite + React + TypeScript client scaffold and custom competitive menu/HUD.
- [x] Three.js INDUSTRIAL-01 and CARGO-02 arenas with original geometric layouts, lighting, fog, cover, procedural surface textures and a first-person weapon viewmodel.
- [x] Rapier local capsule physics, WASD movement, mouse look, sprint, jump and pointer lock.
- [x] Colyseus 0.18 room foundation with an eight-player cap and synchronized player state.
- [x] Remote player interpolation, guest nicknames, team-colored procedural fallbacks and a basic fallback walk cycle.
- [x] Shared rigged red/blue character runtime for remote players and offline AI bots, using cached GLB templates, SkeletonUtils clones, independent AnimationMixers and movement-based idle/walk/run playback.
- [x] Shared configuration for five planned weapon classes.
- [x] Server-side weapon selection, per-weapon fire cadence/ammo/reload, spread, damage, kills, deaths and respawn.
- [x] Server-side line-of-sight checks against shared map-specific blocker volumes for INDUSTRIAL-01 and CARGO-02.
- [x] Bounded server-side hitscan lag compensation with a hard 200 ms rewind ceiling, validated shot timestamps, interpolated historical hitboxes, current static-cover checks on INDUSTRIAL-01/CARGO-02 and per-player history cleanup.
- [x] Combat anti-replay and abuse controls: monotonically increasing shot sequences, duplicate rejection, weapon-specific cadence/ammo/reload/range, server-secret-seeded spread and a 30-message rolling-window limit per player.
- [x] Server-authoritative fixed-timestep movement from normalized inputs, with server-owned position/velocity/grounded/jump state, map-specific collision, input sequence validation and client prediction reconciliation.
- [x] Match timer, FFA kill limit, TDM team score limit and team spawns, six-character private invite codes, configurable private room settings, kill feed, hit marker and scoreboard.
- [x] One-way WAITING → STARTING → LIVE → FINISHED lifecycle with a server-clock countdown/deadline, score-limit and timeout winners, FFA/TDM draws and a synchronized final scoreboard.
- [x] Finished rooms lock against new joiners, invalidate private invites and dispose after a bounded results period; empty rooms auto-dispose and reconnect reservations retain player state.
- [x] TDM team balancing counts occupied seats, including disconnected reservations; map-aware spawn candidates reject blockers and nearby living players.
- [x] Respawns use a server-controlled delay, reset health/all weapon magazines/movement input, preserve team identity and apply temporary spawn protection.
- [x] Private rooms are hidden from listings; the host joins without a code and every guest must provide a valid current invite.
- [x] CI workflow, environment example, architecture and contribution docs.
- [x] Unit tests for shared combat math.
- [x] Multi-client Colyseus integration tests for movement sequencing/reconciliation, FFA hitscan kills, moving-target rewind, future/expired/replayed shots, fire cadence, malformed-message rate limiting, reload timing, weapon range, INDUSTRIAL-01/CARGO-02 cover, eight-pellet shotgun damage, TDM friendly-fire and private room joins.
- [x] Lifecycle integration tests for pre-LIVE action rejection, uneven TDM teams, balancing after leave/reconnect, eight-player capacity, blocked/occupied spawn rejection, match-end locking, private invite expiry and room disposal.
- [x] Deterministic unit tests for shot timestamp boundaries, historical interpolation/life boundaries, bounded history count/retention, rolling-window combat rate limiting and repeatable secret-seeded pellet spread.
- [x] Eight-pellet shotgun hitscan with per-pellet spread and one-shell ammunition accounting.
- [x] Offline Training Range with five respawning targets (three moving, two stationary), weapon switching, reloads, score and accuracy tracking.
- [x] Distinct procedural first-person silhouettes for the assault rifle, sniper, shotgun, SMG and pistol, with weapon-weighted recoil and reload motion.
- [x] Aim-down-sights alignment, sniper zoom, and reduced aiming sensitivity.
- [x] Menu settings for mouse sensitivity, master volume and fullscreen.
- [x] Procedural Web Audio weapon reports, reload clicks, hit confirms and movement footsteps, with master volume control, HRTF-spatialized remote gunfire and modern AudioParam listener/panner positioning.
- [x] Spatial audio lifecycle cleanup: short-lived source, gain and panner nodes disconnect after playback; active sources are stopped safely on disposal; suspended-context resume and context close failures are handled without deprecated setPosition fallbacks.
- [x] Three.js resource cleanup deduplicates shared geometry, material, texture and skeleton disposal across the scene, remote players and practice bots; late GLTF loads are disposed if the engine has already shut down.
- [x] Added a GLTF multi-instance smoke test that parses both actual team GLBs, runs independent idle/walk mixers simultaneously and checks per-player skeleton isolation plus shared-geometry disposal boundaries.
- [x] React startup cleanup aborts in-flight invite lookups and clears hit-marker timers on unmount.
- [x] Animated brass shell ejection and short-lived impact spark particles.
- [x] Authored original Blender Python generators for five weapon GLBs and rigged/animated red/blue soldier GLBs.
- [x] Added a shared character asset manager with independent skeleton clones/mixers, idle/walk/run/death clips, async load-failure fallbacks and per-instance skeleton/shared-template resource cleanup.
- [x] Extended feature-branch CI to run Blender 4.2.23 character generation, GLB re-import/structural validation, preview rendering, multi-instance animation/resource-lifecycle smoke testing and branch-only asset commits.
- [x] Offline bot-skirmish mode with three AI opponents, patrol/navigation steering, line-of-sight player detection, cover seeking, firing, damage, kills and respawns.
- [x] Offline bot AI upgrade: map-specific A* waypoint navigation, diagonal corner-cut prevention, periodic replanning and stuck recovery on both arenas.
- [x] Eye-level line-of-sight against the active map's shared 3D blocker volumes; bots investigate last-seen positions but never fire or track through solid cover.
- [x] EASY, NORMAL and HARD bot profiles with reaction delays, turn-rate limits, distance/movement-aware accuracy, burst cadence and damage scaling.
- [x] Tactical patrol, investigation, engagement, strafing/repositioning, retreat and cover-seeking states.
- [x] Bot weapon selection by engagement distance, independent per-weapon magazines, reload cycles and deterministic per-bot random streams.
- [x] Map-aware safe bot/player initial spawns and respawns with player/bot separation checks.
- [x] Rigged red/blue soldier GLB loading for remote players and offline AI bots, with the existing procedural soldiers retained as reliable load-failure fallbacks.
- [x] HUD feedback for confirmed hits, eliminations, incoming damage and redeployment.
- [x] Deterministic bot AI tests for both map navigation/line-of-sight, attack cooldowns, difficulty scaling, weapon selection, seeded randomness, respawn deadlines and safe respawn positions.
- [x] Second map CARGO-02 with matching client geometry, local collision and server-side hit/movement blockers; public matchmaking filters by selected map.
- [x] Colyseus automatic reconnect window (25 seconds), disconnected-player state, reconnect notifications and client connection status.
- [x] Integrated procedural arena dressing with surface textures, industrial signs, trusses, fixtures, wall vents and cargo-container details.

## Remaining work

- [ ] Hands-on bot-skirmish gameplay smoke test across INDUSTRIAL-01/CARGO-02 and EASY/NORMAL/HARD; confirm optional GLB asset loading once generated files are present.
- [ ] Confirm a completed CI run successfully generates and visually inspects the five weapon GLBs.
- [ ] Hands-on two-browser gameplay smoke test and latency/performance testing.
- [ ] Full Rapier/server collision parity and hands-on latency/performance validation.
- [ ] Final textured weapon assets.
- [ ] Verify both CI-generated character GLBs are committed, inspect the red/blue preview renders and confirm the generated manifest matches the actual files.
- [x] Docker image and Compose deployment path with same-origin static client/API/WebSocket serving and a health check.
- [ ] Production hosting, monitoring and additional anti-cheat hardening.
- [ ] PostgreSQL persistence, profiles and progression.

## Known limitations

This is an early playable foundation, not a finished competitive FPS. Movement is client-predicted and reconciled against a fixed-timestep server simulation that owns position, velocity, grounded/jump state and map collision; exact Rapier/server collision parity remains outstanding. Hitscan uses bounded 200 ms authoritative history rewind with validated shot timestamps and interpolated hitboxes, while static arena blocker AABBs are checked at current geometry and never rewound. Shot sequences are de-duplicated, malformed/excessive combat messages are rate-limited, and spread is generated deterministically from a server-only secret. All five weapon classes have separate server-side stats and ammo; the shotgun uses eight independently spread server-validated pellets per shell. Weapon-specific procedural recoil, ADS and reload motion, local synthesized audio, HRTF-spatialized remote gunfire with modern AudioParam positioning and safe transient-node cleanup, animated brass shell ejection and impact sparks are implemented; final textured weapon assets remain outstanding. Three.js geometry/material/texture/skeleton resources are deduplicated during scene disposal, and late GLTF loads are cleaned up. The character runtime prefers original rigged red/blue GLBs and retains procedural fallbacks. The character binary files are not considered complete until Blender 4.2.23 CI generation succeeds and both preview renders are visually reviewed. The five original weapon GLBs are already generated and integrated. Private rooms now use six-character invite codes and configurable settings; the second map is CARGO-02 with matching collision data.

## Recent milestone

- Added an offline practice mode that runs without the Colyseus server. Five targets (three moving, two stationary) respawn after hits; local ammo, reload, score and accuracy are tracked.
- Converted the shotgun from a single ray into eight independently spread server-validated pellets. TDM friendly fire is disabled.
- Added distinct procedural weapon viewmodels, per-weapon recoil, reload motion, ADS alignment, sniper zoom, stylized animated third-person characters, menu sensitivity/master-volume/fullscreen settings and synthesized weapon/footstep audio.
- Added server-authoritative fixed-timestep movement inputs, jump/collision simulation and client prediction reconciliation.
- Added bounded 200 ms historical hitscan, timestamp validation, interpolated hitboxes, replay protection, a rolling combat-message rate limit and server-secret-seeded pellet spread.
- Added moving-target, future/expired timestamp, duplicate-shot, fire-cadence, reload-timing, range, static-cover on both maps and TDM friendly-fire regression tests.
- Added an integration test for shotgun pellet damage and one-shell ammunition consumption.
- Added an offline bot-skirmish mode with three AI opponents, obstacle-aware movement, patrol routes, cover seeking and combat.
- Replaced fixed-angle bot steering with map-specific A* routing, stuck recovery, eye-level cover-aware line-of-sight and safe spawn selection.
- Added EASY/NORMAL/HARD difficulty tuning, reaction and aim limits, deterministic burst firing, weapon selection, bot magazines/reloads and tactical behavior states.
- Added shared rigged soldier GLB loading for remote players and offline bots, with procedural fallbacks, idle/walk/run/death clips and independent skeleton/mixer cleanup, plus hit/kill/damage/respawn HUD feedback and deterministic bot AI tests.
- Moved server health, invite and static-client routes into Colyseus' Express integration to avoid duplicate HTTP responses on the shared transport server.
- Added CARGO-02 with a separate matching collision layout.
- Added six-character private room invites, configurable private FFA/TDM settings and an invite lookup endpoint.
- Added 25-second Colyseus reconnection reservations and disconnected-player HUD status.
- Added server-clock match countdown and deadline, one-way match phases, score-limit/timeout result handling, draw resolution, final scoreboard retention and post-match room disposal.
- Added balanced TDM rosters that retain disconnected players' team seats, safe spawn candidate validation, delayed respawn resets and spawn protection.
- Added private-room listing visibility controls, guest invite-code authentication and match-end invite invalidation.
- Added brass shell ejection, impact sparks, a rigged character GLB generation pipeline and procedural industrial arena dressing.

## Validation

GitHub Actions run 49658890583 (commit `b949ae8`) verified `npm install`, both requested npm audits, strict TypeScript typecheck, Python generator syntax validation, unit/integration tests and the Vite production build; the Docker image built, but its HTTP smoke test exposed duplicate responses from the original shared-server request handlers. Run 49659108215 (commit `81dd96e`) independently verified strict typecheck, Blender generator syntax, all 50 tests across six files, the Vite production build and Docker image build. The duplicate-response issue has since been addressed by registering health, invite and static-client routes through the Colyseus Express integration. The PartyMatchRoom disposal, unused import and seat-reservation room ID type errors found in a later run have also been corrected. The latest pre-lifecycle pipeline validated the preceding party-room, static HTTP, Redis and Docker changes. The match-lifecycle implementation and its new regression tests are included in this revision; a fresh full CI run is required before this milestone is considered validated. A local browser session was not available in this environment, so hands-on gameplay, pointer-lock behavior, generated GLB presentation and latency still require verification.


## Browser testing, profiling and observability milestone

- [x] Playwright Chromium configuration and deterministic web-server lifecycle for E2E.
- [x] Browser E2E coverage for main menu, nickname, map selection, FFA/TDM, Training Range, Bot Skirmish, weapon switching, ADS, firing, reload, HUD, scoreboard, match-end UI, private invite creation/join/rejection and reconnect.
- [x] Independent browser contexts verify shared public rooms, remote player counts, remote character creation, server-synchronized movement, remote shot events, authoritative hitscan kill/score updates and opposing TDM teams.
- [x] Visual regression capture suite for main menu, both maps, HUD, scoreboard, Training Range and Bot Skirmish at 1366×768 and 1920×1080.
- [x] CI-managed visual baseline artifact: first run records; later runs compare and publish Playwright diffs/reports.
- [x] Development-only F3 performance overlay for average FPS, 1% low FPS, frame time, Three.js renderer counters, JS heap observations and WebGL resource counts.
- [x] Server telemetry for active rooms/players, tick rate/drift, message throughput, server-measured RTT average/percentiles, CPU, memory, reconnects and invalid messages.
- [x] JSON lifecycle logs and /health/live, /health/ready, /metrics, /metrics/prometheus endpoints.
- [x] Multiplayer load profile for eight clients in one room, multiple rooms, room churn, join/leave, sustained movement/fire and network interruption/reconnect.
- [x] CI gates for Chromium E2E, Docker health, HTTP metrics and WebSocket smoke tests.
- [ ] Fresh CI run must pass before this milestone is marked validated.
- [ ] Review initial visual baseline artifact and run extended hardware/network soak tests beyond the automated eight-client profile.

## Measurement limitations

The client overlay uses THREE.WebGLRenderer.info for rendering counters. WebGLRenderer does not provide GPU execution milliseconds or VRAM bytes, so no GPU-time or VRAM figure is claimed. JS heap is reported only when the browser exposes performance.memory; browser garbage collection is not forced, and start/peak/end samples are observational. WebGL geometry/texture/program counts are resource counters, not byte estimates. Server RTT is measured from a server-issued ping to its echo using server monotonic time. Metrics are in-memory and reset on process restart; external persistence, dashboards and alerting are not yet included. The test-only match-finish and test state/aim helpers are available only in development/test mode.
