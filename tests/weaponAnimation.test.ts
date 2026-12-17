import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { WeaponId } from "../shared/gameConfig.js";
import {
  WEAPON_ANIMATION_COMPONENTS,
  WeaponAnimationController
} from "../client/src/game/WeaponAnimationController.js";

const weaponIds = Object.keys(WEAPON_ANIMATION_COMPONENTS) as WeaponId[];

function makeWeaponFixture(
  weaponId: WeaponId,
  missingComponents: readonly string[] = []
): { root: THREE.Group; clips: THREE.AnimationClip[] } {
  const root = new THREE.Group();
  root.name = "WeaponScene";

  const weaponRoot = new THREE.Group();
  weaponRoot.name = "SC_ROOT";
  root.add(weaponRoot);

  for (const componentName of WEAPON_ANIMATION_COMPONENTS[weaponId]) {
    if (missingComponents.includes(componentName)) continue;
    const component = new THREE.Group();
    component.name = componentName;
    weaponRoot.add(component);
  }

  const fireComponent = ["SC_BOLT", "SC_SLIDE", "SC_PUMP"].find(
    (name) => WEAPON_ANIMATION_COMPONENTS[weaponId].includes(name)
  ) ?? "SC_ROOT";
  const inspectComponent = WEAPON_ANIMATION_COMPONENTS[weaponId][0] ?? "SC_ROOT";

  const clips = [
    new THREE.AnimationClip("SC_Idle", 1, [
      new THREE.VectorKeyframeTrack("SC_ROOT.position", [0, 1], [0, 0, 0, 0, 0.04, 0])
    ]),
    new THREE.AnimationClip("SC_Fire", 0.12, [
      new THREE.VectorKeyframeTrack(fireComponent + ".position", [0, 0.12], [0, 0, 0, 0, 0, -0.04])
    ]),
    new THREE.AnimationClip("SC_Reload", 0.4, [
      new THREE.VectorKeyframeTrack("SC_MAGAZINE.position", [0, 0.4], [0, 0, 0, 0, -0.08, 0])
    ]),
    new THREE.AnimationClip("SC_Inspect", 0.3, [
      new THREE.QuaternionKeyframeTrack(inspectComponent + ".quaternion", [0, 0.3], [0, 0, 0, 1, 0, Math.sin(0.09), 0, Math.cos(0.09)])
    ])
  ];

  return { root, clips };
}

