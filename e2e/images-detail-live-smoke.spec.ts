/**
 * Read-only live smoke for the Images (Glance v2) detail screen against a real
 * skyline-apiserver + OpenStack proxy behind the same-origin dev server.
 *
 * Needs the live backend and is opt-in: it uses no `page.route` and runs only
 * when `LIVE_SMOKE=1`, so a plain `pnpm e2e` never contacts a backend. It never
 * mutates production. Run it like the other live smokes:
 *
 *   PORT=3100 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test images-detail-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session, the Images list mounts, and
 * drilling into the first real image opens /images/{id} and reaches a non-error
 * read state from live Glance GET /v2/images/{id} — a real detail header, never
 * the error / not-found card.
 *
 * Read only: the detail screen carries write actions (edit / property / protect /
 * deactivate / member add·remove / download / delete), but this smoke never opens
 * a destructive flow and issues GET reads exclusively. The writes are proven on
 * the hermetic mock (images-detail.spec.ts); the destructive legs below are
 * marked test.fixme.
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

test.describe("Live smoke — Images detail (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("drill from the list into a real image and read live Glance detail with no shell crash", async ({
    page,
  }) => {
    await liveLogin(page);
    await page.goto("/images");
    await expect(page.getByRole("heading", { name: "Images" })).toBeVisible();

    // Settle to a non-error list read first.
    await expect(page.getByText("Couldn’t load images")).toHaveCount(0, { timeout: 20_000 });
    const empty = await page
      .getByRole("heading", { name: "No images yet" })
      .isVisible()
      .catch(() => false);
    test.skip(empty, "live project has no images — nothing to drill into");

    // Open the first row's kebab and choose View details → /images/{id}.
    const firstRow = page.getByRole("row").nth(1);
    await expect(firstRow).toBeVisible({ timeout: 20_000 });
    await firstRow.getByRole("button", { name: "Actions" }).click();
    await page
      .getByRole("menu", { name: "Actions" })
      .getByRole("menuitem", { name: "View details" })
      .click();

    await page.waitForURL(/\/images\/[0-9a-f-]{8,}/, { timeout: 20_000 });

    // The detail reaches a healthy READ state: a Back link is always present, and
    // neither the page-error banner nor the not-found surface appears. Poll until
    // the live GET /v2/images/{id} lands (the overview accordion is the tell).
    await expect(page.getByRole("button", { name: "Back to Images" }).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Image not found" })).toHaveCount(0);
    await expect
      .poll(
        async () =>
          page
            .getByRole("button", { name: /^Overview/ })
            .isVisible()
            .catch(() => false),
        { timeout: 20_000 },
      )
      .toBe(true);
    // The error-banner copy must not be present on a healthy detail read.
    await expect(page.getByText("Some sections failed to load")).toHaveCount(0);
  });

  // Destructive / mutating legs — intentionally NOT run against a live cloud.
  // Edit / property / protect / deactivate / member / delete are proven on the
  // hermetic mock (images-detail.spec.ts). Download via CLI makes no network call (it only
  // renders a static `openstack image save` command in a dialog) — nothing to smoke test.
  test.fixme("edit metadata (live PATCH /v2/images/{id}, json-patch)", async () => {});
  test.fixme("add / edit / remove property (live PATCH /v2/images/{id})", async () => {});
  test.fixme("protect / unprotect (live PATCH /v2/images/{id} /protected)", async () => {});
  test.fixme("deactivate / reactivate (live POST /v2/images/{id}/actions/*)", async () => {});
  test.fixme("add / remove member (live POST·DELETE /v2/images/{id}/members)", async () => {});
  test.fixme("delete an unused image (live DELETE /v2/images/{id})", async () => {});
});
