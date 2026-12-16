# SHOTCLASH weapon GLB contract

This contract is the interface between Blender weapon generators and the Three.js first-person viewmodel loader. Changes are versioned and must be reflected in validation and runtime tests.

## Coordinate system

- Authoring units: metres.
- Blender authoring axis: Z-up.
- Weapon forward / muzzle direction: Blender +Y.
- Export: glTF Y-up (`export_yup=True`).
- Runtime forward: Three.js -Z.
- `SC_GRIP` is the origin/pivot and must have zero local translation beneath `SC_ROOT`.
- Do not apply client-side orientation or origin correction to compensate for incorrect authoring.

## Required hierarchy nodes

| Node | Required | Meaning |
|---|---:|---|
| `SC_ROOT` | yes | Top-level weapon transform and animation root |
| `SC_MUZZLE` | yes | Muzzle flash / projectile visual attachment |
| `SC_ADS` | yes | Sight alignment point |
| `SC_EJECT` | yes | Casing ejection reference |
| `SC_GRIP` | yes | First-person support-hand pivot; model origin |

All marker nodes are empties, parented directly to `SC_ROOT`. Markers are transforms only, not visible geometry. `SC_MUZZLE` must be forward of the grip along +Y in Blender; `SC_ADS` must sit on the optical sightline; `SC_EJECT` must be on the ejection side.

## Optional moving components

Generators may create any of the following named pivots:

`SC_MAGAZINE`, `SC_BOLT`, `SC_SLIDE`, `SC_PUMP`, `SC_CHARGING_HANDLE`, `SC_STOCK`, `SC_TRIGGER`, `SC_SAFETY`.

Each moving subassembly must remain a separate object hierarchy with its own correctly placed pivot and independent animation channels. Do not join moving geometry into the receiver/static mesh. A component pivot may be an Empty parent with one or more mesh children. Static meshes may remain separate for material and source-editing reasons.

## Animation clips

The exported GLB must expose these exact clip names:

- `SC_Idle`
- `SC_Fire`
- `SC_Reload`
- `SC_Inspect`

Each clip must contain at least one valid animation channel and a non-zero frame range. Prefer component-local transforms: idle sway on the root, fire impulse on the root/bolt, reload on magazine plus bolt/slide/pump, inspect on root and selected controls. Do not animate gameplay state, weapon damage or authoritative firing logic in the asset.

## Budgets and validation

Default pipeline limits (override only with an approved weapon-specific reason):

- 18,000 triangles per weapon.
- 8 MiB GLB file size.
- 4,096 px maximum texture dimension.
- 16 MiB maximum packed texture payload per image.
- Every mesh has non-empty topology, valid finite vertex positions and a UV map in the 0–1 tile.
- No edge may be shared by more than two faces.
- Re-import in a clean Blender scene before the manifest is written.
- Manifest records stable SHA-256, file size, mesh count, triangle count, marker names and clip names. Do not include wall-clock timestamps in deterministic manifests.

## Export and runtime

GLB contains embedded materials/textures and all required nodes and clips. Export with Blender's glTF 2.0 exporter, then import into a clean scene and run the same validators. Runtime configuration (scale, hip offset, ADS target, recoil and FOV) remains in `shared/weaponViewmodels.ts`; this contract does not change gameplay balance or server authority.
