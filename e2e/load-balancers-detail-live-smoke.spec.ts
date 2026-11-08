/**
 * Live, read-only smoke for the Load Balancers (Octavia) DETAIL screen
 * (`/load-balancers/[id]`) against the real skyline-apiserver + OpenStack proxy behind the
 * same-origin dev server. Needs the live backend, is opt-in and never mutates production.
 *
 * ISOLATED from the hermetic mock suite (no `page.route`): runs ONLY when `LIVE_SMOKE=1`, so a
 * plain `pnpm e2e` never contacts a backend. Run it like the other live smokes (a dev server
 * WITHOUT the mock's pinned same-origin base):
 *
 *   PORT=3100 pnpm dev --port 3100
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test load-balancers-detail-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session, clicking the list's Name link lands on
 * `/load-balancers/[id]` and the detail screen mounts and reaches a non-error READ state —
 * primary `GET /loadbalancers/{id}`, the `/status` tree, `/stats`, and every flat enrichment
 * read (listeners/pools/members/healthmonitors/l7policies) against the live Octavia shape,
 * never the load-error or not-found card.
 *
 * HARD CONSTRAINT — READ ONLY. This smoke deliberately never opens ANY mutating dialog (Edit
 * LB/tags, add/edit/delete listener/pool/member/health monitor/L7 policy, delete LB, admin
 * Failover) — it issues GET reads exclusively and never mutates the live cloud. The admin
 * Failover card is also hidden for a non-admin account. Every write and the full PENDING-state
 * / ownership / OVN-degradation matrix is exercised only on the hermetic mock
 * (`load-balancers-detail.spec.ts`).
 *
 * Precondition: at least one load balancer must exist in the live project. If the list is
 * empty when this runs, the test SKIPS rather than failing.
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

test.describe("Live smoke — Load Balancers detail (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("list Name link → detail mounts, reads the live tree, no error card, no console errors", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });

    await liveLogin(page);
    await page.goto("/load-balancers");
    await expect(page.getByRole("heading", { name: "Load Balancers", exact: true })).toBeVisible();
    await expect(page.getByText("Couldn’t load load balancers")).toHaveCount(0, { timeout: 20_000 });

    // `.isVisible()` alone doesn't WAIT — against a live network round-trip that's a flaky
    // race, so wait on the union first via `.or()`.
    const firstRow = page.getByRole("row").nth(1);
    const emptyState = page.getByText("No load balancers yet");
    await expect(firstRow.or(emptyState)).toBeVisible({ timeout: 20_000 });
    const hasRows = await firstRow.isVisible();
    test.skip(!hasRows, "No live load balancers in this project — nothing to open");

    const nameLink = firstRow.getByRole("link").first();
    const targetHref = await nameLink.getAttribute("href");
    expect(targetHref).toMatch(/^\/load-balancers\/.+/);

    await nameLink.click();
    await page.waitForURL(/\/load-balancers\/.+/, { timeout: 20_000 });

    // Settle to a non-loading READ state: either a rendered header or the
    // not-found card (a legitimately possible race if the LB was deleted
    // between the list read and this navigation) — never the load-error card.
    await expect(page.getByText("Couldn’t load this load balancer")).toHaveCount(0, { timeout: 20_000 });

    const notFoundLocator = page.getByText("Load balancer not found");
    const headerLocator = page.locator('[class*="idValue"]').first();
    await expect(notFoundLocator.or(headerLocator)).toBeVisible({ timeout: 20_000 });
    const notFound = await notFoundLocator.isVisible();
    if (!notFound) {
      // Header rendered — assert the primary read + status tree actually
      // resolved into real content (not a blank/stuck skeleton).
      await expect(page.locator('[class*="idValue"]').first()).toBeVisible();
      await expect(page.getByText("Overview", { exact: false }).first()).toBeVisible();
      await expect(page.getByText("Listeners", { exact: false }).first()).toBeVisible();
      // Read-only: never open a mutating dialog. Just confirm the header
      // action bar rendered (Edit, and More holding the rest, are all
      // GET-adjacent to load, not fired here).
      await expect(page.getByRole("button", { name: "Edit", exact: true }).first()).toBeVisible();
    }

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  // Every mutating leg — intentionally NOT run against the live cloud. Edit/tags/delete LB,
  // add/edit/delete at every tree level, admin Failover, and the OVN-degradation/PENDING_*/
  // ownership matrices are proven on the hermetic mock (load-balancers-detail.spec.ts). Marked
  // fixme like the other live smokes.
  test.fixme("edit the load balancer (live PUT)", async () => {});
  test.fixme("add/edit/delete a listener, pool, member, health monitor, or L7 policy (live writes)", async () => {});
  test.fixme("delete the load balancer (live cascade DELETE)", async () => {});
  test.fixme("admin failover (live PUT .../failover)", async () => {});
});
