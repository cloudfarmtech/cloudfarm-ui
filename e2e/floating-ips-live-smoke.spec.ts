/**
 * Read-only live smoke for the Floating IPs (Neutron) list against a real
 * skyline-apiserver + OpenStack proxy behind the same-origin dev server.
 *
 * Needs the live backend and is opt-in: it uses no `page.route` and runs only
 * when `LIVE_SMOKE=1`, so a plain `pnpm e2e` never contacts a backend. It never
 * mutates production. Run it like the other live smokes (a dev server WITHOUT
 * the mock's pinned same-origin base):
 *
 *   PORT=3100 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test floating-ips-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session, the Floating IPs LIST mounts
 * and reaches a non-error READ state from live Neutron GET /v2.0/floatingips (+
 * the batched external-network / router / qos / servers name maps), never the
 * error card.
 *
 * Read only: the Floating IPs screen carries write actions (allocate POST,
 * associate/disassociate/edit PUT, release DELETE), but this smoke never opens a
 * destructive flow and issues GET reads exclusively. Every write is exercised
 * only on the hermetic mock (floating-ips.spec.ts).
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

test.describe("Live smoke — Floating IPs (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("login → the list mounts and reads real floating IPs from live Neutron with no shell crash", async ({
    page,
  }) => {
    await liveLogin(page);
    await page.goto("/floating-ips");

    await expect(page.getByRole("heading", { name: "Floating IPs", exact: true })).toBeVisible();

    // Settle to a non-loading READ state: either real rows or the friendly empty
    // state — never the error card.
    await expect(page.getByText("Couldn’t load this list")).toHaveCount(0, { timeout: 20_000 });
    const hasRows = await page
      .getByRole("row")
      .nth(1)
      .isVisible()
      .catch(() => false);
    const isEmpty = await page
      .getByText("No floating IPs yet")
      .isVisible()
      .catch(() => false);
    expect(hasRows || isEmpty).toBeTruthy();
  });

  // Destructive legs — intentionally NOT run against a live cloud. The allocate
  // POST, associate/disassociate/edit PUTs, and release DELETE are proven on the
  // hermetic mock (floating-ips.spec.ts) and stay marked fixme here.
  test.fixme("allocate a floating IP (live POST /v2.0/floatingips)", async () => {});
  test.fixme("associate / disassociate / edit (live PUTs)", async () => {});
  test.fixme("release a floating IP (live DELETE)", async () => {});
});
