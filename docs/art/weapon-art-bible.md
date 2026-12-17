# SHOTCLASH weapon art bible

## Visual target

Semi-realistic tactical FPS hardware: believable industrial design, readable silhouettes, restrained surface detail and clean first-person readability. Weapons should feel manufactured rather than ornamental. Avoid sci-fi greebles, oversized warning labels, excessive orange, mirror-like metal and noisy micro-detail that disappears at gameplay scale.

## Material language

| Material | Use | Surface response |
|---|---|---|
| Graphite alloy | Receivers, rails, suppressors, structural housings | Dark cool graphite, medium-high metalness, satin roughness |
| Brushed steel | Barrel hardware, pins, controls, exposed machined edges | Dark neutral steel, directional/brushed appearance, controlled highlights |
| Reinforced polymer | Handguards, stocks, magazines, optic housings | Near-black charcoal, low metalness, visibly rougher than metal |
| Dark rubber | Butt pads, grip inserts, contact surfaces | Deep neutral black, high roughness, broad soft highlights |
| Optical glass | Scope and reflex lenses | Subtle blue/teal tint, high transmission, low roughness; keep sight picture legible |
| Signal orange | Safety witness marks, selected controls, small identifiers | Muted industrial orange, used sparingly as a functional accent |

Use the shared constructors in `tools/blender/weapon_materials.py`; do not create near-duplicate palette materials in each generator. New materials require a documented visual reason and must remain readable under neutral studio lighting.

## Geometry and detail

- Prioritize silhouette, receiver/handguard transitions, stock/grip ergonomics and sightline clarity.
- Use real bevel geometry/modifiers on hard edges; weighted normals on machined surfaces.
- Keep screws, seams, vents and rails at a scale visible in a 960–1200 px inspection render and in the first-person camera.
- Use separate objects and pivots for any moving assembly. Never join magazine, bolt, slide, pump, charging handle, stock, trigger or safety geometry into the static receiver mesh.
- Avoid paper-thin surfaces, coplanar overlays and floating details. Check intersections from all four inspection angles.
- UVs must be finite and contained in the 0–1 tile. Prefer consistent texel density; avoid unnecessary unique texture maps when embedded materials suffice.

## Scale and orientation

Author in metres, Blender Z-up. Weapon forward is Blender +Y. Keep `SC_GRIP` at the model origin. Export GLB with Y-up conversion enabled; Three.js receives the weapon forward along -Z. Never compensate for a bad source pivot by rotating or re-centering in the client.

## Review checklist

1. Silhouette reads at gameplay scale and is distinct from the other weapon classes.
2. Four views (front, side, top, three-quarter) show no major intersections or accidental asymmetry.
3. Material response remains distinct under neutral studio lighting.
4. Sight glass does not obscure the reticle; orange accents are restrained.
5. Required markers and moving-component pivots are present and named exactly.
6. Animation channels remain independent; static receiver geometry is not animated accidentally.
7. UV, topology, texture, triangle and file-size budgets pass after GLB re-import.
8. Editable `.blend`, GLB, deterministic manifest and SHA-256 entry are retained together.
