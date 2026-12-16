import { test, expect, type Page } from "@playwright/test";

// Headless Chromium rejects native pointer lock with WrongDocumentError.
// Simulate the standard DOM event contract for deterministic input tests.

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

async function deploy(page: Page, nickname: string, mode: "FFA" | "TDM" = "FFA"): Promise<void> {
  await page.goto("/");
  await page.getByLabel("CALLSIGN").fill(nickname);
  if (mode === "TDM") await page.getByRole("group", { name: "Choose game mode" }).getByRole("button", { name: /^TDM/ }).click();
  await page.getByRole("button", { name: /DEPLOY NOW/ }).click();
  await expect(page.getByTestId("game-screen")).toBeVisible();
  await expect(page.getByTestId("connection-status")).toContainText("ONLINE", { timeout: 30_000 });
  await expect(page.getByTestId("game-canvas")).toHaveAttribute("data-engine-ready", "true", { timeout: 30_000 });
}

async function waitForLive(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => window.__SHOTCLASH_TEST__?.getPhase()), { timeout: 15_000 }).toBe("live");
}

async function leaveMatch(page: Page): Promise<void> {
  await page.locator(".pause-trigger").evaluate((element) => (element as HTMLButtonElement).click());
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: /LEAVE MATCH/ }).click();
  await expect(page.getByTestId("main-menu")).toBeVisible();
}

test("independent browsers share an FFA room, synchronize movement and shots, and register hits/kills", async ({ browser }) => {
  const contextA = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const contextB = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const contextC = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  const pageC = await contextC.newPage();
  await Promise.all([installLowGraphics(pageA), installLowGraphics(pageB), installLowGraphics(pageC)]);
  await installPointerLockSimulation(pageA);

  try {
    // Public arenas start their countdown on the first join. Join together so
    // the three clients are present before the server locks the live match.
    await Promise.all([
      deploy(pageA, "Alpha"),
      deploy(pageB, "Bravo"),
      deploy(pageC, "Charlie")
    ]);
    await waitForLive(pageA);
    await waitForLive(pageB);
    await waitForLive(pageC);
    for (const page of [pageA, pageB, pageC]) {
      await expect(page.getByTestId("game-screen")).toHaveAttribute("data-player-count", "3");
      await expect(page.getByTestId("game-screen")).toHaveAttribute("data-remote-player-count", "2");
      await expect(page.getByTestId("game-canvas")).toHaveAttribute("data-remote-character-count", "2");
    }

    await pageA.getByTestId("game-canvas").click();
    await expect.poll(() => pageA.evaluate(
      () => document.pointerLockElement === document.querySelector("canvas")
    )).toBe(true);
    await pageA.keyboard.down("Tab");
    await pageB.keyboard.down("Tab");

    const alphaOnA = pageA.locator('.scoreboard-row[data-player-name="Alpha"]');
    const alphaOnB = pageB.locator('.scoreboard-row[data-player-name="Alpha"]');
    await expect(alphaOnA).toBeVisible();
    await expect(alphaOnB).toBeVisible();
    await expect(pageA.locator('.scoreboard-row[data-player-name="Bravo"]')).toBeVisible();
    await expect(pageA.locator('.scoreboard-row[data-player-name="Charlie"]')).toBeVisible();
    await pageA.keyboard.up("Tab");
    await pageB.keyboard.up("Tab");

    const remoteShotsBefore = Number(await pageB.getByTestId("game-screen").getAttribute("data-remote-shots"));
    await pageA.mouse.down({ button: "left" });
    await pageA.mouse.up({ button: "left" });
    await expect.poll(async () => Number(
      await pageB.getByTestId("game-screen").getAttribute("data-remote-shots")
    ), { timeout: 10_000 }).toBeGreaterThan(remoteShotsBefore);

    for (let shot = 0; shot < 4; shot += 1) {
      const currentKills = await pageA.evaluate(() => window.__SHOTCLASH_TEST__?.getPlayerStats("Alpha")?.kills ?? 0);
      if (currentKills >= 1) break;
      const ammoBefore = await pageA.evaluate(() => window.__SHOTCLASH_TEST__?.getPlayerStats("Alpha")?.ammo ?? 0);
      const sent = await pageA.evaluate(() => window.__SHOTCLASH_TEST__?.shootAt("Charlie"));
      expect(sent).toBe(true);
      await expect.poll(
        () => pageA.evaluate(() => window.__SHOTCLASH_TEST__?.getPlayerStats("Alpha")?.ammo ?? ammoBefore),
        { timeout: 3_000 }
      ).toBeLessThan(ammoBefore);
    }
    await expect.poll(
      () => pageA.evaluate(() => window.__SHOTCLASH_TEST__?.getPlayerStats("Alpha")?.kills ?? 0),
      { timeout: 10_000 }
    ).toBe(1);
    await expect.poll(
      () => pageC.evaluate(() => window.__SHOTCLASH_TEST__?.getPlayerStats("Charlie")?.deaths ?? 0),
      { timeout: 10_000 }
    ).toBe(1);

    const beforePosition = await pageA.evaluate(() => window.__SHOTCLASH_TEST__?.getPlayerPosition("Alpha"));
    await pageA.keyboard.down("w");
    await expect.poll(
      () => pageA.evaluate(() => window.__SHOTCLASH_TEST__?.getPlayerPosition("Alpha")),
      { timeout: 10_000 }
    ).not.toEqual(beforePosition);
    await pageA.keyboard.up("w");
    const synchronizedPosition = await pageA.evaluate(() => window.__SHOTCLASH_TEST__?.getPlayerPosition("Alpha"));
    await expect.poll(
      () => pageB.evaluate(() => window.__SHOTCLASH_TEST__?.getPlayerPosition("Alpha")),
      { timeout: 10_000 }
    ).toEqual(synchronizedPosition);
  } finally {
    await contextA.close();
    await contextB.close();
    await contextC.close();
  }
});

