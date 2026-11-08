/**
 * Live, read-only smoke for the Snapshots (Cinder) list against a real
 * skyline-apiserver + OpenStack proxy behind the same-origin dev server.
 *
 * Isolated from the hermetic mock suite (no `page.route`): runs only when
 * `LIVE_SMOKE=1`, so a plain `pnpm e2e` never contacts a backend. Run it like the
 * other live smokes (a dev server WITHOUT the mock's pinned same-origin base):
 *
 *   PORT=3100 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test volume-snapshots-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session, the Snapshots LIST mounts and
 * reaches a non-error READ state from live Cinder GET /snapshots/detail (joined to
 * GET /volumes/detail), never the error card.
 *
 * Read only. The Snapshots screen carries write actions (create POST, edit PUT,
 * create-volume-from-snapshot POST, delete DELETE + bulk), but this smoke
 * deliberately never opens a destructive flow: it issues GET reads exclusively and
 * never mutates the live cloud. Every write — the Force-gated create, the
 * size-floor restore + deep-link, the verbatim dependent-volumes 400, and the bulk
 * partial-success fan-out — is exercised only on the hermetic mock
 * (volume-snapshots.spec.ts).
 *
 * The region comes from `LIVE_REGION` (required); the login helper asserts the
 * Region field shows it.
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

test.describe("Live smoke — Snapshots (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("login → the list mounts and reads real snapshots from live Cinder with no shell crash", async ({
    page,
  }) => {
    await liveLogin(page);
    await page.goto("/volume-snapshots");

    await expect(page.getByRole("heading", { name: "Volume Snapshots", exact: true })).toBeVisible();

    // Settle to a non-loading READ state: either real rows or the friendly empty
    // state — never the error card.
    await expect(page.getByText(/Couldn.t load snapshots/)).toHaveCount(0, { timeout: 20_000 });
    const hasRows = await page
      .getByRole("row")
      .nth(1)
      .isVisible()
      .catch(() => false);
    const isEmpty = await page
      .getByText("No snapshots yet")
      .isVisible()
      .catch(() => false);
    expect(hasRows || isEmpty).toBeTruthy();
  });

  // Destructive live legs — intentionally NOT run against the live cloud. The
  // Force-gated create POST, edit PUT, create-volume-from-snapshot POST + deep
  // link, and delete DELETE (single + bulk fan-out + dependent-volumes 400) are
  // proven on the hermetic mock (volume-snapshots.spec.ts). Gated as fixme like
  // the other live smokes.
  test.fixme("create a snapshot (live POST /snapshots)", async () => {});
  test.fixme("edit a snapshot (live PUT /snapshots/{id})", async () => {});
  test.fixme("create a volume from a snapshot (live POST /volumes)", async () => {});
  test.fixme("delete a snapshot (live DELETE /snapshots/{id})", async () => {});
});
