import * as THREE from "three";
import type { WeaponId } from "../../../shared/gameConfig.js";

export type WeaponAnimationName = "SC_Idle" | "SC_Fire" | "SC_Reload" | "SC_Inspect";

export interface WeaponAnimationPlayOptions {
  loop?: boolean;
  speed?: number;
  fadeDuration?: number;
  clampWhenFinished?: boolean;
}

export const WEAPON_ANIMATION_COMPONENTS: Readonly<Record<WeaponId, readonly string[]>> = {
  assaultRifle: ["SC_MAGAZINE", "SC_BOLT", "SC_CHARGING_HANDLE"],
  sniper: ["SC_MAGAZINE", "SC_BOLT", "SC_BOLT_HANDLE", "SC_CHARGING_HANDLE"],
  shotgun: ["SC_PUMP", "SC_ACTION", "SC_MAGAZINE"],
  smg: ["SC_MAGAZINE", "SC_BOLT"],
  pistol: ["SC_SLIDE", "SC_MAGAZINE"]
};

const ANIMATION_NAMES: readonly WeaponAnimationName[] = [
  "SC_Idle",
  "SC_Fire",
  "SC_Reload",
  "SC_Inspect"
];

const DEFAULT_FADE_SECONDS = 0.14;
const MAX_UPDATE_DELTA_SECONDS = 0.1;
const MIN_PLAYBACK_SPEED = 0.05;
const MAX_PLAYBACK_SPEED = 4;

interface FadingAction {
  action: THREE.AnimationAction;
  remainingSeconds: number;
}

type FinishedEvent = { action: THREE.AnimationAction };

/**
 * Owns presentation-only first-person weapon animation.
 * Gameplay state, ammunition and hit validation remain outside this controller.
 * Shared GLTF geometry and materials are never disposed here.
 */
export class WeaponAnimationController {
  private readonly mixer: THREE.AnimationMixer;
  private readonly clips = new Map<WeaponAnimationName, THREE.AnimationClip>();
  private readonly actions = new Map<WeaponAnimationName, THREE.AnimationAction>();
  private readonly components = new Map<string, THREE.Object3D>();
  private readonly fadingActions: FadingAction[] = [];
  private currentAction: THREE.AnimationAction | null = null;
  private currentName: WeaponAnimationName | null = null;
  private disposed = false;

  private readonly handleFinished = (event: FinishedEvent): void => {
    if (this.disposed || event.action !== this.currentAction) return;

    // Keep the finished action as the outgoing action so playIdle can fade it
    // away instead of leaving a clamped final pose in the mixer's evaluation.
    if (!this.playIdle()) {
      event.action.stop();
      this.currentAction = null;
      this.currentName = null;
    }
  };

  constructor(
    private readonly root: THREE.Object3D,
    clips: readonly THREE.AnimationClip[],
    private readonly weaponId: WeaponId
  ) {
    this.mixer = new THREE.AnimationMixer(root);

    for (const componentName of WEAPON_ANIMATION_COMPONENTS[weaponId]) {
      const component = root.getObjectByName(componentName);
      if (component) this.components.set(componentName, component);
    }

    for (const clip of clips) {
      if (!ANIMATION_NAMES.includes(clip.name as WeaponAnimationName) || clip.duration <= 0) continue;

      // Optional component tracks are dropped when their pivot is absent.
      const validTracks = clip.tracks.filter((track) => {
        const nodeName = this.getTrackNodeName(track.name);
        return nodeName === null || nodeName === root.name || root.getObjectByName(nodeName) !== undefined;
      });
      if (validTracks.length === 0) continue;

      const animationName = clip.name as WeaponAnimationName;
      const playableClip = validTracks.length === clip.tracks.length
        ? clip
        : new THREE.AnimationClip(clip.name, clip.duration, validTracks, clip.blendMode);

      this.clips.set(animationName, playableClip);
      this.actions.set(animationName, this.mixer.clipAction(playableClip));
    }

    this.mixer.addEventListener("finished", this.handleFinished);
  }

  get currentAnimation(): WeaponAnimationName | null {
    return this.currentName;
  }

  hasClip(name: WeaponAnimationName): boolean {
    return !this.disposed && this.clips.has(name);
  }

  hasComponent(name: string): boolean {
    return !this.disposed && this.components.has(name);
  }

  getComponent(name: string): THREE.Object3D | null {
    return this.disposed ? null : this.components.get(name) ?? null;
  }

  getSupportedComponents(): readonly string[] {
    return WEAPON_ANIMATION_COMPONENTS[this.weaponId];
  }

  /** Returns the cached action for diagnostics and tests; callers should not mutate it. */
  getAction(name: WeaponAnimationName): THREE.AnimationAction | null {
    return this.disposed ? null : this.actions.get(name) ?? null;
  }

  playIdle(options: WeaponAnimationPlayOptions = {}): boolean {
    return this.play("SC_Idle", { ...options, loop: true, clampWhenFinished: false });
  }

