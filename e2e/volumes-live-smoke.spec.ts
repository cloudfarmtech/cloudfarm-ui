/**
 * Live, read-only smoke for the Volumes (Cinder) section against a real
 * skyline-apiserver + OpenStack proxy behind the same-origin dev server.
 *
 * Isolated from the hermetic mock suite (no `page.route`): runs only when
 * `LIVE_SMOKE=1`, so a plain `pnpm e2e` never contacts a backend. Run it like
 * the other live smokes:
 *
 *   PORT=3100 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test volumes-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session, the Volumes LIST mounts and
 * reaches a non-error READ state from live Cinder `GET /volumes/detail` (with the
 * Nova "Attached to" name-join), and a real volume's DETAIL page reads back its
 * header + accordion subgroups.
 *
 * Read only. This smoke issues GET reads only. It never fires a create / attach /
 * detach / extend / snapshot / delete or any other state-changing Cinder/Nova call
 * against the live cloud. Every destructive flow is exercised in full against the
 * mock in volumes.spec.ts. The destructive live placeholders below are `test.fixme`
 * and gated behind an explicit opt-in flag; they need a disposable volume.
 */
import { test, expect, type Page } from "@playwright/test";
import { assertLiveCredentials } from "./fixtures/live-env";

const LIVE = process.env.LIVE_SMOKE === "1";
const LIVE_REGION = process.env.LIVE_REGION ?? "";
const LIVE_USERNAME = process.env.LIVE_USERNAME ?? "";
const LIVE_PASSWORD = process.env.LIVE_PASSWORD ?? "";
const ALLOW_LIVE_MUTATIONS = process.env.ALLOW_LIVE_MUTATIONS === "1";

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

test.describe("Live smoke — Volumes (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("the list mounts and reads real volumes from live Cinder with no console errors", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(m.text());
    });

    await liveLogin(page);
    await page.goto("/volumes");

    await expect(page.getByRole("heading", { name: "Volumes" })).toBeVisible();

    // Settle to a non-loading READ state: either real rows or the friendly empty
    // state — never the error card.
    await expect(page.getByText("Couldn’t load this list")).toHaveCount(0, { timeout: 20_000 });
    const hasRows = await page
      .getByRole("row")
      .nth(1)
      .isVisible()
      .catch(() => false);
    const isEmpty = await page
      .getByText("No volumes yet")
      .isVisible()
      .catch(() => false);
    expect(hasRows || isEmpty).toBeTruthy();

    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });

  test("a real volume's detail page reads back header + subgroups", async ({ page }) => {
    await liveLogin(page);
    await page.goto("/volumes");
    await expect(page.getByRole("heading", { name: "Volumes" })).toBeVisible();

    const firstName = page.getByRole("row").nth(1).getByRole("link").first();
    const hasRow = await firstName.isVisible().catch(() => false);
    test.skip(!hasRow, "No live volumes in this project to open a detail page for.");

    await firstName.click();
    await page.waitForURL(/\/volumes\/[^/]+$/, { timeout: 20_000 });
    await expect(page.getByRole("button", { name: /Overview/ })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: /Attachments/ })).toBeVisible();
  });

  // ---- destructive live flows — intentionally not run in CI ----------------
  test.fixme(
    !ALLOW_LIVE_MUTATIONS,
    "Destructive live volume flows (create/attach/extend/snapshot/detach/delete) require ALLOW_LIVE_MUTATIONS=1 + a disposable volume.",
  );
});
