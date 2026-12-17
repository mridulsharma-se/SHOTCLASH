import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import type { WeaponId } from "../../../shared/gameConfig.js";
import { WEAPON_VIEWMODELS } from "../../../shared/weaponViewmodels.js";

export interface WeaponModelInstance {
  /** Cloned scene root. Geometry and materials remain shared with the cached GLTF template. */
  readonly root: THREE.Group;
  /** Immutable animation clips from the source GLTF, bound by a per-instance mixer. */
  readonly animations: readonly THREE.AnimationClip[];
}

const loader = new GLTFLoader();
const assetCache = new Map<WeaponId, Promise<GLTF>>();

function getCachedWeaponAsset(weaponId: WeaponId): Promise<GLTF> {
  const cached = assetCache.get(weaponId);
  if (cached) return cached;

  const assetUrl = WEAPON_VIEWMODELS[weaponId].assetUrl;
  const pending = new Promise<GLTF>((resolve, reject) => {
    loader.load(
      assetUrl,
      (gltf) => resolve(gltf),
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

/** Return an instance clone plus the source GLTF clips; cached geometry stays shared. */
export async function loadWeaponModel(weaponId: WeaponId): Promise<WeaponModelInstance> {
  const source = await getCachedWeaponAsset(weaponId);
  return {
    root: source.scene.clone(true),
    animations: source.animations
  };
}

/** Begin loading the full pack in the background; callers never wait on startup. */
export function preloadWeaponAssets(): void {
  const weaponIds = Object.keys(WEAPON_VIEWMODELS) as WeaponId[];
  for (const weaponId of weaponIds) {
    void getCachedWeaponAsset(weaponId).catch(() => undefined);
  }
}
