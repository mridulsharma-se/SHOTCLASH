import { describe, expect, it } from "vitest";
import { WEAPONS, type WeaponId } from "../shared/gameConfig.js";
import { getWeaponAdsPosition, WEAPON_VIEWMODELS } from "../shared/weaponViewmodels.js";

const weaponIds = Object.keys(WEAPONS) as WeaponId[];

describe("SHOTCLASH weapon viewmodels", () => {
  it("defines a unique GLB and finite viewmodel tuning for all five weapons", () => {
    const paths = weaponIds.map((id) => WEAPON_VIEWMODELS[id].assetUrl);
    expect(weaponIds).toHaveLength(5);
    expect(new Set(paths).size).toBe(5);

    for (const id of weaponIds) {
      const spec = WEAPON_VIEWMODELS[id];
      expect(spec.assetUrl).toMatch(/^\/assets\/weapons\/shotclash_[a-z_]+\.glb$/);
      expect(spec.scale).toBeGreaterThan(0);
      expect([...spec.hipOffset, ...spec.adsTarget, ...spec.fallbackAdsOffset, ...spec.fallbackMuzzle]
        .every(Number.isFinite)).toBe(true);
      expect(spec.aimFov).toBeGreaterThanOrEqual(30);
      expect(spec.aimFov).toBeLessThan(76);
    }
  });

  it("aligns the imported ADS marker exactly with the configured camera-space target", () => {
    const marker: [number, number, number] = [0.12, 0.46, -0.18];

    for (const id of weaponIds) {
      const spec = WEAPON_VIEWMODELS[id];
      const offset = getWeaponAdsPosition(id, marker);
      const aligned = [
        offset[0] + marker[0] * spec.scale,
        offset[1] + marker[1] * spec.scale,
        offset[2] + marker[2] * spec.scale
      ];

      expect(aligned[0]).toBeCloseTo(spec.adsTarget[0], 8);
      expect(aligned[1]).toBeCloseTo(spec.adsTarget[1], 8);
      expect(aligned[2]).toBeCloseTo(spec.adsTarget[2], 8);
    }
  });

  it("uses the configured fallback ADS transform before a GLB finishes loading", () => {
    for (const id of weaponIds) {
      expect(getWeaponAdsPosition(id, null)).toEqual(WEAPON_VIEWMODELS[id].fallbackAdsOffset);
    }
  });

  it("keeps LONGSHOT 7 as the strongest visual zoom", () => {
    expect(WEAPON_VIEWMODELS.sniper.aimFov).toBe(38);
    for (const id of weaponIds.filter((weaponId) => weaponId !== "sniper")) {
      expect(WEAPON_VIEWMODELS[id].aimFov).toBeGreaterThan(WEAPON_VIEWMODELS.sniper.aimFov);
    }
  });
});
