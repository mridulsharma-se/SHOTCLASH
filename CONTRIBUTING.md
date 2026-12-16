# Contributing

## Workflow

1. Work on feat/shotclash-complete-game or a focused feature branch.
2. Keep main stable; do not force-push.
3. Run npm run typecheck, npm run test, npm run test:e2e, and npm run build before opening a PR. Install Chromium with `npx playwright install chromium` if it is not present.
4. The container smoke script runs against the built image in CI and validates health, metrics, private invites and a real WebSocket movement message.
5. Do not commit generated Playwright reports or screenshots. Visual baselines are stored as CI artifacts; use `npm run test:e2e:update` only when intentionally refreshing a local baseline.
6. Keep gameplay constants in shared rather than duplicating client/server values.
7. Never trust client-reported damage, ammo, kills, or score.

## Code conventions

- TypeScript strict mode.
- Small modules with explicit responsibilities.
- Dispose Three.js geometries, materials, renderers, event listeners, and animation frames when a game session ends.
- Keep network messages compact and validate all incoming payloads.
- Prefer deterministic, unit-testable shared gameplay math.
- Add every external art, model, texture, font or audio source to ASSET_CREDITS.md before merging it.

## Pull requests

Describe player-facing changes, server-authority implications, test results, and any known limitations. Include screenshots or short clips for visual changes.


## Performance and telemetry

Use F3 in a development match to inspect client frame timing and Three.js renderer counters. Server metrics are available at /metrics and /metrics/prometheus; liveness/readiness are exposed separately at /health/live and /health/ready. Never add player tokens, invite codes, session IDs, or raw client payloads to structured logs.
