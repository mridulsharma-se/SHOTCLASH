# SHOTCLASH Blender asset pipeline

The weapon and character packs are built from original procedural Blender geometry and project-authored PBR materials. No third-party meshes, textures or paid asset packs are used.

## Requirements

- Blender **4.2 or newer**.
- The bundled glTF 2.0 exporter/importer (`io_scene_gltf2`), enabled automatically by the generator.
- Run commands from the repository root.

## Generate, re-import, validate and render the weapon pack

```bash
blender --background --factory-startup \
  --python tools/blender/generate_weapon_pack.py -- \
  --output client/public/assets/weapons \
  --preview-dir /tmp/shotclash-weapon-previews
```

The generator produces:

- `shotclash_assault_rifle.glb` — VX-4 CARBINE.
- `shotclash_sniper.glb` — LONGSHOT 7.
- `shotclash_shotgun.glb` — BREACH-12.
- `shotclash_smg.glb` — VECTOR-9.
- `shotclash_pistol.glb` — SIDEKICK.
- `manifest.json` — Blender version, file hashes, mesh bounds, triangle counts, embedded material names and attachment-node metadata.

The script does more than export. It imports every GLB into a clean Blender scene and verifies:

1. The `SC_MUZZLE`, `SC_ADS`, `SC_EJECT` and `SC_GRIP` nodes exist.
2. The grip marker is the model origin, the muzzle is on the forward axis and the ADS marker is above the grip.
3. Each model has plausible metre-scale bounds, embedded PBR materials and a bounded triangle count.
4. Each imported model can be rendered to a studio-lit PNG preview. These renders are inspection outputs, not game assets.

The script exits with an error rather than writing a successful manifest if a model fails validation.

## Coordinate and attachment contract

- Models are authored in Blender Z-up coordinates with the muzzle toward **+Y**.
- The glTF exporter converts the models to glTF Y-up coordinates; Three.js receives the muzzle toward **-Z**.
- `SC_GRIP` is the root/pivot origin, in metres.
- `SC_MUZZLE` is the first-person muzzle-flash attachment point.
- `SC_ADS` is the sight alignment point used to calculate the per-weapon ADS transform.
- `SC_EJECT` is the shell-ejection reference point for future weapon-specific casing placement.

Do not rotate or re-center a GLB in the client. Fix orientation, scale or pivot in the Blender source and regenerate the pack.

## Runtime integration

`client/src/game/WeaponAssetLoader.ts` loads and caches GLTF scenes asynchronously. It returns lightweight scene clones while sharing cached geometry and materials. `GameEngine` displays the existing procedural viewmodel immediately, then replaces it when the matching GLB and attachment markers load successfully. A missing or invalid GLB leaves the procedural fallback in place.

Weapon-specific scale, hip placement, ADS target, recoil, muzzle flash and aim FOV are defined in `shared/weaponViewmodels.ts`. LONGSHOT 7 supports adjustable visual zoom while aiming with the mouse wheel.

## CI generation and verification

The feature-branch CI workflow installs the official Blender 4.2.23 Linux build, generates the five GLBs, re-imports and renders them, uploads the PNG previews as the `shotclash-weapon-previews` artifact, runs the TypeScript checks, tests and production build, then commits the validated GLBs and manifest to `feat/shotclash-complete-game`.

The workflow's asset commit is restricted to that feature branch. It does not push generated files to `main`.

## Character pack

Generate the red and blue animated soldier GLBs:

```bash
blender --background --factory-startup \
  --python tools/blender/generate_character_pack.py -- \
  --output client/public/assets/characters \
  --preview-dir /tmp/shotclash-character-previews
```

Expected outputs:

- `shotclash_soldier_red.glb`
- `shotclash_soldier_blue.glb`
- `manifest.json`

Both variants use the same original 19-bone skeleton signature: root, pelvis, spine, neck, head, paired shoulder/upper-arm/lower-arm/hand bones, and paired thigh/shin/foot bones. The model includes helmet/visor, chest and shoulder armour, gloves, utility belt/pouches, backpack, knee protection, boots and a separate skinned carried-weapon mesh. Team-specific PBR materials are embedded in each GLB.

Four named animation clips are exported:

| Clip | Runtime playback |
|---|---|
| `SHOTCLASH_Idle` | Loop |
| `SHOTCLASH_Walk` | Loop |
| `SHOTCLASH_Run` | Loop |
| `SHOTCLASH_Death` | One-shot |

