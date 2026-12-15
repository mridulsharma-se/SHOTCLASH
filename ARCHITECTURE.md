# SHOTCLASH Architecture

## Runtime layout

- client/src: React menus, HUD, Three.js scene, Rapier-backed local controller, offline target-range simulation, and Colyseus client connection.
- server/src: Colyseus room lifecycle, shared match state, time-based movement/jump and cover-collision validation, fire-rate/ammo checks, hit validation, scoring, and respawn.
- shared: weapon definitions, arena constants, vector helpers, and ray/sphere combat math.
- tests: deterministic combat math tests and two-client Colyseus integration tests.

## Simulation model

The browser owns presentation and immediate local movement prediction. It sends position snapshots and aim angles to the room. The server validates elapsed-time movement speed and jump height, rejects capsule positions that overlap the selected map blocker volumes, and sends exceptional corrections back to the local controller. It owns per-weapon ammunition and fire cadence, checks hits against server-known player positions and shared arena blocker volumes, applies damage, and owns kills/deaths/respawns. The Docker deployment serves the built Vite app, health/invite endpoints and Colyseus WebSocket from the same persistent Node.js process.

Remote players are rendered as modular team-colored Three.js characters with simple procedural limb swing; these are gameplay stand-ins, not rigged production character assets.

The offline Training Range and Bot Skirmish bypass the room connection entirely. Bot Skirmish runs three local AI opponents with patrol points, collision-aware steering around arena cover, line-of-sight detection, cover seeking when damaged, timed attacks and respawns. It uses shared weapon definitions, fire intervals, per-weapon magazines, spread and reload timings while raycasting against local stationary and moving targets. The shotgun uses eight independently spread pellets per shell in practice and multiplayer.

This is an MVP authority boundary, not a complete anti-cheat system. Production work should move toward server-simulated movement inputs, full physics collision parity, lag compensation, rate limiting, and telemetry.

## Networking

Colyseus 0.18 exposes separate public FFA and TDM room types plus private rooms joined by six-character invite codes resolved by the game server HTTP endpoint. Private room settings include player cap, score limit and match duration. Rooms are capped at eight clients by default. The browser uses the matching @colyseus/sdk client. Player state is synchronized through Schema. Clients interpolate remote player transforms between server updates. On unexpected drops the server reserves the player seat for 25 seconds using Colyseus reconnection support; player state is marked disconnected and restored on reconnect. Permanent leave cleanup runs only after consent or reconnection expiry. The client uses VITE_GAME_SERVER_URL; the server listens on PORT.

## Rendering and physics

Three.js renders INDUSTRIAL-01 or CARGO-02 and first-person weapons. The selected map ID chooses matching visual geometry and shared server-side blocker volumes. Public matchmaking filters rooms by map ID so clients cannot accidentally join a match running a different arena. Rapier simulates the local player's capsule against static arena collision. The renderer caps device pixel ratio to reduce GPU load and resizes with the viewport. INDUSTRIAL-01 uses seeded floor/wall color and relief textures, brushed-metal surfaces and original factory dressing; CARGO-02 uses distinct double-stacked freight containers with instanced corrugation, corner hardware, door details and generated cargo markings. A small Web Audio synthesizer creates local weapon reports, reload clicks, hit confirms and footsteps without external audio dependencies. Remote shot events carry the shooter position so clients can spatialize gunfire with Web Audio HRTF panners. The client also simulates short-lived brass shell casings and impact spark particles.

## Arena layout and collision contract

- INDUSTRIAL-01 retains its original central-cover layout. Its new perimeter pipes, service cabinets, extraction fans, cable trays, suspended hoist, hazard bands and aisle markings are presentation-only; they do not add player or hitscan blockers.
- CARGO-02 is a freight-yard layout with four symmetric double-stacked container rows. The upper tiers occupy Y=2.4–4.8 and are intentional solid cover. Each upper container is created through the same Rapier-backed `addBlock` path as the lower containers and has a matching AABB in `shared/arenaGeometry.ts`, so local movement, server movement validation and hitscan occlusion agree.
- Cargo container corrugation, roof ribs, corner castings, door panels, locking rods, serial stencils, paint bands, dock bumpers and crane details are visual dressing only. Repeated rib and hardware geometry uses `THREE.InstancedMesh` batches; floor markings are thin decals above the floor, not colliders.
- `getArenaSpawn(mapId, mode, ordinal, team)` in `shared/arenaGeometry.ts` is the single source for multiplayer spawn selection. Cargo FFA uses four left/right-mirrored flank lanes clear of the container rows; TDM teams spawn on opposite sides of the same Z lane. The geometry test suite checks all eight FFA/TDM spawn slots on both maps against the corresponding blockers and verifies lane symmetry.
- Any future solid cover must be added in all three places together: the rendered/Rapier arena in `GameEngine.buildArena()`, the matching map AABBs in `shared/arenaGeometry.ts`, and a regression test. Decorative dressing must remain non-collidable unless deliberately promoted to gameplay cover.

## Asset provenance

Current arena props, map dressing, practice targets, remote-player stand-ins and first-person weapon silhouettes are original procedural Three.js geometry and canvas textures authored in `client/src/game/GameEngine.ts` and `client/src/game/IndustrialDressing.ts`; no third-party model or texture files are currently bundled. Record every later GLB, texture, font or sound in `ASSET_CREDITS.md` with its author, source, licence and modifications. Blender is not installed in the current development environment. Original weapon and rigged-character exporters are authored at `tools/blender/generate_weapon_pack.py` and `tools/blender/generate_character_pack.py`; their GLB outputs remain ungenerated until the scripts are run and inspected.

## Future expansion

- Fully server-simulated movement, full Rapier collision parity and lag compensation.
- Generate, inspect and integrate the rigged/animated red/blue character GLBs and final textured weapon assets.
- Persistent identities, progression, cosmetics, and PostgreSQL.
- Production hosting, monitoring and additional anti-cheat hardening.
