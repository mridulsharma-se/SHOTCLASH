import { WEAPONS, type WeaponConfig, type WeaponId } from "./gameConfig.js";

export type WeaponSlot = "primary" | "secondary";
export type AttachmentSlot = "optic" | "barrel" | "grip" | "magazine";
export type WeaponStatKey = "damage" | "fireIntervalMs" | "magazine" | "reloadMs" | "range" | "spread";
export type WeaponStatModifiers = Partial<Record<WeaponStatKey, number>>;

export interface AttachmentDefinition {
  id: string;
  name: string;
  slot: AttachmentSlot;
  description: string;
  compatibleWeapons: readonly WeaponId[];
  modifiers: WeaponStatModifiers;
}

export const ATTACHMENT_SLOTS: readonly AttachmentSlot[] = ["optic", "barrel", "grip", "magazine"];
export const WEAPON_IDS = Object.keys(WEAPONS) as WeaponId[];

/**
 * Every attachment trades one combat advantage for a measurable drawback.
 * Modifiers are multipliers applied by the shared resolver on both client and server.
 */
export const ATTACHMENTS = [
  {
    id: "optic_reflex", name: "RFX-1 Reflex", slot: "optic",
    description: "Fast, open sight picture. Slightly tighter spread at the cost of a little reach.",
    compatibleWeapons: ["assaultRifle", "sniper", "shotgun", "smg", "pistol"],
    modifiers: { spread: 0.94, range: 0.97, fireIntervalMs: 1.02 }
  },
  {
    id: "optic_holo", name: "Holo-2", slot: "optic",
    description: "A clearer reticle with a slower sight picture and a small magazine trade-off.",
    compatibleWeapons: ["assaultRifle", "sniper", "shotgun", "smg", "pistol"],
    modifiers: { spread: 0.9, fireIntervalMs: 1.06, magazine: 0.97 }
  },
  {
    id: "optic_3x", name: "ACOG 3×", slot: "optic",
    description: "Precision glass for deliberate shots; slower cadence and a slightly smaller load.",
    compatibleWeapons: ["assaultRifle", "sniper"],
    modifiers: { spread: 0.78, range: 1.12, fireIntervalMs: 1.12, magazine: 0.95 }
  },
  {
    id: "barrel_compensator", name: "Compensator", slot: "barrel",
    description: "Controls spread during sustained fire but gives up a little effective range.",
    compatibleWeapons: ["assaultRifle", "shotgun", "smg"],
    modifiers: { spread: 0.82, range: 0.93, fireIntervalMs: 1.03 }
  },
  {
    id: "barrel_suppressor", name: "Suppressor", slot: "barrel",
    description: "A damped firing profile with tighter spread, traded for lower damage, shorter reach and a slower cycle.",
    compatibleWeapons: ["assaultRifle", "sniper", "shotgun", "smg", "pistol"],
    modifiers: { damage: 0.96, range: 0.9, spread: 0.92, fireIntervalMs: 1.04 }
  },
  {
    id: "barrel_long", name: "Extended Barrel", slot: "barrel",
    description: "Adds effective reach but makes the weapon slower and less stable to handle.",
    compatibleWeapons: ["assaultRifle", "sniper", "pistol"],
    modifiers: { range: 1.12, fireIntervalMs: 1.06, spread: 1.04 }
  },
  {
    id: "grip_vertical", name: "Vertical Grip", slot: "grip",
    description: "Steadier follow-up shots, with a little extra weight during reloads.",
    compatibleWeapons: ["assaultRifle", "shotgun", "smg"],
    modifiers: { spread: 0.86, reloadMs: 1.08 }
  },
  {
    id: "grip_angled", name: "Angled Grip", slot: "grip",
    description: "Quicker cycling for aggressive pushes, trading away shot consistency.",
    compatibleWeapons: ["assaultRifle", "pistol", "smg"],
    modifiers: { fireIntervalMs: 0.96, spread: 1.08, range: 0.96 }
  },
  {
    id: "grip_light", name: "Lightweight Grip", slot: "grip",
    description: "Faster reload handling with a little less stability and a smaller reserve.",
    compatibleWeapons: ["assaultRifle", "sniper", "shotgun", "smg", "pistol"],
    modifiers: { reloadMs: 0.88, spread: 1.1, magazine: 0.96 }
  },
  {
    id: "mag_extended", name: "Extended Magazine", slot: "magazine",
    description: "More rounds between reloads, but a heavier magazine takes longer to service.",
    compatibleWeapons: ["assaultRifle", "sniper", "shotgun", "smg", "pistol"],
    modifiers: { magazine: 1.25, reloadMs: 1.2, spread: 1.02 }
  },
  {
    id: "mag_quick", name: "Quick-Change Magazine", slot: "magazine",
    description: "A smaller magazine that can be changed quickly; handling is slightly less stable.",
    compatibleWeapons: ["assaultRifle", "sniper", "shotgun", "smg", "pistol"],
    modifiers: { magazine: 0.82, reloadMs: 0.76, spread: 1.03 }
  },
  {
    id: "mag_balanced", name: "Balanced Magazine", slot: "magazine",
    description: "A modest capacity increase with a small ammunition feed penalty.",
    compatibleWeapons: ["assaultRifle", "sniper", "shotgun", "smg", "pistol"],
    modifiers: { magazine: 1.08, reloadMs: 1.08, damage: 0.98 }
  }
] as const satisfies readonly AttachmentDefinition[];

