import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { test, expect, type Page } from "@playwright/test";

async function captureVisual(page: Page, name: string): Promise<void> {
  const directory = resolve(process.cwd(), "tests/e2e/__screenshots__");
  const baselinePath = join(directory, name);
  const masks = [
    page.locator(".match-clock"),
    page.locator(".connection-pill"),
    page.locator(".ammo-count"),
    page.locator(".kill-feed")
  ];
  mkdirSync(directory, { recursive: true });
  const recordMode = process.env.SHOTCLASH_VISUAL_BASELINE_MODE === "record" || !existsSync(baselinePath);
  if (recordMode) {
    await page.screenshot({
      path: baselinePath, fullPage: false, animations: "disabled", caret: "hide", mask: masks
    });
    return;
  }
  await expect(page).toHaveScreenshot(name, {
    fullPage: false, animations: "disabled", caret: "hide", mask: masks, maxDiffPixelRatio: 0.02
  });
}

async function waitForGame(page: Page, online: boolean): Promise<void> {
  await expect(page.getByTestId("game-screen")).toBeVisible();
  await expect(page.getByTestId("game-canvas")).toHaveAttribute("data-engine-ready", "true", { timeout: 30_000 });
  if (online) await expect(page.getByTestId("connection-status")).toContainText("ONLINE", { timeout: 30_000 });
  await page.evaluate(() => new Promise<void>((resolveFrame) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()));
  }));
}

async function leaveMatch(page: Page): Promise<void> {
  await page.locator(".pause-trigger").evaluate((element) => (element as HTMLButtonElement).click());
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: /LEAVE MATCH/ }).click();
  await expect(page.getByTestId("main-menu")).toBeVisible();
}

async function captureViewportSuite(page: Page, suffix: string): Promise<void> {
  await page.goto("/");
  await expect(page.getByTestId("main-menu")).toBeVisible();
  await captureVisual(page, "menu-" + suffix + ".png");

  await page.getByRole("button", { name: /DEPLOY NOW/ }).click();
  await waitForGame(page, true);
  await captureVisual(page, "industrial-01-" + suffix + ".png");
  await captureVisual(page, "hud-" + suffix + ".png");
  await page.keyboard.down("Tab");
  await expect(page.getByTestId("scoreboard")).toBeVisible();
  await captureVisual(page, "scoreboard-" + suffix + ".png");
  await page.keyboard.up("Tab");
  await leaveMatch(page);

  await page.getByRole("button", { name: /CARGO-02/ }).click();
  await page.getByRole("button", { name: /DEPLOY NOW/ }).click();
  await waitForGame(page, true);
  await expect(page.getByTestId("game-screen")).toHaveAttribute("data-map", "cargo");
  await captureVisual(page, "cargo-02-" + suffix + ".png");
  await leaveMatch(page);

  await page.getByRole("button", { name: /PRACTICE/ }).click();
  await page.getByRole("button", { name: /ENTER TRAINING/ }).click();
  await waitForGame(page, false);
  await expect(page.locator(".practice-readout")).toBeVisible();
  await captureVisual(page, "training-range-" + suffix + ".png");
  await leaveMatch(page);

  await page.getByRole("button", { name: /BOT SKIRMISH/ }).click();
  await page.getByRole("button", { name: /START BOT SKIRMISH/ }).click();
  await waitForGame(page, false);
  await expect(page.locator(".practice-readout")).toBeVisible();
  await captureVisual(page, "bot-skirmish-" + suffix + ".png");
}

test.describe("visual baselines at 1366x768", () => {
  test.use({ viewport: { width: 1366, height: 768 } });
  test("captures menu, maps, HUD, scoreboard, Training Range and Bot Skirmish", async ({ page }) => {
    await captureViewportSuite(page, "1366x768");
  });
});

test.describe("visual baselines at 1920x1080", () => {
  test.use({ viewport: { width: 1920, height: 1080 } });
  test("captures menu, maps, HUD, scoreboard, Training Range and Bot Skirmish", async ({ page }) => {
    await captureViewportSuite(page, "1920x1080");
  });
});
