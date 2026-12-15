# SHOTCLASH asset credits

## Current assets

No third-party art, 3D models, textures, fonts, music or sound files are currently bundled. Local weapon, reload, hit-confirm and footstep effects are synthesized at runtime with the Web Audio API; remote gunfire uses HRTF panners. No imported sound files are bundled.

The following visuals are generated procedurally at runtime in `client/src/game/GameEngine.ts` and `client/src/game/IndustrialDressing.ts`:

- INDUSTRIAL-01 floor and wall color textures, seeded concrete relief/roughness maps, brushed-metal texture, central-cover trim, perimeter service pipes, control cabinets, extraction fans, cable trays, maintenance hoist, safety bands and aisle markings.
- CARGO-02 base and upper shipping-container geometry, paint variation, instanced corrugation and roof ribs, corner castings, paired door panels, locking rods, serial/weight stencils, loading-dock bumpers and overhead container-handling gear.
- Five moving practice targets and their stands.
- Procedural first-person fallback viewmodels for the VX-4 CARBINE, LONGSHOT 7, BREACH-12, VECTOR-9 and SIDEKICK. The matching original Blender GLB models are generated and validated by the weapon-pack pipeline below.
- Original rigged red/blue soldier characters with team-specific armour, helmet/visor, tactical gear and a skinned carried weapon. Remote players and offline AI bots share cached GLB templates, SkeletonUtils clones and independent AnimationMixers; procedural soldiers remain as load-failure fallbacks.

The new map textures, stencils, props, character geometry and materials are original project assets; no third-party material, model, texture or sound was introduced. Cargo upper-container tiers are intentional gameplay cover with matching Rapier colliders and shared server AABBs. All other new dressing is decorative and non-collidable. The character generator exports both team GLBs, re-imports them to validate the skeleton, weights, clips, materials, scale and weapon axis, and renders separate preview images. The character files are not considered complete until feature-branch CI succeeds and both previews are visually inspected.

## Future asset record format

For every external or generated asset added to the repository, record:

| Field | Required information |
|---|---|
| Asset | Repository path and in-game use |
| Creator | Artist, studio or generation pipeline |
| Source | Original URL or local generation script |
| Licence | Exact licence and any attribution requirements |
| Changes | Retopology, texture edits, rigging or other modifications |
| Dependencies | Blender version, add-ons, source files and export settings |

## Pipeline status

- Procedural Three.js geometry: retained as a load-failure fallback for remote players and offline bots.
- Blender Python weapon-pack exporter: original geometry for all five weapon classes is authored at `tools/blender/generate_weapon_pack.py`. Feature-branch CI provisions official Blender 4.2.23, exports the GLBs, re-imports them for axis/pivot/bounds/material/triangle validation, renders inspection previews and commits outputs only after the checks pass.
- Runtime weapon integration: `client/src/game/WeaponAssetLoader.ts` asynchronously caches GLTF scenes; `GameEngine` keeps the procedural fallback visible until the matching GLB and its `SC_MUZZLE` / `SC_ADS` nodes load successfully. Per-weapon ADS, recoil, muzzle flash and sniper zoom tuning is in `shared/weaponViewmodels.ts`.
- Blender Python character-pack exporter: `tools/blender/generate_character_pack.py` builds both team variants on a shared 19-bone skeleton and exports idle, walk, run and death clips. It re-imports each GLB and validates bones, armature modifiers, vertex-weight coverage, team material, model scale, weapon axis and animation names.
- Runtime character manager: `client/src/game/CharacterAssets.ts` caches one template per team, clones skinned meshes with `SkeletonUtils.clone()`, creates independent mixers/actions and releases per-instance skeletons plus shared template resources at the correct lifecycle boundaries. Remote players and offline AI bots use the same system.
- Blender is not installed in the current development container; feature-branch CI provisions official Blender 4.2.23 for reproducible generation and inspection.
- GLB/glTF production outputs: the five weapon models are already generated and integrated. The two character GLBs and their manifest remain pending the first successful character-generation step and visual inspection.
- External assets: none currently used.
- Runtime audio: original oscillator/noise synthesis in `client/src/game/GameAudio.ts`; no imported samples or third-party sound files.

Do not mark an asset as generated, licensed or integrated until its actual file and provenance have been checked.
