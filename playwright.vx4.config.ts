import { defineConfig, devices } from "@playwright/test";

const chromiumArgs = [
  "--use-gl=swiftshader",
  "--enable-webgl",
  "--ignore-gpu-blocklist",
  "--disable-dev-shm-usage"
];

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: "line",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://127.0.0.1:5174",
    viewport: { width: 1366, height: 768 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
    launchOptions: { args: chromiumArgs }
  },
  projects: [{
    name: "chromium-vx4",
    use: { ...devices["Desktop Chrome"], launchOptions: { args: chromiumArgs } }
  }],
  webServer: [
    {
      command: "npm run dev:server",
      url: "http://127.0.0.1:2568/health/ready",
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        PORT: "2568",
        VITE_GAME_SERVER_URL: "http://127.0.0.1:2568",
        SHOTCLASH_TEST_MODE: "1"
      }
    },
    {
      command: "npm run dev:client -- --port 5174",
      url: "http://127.0.0.1:5174",
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        VITE_GAME_SERVER_URL: "http://127.0.0.1:2568",
        VITE_ENABLE_TEST_HOOKS: "true",
        SHOTCLASH_TEST_MODE: "1"
      }
    }
  ]
});
