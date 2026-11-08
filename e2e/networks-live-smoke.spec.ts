/**
 * Live, READ-ONLY smoke for the Networks (Neutron) list against the real skyline-apiserver +
 * OpenStack proxy behind the same-origin dev server. It needs the live backend, is opt-in, and
 * never mutates production.
 *
 * Isolated from the hermetic mock suite (no `page.route`): runs ONLY when `LIVE_SMOKE=1`, so a
 * plain `pnpm e2e` never contacts a backend. Run it like the other live smokes:
 *
 *   PORT=3100 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test networks-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session (region from `LIVE_REGION`), the
 * Networks LIST mounts and reaches a non-error READ state from live Neutron
 * GET /v2.0/networks — the table renders real rows (or a true empty state)
 * without crashing the console shell.
 *
 * Constraint — read only. The Networks list carries write actions (per-row + bulk Delete, with a
 * ports pre-flight), but this smoke never opens a delete: it only mounts the list and asserts the
 * live Neutron read settles. It issues GET reads exclusively and never mutates the live cloud (the
 * delete fan-out is exercised only on the hermetic mock).
 *
 * Region note: the login helper asserts the region select defaults to `LIVE_REGION`.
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

test.describe("Live smoke — Networks (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("the list mounts and reads real networks from live Neutron with no shell crash", async ({
    page,
  }) => {
    await liveLogin(page);
    await page.goto("/networks");

    await expect(page.getByRole("heading", { name: "Networks" })).toBeVisible();

    // Settle to a non-loading READ state: either real rows or the friendly empty
    // state — never the error card.
    await expect(page.getByText("Couldn’t load this list")).toHaveCount(0, { timeout: 20_000 });
    const hasRows = await page
      .getByRole("row")
      .nth(1)
      .isVisible()
      .catch(() => false);
    const isEmpty = await page
      .getByText("No networks yet")
      .isVisible()
      .catch(() => false);
    expect(hasRows || isEmpty).toBeTruthy();
  });
});
