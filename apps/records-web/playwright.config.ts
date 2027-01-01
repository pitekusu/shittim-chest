import { defineConfig, devices } from "@playwright/test";

const activity = /\/activity(?:-measure)?\.spec\.ts$/;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: "http://127.0.0.1:4173",
    colorScheme: "light",
    launchOptions: { args: ["--font-render-hinting=none"] },
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "desktop-chromium",
      testIgnore: activity,
      grepInvert: /@mobile\b/,
      use: { ...devices["Desktop Chrome"] },
    },
    { name: "mobile-chromium", grepInvert: /@desktop\b/, use: { ...devices["Pixel 7"] } },
    {
      name: "activity-chromium",
      // Don't run six Full HD decoders alongside the 3D renderer on shared CI CPUs.
      dependencies: process.env.CI ? ["desktop-chromium", "mobile-chromium"] : [],
      testMatch: activity,
      grepInvert: /@mobile\b/,
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: "pnpm exec vp preview --host 127.0.0.1 --port 4173",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
  },
});
