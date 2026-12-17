# SHOTCLASH weapon visual QA

Automated structural inspection, real-asset browser previews and runtime benchmarking for the five production weapon GLBs. This tooling is read-only with respect to weapon assets: it never edits, regenerates or rewrites a GLB, Blender source, generator or shared manifest.

## Scope and ownership

- Base: `art/weapon-vx4-carbine`.
- Audit: `scripts/weapon-asset-audit.mjs`.
- Browser QA: `tests/e2e/weapon-visual.spec.ts`.
- Dedicated QA policy: `weapon-visual-qa.config.json`.
- CI: `.github/workflows/weapon-visual-qa.yml`.
- Production files are read from `client/public/assets/weapons/` and `client/public/assets/weapons/manifest.json`.
- The runtime test enters the real Training Range and uses the existing `GameEngine` → `WeaponAssetLoader` path. It does not replace or mock the game asset loader.
- Studio previews use Three.js `GLTFLoader` against the same exported GLBs. They are a separate inspection harness, not a substitute for the runtime-loader test.

## Commands

Install dependencies once:

```bash
npm ci
npx playwright install chromium
```

Run structural audit:

```bash
node scripts/weapon-asset-audit.mjs
node scripts/weapon-asset-audit.mjs --strict
```

Run browser previews and gameplay checks:

```bash
npx playwright test tests/e2e/weapon-visual.spec.ts
```

Refresh final status after screenshots have been captured:

```bash
node scripts/weapon-asset-audit.mjs --strict
```

Useful overrides:

```bash
node scripts/weapon-asset-audit.mjs --manifest client/public/assets/weapons/manifest.json --output-dir artifacts/weapon-audit --previews-dir artifacts/weapon-previews
```

`--strict` exits non-zero for `FAILED` or `PENDING`. `VISUAL REVIEW REQUIRED` is intentionally non-blocking for structural CI: a human must inspect the images before approval.

## Structural checks

The audit parses the actual GLB v2 header, declared length, JSON/BIN chunks and embedded buffer. It independently checks:

- Required nodes `SC_ROOT`, `SC_MUZZLE`, `SC_ADS`, `SC_EJECT` and `SC_GRIP`, including marker parentage and grip origin.
- Optional component pivots, reported per weapon without treating unused components as mandatory.
- Exact `SC_Idle`, `SC_Fire`, `SC_Reload` and `SC_Inspect` clips, with non-empty channels and non-zero input time ranges.
- Mesh and primitive counts, triangle totals, POSITION, TEXCOORD_0 and NORMAL accessors, UV 0–1 bounds and normal lengths.
- Material assignments, material/texture/sampler references, embedded image payloads and readable PNG/JPEG/WebP dimensions.
- Estimated texture memory using RGBA8 storage and a 4/3 mip-chain multiplier.
- Position bounds, node transform finiteness, invalid scales/quaternions, duplicate names and invalid node references.
- Actual file size and SHA-256 compared with the existing manifest; manifest byte and triangle counts are cross-checked.

A structurally readable old export that lacks the new hierarchy or named clips is classified `LEGACY`, with every missing contract feature listed in `legacyWarnings`. Its QA status remains `FAILED` until it meets the required contract; legacy classification is not a pass. A corrupt or unparseable GLB is classified `INVALID`.

Default budgets follow `docs/art/weapon-glb-contract.md`: 45,000 triangles, 8 MiB per GLB, 4,096 px maximum texture dimension, 16 MiB estimated memory per image and 128 MiB aggregate estimated texture memory.

## Visual captures

Each weapon receives these required screenshots in `artifacts/weapon-previews/<weaponId>/`:

| Capture | Source |
|---|---|
| `front.png` | Deterministic studio camera looking along the weapon forward axis |
| `side.png` | Deterministic studio side camera |
| `top.png` | Deterministic studio top camera |
| `three-quarter.png` | Deterministic studio three-quarter camera |
| `hip-fire.png` | Actual first-person game view while firing |
| `ads.png` | Actual first-person game view while aiming down sights |
| `reload.png` | Actual Training Range reload animation state |
| `inspection.png` | Exported `SC_Inspect` clip played on the actual GLB in the inspection harness |

