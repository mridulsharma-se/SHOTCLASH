import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import { clone as cloneSkeleton } from "three/addons/utils/SkeletonUtils.js";

export type CharacterTeam = "red" | "blue";

type LocomotionClip = "idle" | "walk" | "run";

export interface CharacterInstance {
  readonly root: THREE.Group;
  setLocomotion(speed: number): void;
  setDead(dead: boolean): void;
  update(deltaSeconds: number): void;
  dispose(): void;
}

const ASSET_PATHS: Record<CharacterTeam, string> = {
  red: "/assets/characters/shotclash_soldier_red.glb",
  blue: "/assets/characters/shotclash_soldier_blue.glb"
};

function findClip(clips: THREE.AnimationClip[], token: string): THREE.AnimationClip | undefined {
  const normalized = token.toLowerCase();
  return clips.find((clip) => clip.name.toLowerCase().includes(normalized));
}

function disposeGltfResources(gltf: GLTF): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const skeletons = new Set<THREE.Skeleton>();

  gltf.scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    geometries.add(object.geometry);
    if (object instanceof THREE.SkinnedMesh) skeletons.add(object.skeleton);
    const meshMaterials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of meshMaterials) {
      materials.add(material);
      for (const value of Object.values(material as unknown as Record<string, unknown>)) {
        if (value instanceof THREE.Texture) textures.add(value);
      }
    }
  });

  for (const texture of textures) texture.dispose();
  for (const material of materials) material.dispose();
  for (const geometry of geometries) geometry.dispose();
  for (const skeleton of skeletons) skeleton.dispose();
}

export class CharacterAssets {
  private readonly loader = new GLTFLoader();
  private readonly templates = new Map<CharacterTeam, Promise<GLTF | null>>();
  private readonly loadedTemplates = new Set<GLTF>();
  private readonly disposedTemplates = new WeakSet<GLTF>();
  private disposed = false;

  preload(): Promise<void> {
    return Promise.all([
      this.loadTemplate("red"),
      this.loadTemplate("blue")
    ]).then(() => undefined);
  }

  async create(team: CharacterTeam): Promise<CharacterInstance | null> {
    const gltf = await this.loadTemplate(team);
    if (!gltf || this.disposed) return null;

    const idleClip = findClip(gltf.animations, "idle");
    const walkClip = findClip(gltf.animations, "walk");
    const runClip = findClip(gltf.animations, "run");
    const deathClip = findClip(gltf.animations, "death");
    if (!idleClip || !walkClip || !runClip) {
      console.warn("SHOTCLASH character is missing a required locomotion clip:", team);
      return null;
    }

    const root = cloneSkeleton(gltf.scene) as THREE.Group;
    root.name = "SHOTCLASH_" + team.toUpperCase() + "_Instance";
    root.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.castShadow = true;
        object.receiveShadow = true;
      }
    });

    const mixer = new THREE.AnimationMixer(root);
    const actions: Record<LocomotionClip, THREE.AnimationAction> = {
      idle: mixer.clipAction(idleClip),
      walk: mixer.clipAction(walkClip),
      run: mixer.clipAction(runClip)
    };
    const deathAction = deathClip ? mixer.clipAction(deathClip) : null;

    for (const action of Object.values(actions)) {
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.clampWhenFinished = false;
    }
    if (deathAction) {
      deathAction.setLoop(THREE.LoopOnce, 1);
      deathAction.clampWhenFinished = true;
    }

    let currentAction = actions.idle;
    let lastSpeed = 0;
    let dead = false;
    currentAction.reset().setEffectiveWeight(1).play();

    const transitionTo = (next: THREE.AnimationAction, duration = 0.18): void => {
      if (next === currentAction) return;
      next.reset();
      next.enabled = true;
      next.setEffectiveTimeScale(1);
      next.setEffectiveWeight(1);
      next.fadeIn(duration).play();
      currentAction.fadeOut(duration);
      currentAction = next;
    };

    const chooseLocomotion = (speed: number): THREE.AnimationAction => {
      if (speed >= 4.15) return actions.run;
      if (speed >= 0.18) return actions.walk;
      return actions.idle;
    };

    return {
      root,
      setLocomotion: (speed: number): void => {
        lastSpeed = Number.isFinite(speed) ? Math.max(0, speed) : 0;
        if (!dead) transitionTo(chooseLocomotion(lastSpeed));
      },
      setDead: (isDead: boolean): void => {
        if (dead === isDead) return;
        dead = isDead;
        if (dead) {
          transitionTo(deathAction ?? actions.idle, 0.12);
        } else {
          transitionTo(chooseLocomotion(lastSpeed), 0.12);
        }
      },
      update: (deltaSeconds: number): void => {
        mixer.update(Math.min(Math.max(deltaSeconds, 0), 0.1));
      },
      dispose: (): void => {
        mixer.stopAllAction();
        mixer.uncacheRoot(root);
        const skeletons = new Set<THREE.Skeleton>();
        root.traverse((object) => {
          if (object instanceof THREE.SkinnedMesh) skeletons.add(object.skeleton);
        });
        for (const skeleton of skeletons) skeleton.dispose();
      }
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const gltf of this.loadedTemplates) this.disposeTemplate(gltf);
    this.loadedTemplates.clear();

    for (const promise of this.templates.values()) {
      void promise.then((gltf) => {
        if (gltf) this.disposeTemplate(gltf);
      });
    }
    this.templates.clear();
  }

  private loadTemplate(team: CharacterTeam): Promise<GLTF | null> {
    const cached = this.templates.get(team);
    if (cached) return cached;

    const pending = this.loader.loadAsync(ASSET_PATHS[team]).then((gltf) => {
      if (this.disposed) {
        this.disposeTemplate(gltf);
        return null;
      }
      this.loadedTemplates.add(gltf);
      return gltf;
    }).catch((error: unknown) => {
      console.warn("SHOTCLASH " + team + " character asset unavailable; using procedural fallback.", error);
      return null;
    });

    this.templates.set(team, pending);
    return pending;
  }

  private disposeTemplate(gltf: GLTF): void {
    if (this.disposedTemplates.has(gltf)) return;
    this.disposedTemplates.add(gltf);
    this.loadedTemplates.delete(gltf);
    disposeGltfResources(gltf);
  }
}
