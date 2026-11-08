/**
 * Live, read-only smoke for the Volume Backups (Cinder) list against the real
 * skyline-apiserver + OpenStack proxy behind the same-origin dev server.
 *
 * Isolated from the hermetic mock suite (no `page.route`): runs only when
 * `LIVE_SMOKE=1`, so a plain `pnpm e2e` never contacts a backend. Run it like the
 * other live smokes (a dev server without the mock's pinned same-origin base):
 *
 *   PORT=3110 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3110 \
 *     pnpm exec playwright test backups-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session, the Backups list mounts and
 * reaches a non-error read state from Cinder GET /backups/detail (joined to
 * GET /volumes/detail), never the error card.
 *
 * Read-only. The Backups screen carries write actions (create POST, restore POST,
 * edit PUT, delete DELETE + bulk), but this smoke never opens a destructive flow:
 * it issues GET reads exclusively and never mutates the live cloud. Every write —
 * the auto-force create, the restore-to-new deep link, the overwrite-ack
 * restore-to-existing, the verbatim dependent-backups 400, the restore-size 400,
 * and the bulk partial-success fan-out — is exercised only on the hermetic mock
 * (backups.spec.ts).
 *
 * Region note: the login helper asserts the region field holds `LIVE_REGION`
 * (required) before signing in.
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

test.describe("Live smoke — Backups (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("login → the list mounts and reads real backups from Cinder with no shell crash", async ({
    page,
  }) => {
    await liveLogin(page);
    await page.goto("/backups");

    await expect(page.getByRole("heading", { name: "Volume Backups", exact: true })).toBeVisible();

    // Settle to a non-loading read state: either real rows or the friendly empty
    // state — never the error card.
    await expect(page.getByText(/Couldn.t load backups/)).toHaveCount(0, { timeout: 20_000 });
    const hasRows = await page
      .getByRole("row")
      .nth(1)
      .isVisible()
      .catch(() => false);
    const isEmpty = await page
      .getByText("No backups yet")
      .isVisible()
      .catch(() => false);
    expect(hasRows || isEmpty).toBeTruthy();
  });

  // Destructive legs are not run against the live cloud. The auto-force create
  // POST, restore POST (new + existing + deep link), edit PUT, and delete DELETE
  // (single + bulk fan-out + dependent-backups 400) are covered on the hermetic
  // mock (backups.spec.ts). Marked fixme like the other live smokes.
  test.fixme("create a backup (live POST /backups)", async () => {});
  test.fixme("restore a backup to a new volume (live POST /backups/{id}/restore)", async () => {});
  test.fixme("edit a backup (live PUT /backups/{id})", async () => {});
  test.fixme("delete a backup (live DELETE /backups/{id})", async () => {});
});
