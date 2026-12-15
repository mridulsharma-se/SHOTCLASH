# SHOTCLASH Project Status

Last updated: 2026-12-16

## Repository

- [x] Repository inspected — it was empty.
- [x] Bootstrap commit created on main.
- [x] Development branch created: feat/shotclash-complete-game.
- [ ] First playable milestone merged to main.

## Implemented in the development branch

- [x] Vite + React + TypeScript client scaffold and custom competitive menu/HUD.
- [x] Three.js industrial arena with original geometric layout, lighting, fog, cover and a first-person rifle viewmodel.
- [x] Rapier local capsule physics, WASD movement, mouse look, sprint, jump and pointer lock.
- [x] Colyseus 0.18 room foundation with an eight-player cap and synchronized player state.
- [x] Remote player interpolation, guest nicknames, stylized team-colored character models and a basic procedural walk cycle.
- [x] Shared configuration for five planned weapon classes.
- [x] Server-side weapon selection, per-weapon fire cadence/ammo/reload, spread, damage, kills, deaths and respawn.
- [x] Server-side line-of-sight checks against shared industrial-arena blocker volumes.
- [x] Server-side movement speed/jump-envelope validation and capsule collision against shared arena cover, with client correction messages.
- [x] Match timer, FFA kill limit, TDM team score limit and team spawns, private room create/join by room ID, kill feed, hit marker and scoreboard.
- [x] CI workflow, environment example, architecture and contribution docs.
- [x] Unit tests for shared combat math.
- [x] Two-client Colyseus integration tests for FFA join, movement speed limits, weapon switching, hitscan kills, TDM teams and private room joins.
- [x] Eight-pellet shotgun hitscan with per-pellet spread and one-shell ammunition accounting.
- [x] Offline Training Range with five respawning targets (three moving, two stationary), weapon switching, reloads, score and accuracy tracking.
- [x] Distinct procedural first-person silhouettes for the assault rifle, sniper, shotgun, SMG and pistol, with weapon-weighted recoil and reload motion.
- [x] Aim-down-sights alignment, sniper zoom, and reduced aiming sensitivity.
- [x] Menu settings for mouse sensitivity, master volume and fullscreen.
- [x] Procedural Web Audio weapon reports, reload clicks, hit confirms and movement footsteps, with master volume control.
- [x] Animated brass shell ejection and short-lived impact spark particles.
- [x] Authored original Blender Python generators for five weapon GLBs and rigged/animated red/blue soldier GLBs; execution and visual inspection remain pending because Blender is unavailable here.

## Not yet implemented

- [x] Six-character private invite codes, configurable player caps/kill limits/match lengths, private FFA and private TDM; the lobby displays and copies the generated invite after state sync.
- [ ] Hands-on two-browser gameplay smoke test and latency/performance testing.
- [ ] Fully server-simulated movement, full physics collision parity and lag compensation.
- [ ] Final textured weapon assets and spatialized remote-player audio.

- [x] Offline bot-skirmish mode with three AI opponents, patrol/navigation steering, line-of-sight player detection, cover seeking, firing, damage, kills and respawns.
- [x] Second playable map, CARGO-02, with matching client geometry, local collision and server-side hit/movement blockers.
- [ ] Generate, inspect and integrate the rigged/animated red/blue character GLBs; advanced visual effects.
- [x] Colyseus automatic reconnect window (25 seconds), disconnected-player state, reconnect notifications and client connection status.
- [ ] Anti-cheat hardening, production hosting and monitoring.
- [ ] PostgreSQL persistence, profiles and progression.

## Known limitations

This is an early playable foundation, not a finished competitive FPS. Movement is locally predicted with server-side time-based speed, jump-envelope and arena-cover collision validation; the server does not yet simulate full player physics or full Rapier collision parity. Hits are validated against server-known player spheres and shared arena blocker AABBs, but lag compensation remains outstanding. All five weapon classes have separate server-side stats and ammo; the shotgun now uses eight server-validated pellets per shell. Weapon-specific procedural recoil, ADS and reload motion and local synthesized audio are implemented; final textured assets, shell ejection and spatialized remote-player audio remain outstanding. The map and character models use procedural geometry while final art assets are pending. The Blender weapon export script is authored but has not been executed in this environment. Private rooms now use six-character invite codes and configurable settings; the second map is CARGO-02 with matching collision data.

## Recent milestone

- Added an offline practice mode that runs without the Colyseus server. Five targets (three moving, two stationary) respawn after hits; local ammo, reload, score and accuracy are tracked.
- Converted the shotgun from a single ray into eight independently spread server-validated pellets. TDM friendly fire is disabled.
- Added distinct procedural weapon viewmodels, per-weapon recoil, reload motion, ADS alignment, sniper zoom, stylized animated third-person characters, menu sensitivity/master-volume/fullscreen settings and synthesized weapon/footstep audio.
- Added server-side cover collision checks, jump-envelope validation and local correction messages.
- Added an integration test for shotgun pellet damage and one-shell ammunition consumption.
- Added an offline bot-skirmish mode with three AI opponents, obstacle-aware movement, patrol routes, cover seeking and combat.

## Validation

GitHub Actions run 49649255531 completed successfully: npm install reported zero vulnerabilities; full and production npm audits passed; TypeScript typecheck, Blender generator syntax validation, combat and two-client Colyseus integration tests, and Vite production build all passed. A local browser session was not available in this environment, so in-browser presentation, pointer-lock behavior and latency still require hands-on verification.
