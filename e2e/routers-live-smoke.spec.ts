/**
 * READ-ONLY smoke for the Routers (Neutron L3) LIST + DETAIL against the live
 * skyline-apiserver + OpenStack proxy behind the same-origin dev server. It needs
 * the live backend, is opt-in, and never mutates production.
 *
 * ISOLATED from the hermetic mock suite (no `page.route`): runs ONLY when
 * `LIVE_SMOKE=1`, so a plain `pnpm e2e` never contacts a backend. Run it like
 * the other live smokes:
 *
 *   PORT=3100 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test routers-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session in the region named by
 * LIVE_REGION (required), the Routers LIST mounts and reaches a non-error
 * READ state from live Neutron GET /v2.0/routers (+ the external-network name map),
 * and a row drills into the DETAIL page which settles to a non-error read.
 *
 * HARD CONSTRAINT — READ ONLY. The Routers screens carry write actions (create
 * modal, gateway/interface/route mutations, delete), but this smoke deliberately
 * never opens a destructive flow: it issues GET reads exclusively and never
 * mutates the live cloud. The create + teardown writes are exercised only on the
 * hermetic mock; the live destructive legs are gated as test.fixme below.
 *
 * Region note: the login helper asserts the region select defaults to LIVE_REGION.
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

test.describe("Live smoke — Routers (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("the list mounts and reads real routers from live Neutron with no shell crash", async ({
    page,
  }) => {
    await liveLogin(page);
    await page.goto("/routers");

    await expect(page.getByRole("heading", { name: "Routers" })).toBeVisible();

    // Settle to a non-loading READ state: either real rows or the friendly empty
    // state — never the error card.
    await expect(page.getByText("Couldn’t load this list")).toHaveCount(0, { timeout: 20_000 });
    const hasRows = await page
      .getByRole("row")
      .nth(1)
      .isVisible()
      .catch(() => false);
    const isEmpty = await page
      .getByText("No routers yet")
      .isVisible()
      .catch(() => false);
    expect(hasRows || isEmpty).toBeTruthy();
  });

  test("a router row drills into the detail page, which settles to a non-error read", async ({
    page,
  }) => {
    await liveLogin(page);
    await page.goto("/routers");
    await expect(page.getByRole("heading", { name: "Routers" })).toBeVisible();
    await expect(page.getByText("Couldn’t load this list")).toHaveCount(0, { timeout: 20_000 });

    const firstName = page
      .getByRole("row")
      .nth(1)
      .getByRole("link")
      .first();
    const hasRow = await firstName.isVisible().catch(() => false);
    test.skip(!hasRow, "no routers in the live project — nothing to drill into");

    await firstName.click();
    await page.waitForURL(/\/routers\/[^/]+$/, { timeout: 20_000 });

    // The detail page settles to a non-error read (no not-found / error chrome).
    await expect(page.getByRole("heading", { name: "Router not found" })).toHaveCount(0, {
      timeout: 20_000,
    });
    await expect(page.getByRole("heading", { name: "Couldn’t load this router" })).toHaveCount(0);
    // The action bar renders → the page reached the ready state.
    await expect(page.getByRole("button", { name: "Edit router" })).toBeVisible({ timeout: 20_000 });
  });

  // Destructive live legs — intentionally NOT run against the live cloud. The
  // create-modal POST, the gateway/interface/route mutations, and the DELETE are
  // proven on the hermetic mock (routers.spec.ts / routers-detail.spec.ts). Gated
  // as fixme like the networks/servers live smokes.
  test.fixme("create a router via the modal (live POST /v2.0/routers)", async () => {});
  test.fixme("add/remove interface + add route (live PUTs)", async () => {});
  test.fixme("clear gateway + delete the router (live PUT/DELETE)", async () => {});
});