describe("WeaponAnimationController", () => {
  it("supports synthetic animation fixtures for every current weapon class", () => {
    for (const weaponId of weaponIds) {
      const fixture = makeWeaponFixture(weaponId);
      const controller = new WeaponAnimationController(fixture.root, fixture.clips, weaponId);

      expect(controller.playIdle()).toBe(true);
      expect(controller.playFire({ fadeDuration: 0 })).toBe(true);
      expect(controller.playReload({ fadeDuration: 0 })).toBe(true);
      expect(controller.playInspect({ fadeDuration: 0 })).toBe(true);

      for (const componentName of WEAPON_ANIMATION_COMPONENTS[weaponId]) {
        expect(controller.hasComponent(componentName), weaponId + " should expose " + componentName).toBe(true);
      }

      controller.dispose();
    }
  });

  it("loops SC_Idle and reuses its cached action", () => {
    const fixture = makeWeaponFixture("assaultRifle");
    const controller = new WeaponAnimationController(fixture.root, fixture.clips, "assaultRifle");

    expect(controller.playIdle()).toBe(true);
    const idle = controller.getAction("SC_Idle");
    expect(idle).not.toBeNull();
    expect(idle?.loop).toBe(THREE.LoopRepeat);
    controller.update(0.25);
    expect(idle?.time).toBeGreaterThan(0);
    expect(controller.playIdle()).toBe(true);
    expect(controller.getAction("SC_Idle")).toBe(idle);
    expect(idle?.isRunning()).toBe(true);

    controller.dispose();
  });

  it("plays SC_Fire as a one-shot and returns to idle when it finishes", () => {
    const fixture = makeWeaponFixture("assaultRifle");
    const controller = new WeaponAnimationController(fixture.root, fixture.clips, "assaultRifle");
    controller.playIdle({ fadeDuration: 0 });

    expect(controller.playFire({ fadeDuration: 0 })).toBe(true);
    const fire = controller.getAction("SC_Fire");
    expect(fire?.loop).toBe(THREE.LoopOnce);
    expect(fire?.clampWhenFinished).toBe(true);

    controller.update(0.1);
    controller.update(0.1);
    expect(controller.currentAnimation).toBe("SC_Idle");
    expect(controller.getAction("SC_Idle")?.isRunning()).toBe(true);

    controller.dispose();
  });

  it("plays SC_Reload and SC_Inspect as interruptible one-shots", () => {
    const fixture = makeWeaponFixture("shotgun");
    const controller = new WeaponAnimationController(fixture.root, fixture.clips, "shotgun");

    expect(controller.playReload({ fadeDuration: 0 })).toBe(true);
    expect(controller.currentAnimation).toBe("SC_Reload");
    expect(controller.playInspect({ fadeDuration: 0 })).toBe(true);
    expect(controller.currentAnimation).toBe("SC_Inspect");

    controller.dispose();
  });

  it("cross-fades between actions and deactivates the outgoing action", () => {
    const fixture = makeWeaponFixture("assaultRifle");
    const controller = new WeaponAnimationController(fixture.root, fixture.clips, "assaultRifle");
    controller.playIdle({ fadeDuration: 0 });

    const idle = controller.getAction("SC_Idle")!;
    // Use the longer inspect clip so the one-shot does not finish before the
    // 200 ms cross-fade can be observed and the controller returns to idle.
    const inspect = controller.getAction("SC_Inspect")!;
    expect(controller.playInspect({ fadeDuration: 0.2 })).toBe(true);
    expect(idle.isRunning()).toBe(true);
    expect(inspect.isRunning()).toBe(true);

    controller.update(0.1);
    expect(idle.getEffectiveWeight()).toBeLessThan(1);
    expect(inspect.getEffectiveWeight()).toBeGreaterThan(0);
    controller.update(0.1);
    expect(idle.isRunning()).toBe(false);
    expect(inspect.isRunning()).toBe(true);

    controller.dispose();
  });

  it("returns false for missing clips without disturbing the current animation", () => {
    const fixture = makeWeaponFixture("assaultRifle");
    const controller = new WeaponAnimationController(fixture.root, [fixture.clips[0]!], "assaultRifle");
    controller.playIdle({ fadeDuration: 0 });

    expect(controller.hasClip("SC_Fire")).toBe(false);
    expect(controller.playFire()).toBe(false);
    expect(controller.currentAnimation).toBe("SC_Idle");

    controller.dispose();
  });

  it("filters tracks for absent optional components without breaking the remaining clips", () => {
    const fixture = makeWeaponFixture("assaultRifle", ["SC_BOLT"]);
    const controller = new WeaponAnimationController(fixture.root, fixture.clips, "assaultRifle");

    expect(controller.hasComponent("SC_BOLT")).toBe(false);
    expect(controller.hasClip("SC_Fire")).toBe(false);
    expect(controller.playFire()).toBe(false);
    expect(controller.hasClip("SC_Idle")).toBe(true);
    expect(controller.playIdle()).toBe(true);

    controller.dispose();
  });

  it("supports playback speed and safe reset", () => {
    const fixture = makeWeaponFixture("sniper");
    const controller = new WeaponAnimationController(fixture.root, fixture.clips, "sniper");

    expect(controller.playFire({ speed: 2, fadeDuration: 0 })).toBe(true);
    expect(controller.getAction("SC_Fire")?.getEffectiveTimeScale()).toBe(2);
    controller.reset("SC_Fire");
    expect(controller.getAction("SC_Fire")?.isRunning()).toBe(false);
    expect(controller.currentAnimation).toBeNull();

    controller.dispose();
  });

  it("interrupts reload cleanly when fire starts", () => {
    const fixture = makeWeaponFixture("assaultRifle");
    const controller = new WeaponAnimationController(fixture.root, fixture.clips, "assaultRifle");

    controller.playReload({ fadeDuration: 0 });
    const reload = controller.getAction("SC_Reload")!;
    expect(controller.playFire({ fadeDuration: 0.05 })).toBe(true);
    expect(controller.currentAnimation).toBe("SC_Fire");

    controller.update(0.06);
    expect(reload.isRunning()).toBe(false);
    expect(controller.getAction("SC_Fire")?.isRunning()).toBe(true);

    controller.dispose();
  });

  it("allows rapid weapon switching and makes disposal idempotent", () => {
    const firstFixture = makeWeaponFixture("assaultRifle");
    const first = new WeaponAnimationController(firstFixture.root, firstFixture.clips, "assaultRifle");
    first.playReload({ fadeDuration: 0 });

    const secondFixture = makeWeaponFixture("pistol");
    const second = new WeaponAnimationController(secondFixture.root, secondFixture.clips, "pistol");
    first.dispose();
    first.dispose();
    second.playIdle({ fadeDuration: 0 });
    second.update(0.1);

    expect(first.playFire()).toBe(false);
    expect(first.getAction("SC_Reload")).toBeNull();
    expect(second.currentAnimation).toBe("SC_Idle");
    expect(second.getAction("SC_Idle")?.isRunning()).toBe(true);

    first.update(0.1);
    second.dispose();
  });

  it("clears all mixer actions on disposal", () => {
    const fixture = makeWeaponFixture("pistol");
    const controller = new WeaponAnimationController(fixture.root, fixture.clips, "pistol");
    controller.playIdle({ fadeDuration: 0 });

    controller.dispose();
    expect(controller.currentAnimation).toBeNull();
    expect(controller.getAction("SC_Idle")).toBeNull();
    expect(controller.hasComponent("SC_SLIDE")).toBe(false);
    expect(controller.playIdle()).toBe(false);
    expect(() => controller.update(0.1)).not.toThrow();
  });
});
