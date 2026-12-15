import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? 5173);
const chromiumArgs = [
  "--use-gl=swiftshader",
  "--enable-webgl",
  "--ignore-gpu-blocklist",
  "--disable-dev-shm-usage"
];

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : undefined,
  timeout: 90_000,
  expect: {
    timeout: 15_000,
    toHaveScreenshot: { animations: "disabled", caret: "hide", maxDiffPixelRatio: 0.02 }
  },
  reporter: process.env.CI
    ? [["list"], ["html", { outputFolder: "playwright-report", open: "never" }]]
    : "list",
  snapshotPathTemplate: "{testDir}/__screenshots__/{arg}{ext}",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://127.0.0.1:" + port,
    viewport: { width: 1366, height: 768 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    launchOptions: { args: chromiumArgs }
  },
  projects: [{
    name: "chromium",
    use: { ...devices["Desktop Chrome"], launchOptions: { args: chromiumArgs } }
  }],
  webServer: {
    command: "npm run dev",
    url: "http://127.0.0.1:" + port,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      PORT: "2567",
      VITE_GAME_SERVER_URL: "http://127.0.0.1:2567",
      SHOTCLASH_TEST_MODE: "1"
    }
  }
});
