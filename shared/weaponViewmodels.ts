import type { WeaponId } from "./gameConfig.js";

export type WeaponVector3 = readonly [number, number, number];

export interface WeaponViewmodelSpec {
  assetUrl: string;
  scale: number;
  hipOffset: WeaponVector3;
  adsTarget: WeaponVector3;
  fallbackAdsOffset: WeaponVector3;
  fallbackMuzzle: WeaponVector3;
  aimFov: number;
  recoil: number;
  muzzleFlashMs: number;
  muzzleFlashScale: number;
  muzzleLightIntensity: number;
}

export const WEAPON_VIEWMODELS: Record<WeaponId, WeaponViewmodelSpec> = {
  assaultRifle: {
    assetUrl: "/assets/weapons/shotclash_assault_rifle.glb",
    scale: 0.82,
    hipOffset: [0.34, -0.31, -0.62],
    adsTarget: [0, 0, -0.64],
    fallbackAdsOffset: [0.025, -0.205, -0.53],
    fallbackMuzzle: [0, 0.015, -1.15],
    aimFov: 58,
    recoil: 0.055,
    muzzleFlashMs: 58,
    muzzleFlashScale: 0.9,
    muzzleLightIntensity: 3.8
  },
  sniper: {
    assetUrl: "/assets/weapons/shotclash_sniper.glb",
    scale: 0.7,
    hipOffset: [0.39, -0.34, -0.76],
    adsTarget: [0, 0, -0.72],
    fallbackAdsOffset: [0, -0.205, -0.64],
    fallbackMuzzle: [0, 0.015, -1.92],
    aimFov: 38,
    recoil: 0.13,
    muzzleFlashMs: 86,
    muzzleFlashScale: 1.35,
    muzzleLightIntensity: 5.2
  },
  shotgun: {
    assetUrl: "/assets/weapons/shotclash_shotgun.glb",
    scale: 0.84,
    hipOffset: [0.37, -0.33, -0.67],
    adsTarget: [0, 0, -0.66],
    fallbackAdsOffset: [0, -0.2, -0.57],
    fallbackMuzzle: [0, 0.025, -1.34],
    aimFov: 58,
    recoil: 0.11,
    muzzleFlashMs: 76,
    muzzleFlashScale: 1.25,
    muzzleLightIntensity: 4.8
  },
  smg: {
    assetUrl: "/assets/weapons/shotclash_smg.glb",
    // Vector-9's authored bounds are longer and taller than the other rifles;
    // normalize its first-person scale so the receiver and stock stay in frame.
    scale: 0.62,
    hipOffset: [0.31, -0.28, -0.6],
    adsTarget: [0, 0, -0.6],
    fallbackAdsOffset: [0, -0.18, -0.49],
    fallbackMuzzle: [0, 0.015, -0.96],
    aimFov: 58,
    recoil: 0.035,
    muzzleFlashMs: 48,
    muzzleFlashScale: 0.72,
    muzzleLightIntensity: 3.2
  },
  pistol: {
    assetUrl: "/assets/weapons/shotclash_pistol.glb",
    scale: 1,
    hipOffset: [0.36, -0.31, -0.48],
    adsTarget: [0, 0, -0.58],
    fallbackAdsOffset: [0, -0.17, -0.43],
    fallbackMuzzle: [0, 0.035, -0.82],
    aimFov: 58,
    recoil: 0.075,
    muzzleFlashMs: 56,
    muzzleFlashScale: 0.74,
    muzzleLightIntensity: 3.4
  }
};

export function getWeaponAdsPosition(
  weaponId: WeaponId,
  marker: WeaponVector3 | null
): [number, number, number] {
  const spec = WEAPON_VIEWMODELS[weaponId];
  if (!marker) return [...spec.fallbackAdsOffset];

  return [
    spec.adsTarget[0] - marker[0] * spec.scale,
    spec.adsTarget[1] - marker[1] * spec.scale,
    spec.adsTarget[2] - marker[2] * spec.scale
  ];
}
