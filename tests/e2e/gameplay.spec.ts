import { test, expect, type Page } from "@playwright/test";

// Headless Chromium currently rejects the native Pointer Lock API with
// WrongDocumentError, even on localhost. Simulate its DOM contract so these
// tests exercise SHOTCLASH input handling deterministically; real pointer
// capture remains the browser's responsibility in a normal interactive run.

async function installLowGraphics(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("shotclash.graphicsPreset", "LOW");
      localStorage.setItem("shotclash.renderScale", "0.5");
      localStorage.setItem("shotclash.shadowQuality", "OFF");
      localStorage.setItem("shotclash.textureQuality", "LOW");
      localStorage.setItem("shotclash.effectsQuality", "LOW");
    } catch {
      // about:blank has no storage origin; the script runs again on app navigation.
    }
  });
}

async function installPointerLockSimulation(page: Page): Promise<void> {
  await page.addInitScript(() => {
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

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await installLowGraphics(page);
});

test("main menu, nickname, map selection, FFA deployment, HUD, scoreboard and match end", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("main-menu")).toBeVisible();
  await expect(page.getByRole("heading", { name: /DROP IN/ })).toBeVisible();
  await page.getByLabel("CALLSIGN").fill("RangeAlpha");
  await page.getByRole("button", { name: /CARGO-02/ }).click();
  await page.getByRole("button", { name: /DEPLOY NOW/ }).click();

  const game = page.getByTestId("game-screen");
  const canvas = page.getByTestId("game-canvas");
  await expect(game).toHaveAttribute("data-mode", "ffa");
  await expect(game).toHaveAttribute("data-map", "cargo");
  await expect(canvas).toHaveAttribute("data-engine-ready", "true", { timeout: 30_000 });
  await expect(page.getByTestId("connection-status")).toContainText("ONLINE", { timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => window.__SHOTCLASH_TEST__?.getPhase())).toBe("live");
  await expect(page.getByTestId("health-panel")).toBeVisible();
  await expect(page.getByTestId("weapon-panel")).toBeVisible();

  await page.keyboard.down("Tab");
  await expect(page.getByTestId("scoreboard")).toBeVisible();
  await expect(page.locator('.scoreboard-row[data-player-name="RangeAlpha"]')).toBeVisible();
  await page.keyboard.up("Tab");

  await page.evaluate(() => window.__SHOTCLASH_TEST__?.finishMatch());
  await expect(page.getByTestId("match-end-panel")).toContainText("TEST WINNER");
  await expect(game).toHaveAttribute("data-match-ended", "true");
  await expect(page.locator(".map-vote-option")).toHaveCount(2);
  await page.locator('.map-vote-option[data-map-id="cargo"]').click();
  await expect(page.locator('.map-vote-option[data-map-id="cargo"]')).toHaveClass(/winner/);
  await expect(page.locator(".map-vote-foot")).toContainText("SELECTED: CARGO-02");
  await page.getByRole("button", { name: /RETURN TO MENU/ }).click();
  await expect(page.getByRole("group", { name: "Choose arena map" }).getByRole("button", { name: /CARGO-02/ })).toHaveAttribute("aria-pressed", "true");
});

test("TDM deploys into a team match", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("CALLSIGN").fill("TeamAlpha");
  await page.getByRole("group", { name: "Choose game mode" }).getByRole("button", { name: /^TDM/ }).click();
  await page.getByRole("button", { name: /DEPLOY NOW/ }).click();

  await expect(page.getByTestId("game-screen")).toHaveAttribute("data-mode", "tdm");
  await expect(page.getByTestId("connection-status")).toContainText("ONLINE", { timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => window.__SHOTCLASH_TEST__?.getPhase())).toBe("live");
  await expect(page.locator(".match-clock")).toContainText("TEAM DEATHMATCH");
});

test("Training Range supports weapon switching, ADS, firing, reloading and HUD updates", async ({ page }) => {
  await installPointerLockSimulation(page);
  await page.goto("/");
  await page.getByLabel("CALLSIGN").fill("RangeTester");
  await page.getByRole("button", { name: /PRACTICE/ }).click();
  await page.getByRole("button", { name: /ENTER TRAINING/ }).click();

  const canvas = page.getByTestId("game-canvas");
  await expect(page.getByTestId("game-screen")).toHaveAttribute("data-mode", "practice");
  await expect(canvas).toHaveAttribute("data-engine-ready", "true", { timeout: 30_000 });
  await expect(page.locator(".practice-readout")).toBeVisible();
  await expect(page.getByTestId("health-panel")).toBeVisible();
  await expect(page.getByTestId("weapon-panel")).toBeVisible();

  await canvas.click();
  await expect.poll(() => page.evaluate(
    () => document.pointerLockElement === document.querySelector("canvas")
  )).toBe(true);

  await page.keyboard.press("2");
  await expect(canvas).toHaveAttribute("data-weapon-id", "sniper");
  await page.mouse.down({ button: "right" });
  await expect(canvas).toHaveAttribute("data-aiming", "true");
  await page.mouse.up({ button: "right" });
  await expect(canvas).toHaveAttribute("data-aiming", "false");

  await page.keyboard.press("1");
  await expect(canvas).toHaveAttribute("data-weapon-id", "assaultRifle");
  const initialAmmo = await page.getByTestId("ammo-count").innerText();
  await page.mouse.down({ button: "left" });
  await expect(canvas).toHaveAttribute("data-firing", "true");
  await page.mouse.up({ button: "left" });
  await expect.poll(() => page.getByTestId("ammo-count").innerText()).not.toBe(initialAmmo);

  await page.keyboard.press("r");
  await expect(page.getByTestId("ammo-count")).toContainText("30", { timeout: 10_000 });
});

test("Bot Skirmish enters the offline AI arena", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("CALLSIGN").fill("BotTester");
  await page.getByRole("button", { name: /BOT SKIRMISH/ }).click();
  await page.getByRole("button", { name: /START BOT SKIRMISH/ }).click();

  await expect(page.getByTestId("game-screen")).toHaveAttribute("data-mode", "bots");
  await expect(page.getByTestId("game-canvas")).toHaveAttribute("data-engine-ready", "true", { timeout: 30_000 });
  await expect(page.locator(".practice-readout")).toBeVisible();
  await expect(page.locator(".match-clock")).toContainText("BOT SKIRMISH");
});
