// Interface tests in the browser: Playwright against `npm run dev` with mock data (src/shared/api/mock.ts).
// Run: npm run test:ui. The browser is the installed Google Chrome, Playwright downloads nothing.
import { defineConfig } from "@playwright/test";

// the project has no @types/node: only this much of it is needed
declare const process: { env: Record<string, string | undefined> };

const CI = Boolean(process.env.CI);
// npm run check:push gives a free port: a dev server on 1420 may be of another checkout
const OWN_PORT = process.env.UI_PORT || undefined;
const URL = `http://localhost:${OWN_PORT ?? 1420}`;

export default defineConfig({
  testDir: "e2e/ui",
  // .e2e.ts, not .test.ts: vitest (npm test) must not pick these files up
  testMatch: "**/*.e2e.ts",
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: URL,
    channel: "chrome",
    // the mock data and the fixed clock are in this zone; dates and week start follow the app language
    timezoneId: "Europe/Warsaw",
    locale: "en-GB",
    // wide enough for the view tabs next to the side panel (the toolbar folds at a 1160 px calendar panel)
    viewport: { width: 1440, height: 800 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: OWN_PORT ? `npm run dev -- --port ${OWN_PORT}` : "npm run dev",
    url: URL,
    reuseExistingServer: !CI && !OWN_PORT,
    timeout: 60_000,
  },
});
