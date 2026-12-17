import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { WeaponId } from "../../shared/gameConfig.js";
import { getWeaponAdsPosition, WEAPON_VIEWMODELS } from "../../shared/weaponViewmodels.js";

const weaponIds = Object.keys(WEAPON_VIEWMODELS) as WeaponId[];
const previewRoot = resolve(process.cwd(), "artifacts/weapon-previews");
const auditRoot = resolve(process.cwd(), "artifacts/weapon-audit");
const weaponFiles = new Map(
  weaponIds.map((id) => [id, WEAPON_VIEWMODELS[id].assetUrl.split("/").at(-1)!])
);

function outputFolder(weaponId: WeaponId): string {
  const folder = join(previewRoot, weaponId);
  mkdirSync(folder, { recursive: true });
  return folder;
}

async function installLowGraphicsAndPointerLock(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("shotclash.graphicsPreset", "LOW");
      localStorage.setItem("shotclash.renderScale", "0.75");
      localStorage.setItem("shotclash.shadowQuality", "OFF");
      localStorage.setItem("shotclash.textureQuality", "LOW");
      localStorage.setItem("shotclash.effectsQuality", "LOW");
    } catch {
      // Storage is available after navigation to the application origin.
    }

    let lockedElement: Element | null = null;
    Object.defineProperty(document, "pointerLockElement", {
      configurable: true,
      get: () => lockedElement
    });
    Object.defineProperty(document, "exitPointerLock", {
      configurable: true,
      value: () => {
        lockedElement = null;
        document.dispatchEvent(new Event("pointerlockchange"));
      }
    });
    Object.defineProperty(Element.prototype, "requestPointerLock", {
      configurable: true,
      value: function (this: Element) {
        lockedElement = this;
        document.dispatchEvent(new Event("pointerlockchange"));
        return Promise.resolve();
      }
    });
  });
}

