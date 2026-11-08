import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.PORT ?? 3000);
const BASE_URL = process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  // The default testMatch also picks up *.test.ts, which includes the plain vitest
  // unit test for the live-env helper (e2e/fixtures/live-env.test.ts). Collection
  // is restricted to Playwright specs so that file is not loaded here.
  //
  // Consequence: vitest.config.ts lists the live-env test explicitly rather than by
  // glob, and this testMatch excludes *.test.ts outright, so a new `foo.test.ts`
  // under e2e/ is collected by NEITHER runner and would silently never run. It
  // must be added to the vitest `include` list by hand.
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: BASE_URL,
    // The dev server is often run over HTTPS (`pnpm dev:https`) with a local
    // self-signed certificate, and Next 16 refuses a SECOND dev server in the
    // same directory — so pointing `E2E_BASE_URL` at the running one is the
    // only way to drive the suite without stopping it. Chromium rejects that
    // certificate, and the symptom is an opaque `net::ERR_EMPTY_RESPONSE` on
    // every `page.goto`, which reads like the app is broken rather than like a
    // trust failure. Scoped to https so a plain http run is unchanged.
    ignoreHTTPSErrors: BASE_URL.startsWith("https:"),
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: "pnpm dev",
        port: PORT,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        // The Playwright mocks rely on the same-origin default base so that
        // `page.route("**/api/v1/...")` fires. The base is pinned to "/api/v1"
        // here: @next/env does not override a var already present in the spawned
        // process env, so a NEXT_PUBLIC_SKYLINE_API_BASE from `.env.local` is
        // ignored for the mock suite. An empty string would break it — api.ts only
        // falls back to "/api/v1" when the var is undefined, not when it is empty.
        env: { ...process.env, NEXT_PUBLIC_SKYLINE_API_BASE: "/api/v1" },
      },
});
