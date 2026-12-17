# SHOTCLASH weapon pack performance snapshot

Captured 2026-12-17 on the integration browser runner. Treat these numbers as a diagnostic baseline, not a release performance certification: Playwright used software WebGL, and its measured frame rates are not representative of a hardware-accelerated player device.

| Weapon | GLB | Triangles | Texture estimate | Preview draw calls | Browser asset ready |
|---|---:|---:|---:|---:|---:|
| VX-4 | 1.93 MB | 25,479 | 1.67 MiB | 89 | 5.70 s |
| Longshot 7 | 2.92 MB | 37,815 | 3.00 MiB | 147 | 6.20 s |
| Breach-12 | 2.42 MB | 32,864 | 1.67 MiB | 79 | 3.41 s |
| Vector-9 | 1.64 MB | 25,005 | 0.42 MiB | 107 | 6.89 s |
| Sidekick | 2.21 MB | 26,778 | 2.67 MiB | 43 | 3.53 s |

- Total GLB transfer payload: approximately 11.19 MB.
- All five production GLBs returned HTTP 200 and passed the structural QA audit.
- Asset loading is lazy on first selection; loaded GLBs are cached for subsequent switches.
- Shell casing geometry is cached per weapon and the shared casing material is reused; per-casing disposal no longer disposes shared resources.
- Weapon markers drive muzzle flash and shell casing placement; procedural fallback remains for missing/failed assets.
- Studio preview renderer draw calls range from 43 to 147 per weapon. These are high enough to warrant a later mesh/material consolidation pass without reducing visual detail.
- The software-WebGL frame-time readings ranged from roughly 3–10 FPS and must not be treated as acceptable production performance. Repeat frame-time, GPU memory and switching-overhead measurements on a hardware-accelerated browser before release.

Detailed machine-readable measurements are in `artifacts/weapon-audit/runtime-performance.json` and `artifacts/weapon-audit/preview-performance.json`.