test("two TDM browser clients receive opposing team assignments", async ({ browser }) => {
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();

  try {
    await deploy(pageA, "RedCandidate", "TDM");
    await deploy(pageB, "BlueCandidate", "TDM");
    await waitForLive(pageA);
    await waitForLive(pageB);
    await expect(pageA.getByTestId("game-screen")).toHaveAttribute("data-player-count", "2");
    await pageA.keyboard.down("Tab");
    const redCandidate = pageA.locator('.scoreboard-row[data-player-name="RedCandidate"]');
    const blueCandidate = pageA.locator('.scoreboard-row[data-player-name="BlueCandidate"]');
    await expect(redCandidate).toBeVisible();
    await expect(blueCandidate).toBeVisible();
    expect(await redCandidate.getAttribute("data-team")).not.toBe(await blueCandidate.getAttribute("data-team"));
  } finally {
    await contextA.close();
    await contextB.close();
  }
});

test("private invite join, invalid code rejection, disconnect and reconnect", async ({ browser }) => {
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();

  try {
    await pageA.goto("/");
    await pageA.getByLabel("CALLSIGN").fill("PrivateHost");
    await pageA.getByRole("button", { name: /CREATE PRIVATE FFA ROOM/ }).click();
    await expect(pageA.locator(".room-code-button")).toBeVisible({ timeout: 30_000 });
    await expect(pageA.getByTestId("connection-status")).toContainText("ONLINE", { timeout: 30_000 });

    await pageB.goto("/");
    await pageB.getByLabel("CALLSIGN").fill("PrivateGuest");
    const roomCodeText = await pageA.locator(".room-code-button").innerText();
    const inviteCode = roomCodeText.match(/[A-F0-9]{6}/)?.[0];
    expect(inviteCode).toBeTruthy();
    await pageB.getByLabel("Six-character private invite code").fill(inviteCode!);
    await pageB.getByRole("button", { name: "JOIN", exact: true }).click();
    await expect(pageB.getByTestId("connection-status")).toContainText("ONLINE", { timeout: 30_000 });
    await waitForLive(pageA);
    await waitForLive(pageB);
    await expect(pageA.getByTestId("game-screen")).toHaveAttribute("data-player-count", "2");
    await expect(pageB.getByTestId("game-screen")).toHaveAttribute("data-player-count", "2");

    await pageA.keyboard.down("Tab");
    const guestRow = pageA.locator('.scoreboard-row[data-player-name="PrivateGuest"]');
    await expect(guestRow).toBeVisible();
    await contextB.setOffline(true);
    await expect(pageB.getByTestId("connection-status")).toContainText("RECONNECTING", { timeout: 15_000 });
    await expect(guestRow).toContainText("RECONNECTING", { timeout: 15_000 });

    await contextB.setOffline(false);
    await expect(pageB.getByTestId("connection-status")).toContainText("RECONNECTED", { timeout: 30_000 });
    await expect(guestRow).toContainText("ACTIVE", { timeout: 15_000 });

    await leaveMatch(pageB);
    await pageB.getByLabel("Six-character private invite code").fill("ZZZZZZ");
    await pageB.getByRole("button", { name: "JOIN", exact: true }).click();
    await expect(pageB.getByTestId("error-message")).toContainText("Invite code", { timeout: 15_000 });
  } finally {
    await contextA.close();
    await contextB.close();
  }
});
