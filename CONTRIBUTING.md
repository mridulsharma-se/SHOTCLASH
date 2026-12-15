# Contributing

## Workflow

1. Work on feat/shotclash-complete-game or a focused feature branch.
2. Keep main stable; do not force-push.
3. Run npm run typecheck, npm run test, and npm run build before opening a PR.
4. Keep gameplay constants in shared rather than duplicating client/server values.
5. Never trust client-reported damage, ammo, kills, or score.

## Code conventions

- TypeScript strict mode.
- Small modules with explicit responsibilities.
- Dispose Three.js geometries, materials, renderers, event listeners, and animation frames when a game session ends.
- Keep network messages compact and validate all incoming payloads.
- Prefer deterministic, unit-testable shared gameplay math.
- Add every external art, model, texture, font or audio source to ASSET_CREDITS.md before merging it.

## Pull requests

Describe player-facing changes, server-authority implications, test results, and any known limitations. Include screenshots or short clips for visual changes.
