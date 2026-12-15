# SHOTCLASH asset credits

## Current assets

No third-party art, 3D models, textures, fonts, music or sound files are currently bundled. Local weapon, reload, hit-confirm and footstep effects are synthesized at runtime with the Web Audio API; remote gunfire uses HRTF panners. No imported sound files are bundled.

The following visuals are generated procedurally at runtime in `client/src/game/GameEngine.ts` and `client/src/game/IndustrialDressing.ts`:

- INDUSTRIAL-01 floor and wall color textures, seeded concrete relief/roughness maps, brushed-metal texture, central-cover trim, perimeter service pipes, control cabinets, extraction fans, cable trays, maintenance hoist, safety bands and aisle markings.
- CARGO-02 base and upper shipping-container geometry, paint variation, instanced corrugation and roof ribs, corner castings, paired door panels, locking rods, serial/weight stencils, loading-dock bumpers and overhead container-handling gear.
- Five moving practice targets and their stands.
- First-person weapon viewmodels for the VX-4 CARBINE, LONGSHOT 7, BREACH-12, VECTOR-9 and SIDEKICK.
- Modular stylized remote-player characters with team-colored armour, helmet/visor, carried weapon silhouette and procedural limb swing.

The new map textures, stencils, props and geometry are original procedural project assets; no third-party material, model, texture or sound was introduced. Cargo upper-container tiers are intentional gameplay cover with matching Rapier colliders and shared server AABBs. All other new dressing is decorative and non-collidable. The Blender character exporter is authored but its rigged GLB outputs have not yet been generated or visually inspected.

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

- Procedural Three.js geometry: currently used in the game.
- Blender Python weapon-pack export script: authored at `tools/blender/generate_weapon_pack.py`, not yet executed.
- Blender Python rigged red/blue character exporter: authored at `tools/blender/generate_character_pack.py`, not yet executed.
- Blender is not installed in the current development environment; no generated GLB files are claimed to exist.
- GLB/glTF production assets: not yet generated or integrated.
- External assets: none currently used.
- Runtime audio: original oscillator/noise synthesis in `client/src/game/GameAudio.ts`; no imported samples or third-party sound files.

Do not mark an asset as generated, licensed or integrated until its actual file and provenance have been checked.
