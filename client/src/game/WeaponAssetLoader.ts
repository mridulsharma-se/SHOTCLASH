import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { WeaponId } from "../../../shared/gameConfig.js";
import { WEAPON_VIEWMODELS } from "../../../shared/weaponViewmodels.js";

const loader = new GLTFLoader();
const assetCache = new Map<WeaponId, Promise<THREE.Group>>();

function getCachedWeaponAsset(weaponId: WeaponId): Promise<THREE.Group> {
  const cached = assetCache.get(weaponId);
  if (cached) return cached;

  const assetUrl = WEAPON_VIEWMODELS[weaponId].assetUrl;
  const pending = new Promise<THREE.Group>((resolve, reject) => {
    loader.load(
      assetUrl,
      (gltf) => resolve(gltf.scene),
      undefined,
      (error) => reject(error)
    );
  });

  assetCache.set(weaponId, pending);
  void pending.catch(() => {
    if (assetCache.get(weaponId) === pending) assetCache.delete(weaponId);
  });
  return pending;
}

/** Return an instance clone while retaining shared, cached geometry and materials. */
export async function loadWeaponModel(weaponId: WeaponId): Promise<THREE.Group> {
  const source = await getCachedWeaponAsset(weaponId);
  return source.clone(true);
}

/** Begin loading the full pack in the background; callers never wait on startup. */
export function preloadWeaponAssets(): void {
  const weaponIds = Object.keys(WEAPON_VIEWMODELS) as WeaponId[];
  for (const weaponId of weaponIds) {
    void getCachedWeaponAsset(weaponId).catch(() => undefined);
  }
}