  playFire(options: WeaponAnimationPlayOptions = {}): boolean {
    return this.play("SC_Fire", { ...options, loop: false, clampWhenFinished: true });
  }

  playReload(options: WeaponAnimationPlayOptions = {}): boolean {
    return this.play("SC_Reload", { ...options, loop: false, clampWhenFinished: true });
  }

  playInspect(options: WeaponAnimationPlayOptions = {}): boolean {
    return this.play("SC_Inspect", { ...options, loop: false, clampWhenFinished: true });
  }

  play(name: WeaponAnimationName, options: WeaponAnimationPlayOptions = {}): boolean {
    if (this.disposed) return false;
    const action = this.actions.get(name);
    if (!action) return false;

    // Repeated idle requests must not restart its phase.
    if (name === "SC_Idle" && action === this.currentAction && action.isRunning()) return true;

    this.removeFadingAction(action);
    const previousAction = this.currentAction;
    const sameAction = previousAction === action;
    const fadeDuration = this.clampFinite(options.fadeDuration ?? DEFAULT_FADE_SECONDS, 0, 1);
    const shouldLoop = options.loop ?? name === "SC_Idle";
    const speed = this.clampFinite(options.speed ?? 1, MIN_PLAYBACK_SPEED, MAX_PLAYBACK_SPEED);

    if (previousAction && !sameAction) {
      previousAction.stopFading();
      if (fadeDuration > 0 && previousAction.isRunning()) {
        previousAction.fadeOut(fadeDuration);
        this.fadingActions.push({ action: previousAction, remainingSeconds: fadeDuration });
      } else {
        previousAction.stop();
      }
    }

    action.stopFading();
    action.stopWarping();
    action.reset();
    action.enabled = true;
    action.setLoop(shouldLoop ? THREE.LoopRepeat : THREE.LoopOnce, shouldLoop ? Infinity : 1);
    action.clampWhenFinished = options.clampWhenFinished ?? !shouldLoop;
    action.setEffectiveTimeScale(speed);
    // fadeIn() multiplies the action's base weight by its fade envelope.
    // Keep the base weight at one; setting it to zero makes the fade ineffective.
    action.setEffectiveWeight(1);
    action.play();
    if (!sameAction && fadeDuration > 0) action.fadeIn(fadeDuration);

    this.currentAction = action;
    this.currentName = name;
    return true;
  }

  stop(fadeDurationSeconds = 0): void {
    if (this.disposed || !this.currentAction) return;
    const action = this.currentAction;
    const fadeDuration = this.clampFinite(fadeDurationSeconds, 0, 1);
    this.currentAction = null;
    this.currentName = null;

    if (fadeDuration > 0 && action.isRunning()) {
      action.stopFading();
      action.fadeOut(fadeDuration);
      this.removeFadingAction(action);
      this.fadingActions.push({ action, remainingSeconds: fadeDuration });
    } else {
      action.stop();
    }
  }

  reset(name?: WeaponAnimationName): void {
    if (this.disposed) return;

    if (name) {
      const action = this.actions.get(name);
      if (!action) return;
      this.removeFadingAction(action);
      action.stopFading();
      action.stop();
      if (this.currentAction === action) {
        this.currentAction = null;
        this.currentName = null;
      }
      return;
    }

    this.mixer.stopAllAction();
    this.fadingActions.length = 0;
    this.currentAction = null;
    this.currentName = null;
  }

  /** Called exactly once per rendered game frame by GameEngine. */
  update(deltaSeconds: number): void {
    if (this.disposed || !Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return;
    const delta = Math.min(deltaSeconds, MAX_UPDATE_DELTA_SECONDS);

    for (let index = this.fadingActions.length - 1; index >= 0; index -= 1) {
      const fading = this.fadingActions[index]!;
      fading.remainingSeconds -= delta;
      if (fading.remainingSeconds <= 0) {
        fading.action.stop();
        this.fadingActions.splice(index, 1);
      }
    }

    this.mixer.update(delta);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.mixer.removeEventListener("finished", this.handleFinished);
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.root);
    this.actions.clear();
    this.clips.clear();
    this.components.clear();
    this.fadingActions.length = 0;
    this.currentAction = null;
    this.currentName = null;
  }

  private getTrackNodeName(trackName: string): string | null {
    try {
      const nodeName = THREE.PropertyBinding.parseTrackName(trackName).nodeName;
      return nodeName || null;
    } catch {
      return null;
    }
  }

  private removeFadingAction(action: THREE.AnimationAction): void {
    for (let index = this.fadingActions.length - 1; index >= 0; index -= 1) {
      if (this.fadingActions[index]!.action === action) this.fadingActions.splice(index, 1);
    }
  }

  private clampFinite(value: number, min: number, max: number): number {
    return Number.isFinite(value) ? THREE.MathUtils.clamp(value, min, max) : min;
  }
}
