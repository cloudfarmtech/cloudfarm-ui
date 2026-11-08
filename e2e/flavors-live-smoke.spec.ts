/**
 * Read-only live smoke for the Flavors (Nova) list against a real
 * skyline-apiserver + OpenStack proxy behind the same-origin dev server.
 *
 * Needs the live backend and is opt-in: it uses no `page.route` and runs only
 * when `LIVE_SMOKE=1`, so a plain `pnpm e2e` never contacts a backend. It never
 * mutates production. Run it like the other live smokes (a dev server WITHOUT
 * the mock's pinned same-origin base):
 *
 *   PORT=3100 pnpm dev --port 3100
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test flavors-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session, the Flavors LIST mounts and
 * reaches a non-error READ state from live Nova GET /flavors/detail (MV 2.79),
 * never the error card.
 *
 * Read only: Flavors is a read-only screen (no create/edit/delete); the single
 * member action ("Launch instance with this flavor") only deep-links to the
 * create flow and is never followed here — this smoke issues GET reads
 * exclusively.
 *
 * Region: the login helper asserts the region select defaults to `LIVE_REGION`
 * (required).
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

test.describe("Live smoke — Flavors (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("login → the list mounts and reads real flavors from live Nova with no shell crash", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });

    await liveLogin(page);
    await page.goto("/flavors");

    await expect(page.getByRole("heading", { name: "Flavors", exact: true })).toBeVisible();

    // Settle to a non-loading READ state: either real rows (a flavor View
    // button) or the friendly empty state — never the error card.
    const errorCard = page.getByText(/Couldn.t load flavors/);
    const anyRow = page.locator('table button[title^="View "]').first();
    const emptyState = page.getByText("No flavors available");

    await expect
      .poll(
        async () =>
          (await anyRow.count()) > 0 || (await emptyState.count()) > 0 || (await errorCard.count()) > 0,
        { timeout: 20_000 },
      )
      .toBe(true);

    await expect(errorCard).toHaveCount(0);

    // If the cloud has flavors, the GiB RAM column renders.
    if ((await anyRow.count()) > 0) {
      await expect(page.getByRole("columnheader", { name: /^RAM/ })).toBeVisible();
    }

    // No uncaught console errors from the live read path.
    expect(errors.filter((e) => !/favicon|ResizeObserver/.test(e)), errors.join("\n")).toHaveLength(0);
  });
});