async function sampleFrameTimes(page: Page): Promise<{
  samples: number;
  p50Ms: number;
  p95Ms: number;
  averageFps: number;
}> {
  const values = await page.evaluate(async () => new Promise<number[]>((resolveSamples) => {
    const samples: number[] = [];
    let previous = 0;
    const tick = (now: number): void => {
      if (previous > 0) samples.push(now - previous);
      previous = now;
      // 24 samples retain a useful p95 signal without spending a full minute
      // waiting for throttled headless-browser animation frames per weapon.
      if (samples.length >= 24) resolveSamples(samples);
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (fraction: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0;
  const average = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
  return {
    samples: values.length,
    p50Ms: Number(percentile(0.5).toFixed(2)),
    p95Ms: Number(percentile(0.95).toFixed(2)),
    averageFps: Number((1000 / Math.max(0.01, average)).toFixed(1))
  };
}

test("renders deterministic GLB studio views and animation previews for every production weapon", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/");
  const previewMetrics: Record<string, unknown> = {};
  const validationFailures: string[] = [];

  for (const weaponId of weaponIds) {
    const spec = WEAPON_VIEWMODELS[weaponId];
    const folder = outputFolder(weaponId);
    const assetUrl = spec.assetUrl;
    const setup = await page.evaluate(async (input: {
      assetUrl: string;
      scale: number;
      hipOffset: number[];
      adsTarget: number[];
    }) => {
      const threePath = "/node_modules/three/build/three.module.js";
      const loaderPath = "/node_modules/three/examples/jsm/loaders/GLTFLoader.js";
      const THREE: any = await import(threePath);
      const loaderModule: any = await import(loaderPath);
      const GLTFLoader = loaderModule.GLTFLoader;

      const stage = document.createElement("div");
      stage.id = "weapon-qa-stage";
      stage.style.cssText = "position:fixed;inset:0;z-index:2147483647;width:1280px;height:720px;background:#111820;overflow:hidden;";
      document.body.appendChild(stage);

      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
      renderer.setPixelRatio(1);
      renderer.setSize(1280, 720, false);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.1;
      renderer.domElement.style.cssText = "display:block;width:1280px;height:720px;";
      stage.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      scene.background = new THREE.Color("#111820");
      scene.add(new THREE.HemisphereLight(0xdce9f4, 0x17212b, 1.7));
      const key = new THREE.DirectionalLight(0xfff0dc, 3.2);
      key.position.set(-4, 7, 5);
      scene.add(key);
      const fill = new THREE.DirectionalLight(0x8cc9ef, 1.25);
      fill.position.set(5, 2, 4);
      scene.add(fill);
      const rim = new THREE.DirectionalLight(0xffffff, 2.2);
      rim.position.set(3, 4, -6);
      scene.add(rim);

      const camera = new THREE.PerspectiveCamera(34, 1280 / 720, 0.01, 100);
      camera.position.set(0, 0, 6);
      camera.lookAt(0, 0, 0);
      scene.add(camera);

      const startedAt = performance.now();
      const gltf = await new GLTFLoader().loadAsync(input.assetUrl);
      const loadMs = performance.now() - startedAt;
      const baseModel = gltf.scene;
      let currentModel = baseModel;
      let mixer: any = null;
      scene.add(baseModel);

      const markerNames = ["SC_ROOT", "SC_MUZZLE", "SC_ADS", "SC_EJECT", "SC_GRIP"];
      const markerPositions: Record<string, number[] | null> = {};
      for (const markerName of markerNames) {
        const marker = baseModel.getObjectByName(markerName);
        markerPositions[markerName] = marker
          ? baseModel.worldToLocal(marker.getWorldPosition(new THREE.Vector3())).toArray()
          : null;
      }
      const missingMaterialMeshes: string[] = [];
      let meshCount = 0;
      let materialCount = 0;
      baseModel.traverse((object: any) => {
        if (!object.isMesh) return;
        meshCount += 1;
        if (!object.material) missingMaterialMeshes.push(object.name || "unnamed mesh");
        else materialCount += Array.isArray(object.material) ? object.material.length : 1;
      });

      const render = (): any => {
        renderer.info.reset();
        renderer.render(scene, camera);
        return {
          drawCalls: renderer.info.render.calls,
          renderedTriangles: renderer.info.render.triangles,
          geometries: renderer.info.memory.geometries,
          textures: renderer.info.memory.textures
        };
      };

      const renderStudio = (view: string): any => {
        if (mixer) {
          mixer.stopAllAction();
          mixer = null;
        }
        if (currentModel.parent) currentModel.parent.remove(currentModel);
        currentModel = baseModel;
        currentModel.position.set(0, 0, 0);
        currentModel.rotation.set(0, 0, 0);
        currentModel.scale.setScalar(1);
        scene.add(currentModel);

        const bounds = new THREE.Box3().setFromObject(currentModel);
        const sphere = bounds.getBoundingSphere(new THREE.Sphere());
        const center = sphere.center;
        const radius = Math.max(0.05, sphere.radius);
        const directions: Record<string, number[]> = {
          front: [0, 0, -1],
          side: [1, 0, 0],
          top: [0, 1, 0],
          "three-quarter": [1, 0.62, -1]
        };
        const direction = new THREE.Vector3(...(directions[view] || directions["three-quarter"])).normalize();
        camera.up.set(0, 1, 0);
        if (view === "top") camera.up.set(0, 0, -1);
        camera.fov = 34;
        camera.aspect = 1280 / 720;
        camera.position.copy(center).addScaledVector(direction, radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.24);
        camera.lookAt(center);
        camera.near = Math.max(0.01, radius / 1000);
        camera.far = Math.max(100, radius * 40);
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld(true);
        return render();
      };

      const renderClip = (clipName: string): any => {
        if (mixer) {
          mixer.stopAllAction();
          mixer = null;
        }
        if (currentModel.parent) currentModel.parent.remove(currentModel);
        currentModel = baseModel.clone(true);
        currentModel.scale.setScalar(input.scale);
        currentModel.position.set(input.hipOffset[0], input.hipOffset[1], input.hipOffset[2]);
        currentModel.rotation.set(0, 0, 0);
        camera.up.set(0, 1, 0);
        camera.position.set(0, 0, 0);
        camera.rotation.set(0, 0, 0);
        camera.fov = 70;
        camera.aspect = 1280 / 720;
        camera.near = 0.01;
        camera.far = 100;
        camera.updateProjectionMatrix();
        camera.add(currentModel);
        const clip = gltf.animations.find((candidate: any) => candidate.name === clipName);
        if (!clip) throw new Error("Required animation clip is missing: " + clipName);
        mixer = new THREE.AnimationMixer(currentModel);
        const action = mixer.clipAction(clip);
        action.reset();
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
        action.play();
        mixer.update(Math.max(0.01, clip.duration * 0.45));
        camera.updateMatrixWorld(true);
        return render();
      };

      const resource = performance.getEntriesByType("resource")
        .filter((entry: any) => entry.name.includes(input.assetUrl))
        .at(-1) as PerformanceResourceTiming | undefined;

      (window as any).__WEAPON_VISUAL_QA__ = {
        renderStudio,
        renderClip,
        dispose: () => {
          if (mixer) mixer.stopAllAction();
          renderer.dispose();
          stage.remove();
          delete (window as any).__WEAPON_VISUAL_QA__;
        }
      };

      return {
        loadMs: Number(loadMs.toFixed(2)),
        transferSize: resource?.transferSize ?? null,
        encodedBodySize: resource?.encodedBodySize ?? null,
        meshCount,
        materialCount,
        missingMaterialMeshes,
        clips: gltf.animations.map((clip: any) => ({
          name: clip.name,
          channels: clip.tracks.length,
          durationSeconds: clip.duration
        })),
        markerPositions,
        initialRender: render()
      };
    }, {
      assetUrl,
      scale: spec.scale,
      hipOffset: [...spec.hipOffset],
      adsTarget: [...spec.adsTarget]
    });

    if (setup.missingMaterialMeshes.length > 0) {
      validationFailures.push(weaponId + ": meshes missing material assignments: " + setup.missingMaterialMeshes.join(", "));
    }
    for (const markerName of ["SC_ROOT", "SC_MUZZLE", "SC_ADS", "SC_EJECT", "SC_GRIP"]) {
      if (!setup.markerPositions[markerName]) validationFailures.push(weaponId + ": missing marker " + markerName);
    }

    const adsMarker = setup.markerPositions.SC_ADS;
    if (adsMarker) {
      const adsOffset = getWeaponAdsPosition(weaponId, adsMarker as [number, number, number]);
      const alignedAds = [
        adsOffset[0] + adsMarker[0] * spec.scale,
        adsOffset[1] + adsMarker[1] * spec.scale,
        adsOffset[2] + adsMarker[2] * spec.scale
      ];
      if (alignedAds.some((value, axis) => Math.abs(value - spec.adsTarget[axis]) > 1e-6)) {
        validationFailures.push(weaponId + ": ADS marker does not resolve to the configured sight target");
      }
    }

    const requiredClips = ["SC_Idle", "SC_Fire", "SC_Reload", "SC_Inspect"];
    const validClipNames = new Set<string>();
    for (const clipName of requiredClips) {
      const clip = setup.clips.find((candidate: { name: string; channels: number; durationSeconds: number }) => candidate.name === clipName);
      if (!clip) {
        validationFailures.push(weaponId + ": missing animation clip " + clipName);
      } else if (clip.channels <= 0 || clip.durationSeconds <= 0) {
        validationFailures.push(weaponId + ": animation clip " + clipName + " has no keyframed duration");
      } else {
        validClipNames.add(clipName);
      }
    }

    const studioMetrics: Record<string, unknown> = {};
    for (const view of ["front", "side", "top", "three-quarter"]) {
      const metrics = await page.evaluate((name) => {
        return (window as any).__WEAPON_VISUAL_QA__.renderStudio(name);
      }, view);
      await page.locator("#weapon-qa-stage canvas").screenshot({
        path: join(folder, view + ".png"),
        animations: "disabled"
      });
      studioMetrics[view] = metrics;
    }

    const reloadMetrics = validClipNames.has("SC_Reload")
      ? await page.evaluate(() => (window as any).__WEAPON_VISUAL_QA__.renderClip("SC_Reload"))
      : null;
    if (reloadMetrics) {
      await page.locator("#weapon-qa-stage canvas").screenshot({
        path: join(folder, "reload-clip.png"),
        animations: "disabled"
      });
    }

    const inspectionMetrics = validClipNames.has("SC_Inspect")
      ? await page.evaluate(() => (window as any).__WEAPON_VISUAL_QA__.renderClip("SC_Inspect"))
      : null;
    if (inspectionMetrics) {
      await page.locator("#weapon-qa-stage canvas").screenshot({
        path: join(folder, "inspection.png"),
        animations: "disabled"
      });
    }

    const fireMetrics = validClipNames.has("SC_Fire")
      ? await page.evaluate(() => (window as any).__WEAPON_VISUAL_QA__.renderClip("SC_Fire"))
      : null;
    await page.evaluate(() => (window as any).__WEAPON_VISUAL_QA__.dispose());

    previewMetrics[weaponId] = {
      assetUrl,
      loadMs: setup.loadMs,
      transferSize: setup.transferSize,
      encodedBodySize: setup.encodedBodySize,
      meshCount: setup.meshCount,
      materialCount: setup.materialCount,
      drawCallsByView: studioMetrics,
      reloadClipRender: reloadMetrics,
      inspectClipRender: inspectionMetrics,
      fireClipRender: fireMetrics,
      clips: setup.clips,
      validationFailures: validationFailures.filter((failure) => failure.startsWith(weaponId + ":"))
    };
  }

  mkdirSync(auditRoot, { recursive: true });
  writeFileSync(join(auditRoot, "preview-performance.json"), JSON.stringify({
    generatedAtUtc: new Date().toISOString(),
    renderer: `Three.js WebGLRenderer; deterministic studio lights; 1280x720; ${process.env.E2E_USE_HARDWARE_GPU === "true" ? "ANGLE/Metal hardware GPU" : "SwiftShader software WebGL"}`,
    weapons: previewMetrics
  }, null, 2) + "\n");
  expect(validationFailures, "Production GLB contract failures: " + validationFailures.join("; ")).toEqual([]);
});

test("uses the real game loader for hip-fire, ADS, reload and weapon switching", async ({ page }) => {
  test.setTimeout(240_000);
  await installLowGraphicsAndPointerLock(page);

  const consoleWarnings: string[] = [];
  const pageErrors: string[] = [];
  const assetResponses = new Map<string, { status: number; bytes: number; glbMagic: string }>();
  page.on("console", (message) => {
    if (message.type() === "warning" || message.type() === "error") consoleWarnings.push(message.text());
    if (message.type() === "error") pageErrors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => pageErrors.push(error.stack ?? error.message));
  page.on("response", async (response) => {
    const match = response.url().match(/\/assets\/weapons\/([^/?]+\.glb)(?:\?|$)/);
    if (!match) return;
    try {
      const body = await response.body();
      assetResponses.set(match[1], {
        status: response.status(),
        bytes: body.length,
        glbMagic: body.toString("ascii", 0, 4)
      });
    } catch {
      assetResponses.set(match[1], { status: response.status(), bytes: 0, glbMagic: "" });
    }
  });

  await page.goto("/");
  await page.getByLabel("CALLSIGN").fill("WeaponVisualQA");
  await page.getByRole("button", { name: /PRACTICE/ }).click();
  await page.getByRole("button", { name: /ENTER TRAINING/ }).click();

  const canvas = page.getByTestId("game-canvas");
  const ammo = page.getByTestId("ammo-count");
  await expect(page.getByTestId("game-screen")).toHaveAttribute("data-mode", "practice");
  await expect(canvas).toHaveAttribute("data-engine-ready", "true", { timeout: 30_000 });
  await expect(canvas).toHaveAttribute("data-weapon-id", "assaultRifle");
  // The practice readout is optional HUD decoration; mode and engine readiness
  // are the actual prerequisites for this weapon-runtime regression test.

  const initialWeaponFile = weaponFiles.get("assaultRifle")!;
  await expect.poll(() => assetResponses.has(initialWeaponFile), { timeout: 30_000 }).toBe(true);
  expect(assetResponses.size, "only the selected first-person weapon should load at startup").toBe(1);
  const initialResponse = assetResponses.get(initialWeaponFile)!;
  expect(initialResponse.status, initialWeaponFile + " HTTP status").toBe(200);
  expect(initialResponse.glbMagic, initialWeaponFile + " GLB header").toBe("glTF");
  expect(initialResponse.bytes, initialWeaponFile + " non-empty body").toBeGreaterThan(12_000);

  await canvas.click();
  await expect.poll(() => page.evaluate(
    () => document.pointerLockElement === document.querySelector("canvas")
  )).toBe(true);

  const keyByWeapon: Record<WeaponId, string> = {
    assaultRifle: "1",
    sniper: "2",
    shotgun: "3",
    smg: "4",
    pistol: "5"
  };
  const runtimeMetrics: Record<string, unknown> = {};
  let baselineP95Ms: number | null = null;
  const requestedWeapon = process.env.WEAPON_QA_FILTER as WeaponId | undefined;
  const runtimeWeaponIds = requestedWeapon && weaponIds.includes(requestedWeapon) ? [requestedWeapon] : weaponIds;

  for (const weaponId of runtimeWeaponIds) {
    const spec = WEAPON_VIEWMODELS[weaponId];
    const file = weaponFiles.get(weaponId)!;
    const switchStarted = Date.now();
    if (weaponId !== "assaultRifle") {
      await page.keyboard.press(keyByWeapon[weaponId]);
    }
    await expect(canvas).toHaveAttribute("data-weapon-id", weaponId);
    const switchingOverheadMs = Date.now() - switchStarted;

    await page.waitForTimeout(350);
    const fallbackWarning = consoleWarnings.find((message) =>
      message.includes(file + " could not be loaded")
    );
    expect(fallbackWarning, weaponId + " should replace the procedural fallback with the production GLB").toBeUndefined();
    await expect.poll(() => assetResponses.has(file), { timeout: 30_000 }).toBe(true);
    const assetResponse = assetResponses.get(file)!;
    expect(assetResponse.status, file + " HTTP status").toBe(200);
    expect(assetResponse.glbMagic, file + " GLB header").toBe("glTF");
    expect(assetResponse.bytes, file + " non-empty body").toBeGreaterThan(12_000);
    await expect(canvas).toHaveAttribute("data-muzzle-marker", "SC_MUZZLE");
    await expect(canvas).toHaveAttribute("data-ejection-marker", "SC_EJECT");
    await expect(canvas).toHaveAttribute("data-grip-marker", "SC_GRIP");
    await expect(canvas).toHaveAttribute("data-animation-clips", /SC_Fire/);
    await expect(canvas).toHaveAttribute("data-animation-clips", /SC_Reload/);
    await expect(canvas).toHaveAttribute("data-animation-clips", /SC_Inspect/);
    const assetReadyMs = Date.now() - switchStarted;

    const ammoBeforeFire = await ammo.innerText();
    await page.mouse.down({ button: "left" });
    await expect(canvas).toHaveAttribute("data-firing", "true");
    await page.waitForTimeout(45);
    await page.screenshot({
      path: join(outputFolder(weaponId), "hip-fire.png"),
      fullPage: false,
      animations: "disabled",
      caret: "hide"
    });
    // Release promptly so automatic weapons produce one deliberate test shot,
    // not a burst of casings while Playwright waits on assertions.
    await page.mouse.up({ button: "left" });
    await expect(canvas).toHaveAttribute("data-casing-spawn-source", "SC_EJECT");
    await expect(canvas).toHaveAttribute("data-last-animation-request", "SC_Fire:started");
    try {
      await expect.poll(() => ammo.innerText(), { timeout: 10_000 }).not.toBe(ammoBeforeFire);
    } catch (error) {
      console.error(`[weapon-visual] ${weaponId} firing did not change ammo; before=${ammoBeforeFire}; current=${await ammo.innerText().catch(() => "unavailable")}; url=${page.url()}; pageErrors=${JSON.stringify(pageErrors)}`);
      throw error;
    }

    await page.mouse.down({ button: "right" });
    await expect(canvas).toHaveAttribute("data-aiming", "true");
    await page.waitForTimeout(220);
    await page.screenshot({
      path: join(outputFolder(weaponId), "ads.png"),
      fullPage: false,
      animations: "disabled",
      caret: "hide"
    });
    await page.mouse.up({ button: "right" });
    await expect(canvas).toHaveAttribute("data-aiming", "false");

    const ammoAfterShot = await ammo.innerText();
    await page.keyboard.press("r");
    await expect(canvas).toHaveAttribute("data-last-animation-request", "SC_Reload:started");
    await page.waitForTimeout(180);
    await page.screenshot({
      path: join(outputFolder(weaponId), "reload.png"),
      fullPage: false,
      animations: "disabled",
      caret: "hide"
    });
    const ammoDuringReload = await ammo.innerText();
    console.log(`[weapon-visual] ${weaponId} reload: after-shot=${ammoAfterShot}; at-180ms=${ammoDuringReload}`);
    try {
      await expect.poll(() => ammo.innerText(), { timeout: 15_000 }).not.toBe(ammoAfterShot);
    } catch (error) {
      console.error(`[weapon-visual] ${weaponId} reload did not change ammo; before=${ammoAfterShot}; at-180ms=${ammoDuringReload}; current=${await ammo.innerText().catch(() => "unavailable")}; url=${page.url()}; pageErrors=${JSON.stringify(pageErrors)}`);
      throw error;
    }

    await page.keyboard.press("i");
    await expect(canvas).toHaveAttribute("data-last-animation-request", "SC_Inspect:started");
    await page.waitForTimeout(220);
    await page.screenshot({
      path: join(outputFolder(weaponId), "inspection-gameplay.png"),
      fullPage: false,
      animations: "disabled",
      caret: "hide"
    });

    const frameTimes = await sampleFrameTimes(page);
    if (weaponId === "assaultRifle") baselineP95Ms = frameTimes.p95Ms;
    const resourceTiming = await page.evaluate((assetUrl) => {
      const entries = performance.getEntriesByType("resource")
        .filter((entry) => entry.name.includes(assetUrl)) as PerformanceResourceTiming[];
      const entry = entries.at(-1);
      return entry ? {
        durationMs: Number(entry.duration.toFixed(2)),
        transferSize: entry.transferSize,
        encodedBodySize: entry.encodedBodySize,
        decodedBodySize: entry.decodedBodySize
      } : null;
    }, spec.assetUrl);

    runtimeMetrics[weaponId] = {
      file,
      downloadBytes: assetResponses.get(file)?.bytes ?? null,
      resourceTiming,
      switchingOverheadMs,
      assetReadyMs,
      frameTime: frameTimes,
      deltaP95VsVx4Ms: baselineP95Ms === null ? null : Number((frameTimes.p95Ms - baselineP95Ms).toFixed(2)),
      gameplayChecks: {
        glbResponse: true,
        fallbackReplaced: true,
        hipFire: true,
        ads: true,
        reload: true,
        inspect: true,
        weaponSwitch: true
      }
    };
  }

  expect(pageErrors).toEqual([]);
  expect(consoleWarnings.filter((message) => message.includes("could not be loaded"))).toEqual([]);
  const expectedFiles = [...new Set([initialWeaponFile, ...runtimeWeaponIds.map((id) => weaponFiles.get(id)!)])].sort();
  expect([...assetResponses.keys()].sort(), "weapon GLBs should load only when first selected").toEqual(expectedFiles);

  mkdirSync(auditRoot, { recursive: true });
  writeFileSync(join(auditRoot, "runtime-performance.json"), JSON.stringify({
    generatedAtUtc: new Date().toISOString(),
    loadingStrategy: "lazy-on-first-selection",
    measurementNotes: {
      switchingOverhead: "Keyboard input to active weapon data attribute.",
      assetReady: "Elapsed time from weapon selection until its GLB markers and animation clips are ready.",
      frameTime: "24 requestAnimationFrame intervals per equipped weapon; delta is relative to VX-4 p95.",
      drawCalls: "Measured by the static Three.js preview renderer in preview-performance.json."
    },
    weapons: runtimeMetrics,
    assetResponses: Object.fromEntries(assetResponses)
  }, null, 2) + "\n");
});

test("keeps a playable fallback after a failed GLB request and retries the cached failure", async ({ page }) => {
  test.setTimeout(90_000);
  await installLowGraphicsAndPointerLock(page);
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const failedAssetRoute = "**/assets/weapons/shotclash_assault_rifle.glb";
  await page.route(failedAssetRoute, (route) => route.fulfill({
    status: 503,
    contentType: "text/plain",
    body: "simulated weapon asset outage"
  }));

  await page.goto("/");
  await page.getByLabel("CALLSIGN").fill("WeaponFallbackQA");
  await page.getByRole("button", { name: /PRACTICE/ }).click();
  await page.getByRole("button", { name: /ENTER TRAINING/ }).click();

  const canvas = page.getByTestId("game-canvas");
  const ammo = page.getByTestId("ammo-count");
  await expect(canvas).toHaveAttribute("data-engine-ready", "true", { timeout: 30_000 });
  await expect(canvas).toHaveAttribute("data-weapon-id", "assaultRifle");
  await expect(canvas).toHaveAttribute("data-muzzle-marker", "PROCEDURAL");
  await expect(canvas).toHaveAttribute("data-ejection-marker", "PROCEDURAL");
  await expect(canvas).toHaveAttribute("data-grip-marker", "PROCEDURAL");
  await expect(canvas).toHaveAttribute("data-animation-clips", "");

  await canvas.click();
  await expect.poll(() => page.evaluate(
    () => document.pointerLockElement === document.querySelector("canvas")
  )).toBe(true);
  const ammoBeforeShot = await ammo.innerText();
  await page.mouse.down({ button: "left" });
  await expect(canvas).toHaveAttribute("data-firing", "true");
  await expect(canvas).toHaveAttribute("data-casing-spawn-source", "PROCEDURAL");
  await page.mouse.up({ button: "left" });
  await expect.poll(() => ammo.innerText(), { timeout: 10_000 }).not.toBe(ammoBeforeShot);

  // A different weapon still loads normally while the first asset is offline.
  await page.keyboard.press("2");
  await expect(canvas).toHaveAttribute("data-weapon-id", "sniper");
  await expect(canvas).toHaveAttribute("data-muzzle-marker", "SC_MUZZLE", { timeout: 30_000 });

  // Failed promises must be evicted from the cache so a later retry can recover.
  await page.unroute(failedAssetRoute);
  await page.keyboard.press("1");
  await expect(canvas).toHaveAttribute("data-weapon-id", "assaultRifle");
  await expect(canvas).toHaveAttribute("data-muzzle-marker", "SC_MUZZLE", { timeout: 30_000 });
  await expect(canvas).toHaveAttribute("data-animation-clips", /SC_Fire/);
  expect(pageErrors, "failed weapon loading must not crash the game runtime").toEqual([]);
});
