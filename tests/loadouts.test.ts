import { describe, expect, it } from "vitest";
import {
  ATTACHMENTS,
  DEFAULT_LOADOUT,
  getCompatibleAttachments,
  getWeaponBuild,
  getWeaponStatsForBuild,
  validateLoadout,
  type PlayerLoadout
} from "../shared/loadouts.js";
import { WEAPONS } from "../shared/gameConfig.js";
import { getLoadoutWeaponConfig, resolvePlayerLoadout } from "../server/src/loadoutService.js";

describe("typed weapon loadouts", () => {
  it("accepts the safe default and returns an independent copy", () => {
    const result = validateLoadout(DEFAULT_LOADOUT);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    expect(result.loadout.primary.weaponId).toBe("assaultRifle");
    expect(result.loadout.secondary.weaponId).toBe("pistol");
    result.loadout.primary.attachments.optic = "optic_reflex";
    expect(DEFAULT_LOADOUT.primary.attachments.optic).toBeUndefined();
  });

  it("rejects client-supplied stat overrides instead of trusting calculated values", () => {
    const topLevelOverride = { ...DEFAULT_LOADOUT, damage: 999 };
    const weaponOverride = {
      primary: { ...DEFAULT_LOADOUT.primary, damage: 999 },
      secondary: DEFAULT_LOADOUT.secondary
    };
    expect(validateLoadout(topLevelOverride).valid).toBe(false);
    expect(validateLoadout(weaponOverride).valid).toBe(false);
  });

  it("rejects duplicate weapon slots and unknown weapon classes", () => {
    const duplicate = validateLoadout({
      primary: { weaponId: "assaultRifle", attachments: {} },
      secondary: { weaponId: "assaultRifle", attachments: {} }
    });
    expect(duplicate.valid).toBe(false);
    expect(validateLoadout({
      primary: { weaponId: "railgun", attachments: {} },
      secondary: { weaponId: "pistol", attachments: {} }
    }).valid).toBe(false);
  });

  it("rejects unknown, misplaced and weapon-incompatible attachments", () => {
    const invalidSlot = validateLoadout({
      primary: { weaponId: "assaultRifle", attachments: { barrel: "optic_reflex" } },
      secondary: { weaponId: "pistol", attachments: {} }
    });
    const incompatible = validateLoadout({
      primary: { weaponId: "shotgun", attachments: { optic: "optic_3x" } },
      secondary: { weaponId: "pistol", attachments: {} }
    });
    const unknown = validateLoadout({
      primary: { weaponId: "assaultRifle", attachments: { grip: "future_grip" } },
      secondary: { weaponId: "pistol", attachments: {} }
    });
    expect(invalidSlot.valid).toBe(false);
    expect(incompatible.valid).toBe(false);
    expect(unknown.valid).toBe(false);
  });

  it("offers only compatible attachments for each weapon and slot", () => {
    expect(getCompatibleAttachments("optic", "shotgun").some((item) => item.id === "optic_3x")).toBe(false);
    expect(getCompatibleAttachments("optic", "sniper").some((item) => item.id === "optic_3x")).toBe(true);
    expect(getCompatibleAttachments("grip", "pistol").some((item) => item.id === "grip_vertical")).toBe(false);
  });

  it("keeps every attachment a sidegrade with at least one real benefit and one real cost", () => {
    const isBenefit = (key: string, value: number): boolean => {
      if (key === "fireIntervalMs" || key === "reloadMs" || key === "spread") return value < 1;
      return value > 1;
    };
    for (const attachment of ATTACHMENTS) {
      const modifiers = Object.entries(attachment.modifiers);
      expect(modifiers.some(([key, value]) => isBenefit(key, value as number)), attachment.id + " should improve a stat").toBe(true);
      expect(modifiers.some(([key, value]) => !isBenefit(key, value as number)), attachment.id + " should carry a cost").toBe(true);
    }
  });

  it("calculates attachment-adjusted stats without mutating the shared weapon catalog", () => {
    const build: PlayerLoadout["primary"] = {
      weaponId: "assaultRifle",
      attachments: { optic: "optic_reflex", magazine: "mag_extended" }
    };
    const stats = getWeaponStatsForBuild(build);
    expect(stats.magazine).toBeGreaterThan(WEAPONS.assaultRifle.magazine);
    expect(stats.reloadMs).toBeGreaterThan(WEAPONS.assaultRifle.reloadMs);
    expect(stats.spread).toBeLessThan(WEAPONS.assaultRifle.spread);
    expect(WEAPONS.assaultRifle.magazine).toBe(30);
    expect(getWeaponBuild({ primary: build, secondary: { weaponId: "pistol", attachments: {} } }, "assaultRifle")).toBe(build);
  });

  it("server resolver falls back on malformed payloads and only resolves selected weapons", () => {
    const invalid = resolvePlayerLoadout({
      primary: { weaponId: "sniper", attachments: { optic: "optic_3x" } },
      secondary: { weaponId: "sniper", attachments: {} }
    });
    expect(invalid.accepted).toBe(false);
    expect(invalid.loadout.primary.weaponId).toBe("assaultRifle");

    const accepted = resolvePlayerLoadout({
      primary: { weaponId: "assaultRifle", attachments: { optic: "optic_reflex" } },
      secondary: { weaponId: "sniper", attachments: { optic: "optic_3x" } }
    });
    expect(accepted.accepted).toBe(true);
    expect(getLoadoutWeaponConfig(accepted.loadout, "sniper")?.spread).toBeLessThan(WEAPONS.sniper.spread);
    expect(getLoadoutWeaponConfig(accepted.loadout, "pistol")).toBeNull();
  });

  it("composes compatible attachments across both weapon slots", () => {
    const result = validateLoadout({
      primary: {
        weaponId: "assaultRifle",
        attachments: { optic: "optic_reflex", barrel: "barrel_compensator", grip: "grip_vertical", magazine: "mag_extended" }
      },
      secondary: {
        weaponId: "pistol",
        attachments: { optic: "optic_holo", barrel: "barrel_suppressor", grip: "grip_light", magazine: "mag_quick" }
      }
    });
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    const primary = getWeaponStatsForBuild(result.loadout.primary);
    const secondary = getWeaponStatsForBuild(result.loadout.secondary);
    expect(primary.magazine).toBeGreaterThan(WEAPONS.assaultRifle.magazine);
    expect(primary.spread).toBeLessThan(WEAPONS.assaultRifle.spread);
    expect(secondary.magazine).toBeLessThan(WEAPONS.pistol.magazine);
    expect(secondary.reloadMs).toBeLessThan(WEAPONS.pistol.reloadMs);
  });

  it("keeps all computed stats finite across compatible attachment combinations", () => {
    for (const attachment of ATTACHMENTS) {
      for (const weaponId of attachment.compatibleWeapons) {
        const stats = getWeaponStatsForBuild({
          weaponId,
          attachments: { [attachment.slot]: attachment.id }
        });
        for (const key of ["damage", "fireIntervalMs", "magazine", "reloadMs", "range", "spread"] as const) {
          expect(Number.isFinite(stats[key]), attachment.id + " / " + weaponId + " / " + key).toBe(true);
          expect(stats[key]).toBeGreaterThan(0);
        }
      }
    }
  });
});
