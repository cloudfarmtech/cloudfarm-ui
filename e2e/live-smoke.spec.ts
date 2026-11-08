/**
 * Live smoke (real skyline-apiserver behind the same-origin proxy). Needs the live backend, is
 * opt-in and never mutates production.
 *
 * This spec is deliberately ISOLATED from the hermetic mock suite:
 *   - It installs NO route interception — every `/api/v1/*` request hits the real
 *     backend through Next's server-side rewrite (next.config.ts:
 *     `/api/v1/:path*` → `${SKYLINE_PROXY_TARGET}/:path*`).
 *   - It only runs when `LIVE_SMOKE=1`, so `playwright test` (no args) never
 *     contacts a backend and the mock suite stays deterministic.
 *
 * Run it against a FRESH dev server started WITHOUT NEXT_PUBLIC_SKYLINE_API_BASE
 * (so api.ts falls back to same-origin "/api/v1") and with SKYLINE_PROXY_TARGET
 * at its default (the live skyline). Point Playwright at that server with
 * E2E_BASE_URL so the config's mock webServer is not spawned:
 *
 *   PORT=3100 pnpm dev                       # in one shell
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test live-smoke.spec.ts
 *
 * What it proves: the httpOnly skyline `session` cookie set by /login is
 * first-party through the same-origin proxy, so authenticated follow-up requests
 * (the Overview's data layer) succeed and the app lands on "/".
 */
import { test, expect } from "@playwright/test";
import { assertLiveCredentials } from "./fixtures/live-env";

const LIVE = process.env.LIVE_SMOKE === "1";
const LIVE_REGION = process.env.LIVE_REGION ?? "";
const LIVE_USERNAME = process.env.LIVE_USERNAME ?? "";
const LIVE_PASSWORD = process.env.LIVE_PASSWORD ?? "";

test.describe("Live smoke — real login through the same-origin proxy", () => {
  test.skip(!LIVE, "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)");

  test("logs in against the live skyline and lands on the Overview", async ({ page }) => {
    assertLiveCredentials();
    // No page.route() here — requests go to the real backend via the proxy.

    await page.goto("/login");
    await expect(
      page.getByRole("heading", { name: /sign in to your private cloud/i }),
    ).toBeVisible();

    // The region Select is DYNAMIC: wait for the live catalog (GET /contrib/regions, pre-auth)
    // to load before submitting. A single-region backend makes the select default to it and
    // enable.
    const region = page.getByLabel("Region");
    await expect(region).toBeEnabled({ timeout: 15_000 });
    await expect(region).toHaveValue(LIVE_REGION);

    // Real credentials (domain stays "Default", the prefilled value).
    await page.getByLabel("Username").fill(LIVE_USERNAME);
    await page.getByLabel("Password").fill(LIVE_PASSWORD);
    await expect(page.getByLabel("Domain")).toHaveValue("Default");

    const signIn = page.getByRole("button", { name: /^sign in$/i });
    await expect(signIn).toBeEnabled();
    await signIn.click();

    // A single-project account gets no project picker: the app re-scopes server-side and
    // navigates straight to the Overview at "/".
    await expect(page.getByRole("heading", { name: /choose a project/i })).toHaveCount(0);

    // Acceptance: we leave /login and land on "/" with the Overview rendered.
    await page.waitForURL((url) => url.pathname === "/", { timeout: 20_000 });
    expect(new URL(page.url()).pathname).toBe("/");

    // Proof the authenticated session cookie worked first-party: the Overview
    // shell renders its "… Overview" heading (only reachable post-auth; an
    // unauthenticated "/" bounces back to /login).
    await expect(page.getByRole("heading", { name: /Overview$/ })).toBeVisible({
      timeout: 20_000,
    });
    expect(new URL(page.url()).pathname).toBe("/");
  });
});