The source character faces Blender -Y; glTF Y-up conversion produces Three.js -Z forward. The armature origin is at the feet and the model is authored at metre scale. After export, the generator re-imports each GLB and fails unless the expected armature, bone names, armature modifiers, skin-weight coverage, team material, separate body/weapon meshes, four animation clips, character height and weapon-forward alignment are present. The manifest records file size, SHA-256, vertex/material counts and model bounds.

Front and rear studio-lit PNG previews are rendered per team so the helmet/visor silhouette and backpack/utility rig can both be inspected. These renders are inspection outputs, not game assets.

Run the actual-GLB multi-instance smoke test after generation:

```bash
node tools/blender/verify_character_instances.mjs client/public/assets/characters
```

It parses both GLBs with Three.js, creates two independent skinned instances per team, verifies separate skeleton/bone objects and AnimationMixers, advances idle and walk clips simultaneously, and checks that per-instance disposal does not release shared geometry before template disposal.

## Runtime integration

`client/src/game/CharacterAssets.ts` caches one GLTF template per team. Remote players and offline AI bots receive safe `SkeletonUtils.clone()` instances with independent `AnimationMixer` instances and actions; immutable template geometries/materials are shared. Network snapshot interpolation remains independent from animation playback. Locomotion speed selects idle, walk or run, and offline bot eliminations play the one-shot death clip. Missing or failed GLBs leave the procedural soldier fallback visible.

On player disconnect or engine disposal, the instance mixer is stopped and uncached and its private skeletons are disposed. Shared template geometries, materials, textures and skeletons are disposed once after all instances have been detached.

## CI generation and verification

The feature-branch CI workflow provisions the official Blender 4.2.23 Linux build, runs both weapon and character generators, re-imports and structurally validates their outputs, runs the multi-instance character smoke test, uploads separate PNG preview artifacts and commits validated GLBs plus manifests to `feat/shotclash-complete-game`. Generated assets are not pushed to `main`. On headless Ubuntu runners, the preview renderer also requires the EGL runtime (`libegl1` and `libegl-mesa0`), which the workflow installs before launching Blender.

Structural validation is not a substitute for visual review. Inspect both character preview images before accepting an asset update.


### First-person alignment and optic visibility

Every exported weapon uses the grip as its model origin and includes named `SC_GRIP`, `SC_ADS`, `SC_MUZZLE`, and `SC_EJECT` attachment nodes. The muzzle points down the GLB forward axis used by the Three.js viewmodel. Reflex and scope lenses use embedded translucent materials so the in-game reticle remains visible while aiming.

The inspection render pass re-imports each exported GLB into a clean Blender scene, validates the grip, ADS and muzzle markers, checks material and triangle budgets, then renders a separate three-quarter preview for manual review.


The feature-branch CI asset filter watches this directory, so changes to either generator, the instance smoke test, or this guide rerun the Blender export and validation pipeline for all five weapons and both team characters.

### CI generation and review

The feature-branch workflow provisions Blender 4.2.23 LTS from the official Blender mirror when files under `tools/blender/` or the generated weapon/character asset directories change. It re-imports the exported GLBs, validates attachment nodes and geometry budgets, and uploads individual inspection renders so the models can be reviewed before the workflow commits them.


**Coordinate convention:** `SC_GRIP` is the model origin; `SC_ADS` sits on the optical sightline; `SC_MUZZLE` is authored along positive Blender Y and becomes negative Three.js Z after glTF axis conversion. The runtime validates that direction after re-import.


### Weapon output contract

The weapon generator writes exactly these public assets:

- `shotclash_assault_rifle.glb` — VX-4 CARBINE
- `shotclash_sniper.glb` — LONGSHOT 7
- `shotclash_shotgun.glb` — BREACH-12
- `shotclash_smg.glb` — VECTOR-9
- `shotclash_pistol.glb` — SIDEKICK
- `manifest.json` — attachment metadata, dimensions, triangle counts, embedded material names, and content hashes

All five files are exported and re-imported by Blender before the CI asset commit is allowed.


### CI runtime dependency validation

The feature-branch workflow validates the official Blender binary's shared-library dependencies with `ldd` before invoking Blender. This avoids an unbounded package-manager step and fails with the exact missing-library list if the runner image changes.


## Reusable weapon production foundation

New weapon generators should import the shared helpers rather than duplicating material, bevel, normal, UV, export or validation code:

