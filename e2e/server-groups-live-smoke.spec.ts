/**
 * Live, read-only smoke for the Server Groups (Nova) list against the real
 * skyline-apiserver + OpenStack proxy behind the same-origin dev server.
 *
 * Isolated from the hermetic mock suite (no `page.route`): it needs the live backend
 * and is opt-in — it runs only when `LIVE_SMOKE=1`, so a plain `pnpm e2e` never
 * contacts a backend. Run it like the other live smokes (a dev server without the
 * mock's pinned same-origin base):
 *
 *   PORT=3100 pnpm dev --port 3100
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test server-groups-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session, the Server Groups list
 * mounts and reaches a non-error read state from live Nova GET /os-server-groups
 * (microversion 2.79), never the error card.
 *
 * Read-only. The Server Groups screen carries write actions (create POST, delete
 * DELETE), but this smoke never opens a destructive flow: it issues GET reads
 * exclusively and never mutates the live cloud. Every write — the create
 * conditional-rule POST and the bulk partial-success delete fan-out — is exercised
 * only on the hermetic mock (server-groups.spec.ts).
 *
 * The login helper asserts the Region field holds `LIVE_REGION` (required).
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

test.describe("Live smoke — Server Groups (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("login → the list mounts and reads real server groups from live Nova with no shell crash", async ({
    page,
  }) => {
    await liveLogin(page);
    await page.goto("/server-groups");

    await expect(page.getByRole("heading", { name: "Server Groups", exact: true })).toBeVisible();

    // Settle to a non-loading READ state: either real rows or the friendly empty
    // state ("No server groups yet" — empty is NORMAL) — never the error card.
    await expect(page.getByText(/Couldn.t load server groups/)).toHaveCount(0, { timeout: 20_000 });
    const hasRows = await page
      .getByRole("row")
      .nth(1)
      .isVisible()
      .catch(() => false);
    const isEmpty = await page
      .getByText("No server groups yet")
      .isVisible()
      .catch(() => false);
    expect(hasRows || isEmpty).toBeTruthy();
  });

  test("a row's View dialog opens read-only against live data (no edit affordance)", async ({
    page,
  }) => {
    await liveLogin(page);
    await page.goto("/server-groups");
    await expect(page.getByRole("heading", { name: "Server Groups", exact: true })).toBeVisible();
    await expect(page.getByText(/Couldn.t load server groups/)).toHaveCount(0, { timeout: 20_000 });

    // If the live project has no server groups, the View leg is not applicable.
    const empty = await page
      .getByText("No server groups yet")
      .isVisible()
      .catch(() => false);
    test.skip(empty, "no live server groups to view — skipping the View leg");

    // Open the first row's View dialog via its Name cell (a button, not a nav).
    const nameButton = page.getByRole("row").nth(1).getByRole("button").first();
    await nameButton.click();
    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    // Read-only + immutable — no edit/save affordance.
    await expect(dlg.getByRole("button", { name: /edit/i })).toHaveCount(0);
    await expect(dlg.getByRole("button", { name: /save/i })).toHaveCount(0);
  });

  // Destructive live legs — intentionally not run against the live cloud. The
  // create POST and the delete DELETE (single + bulk fan-out) are covered on the
  // hermetic mock (server-groups.spec.ts). Marked fixme like the other live smokes.
  test.fixme("create a server group (live POST /os-server-groups)", async () => {});
  test.fixme("delete a server group (live DELETE /os-server-groups/{id})", async () => {});
});