The inspection harness also writes `reload-clip.png` as an additional exported-clip preview. The game runtime test separately checks firing, reloading, ADS and switching through the actual game loader. The current GameEngine does not expose an inspect input/action, so inspection is verified as an exported GLB clip and is not represented as an in-match inspect feature.

Screenshots are evidence for a human review, not automatic visual approval. Inspect silhouette, silhouette readability, surface response, marker placement, sightline, first-person framing, intersections and clipping at full resolution.

## Gameplay assertions

The Playwright runtime test verifies all five production URLs return real GLB binaries, the existing runtime loader replaces the procedural fallback without its failure warning, ADS can be entered and exited, firing changes ammunition, reload completes, and switching updates the active weapon. The studio loader additionally checks marker availability, material assignments, clip names and clip durations. Existing weapon unit tests continue to verify ADS offset math.

An ejection marker is checked structurally and in the studio GLTF scene. The current GameEngine does not expose a casing-ejection marker event to the browser test; do not interpret marker presence as proof of runtime casing attachment.

## Performance reports

- `artifacts/weapon-audit/preview-performance.json`: per-weapon GLTF load duration, resource transfer sizes, mesh/material counts, Three.js draw calls, rendered triangles and renderer geometry/texture counts.
- `artifacts/weapon-audit/runtime-performance.json`: per-weapon browser resource timing, transfer bytes, key-to-active-weapon switching overhead, 75-frame p50/p95 frame time, average FPS and p95 delta against VX-4.
- `artifacts/weapon-audit/<weaponId>.json`: structural checks, hashes, dimensions, bounds, optional components, clips, budgets, preview coverage and `PIPELINE_COMPLIANT` / `LEGACY` / `INVALID` / `NONCOMPLIANT` classification.
- `artifacts/weapon-audit/summary.json` and `summary.md`: aggregate status and per-weapon summary.

Texture memory is an estimate of uncompressed RGBA8 texture storage with mipmaps, not a driver-specific GPU allocation measurement. `renderer.info` reports calls, rendered triangles and resource counts for the static preview renderer. Runtime frame timing includes the whole game scene and browser/software-WebGL overhead; compare measurements on the same runner and graphics configuration. Switching overhead measures input-to-selected-weapon state, while fetch/parse timing is reported separately.

## Status lifecycle

| Status | Meaning |
|---|---|
| `PENDING` | An expected production GLB is absent. Missing files are never replaced by placeholders. |
| `STRUCTURALLY PASSED` | Machine structural checks pass, but the complete required screenshot set is not yet present. |
| `VISUAL REVIEW REQUIRED` | Structural checks pass and all eight required screenshots exist; human review is outstanding. |
| `APPROVED` | A reviewer explicitly approves every required screenshot in the QA configuration. |
| `FAILED` | A GLB integrity, contract, geometry, material, texture, transform, manifest or budget check failed. |

To approve after inspecting every image, add an explicit record under `approvals` in `weapon-visual-qa.config.json`:

```json
{
  "assaultRifle": {
    "status": "APPROVED",
    "reviewer": "reviewer handle",
    "reviewedAt": "2026-12-17T12:00:00Z",
    "notes": "Inspected all eight required previews at full resolution.",
    "reviewedPreviews": [
      "front.png", "side.png", "top.png", "three-quarter.png",
      "hip-fire.png", "ads.png", "reload.png", "inspection.png"
    ]
  }
}
```

Then rerun the audit. Structural validation alone cannot create an approval.

## CI

The dedicated `Weapon Visual QA` workflow runs on `art/**` pushes with relevant QA/weapon changes, pull requests to `main`, and manual dispatch. It runs typecheck, strict structural audit, the dedicated Playwright spec, then regenerates the final status report after screenshots exist. Audit JSON/Markdown, previews, performance measurements, Playwright reports and traces are uploaded as a GitHub Actions artifact even when a test fails.

The workflow intentionally has no Redis service dependency. It does not alter the existing CI workflow or the Blender compatibility workflow.
