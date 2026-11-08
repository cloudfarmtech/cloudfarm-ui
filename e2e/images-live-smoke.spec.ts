/**
 * Read-only smoke for the Images (Glance v2) list against the live backend: the
 * skyline-apiserver + OpenStack proxy behind the same-origin dev server. It needs the
 * live backend, is opt-in, and never mutates production.
 *
 * Isolated from the hermetic mock suite (no `page.route`): runs only when
 * `LIVE_SMOKE=1`, so a plain `pnpm e2e` never contacts a backend. Run it like the
 * other live smokes:
 *
 *   PORT=3100 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test images-live-smoke.spec.ts
 *
 * What it checks: with a real authenticated session in the region named by
 * `LIVE_REGION`, the Images list mounts and reaches a non-error READ state from live Glance
 * GET /v2/images — real rows or the friendly empty state, never the error card.
 *
 * Read-only. The screen carries write actions (protect / deactivate / delete), but
 * this smoke never opens a destructive flow: it issues GET reads exclusively. The
 * writes are covered on the hermetic mock (images.spec.ts); the live destructive legs
 * are gated as test.fixme below.
 *
 * The region comes from `LIVE_REGION`, which a live run must set.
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

test.describe("Live smoke — Images (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("the list mounts and reads real images from live Glance with no shell crash", async ({
    page,
  }) => {
    await liveLogin(page);
    await page.goto("/images");

    await expect(page.getByRole("heading", { name: "Images" })).toBeVisible();

    // Settle to a non-error read state: real rows or the friendly empty state —
    // never the image error card. The live Glance read can be slow, so poll until
    // it lands rather than a one-shot check.
    await expect(page.getByText("Couldn’t load images")).toHaveCount(0, { timeout: 20_000 });
    await expect
      .poll(
        async () => {
          const hasRows = await page.getByRole("row").nth(1).isVisible().catch(() => false);
          const isEmpty = await page.getByText("No images yet").isVisible().catch(() => false);
          return hasRows || isEmpty;
        },
        { timeout: 20_000 },
      )
      .toBe(true);
  });

  // Destructive live legs are intentionally not run against the live cloud. The
  // protect / deactivate / delete writes are covered on the hermetic mock. Gated
  // as fixme like the other live smokes.
  test.fixme("protect / unprotect an image (live PATCH /v2/images/{id})", async () => {});
  test.fixme("deactivate / reactivate (live POST /v2/images/{id}/actions/*)", async () => {});
  test.fixme("delete an unused image (live DELETE /v2/images/{id})", async () => {});
});