```python
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from weapon_materials import build_weapon_materials
from weapon_pipeline import (
    add_bevel, add_weighted_normals, ensure_uv_map,
    validate_weapon_scene, export_and_validate_weapon,
    render_inspection_views, write_manifest,
)
```

Use `build_weapon_materials()` for the graphite alloy, brushed steel, reinforced polymer, dark rubber, optical glass and restrained signal-orange palette. Apply `add_bevel()` and `add_weighted_normals()` to hard-surface meshes. Call `ensure_uv_map()` before validation. Keep every moving assembly as a separate object hierarchy with its own pivot; never join moving parts into one receiver mesh.

The canonical contract and art direction are in `docs/art/weapon-glb-contract.md` and `docs/art/weapon-art-bible.md`. Required hierarchy nodes are `SC_ROOT`, `SC_MUZZLE`, `SC_ADS`, `SC_EJECT`, and `SC_GRIP`; the grip is the zero-local-translation origin. Exported clips are `SC_Idle`, `SC_Fire`, `SC_Reload`, and `SC_Inspect`. Optional component pivots are documented in the contract.

The generator refuses to replace an existing GLB or manifest unless `--overwrite` is explicitly supplied. Back up and review the current asset pack before using that flag. Editable `.blend` sources are saved under `tools/blender/weapons/`. Inspection renders are emitted as four independent views: front, side, top and three-quarter. The deterministic manifest contains SHA-256 hashes and excludes wall-clock timestamps.

Run the isolated Blender smoke test without touching the production weapon pack:

```bash
blender --background --factory-startup \
  --python tools/blender/tests/weapon_pipeline_smoke.py -- \
  --output /tmp/shotclash-weapon-pipeline-smoke
```

It builds a disposable fixture, validates UVs/topology/markers/animations, exports and re-imports a GLB, writes a manifest, saves an editable `.blend`, and renders all four inspection angles.


## Shared weapon toolkit (Blender 4.2.23 LTS and 5.3.1)

The weapon toolkit is split into four importable modules. weapon_pipeline.py
remains the backwards-compatible facade used by the original five-weapon
generator; implementations are kept in focused validation and rendering
modules to avoid circular imports.

| Module | Responsibility |
|---|---|
| tools/blender/weapon_pipeline.py | Backwards-compatible exports, bevel/normal helpers, UV generation, GLB export, source saving and deterministic manifests |
| tools/blender/weapon_materials.py | Shared PBR presets and texture assignment helpers |
| tools/blender/weapon_validation.py | GLB parsing, hierarchy/marker/animation checks, topology, UVs, normals, materials, textures, bounds, budgets, re-import, legacy diagnostics and SHA-256 |
| tools/blender/weapon_render.py | Neutral studio scene, consistent lighting/cameras, four inspection views, material close-up and first-person preview |

Supported and CI-tested Blender versions are **4.2.23 LTS** and **5.3.1**.
The scripts use Blender's bundled glTF 2.0 importer/exporter. Run Blender in
background mode from the repository root; do not use system Python to import
modules that require bpy.

### Import shared modules

~~~python
import sys
from pathlib import Path

BLENDER_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BLENDER_DIR))

from weapon_pipeline import (
    add_bevel, add_weighted_normals, ensure_uv_map,
    export_glb, reimport_and_validate, save_editable_source,
    write_manifest, validate_weapon_scene,
)
from weapon_materials import build_weapon_materials, make_pbr_material, attach_pbr_texture
from weapon_validation import (
    validate_glb_integrity, validate_attachment_nodes,
    validate_component_hierarchy, validate_animation_clips,
    diagnose_legacy_glb, write_validation_report,
)
from weapon_render import render_inspection_views, render_all_previews
~~~

### Authoring workflow

1. Start from an empty scene and create a top-level Empty named **SC_ROOT**.
2. Create required marker Empties **SC_MUZZLE**, **SC_ADS**, **SC_EJECT**
   and **SC_GRIP** as direct children of SC_ROOT. Keep the local translation
   of SC_GRIP at zero. Place the muzzle in Blender +Y and ADS on the sightline.
3. Create static meshes as separate objects parented to the root. Create each
   moving subassembly as a named Empty pivot (for example SC_MAGAZINE or
   SC_BOLT) with its mesh children parented beneath that pivot. Never join
   animated geometry into the receiver mesh.
