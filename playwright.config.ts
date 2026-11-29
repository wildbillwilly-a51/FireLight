import { defineConfig, devices } from "@playwright/test";

// Runs in CI after `npm run build`. Tests share one server and run in order,
// because the last one advances the sample library.
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  reporter: [["list"]],
  outputDir: "test-results/output",
  use: {
    baseURL: "http://127.0.0.1:3200",
    serviceWorkers: "allow",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "phone",
      // Dark is the owner's usual theme; the first test switches to light.
      use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: "dark" },
    },
  ],
  webServer: [
    {
      command: "node scripts/e2e-server.ts",
      url: "http://127.0.0.1:3200/api/health",
      timeout: 120_000,
      reuseExistingServer: false,
      stdout: "pipe",
    },
    {
      // Book files (phase 5): its own server and library, so the sample library tests are unchanged.
      command: "node scripts/e2e-server.ts",
      env: { E2E_BOOKS: "1" },
      url: "http://127.0.0.1:3400/api/health",
      timeout: 120_000,
      reuseExistingServer: false,
      stdout: "pipe",
    },
    {
      command: "node scripts/e2e-local.ts",
      url: "http://127.0.0.1:3500/api/health",
      timeout: 120_000,
      reuseExistingServer: false,
      stdout: "pipe",
    },
  ],
});
