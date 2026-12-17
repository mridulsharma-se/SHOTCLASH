import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? 5173);
const serverPort = Number(process.env.E2E_SERVER_PORT ?? 2567);
const useHardwareGpu = process.env.E2E_USE_HARDWARE_GPU === "true";
const chromiumArgs = [
  ...(useHardwareGpu ? ["--use-gl=angle", "--use-angle=metal"] : ["--use-gl=swiftshader"]),
  "--enable-webgl",
  "--ignore-gpu-blocklist",
  "--disable-dev-shm-usage"
];

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  // Public matchmaking specs intentionally share one Colyseus test server.
  // Parallel workers can fill the same public room and make unrelated tests flaky.
  workers: 1,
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
    // Video encoding is disproportionately expensive with software WebGL.
    // Screenshots and traces remain available for failed tests.
    video: "off",
    launchOptions: { args: chromiumArgs }
  },
  projects: [{
    name: "chromium",
    use: { ...devices["Desktop Chrome"], launchOptions: { args: chromiumArgs } }
  }],
  webServer: {
    command: "npm run dev",
    // Vite becomes ready before Colyseus. Wait for the authoritative server's
    // readiness endpoint so the first deployment cannot race room registration.
    url: `http://127.0.0.1:${serverPort}/health/ready`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      E2E_PORT: String(port),
      E2E_DISABLE_HMR: "true",
      PORT: String(serverPort),
      VITE_GAME_SERVER_URL: `http://127.0.0.1:${serverPort}`,
      VITE_ENABLE_TEST_HOOKS: "true",
      SHOTCLASH_TEST_MODE: "1"
    }
  }
});
