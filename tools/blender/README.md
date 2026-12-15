# Blender weapon asset pipeline

This repository includes original procedural Blender scripts for exporting five low-poly weapon viewmodels and rigged, animated red/blue soldier characters as GLB files.

## Requirements

- Blender 4.2 or newer with the built-in glTF 2.0 exporter enabled.
- Run from the repository root.

## Generate the weapon pack

```bash
blender --background --python tools/blender/generate_weapon_pack.py -- --output client/public/assets/weapons
```

Expected outputs after the script is actually run:

- `shotclash_assault_rifle.glb`
- `shotclash_sniper.glb`
- `shotclash_shotgun.glb`
- `shotclash_smg.glb`
- `shotclash_pistol.glb`
- `manifest.json`

## Before integrating

1. Open each GLB in Blender or a glTF viewer and check scale, orientation, materials and muzzle direction.
2. Check that the muzzle points along the intended game-forward axis.
3. Compare each model's grip and sight placement against the first-person camera.
4. Optimize mesh counts and ensure all materials are embedded.
5. Record the generated files and script version in `ASSET_CREDITS.md`.
6. Only then replace the procedural Three.js viewmodel with a GLTFLoader asset.

## Generate the rigged character pack

```bash
blender --background --python tools/blender/generate_character_pack.py -- --output client/public/assets/characters
```

Expected character outputs after running:

- `shotclash_soldier_red.glb`
- `shotclash_soldier_blue.glb`
- `manifest.json`

Each character has a named skeleton and a looping walk-cycle action. Inspect skin weights, weapon grip, forward axis, animation playback and export scale before integrating the GLBs with GLTFLoader.

Both scripts are authored but have **not** been executed in the current environment because Blender is not installed. No GLB output is claimed to exist yet.
