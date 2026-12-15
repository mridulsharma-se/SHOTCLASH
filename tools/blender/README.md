# SHOTCLASH Blender asset pipeline

The weapon pack is built from original procedural Blender geometry. No third-party weapon meshes, textures or paid asset packs are used.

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

The separate `generate_character_pack.py` script remains an independent, not-yet-integrated character pipeline. This weapon task does not modify or regenerate character assets.
