/**
 * Live, READ-ONLY smoke for the Networks (Neutron) detail page against the real skyline-apiserver
 * + OpenStack proxy behind the same-origin dev server. It needs the live backend, is opt-in, and
 * never mutates production.
 *
 * Isolated from the hermetic mock suite (no `page.route`): runs ONLY when `LIVE_SMOKE=1`, so a
 * plain `pnpm e2e` never contacts a backend.
 *
 *   PORT=3100 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test networks-detail-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session (region from `LIVE_REGION`), opening a
 * real network's detail page reaches a non-error READ state from
 * live Neutron (GET /v2.0/networks/{id} + /subnets + /extension/ports) — the identity header and
 * accordion render without crashing the console shell.
 *
 * Constraint — read only. It clicks through from the list to ONE network's
 * detail and asserts the read settles. It NEVER opens Edit/Add/Delete and never
 * issues a write or delete against the live cloud — destructive flows are
 * exercised only on the hermetic mock.
 */
import { test, expect, type Page } from "@playwright/test";
import { assertLiveCredentials } from "./fixtures/live-env";

const LIVE = process.env.LIVE_SMOKE === "1";
const LIVE_REGION = process.env.LIVE_REGION ?? "";
const LIVE_USERNAME = process.env.LIVE_USERNAME ?? "";
const LIVE_PASSWORD = process.env.LIVE_PASSWORD ?? "";

async function liveLogin(page: Page) {
  assertLiveCredentials();
  await page.goto("/login");
  const region = page.getByLabel("Region");
  await expect(region).toBeEnabled({ timeout: 15_000 });
  await expect(region).toHaveValue(LIVE_REGION);
  await page.getByLabel("Username").fill(LIVE_USERNAME);
  await page.getByLabel("Password").fill(LIVE_PASSWORD);
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await page.waitForURL((url) => url.pathname === "/", { timeout: 20_000 });
}

test.describe("Live smoke — Networks detail (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("opening a real network's detail settles to a READ state with no shell crash", async ({
    page,
  }) => {
    await liveLogin(page);
    await page.goto("/networks");
    await expect(page.getByRole("heading", { name: "Networks" })).toBeVisible();

    // Need at least one real row to drill into; tolerate a truly empty project.
    const firstRowLink = page.getByRole("row").nth(1).getByRole("link").first();
    const hasRow = await firstRowLink.isVisible().catch(() => false);
    test.skip(!hasRow, "live project has no networks to open");

    await firstRowLink.click();
    await expect(page).toHaveURL(/\/networks\/[^/]+$/);

    // Identity header + action bar render; the page never falls into not-found
    // or a hard error for an id we just clicked from the live list.
    await expect(page.getByRole("button", { name: "Back to Networks" })).toBeVisible();
    await expect(page.getByText("Network not found")).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Edit network" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Subnets/ })).toBeVisible();
  });
});
