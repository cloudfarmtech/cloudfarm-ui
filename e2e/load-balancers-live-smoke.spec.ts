/**
 * Live, read-only smoke for the Load Balancers (Octavia) LIST against the real
 * skyline-apiserver + OpenStack proxy behind the same-origin dev server. Needs the live
 * backend, is opt-in and never mutates production.
 *
 * ISOLATED from the hermetic mock suite (no `page.route`): runs ONLY when `LIVE_SMOKE=1`, so a
 * plain `pnpm e2e` never contacts a backend. Run it like the other live smokes (a dev server
 * WITHOUT the mock's pinned same-origin base):
 *
 *   PORT=3100 pnpm dev --port 3100
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test load-balancers-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session, the Load Balancers LIST mounts and
 * reaches a non-error READ state from live Octavia GET /v2/lbaas/loadbalancers (catalog key
 * "octavia" — see `src/lib/openstack/catalog.ts`), never the error card. This ALSO indirectly
 * proves the service catalog carries an `octavia` entry (the catalog-missing precondition path
 * is exercised only on the hermetic mock in `load-balancers.spec.ts`, since a live catalog
 * cannot be forced to omit a service).
 *
 * HARD CONSTRAINT — READ ONLY. See `load-balancers-detail-live-smoke.spec.ts` for the live,
 * read-only detail smoke, and `load-balancers-create-live-smoke.spec.ts` for the create
 * screen's live read-only leg (form mounts, live picker wiring) plus its gated, opt-in,
 * mutating nested-POST leg. This LIST smoke deliberately never opens the destructive delete
 * flow — it issues GET reads exclusively and never mutates the live cloud. Every write (single
 * + bulk cascade delete, PENDING_* action-lock, partial-success accounting) is exercised only
 * on the hermetic mock (`load-balancers.spec.ts`).
 *
 * Region note: the login helper asserts the Region field defaults to `LIVE_REGION`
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

test.describe("Live smoke — Load Balancers (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("login → the list mounts and reads real load balancers from live Octavia with no shell crash", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });

    await liveLogin(page);
    await page.goto("/load-balancers");

    await expect(page.getByRole("heading", { name: "Load Balancers", exact: true })).toBeVisible();

    // Settle to a non-loading READ state: either real rows or the friendly empty state — never
    // the error card (which would also fire when the catalog lacks Octavia). `.isVisible()`
    // alone doesn't WAIT (it's an instant snapshot) — against a live network round-trip that's
    // a flaky race, so wait on the union first via `.or()`, then take the instant read of which
    // branch actually resolved.
    await expect(page.getByText("Couldn’t load load balancers")).toHaveCount(0, { timeout: 20_000 });
    const firstRow = page.getByRole("row").nth(1);
    const emptyState = page.getByText("No load balancers yet");
    await expect(firstRow.or(emptyState)).toBeVisible({ timeout: 20_000 });
    const hasRows = await firstRow.isVisible();
    const isEmpty = await emptyState.isVisible();
    expect(hasRows || isEmpty).toBeTruthy();

    // The header carries a "Create Load Balancer" link to /load-balancers/new, and the Name
    // column is a link — checked on the first real row, if any.
    await expect(page.getByRole("link", { name: "Create Load Balancer" })).toHaveAttribute(
      "href",
      "/load-balancers/new",
    );
    if (hasRows) {
      await expect(page.getByRole("row").nth(1).getByRole("link")).toHaveCount(1);
    }

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  // Destructive live legs — intentionally NOT run against the live cloud. Single/bulk cascade
  // delete, the PENDING_* action-lock, and partial-success accounting are proven on the
  // hermetic mock (load-balancers.spec.ts). Marked fixme like the other live smokes.
  test.fixme("cascade delete a load balancer (live DELETE ?cascade=true)", async () => {});
  test.fixme("bulk cascade delete with partial success (live DELETEs)", async () => {});
});
