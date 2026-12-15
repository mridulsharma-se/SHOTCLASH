# SHOTCLASH weapon loadouts

## Model

The shared `shared/loadouts.ts` module defines the two weapon slots, four attachment slots, compatibility catalog, strict payload validation and deterministic stat resolver. It is imported by both the browser and Colyseus server so previewed values and authoritative combat values use the same rules.

A loadout contains one primary and one secondary weapon. Both slots use the existing five classes: assault rifle, sniper, shotgun, SMG and pistol. A weapon cannot occupy both slots. Each weapon build can install at most one optic, barrel, grip and magazine.

## Attachment balance

Attachments are sidegrades, not progression power upgrades. Each catalog entry contains at least one multiplier below 1 and one above 1. Examples:

- Reflex optic: slightly tighter spread, with a small range and cadence cost.
- 3× optic: better precision and range, but slower cadence and reduced magazine capacity; compatible only with assault rifles and snipers.
- Compensator: tighter spread, but less range and a slower firing cycle.
- Suppressor: tighter spread, traded for lower damage, shorter range and a slower cadence.
- Vertical grip: tighter spread, with slower reloads.
- Angled grip: faster cycling, but wider spread and slightly less range.
- Extended magazine: more rounds, but slower reloads.
- Quick-change magazine: faster reloads, but fewer rounds and a small spread penalty.

No attachment is priced or gated by weapon rarity. The server applies the same deterministic stat calculation as the preview and never accepts client-supplied stat values.

## Network authority

The client sends only the selected weapon IDs and attachment IDs in the Colyseus join options. `server/src/loadoutService.ts` validates the complete payload against the shared catalog and compatibility matrix. Malformed payloads are replaced with the safe default loadout and reported to the joining client.

The server stores the accepted loadout in its private session map and publishes a read-only JSON summary plus the primary/secondary IDs through player state. Weapon switching is restricted to those two IDs. Fire cadence, damage, spread, range, magazine capacity, reload duration and respawn ammunition are resolved server-side from the accepted build.

## Browser experience

The lobby armory provides weapon selection, four attachment selectors per weapon, a schematic weapon preview, base-versus-build stat comparison and up to six local presets. The active lobby selection is persisted locally and submitted for server validation when the player joins a match. In-game keys 1 and 2 select the primary and secondary weapons.
