# SHOTCLASH

**Drop in. Lock on. Dominate.**

SHOTCLASH is an original, stylized competitive browser FPS with responsive first-person movement, an original industrial arena, five selectable weapons, and Colyseus multiplayer rooms.

## Stack

- React + TypeScript + Vite
- Three.js for rendering
- Rapier 3D for local player physics and collision
- Colyseus + WebSockets for multiplayer rooms
- Shared TypeScript combat and weapon configuration
- Vitest for combat math and two-client multiplayer integration tests

## Requirements

- Node.js 22.12+
- npm 10+

## Run locally

1. Install dependencies:

   npm install

2. Copy the example environment file:

   cp .env.example .env

3. Start the browser client and multiplayer server:

   npm run dev

4. Open http://localhost:5173 in two browser windows to test room presence.

The client runs on port 5173. The Colyseus 0.18 server runs on port 2567. The browser SDK connects through the server HTTP(S) endpoint and upgrades to WebSocket.

## Game modes

- Public Free For All (FFA)
- Public Team Deathmatch (TDM) with two teams, team spawns and team score limit
- Offline Training Range with stationary and moving respawning targets, local score/accuracy tracking and weapon testing
- Offline Bot Skirmish with three AI opponents, cover seeking, patrol movement, shooting, player damage and respawns
- Private FFA and TDM rooms: create a room and share its six-character invite code; configure player cap, kill limit and match length
- Automatic multiplayer reconnection for brief network drops (25-second server seat reservation)
- Two maps: INDUSTRIAL-01 and CARGO-02

## Controls

- WASD — move
- Mouse — look
- Left click — fire
- Right click — aim
- R — reload
- 1–5 — switch weapons
- Space — jump
- Shift — sprint
- Esc — release pointer lock
- Tab — scoreboard

Click the game canvas to capture the mouse. The browser may require a user gesture before pointer lock and audio are available. Weapon reports, hit confirms, reload clicks and footsteps use original synthesized Web Audio effects, with mouse sensitivity and master volume controls in Settings; remote gunfire is HRTF-spatialized with third-person muzzle flashes, and brass casings and hit sparks are generated procedurally. No external sound files are bundled.

## Build and checks

- npm run typecheck
- npm run test
- npm run build
- npm audit --omit=dev --audit-level=high

## Matchmaking

See [MATCHMAKING.md](MATCHMAKING.md) for the public server browser, Quick Match flow, private-room authorization boundary, failure handling, and the ranked queue foundation.

## Multiplayer deployment

SHOTCLASH runs as a persistent Node.js/Colyseus service, not a serverless function. The production Docker image compiles the server to JavaScript, serves the built Vite frontend, exposes liveness/readiness checks, and supports graceful shutdown.

See [DEPLOYMENT.md](DEPLOYMENT.md) for Docker Compose, production container hosting, HTTPS/WSS reverse-proxy configuration, environment variables, health monitoring, Redis-backed multi-process configuration, and the single-replica default.
## Asset generation

Procedural industrial surface textures and arena dressing are generated at runtime. Original Blender Python generators for the five weapon viewmodels and rigged red/blue soldiers are included; see `tools/blender/README.md`. Remote players and offline bots share a GLTFLoader/AnimationMixer character system with SkeletonUtils cloning and procedural fallbacks. Feature-branch CI provisions official Blender 4.2.23, generates and re-import-validates both character GLBs, runs a multi-instance animation/resource-lifecycle smoke test, uploads the preview renders and commits the binaries plus manifest only to `feat/shotclash-complete-game`.

## Project documents

- ARCHITECTURE.md — runtime boundaries and multiplayer model
- PROJECT_STATUS.md — implemented scope and known gaps
- CONTRIBUTING.md — local workflow and coding conventions
- ASSET_CREDITS.md — provenance and licensing notes for current and future game assets

## Current scope

The repository is being developed on feat/shotclash-complete-game. This is an early playable foundation, not a claim that every planned weapon, map, mode, anti-cheat feature, or production deployment is complete.
