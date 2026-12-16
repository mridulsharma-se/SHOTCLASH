# SHOTCLASH weapon GLB contract

This is the stable authoring/export interface between Blender weapon generators
and the Three.js first-person viewmodel loader. Any contract change must be
reflected in the shared validator, smoke test and runtime integration tests.

## Coordinate system and units

- Authoring units: metres.
- Blender authoring axis: Z-up.
- Weapon muzzle direction: Blender +Y.
- GLB export: glTF Y-up with Blender's glTF exporter Y-up conversion enabled.
- Runtime weapon forward: Three.js -Z.
- The GLB exporter maps Blender +Y weapon forward to glTF -Z.
- A clean Blender re-import must restore the authored Blender Z-up scene and
  the muzzle's positive-Y direction.
- SC_GRIP is the model reference origin. Its local translation beneath SC_ROOT
  must be zero. Do not repair incorrect source pivots in the client.

## Required hierarchy nodes

All required nodes are Blender Empty transforms, direct children of the
top-level SC_ROOT Empty. They are attachment transforms, not visible geometry.

| Node | Required | Meaning |
|---|---:|---|
| SC_ROOT | yes | Top-level weapon transform and animation root |
| SC_MUZZLE | yes | Muzzle flash / projectile visual attachment |
| SC_ADS | yes | Optical sightline alignment point |
| SC_EJECT | yes | Casing ejection reference |
| SC_GRIP | yes | First-person grip reference and model origin |

SC_MUZZLE must be forward of SC_GRIP along Blender +Y. SC_ADS must sit on the
optical sightline above the grip and remain laterally aligned to the weapon's
intended sight picture. SC_EJECT must sit at the ejection port. The markers
must remain independent of mesh geometry and independently addressable.

## Component hierarchy

Static geometry remains as separate mesh objects beneath SC_ROOT. This keeps
material assignments and source editing clean and avoids destructive joining.

Common named geometry/components include:

- SC_RECEIVER
- SC_BARREL
- SC_HANDGUARD
- SC_STOCK
- SC_OPTIC

Moving components must use their own Empty pivot parented directly to SC_ROOT,
with the moving mesh object(s) parented beneath that pivot. Never join a moving
component into the static receiver mesh.

Supported moving component pivots:

- SC_MAGAZINE
- SC_BOLT
- SC_SLIDE
- SC_PUMP
- SC_CHARGING_HANDLE
- SC_STOCK
- SC_TRIGGER
- SC_SAFETY

A generator may omit unused optional pivots. The original pack generator also
creates empty named placeholders; those are valid until a generator attaches
component geometry. Once geometry is attached, it must remain under its own
pivot. Component meshes must not be joined to unrelated static meshes.

## Animation clips

The exported GLB must expose these exact animation names:

- SC_Idle
- SC_Fire
- SC_Reload
- SC_Inspect

Each clip must contain actual keyframed animation channels and a non-zero
frame range. Empty actions, static actions and name-only NLA strips do not
satisfy the contract. Name each Blender Action and its NLA track/strip exactly
after the clip. Exporter settings must include animations and NLA strips.

Recommended channel ownership:

| Clip | Typical animated components |
|---|---|
| SC_Idle | SC_ROOT subtle idle sway |
| SC_Fire | SC_ROOT impulse and/or SC_BOLT |
| SC_Reload | SC_MAGAZINE plus SC_BOLT / SC_SLIDE / SC_PUMP as applicable |
| SC_Inspect | SC_ROOT and selected inspectable controls |

Do not animate authoritative gameplay state, damage, recoil balance or firing
logic in the asset. Runtime gameplay remains server-authoritative.

## Geometry, materials and budgets

New pipeline assets must pass strict validation after clean-scene GLB
re-import:

- Non-empty mesh topology, finite vertex positions and non-degenerate faces.
- No non-manifold edge shared by more than two faces.
- Finite, normalized polygon normals.
- Every mesh has a valid UV layer contained in the 0–1 tile.
- Every mesh has a node-based Principled PBR material assignment.
- All material references and embedded textures resolve.
- Required markers, component hierarchy and four animation clips validate.
- Bounding boxes are finite and non-degenerate.
- Blender and exported GLB coordinate orientation validate.

Default hard budgets:

| Budget | Limit |
|---|---:|
| Triangles per weapon | 45,000 |
| GLB file size | 8 MiB |
| Texture dimension | 4,096 px |
| Estimated per-image texture memory/payload | 16 MiB |
| Aggregate estimated texture memory/payload | 128 MiB |

Artist quality guidance is advisory, not a validator-imposed minimum:
rifles 30–45k triangles, SMGs 25–40k, shotguns 25–40k and pistols 18–28k.
A model below a suggested range receives a review warning; never add meaningless
geometry just to reach a number. Weapon-specific approved budgets may be passed
to the validator. The legacy five-weapon generator retains its existing
18,000-triangle ceiling until those assets are deliberately re-authored.

## GLB export and runtime

Use the Blender glTF 2.0 exporter with GLB format, selected weapon hierarchy,
applied modifiers, material export, Y-up conversion and animation/NLA export.
The shared pipeline dynamically filters optional operator properties to
support Blender 4.2.23 LTS and 5.3.1 without passing unsupported keyword args.

After export, parse the GLB header/chunks and glTF JSON, verify embedded buffers,
then clear the current Blender scene and stale Actions before re-importing the
GLB. Strict validation runs against the re-imported scene, not only the source
scene. The GLB JSON is also checked to ensure the muzzle maps to negative glTF Z.

Runtime configuration remains in shared/weaponViewmodels.ts. The existing
client/src/game/WeaponAssetLoader.ts loads the GLTF scene and retains its
fallback behaviour. Do not change GameEngine or runtime coordinate offsets to
compensate for an incorrectly authored GLB.

## Legacy assets

Existing production assets may predate this contract. They may have a single
mesh, lack SC_ROOT or attachment markers, and contain no named animation clips.
Use diagnose_legacy_glb(path) for a read-only diagnostic report. A valid old
GLB is classified as legacy with explicit warnings; a corrupt GLB is invalid.
Legacy diagnostics do not silently mark missing features as compliant and do
not rewrite or migrate any source file.

Only a strict report with classification pipeline-compliant is suitable for
newly generated pipeline assets. Do not overwrite existing production GLBs or
manifests during validation.

## Shared implementation

Use the shared modules rather than copying their implementation into generators:

- tools/blender/weapon_pipeline.py — compatibility facade, geometry helpers,
  UV generation, export, source save and manifest functions.
- tools/blender/weapon_materials.py — shared PBR material presets and texture maps.
- tools/blender/weapon_validation.py — GLB parsing, strict validation,
  clean-scene re-import, legacy diagnostics and SHA-256 reports.
- tools/blender/weapon_render.py — neutral studio lighting, four inspection
  angles, material close-up and first-person preview.

The copyable generator is tools/blender/examples/weapon_template.py. The
cross-version end-to-end fixture is tools/blender/tests/weapon_pipeline_smoke.py.
Run the smoke test under Blender 4.2.23 and 5.3.1 before accepting changes to
the shared contract.
