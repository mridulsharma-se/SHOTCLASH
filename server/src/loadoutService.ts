import { createDefaultLoadout, getWeaponBuild, getWeaponStatsForBuild, validateLoadout, type PlayerLoadout } from "../../shared/loadouts.js";
import type { WeaponConfig, WeaponId } from "../../shared/gameConfig.js";

export interface ResolvedPlayerLoadout {
  loadout: PlayerLoadout;
  accepted: boolean;
  reason?: string;
}

/** The server owns the accepted representation; invalid client payloads never reach combat code. */
export function resolvePlayerLoadout(input: unknown): ResolvedPlayerLoadout {
  const result = validateLoadout(input);
  if (!result.valid) {
    return {
      loadout: createDefaultLoadout(),
      accepted: false,
      reason: result.reason
    };
  }
  return { loadout: result.loadout, accepted: true };
}

/** Returns authoritative, attachment-adjusted stats only for a weapon in the player's two slots. */
export function getLoadoutWeaponConfig(loadout: PlayerLoadout, weaponId: WeaponId): WeaponConfig | null {
  const build = getWeaponBuild(loadout, weaponId);
  return build ? getWeaponStatsForBuild(build) : null;
}