export type AttachmentId = typeof ATTACHMENTS[number]["id"];

export interface WeaponBuild {
  weaponId: WeaponId;
  attachments: Partial<Record<AttachmentSlot, AttachmentId>>;
}

export interface PlayerLoadout {
  primary: WeaponBuild;
  secondary: WeaponBuild;
}

export type LoadoutValidationResult =
  | { valid: true; loadout: PlayerLoadout }
  | { valid: false; reason: string };

export const DEFAULT_LOADOUT: PlayerLoadout = {
  primary: { weaponId: "assaultRifle", attachments: {} },
  secondary: { weaponId: "pistol", attachments: {} }
};

export function createDefaultLoadout(): PlayerLoadout {
  return {
    primary: { weaponId: DEFAULT_LOADOUT.primary.weaponId, attachments: {} },
    secondary: { weaponId: DEFAULT_LOADOUT.secondary.weaponId, attachments: {} }
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWeaponCompatible(attachment: AttachmentDefinition, weaponId: WeaponId): boolean {
  return (attachment.compatibleWeapons as readonly WeaponId[]).includes(weaponId);
}

function parseBuild(value: unknown, label: string): { build?: WeaponBuild; reason?: string } {
  if (!isRecord(value)) return { reason: `${label} weapon build is missing or malformed.` };
  if (Object.keys(value).some((key) => key !== "weaponId" && key !== "attachments")) {
    return { reason: `${label} weapon build contains unsupported fields.` };
  }

  const weaponId = value.weaponId;
  if (typeof weaponId !== "string" || !Object.prototype.hasOwnProperty.call(WEAPONS, weaponId)) {
    return { reason: `${label} weapon is not one of the five supported weapon classes.` };
  }

  const rawAttachments = value.attachments === undefined ? {} : value.attachments;
  if (!isRecord(rawAttachments)) return { reason: `${label} attachments must be an object.` };
  if (Object.keys(rawAttachments).some((key) => !ATTACHMENT_SLOTS.includes(key as AttachmentSlot))) {
    return { reason: `${label} contains an unsupported attachment slot.` };
  }

  const attachments: Partial<Record<AttachmentSlot, AttachmentId>> = {};
  for (const slot of ATTACHMENT_SLOTS) {
    const rawId = rawAttachments[slot];
    if (rawId === undefined || rawId === null || rawId === "") continue;
    if (typeof rawId !== "string") return { reason: `${label} has an invalid ${slot} attachment.` };
    const definition = ATTACHMENTS.find((attachment) => attachment.id === rawId);
    if (!definition) return { reason: `${label} contains an unknown attachment.` };
    if (definition.slot !== slot) return { reason: `${definition.name} cannot be installed in the ${slot} slot.` };
    if (!isWeaponCompatible(definition, weaponId as WeaponId)) {
      return { reason: `${definition.name} is not compatible with ${WEAPONS[weaponId as WeaponId].label}.` };
    }
    attachments[slot] = definition.id as AttachmentId;
  }

  return { build: { weaponId: weaponId as WeaponId, attachments } };
}

/** Strictly validates a complete two-weapon loadout. Missing legacy payloads use the safe default. */
export function validateLoadout(input: unknown): LoadoutValidationResult {
  if (input === undefined || input === null) return { valid: true, loadout: createDefaultLoadout() };
  if (!isRecord(input)) return { valid: false, reason: "Loadout must be an object." };
  if (Object.keys(input).some((key) => key !== "primary" && key !== "secondary")) {
    return { valid: false, reason: "Loadout contains unsupported fields." };
  }

  const primary = parseBuild(input.primary, "Primary");
  if (!primary.build) return { valid: false, reason: primary.reason ?? "Primary weapon is invalid." };
  const secondary = parseBuild(input.secondary, "Secondary");
  if (!secondary.build) return { valid: false, reason: secondary.reason ?? "Secondary weapon is invalid." };
  if (primary.build.weaponId === secondary.build.weaponId) {
    return { valid: false, reason: "Primary and secondary weapons must be different." };
  }

  return {
    valid: true,
    loadout: { primary: primary.build, secondary: secondary.build }
  };
}

export function getWeaponBuild(loadout: PlayerLoadout, weaponId: WeaponId): WeaponBuild | null {
  if (loadout.primary.weaponId === weaponId) return loadout.primary;
  if (loadout.secondary.weaponId === weaponId) return loadout.secondary;
  return null;
}

export function isWeaponInLoadout(loadout: PlayerLoadout, weaponId: WeaponId): boolean {
  return getWeaponBuild(loadout, weaponId) !== null;
}

export function getAttachmentById(id: AttachmentId): AttachmentDefinition | undefined {
  return ATTACHMENTS.find((attachment) => attachment.id === id);
}

export function getCompatibleAttachments(slot: AttachmentSlot, weaponId: WeaponId): readonly AttachmentDefinition[] {
  return ATTACHMENTS.filter((attachment) => attachment.slot === slot && isWeaponCompatible(attachment, weaponId));
}

export function getWeaponStatsForBuild(build: WeaponBuild): WeaponConfig {
  const base = WEAPONS[build.weaponId];
  const multipliers: Record<WeaponStatKey, number> = {
    damage: 1,
    fireIntervalMs: 1,
    magazine: 1,
    reloadMs: 1,
    range: 1,
    spread: 1
  };

  for (const slot of ATTACHMENT_SLOTS) {
    const id = build.attachments[slot];
    if (!id) continue;
    const attachment = getAttachmentById(id);
    if (!attachment || attachment.slot !== slot || !isWeaponCompatible(attachment, build.weaponId)) continue;
    for (const key of Object.keys(attachment.modifiers) as WeaponStatKey[]) {
      multipliers[key] *= attachment.modifiers[key] ?? 1;
    }
  }

  return {
    ...base,
    damage: Math.max(1, Math.round(base.damage * multipliers.damage)),
    fireIntervalMs: Math.max(30, Math.round(base.fireIntervalMs * multipliers.fireIntervalMs)),
    magazine: Math.max(1, Math.round(base.magazine * multipliers.magazine)),
    reloadMs: Math.max(250, Math.round(base.reloadMs * multipliers.reloadMs)),
    range: Math.max(5, Math.round(base.range * multipliers.range)),
    spread: Math.max(0.0005, Math.min(0.3, Number((base.spread * multipliers.spread).toFixed(6))))
  };
}

export function getWeaponStats(loadout: PlayerLoadout, weaponId: WeaponId): WeaponConfig {
  const build = getWeaponBuild(loadout, weaponId);
  return build ? getWeaponStatsForBuild(build) : WEAPONS[weaponId];
}

export function getLoadoutAttachmentCount(loadout: PlayerLoadout): number {
  return ATTACHMENT_SLOTS.reduce((total, slot) => {
    return total + Number(Boolean(loadout.primary.attachments[slot])) + Number(Boolean(loadout.secondary.attachments[slot]));
  }, 0);
}
