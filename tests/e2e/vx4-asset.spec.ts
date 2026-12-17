import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { test, expect, type Page } from "@playwright/test";

async function installLowGraphicsAndPointerLock(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("shotclash.graphicsPreset", "LOW");
      localStorage.setItem("shotclash.renderScale", "0.75");
      localStorage.setItem("shotclash.shadowQuality", "OFF");
      localStorage.setItem("shotclash.textureQuality", "LOW");
      localStorage.setItem("shotclash.effectsQuality", "LOW");
    } catch {
      // The script is re-run after navigation to the application origin.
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

test("VX-4 production GLB loads in Training Range, aligns ADS and preserves gameplay fallback", async ({ page }) => {
  test.setTimeout(90_000);
  await installLowGraphicsAndPointerLock(page);

  const previewDirectory = resolve(process.cwd(), "art-source/weapons/vx4/previews");
  mkdirSync(previewDirectory, { recursive: true });
  const consoleWarnings: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "warning" || message.type() === "error") consoleWarnings.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  // Deliberately fail the unrelated sniper asset request to prove the existing
  // procedural fallback still works when a weapon GLB cannot be loaded.
  await page.route("**/assets/weapons/shotclash_sniper.glb", (route) => route.abort());
  const vx4ResponsePromise = page.waitForResponse((response) =>
    response.url().includes("/assets/weapons/shotclash_assault_rifle.glb")
  );

  await page.goto("/");
  await page.getByLabel("CALLSIGN").fill("VX4Benchmark");
  await page.getByRole("button", { name: /PRACTICE/ }).click();
  await page.getByRole("button", { name: /ENTER TRAINING/ }).click();

  const canvas = page.getByTestId("game-canvas");
  await expect(page.getByTestId("game-screen")).toHaveAttribute("data-mode", "practice");
  await expect(canvas).toHaveAttribute("data-engine-ready", "true", { timeout: 30_000 });
  await expect(canvas).toHaveAttribute("data-weapon-id", "assaultRifle");
  const vx4Response = await vx4ResponsePromise;
  expect(vx4Response.status()).toBe(200);
  const glbBytes = await vx4Response.body();
  expect(glbBytes.toString("ascii", 0, 4)).toBe("glTF");
  expect(glbBytes.length).toBeGreaterThan(500_000);

  // Wait for GLTFLoader to finish replacing the procedural rifle fallback.
  await page.waitForTimeout(1_000);
  expect(consoleWarnings.some((message) => message.includes("shotclash_assault_rifle.glb could not be loaded"))).toBe(false);

  await canvas.click();
  await expect.poll(() => page.evaluate(
    () => document.pointerLockElement === document.querySelector("canvas")
  )).toBe(true);
  await page.waitForTimeout(500);
  await page.screenshot({
    path: resolve(previewDirectory, "shotclash_vx4_first-person.png"),
    fullPage: false,
    animations: "disabled",
    caret: "hide"
  });

  // The camera uses SC_ADS; verify the real runtime ADS state and capture it.
  await page.mouse.down({ button: "right" });
  await expect(canvas).toHaveAttribute("data-aiming", "true");
  await page.waitForTimeout(350);
  await page.screenshot({
    path: resolve(previewDirectory, "shotclash_vx4_ads.png"),
    fullPage: false,
    animations: "disabled",
    caret: "hide"
  });
  await page.mouse.up({ button: "right" });
  await expect(canvas).toHaveAttribute("data-aiming", "false");

  // Firing and reloading exercise the live viewmodel, muzzle marker and HUD.
  const initialAmmo = await page.getByTestId("ammo-count").innerText();
  await page.mouse.down({ button: "left" });
  await expect(canvas).toHaveAttribute("data-firing", "true");
  await page.mouse.up({ button: "left" });
  await expect.poll(() => page.getByTestId("ammo-count").innerText()).not.toBe(initialAmmo);
  await page.keyboard.press("r");
  await expect(page.getByTestId("ammo-count")).toContainText("30", { timeout: 10_000 });

  // Sniper's request is intentionally aborted; its procedural fallback must
  // remain usable and switching back must restore the production VX-4 asset.
  await canvas.focus();
  await page.keyboard.press("2");
  await expect(canvas).toHaveAttribute("data-weapon-id", "sniper");
  await expect.poll(() => consoleWarnings.some((message) =>
    message.includes("shotclash_sniper.glb could not be loaded; retaining procedural fallback")
  )).toBe(true);
  await canvas.focus();
  await page.keyboard.press("1");
  await expect(canvas).toHaveAttribute("data-weapon-id", "assaultRifle");
  await expect.poll(() => consoleWarnings.some((message) =>
    message.includes("shotclash_assault_rifle.glb could not be loaded")
  )).toBe(false);
  expect(pageErrors).toEqual([]);
});