4. Use build_weapon_materials(); assign a shared material to every mesh.
   Use attach_pbr_texture(material, image, channel) for external image maps.
5. Apply add_bevel() and add_weighted_normals() to suitable hard-surface
   meshes, then call ensure_uv_map() before validation.
6. Create real keyframed Blender Actions named SC_Idle, SC_Fire, SC_Reload
   and SC_Inspect. Put each action in an NLA track/strip with the exact same
   clip name. Animate the relevant component pivots, not a joined weapon mesh.
7. Call validate_weapon_scene(root), save the editable .blend, export with
   export_glb(root, path), then call reimport_and_validate(path). The re-import
   helper clears scene objects and stale Actions before loading the GLB, so an
   old in-memory Action cannot make a broken export pass.
8. Write the returned report and SHA-256 into a manifest. Use
   render_inspection_views() for the four contract angles or render_all_previews()
   for those views plus material and first-person studies.

### Copyable example generator

tools/blender/examples/weapon_template.py is a complete minimal starter. It
creates markers, separate magazine/bolt pivots, shared PBR materials, UVs,
real animation Actions, a GLB, a clean re-import report, an editable source,
a deterministic manifest and six preview images.

~~~bash
blender --background --factory-startup \
  --python tools/blender/examples/weapon_template.py -- \
  --output /tmp/shotclash-template-weapon
~~~

Use it as a reference for new weapon generators; replace only its fixture
geometry and animation choreography. Do not copy/paste the shared validators,
material constructors or studio renderer into individual generators.

### Foundation smoke test

The isolated smoke test imports all four modules inside Blender, builds a
separate-component fixture, assigns shared materials and packed base-color/normal
PBR maps, creates actual animation channels, exports and clean-scene re-imports
the GLB, validates the contract and texture budgets, renders six preview views,
verifies its SHA-256 manifest, and proves a deliberately legacy single-mesh GLB
is diagnosed as legacy rather than silently approved. It writes only
to the requested temporary output directory.

~~~bash
blender --background --factory-startup \
  --python tools/blender/tests/weapon_pipeline_smoke.py -- \
  --output /tmp/shotclash-weapon-pipeline-smoke
~~~

Expected outputs include weapon_pipeline_fixture.glb,
weapon_pipeline_fixture.blend, manifest.json, validation-report.json and
the previews/ directory.

### Legacy asset handling

Existing production GLBs are not auto-migrated or overwritten. Use
diagnose_legacy_glb(path) to receive a structured classification and warnings
for missing SC_ROOT, markers, separate component pivots, animations, or
advisory triangle targets. A valid legacy GLB is reported as **legacy**, not
as fully compliant. Corrupt GLBs are reported as **invalid**. The diagnostic
is read-only with respect to the source file. Texture budgets are scoped to
images referenced by the weapon's assigned material nodes, so orphan Blender
image datablocks retained from earlier imports cannot inflate a later asset's
budget report.

The default hard triangle ceiling is 45,000, allowing future detailed hero
rifles. Class guidance (rifle 30–45k, SMG 25–40k, shotgun 25–40k, pistol
18–28k) is advisory only. A lower count is a review note, never a reason to
add meaningless geometry. The original pack generator retains its own
18,000-triangle ceiling for compatibility with the current shipped assets.
The default GLB budget remains 8 MiB; texture dimensions are capped at 4,096 px,
with per-image and aggregate memory budgets.

### CI validation

The weapon-pipeline-compatibility GitHub Actions job runs the same smoke
test under both official Blender versions (4.2.23 and 5.3.1). It prints the
actual Blender version, imports the four modules, runs export/re-import and
all preview renders, then uploads each version's report and preview images.
The job runs on weapon-toolkit branches and pull requests. The general CI job
continues to run TypeScript checks, tests and the production build.

Do not use the legacy production generator to validate this foundation: it
writes the five production assets. The isolated smoke test and template
generator are safe for development and CI.


### Existing generator compatibility fix

The legacy generate_weapon_pack.py generator received one narrowly scoped
compatibility change: its export path now calls the shared export_glb() helper,
which explicitly enables animation and NLA export on both supported Blender
versions. Its validation path now calls reimport_and_validate(), which clears
stale in-memory Actions before checking the exported GLB. Geometry builders,
material assignments, production output paths, per-weapon budgets and existing
asset overwrite protections are unchanged. The generator remains importable
and continues to use the original facade helpers.
