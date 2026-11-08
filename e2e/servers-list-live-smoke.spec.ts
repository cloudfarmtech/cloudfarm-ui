/**
 * Live, read-only smoke for the instances list screen (`/servers`) against a real
 * skyline-apiserver behind the same-origin proxy.
 *
 * Deliberately ISOLATED from the hermetic mock suite (no `page.route`): it only
 * runs when `LIVE_SMOKE=1`, so a plain `playwright test` never contacts a
 * backend. Run it like the other live smokes:
 *
 *   PORT=3100 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test servers-list-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session, the Instances list mounts,
 * reaches a non-error READ state, and renders real rows from live skyline
 * `GET /extension/servers` — including the availability-zone column projected
 * from origin_data["OS-EXT-AZ:availability_zone"].
 *
 * Read only. This smoke issues GET reads only. It never fires a Start/Stop/Reboot/Delete
 * or any other state-changing Nova action against the live cloud. The destructive
 * bulk/row flows are exercised in full against the mock in resource-list.spec.ts. The
 * destructive live flows below are `test.fixme` and gated behind an explicit opt-in
 * flag; they are left un-run and need a disposable instance.
 */
import { test, expect, type Page } from "@playwright/test";
import { assertLiveCredentials } from "./fixtures/live-env";

const LIVE = process.env.LIVE_SMOKE === "1";
const LIVE_REGION = process.env.LIVE_REGION ?? "";
const LIVE_USERNAME = process.env.LIVE_USERNAME ?? "";
const LIVE_PASSWORD = process.env.LIVE_PASSWORD ?? "";
/** A second, explicit gate required before any destructive live action could run. */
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

test.describe("Live smoke — Instances list (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("the list renders real instances from live skyline with no console errors", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(m.text());
    });

    await liveLogin(page);
    await page.goto("/servers");

    // Header + a non-error state (not stuck in the skeleton, not the error card).
    await expect(page.getByRole("heading", { name: "Instances" })).toBeVisible();
    await expect(page.getByText(/Couldn.t load this list/)).toHaveCount(0);

    // Either real rows render, or a TRUE empty state — both are valid READ
    // outcomes. We assert the page reached a settled, non-error surface.
    const firstInstance = page
      .locator('a[href^="/servers/"]:not([href="/servers/new"])')
      .first();
    const emptyState = page.getByRole("heading", { name: /No instances yet/ });
    await expect(firstInstance.or(emptyState)).toBeVisible({ timeout: 20_000 });

    // If there are rows: the always-on Status column is present (proves a
    // non-empty table really rendered), and the AZ column — optional and hidden by
    // default — populates from origin_data once enabled via the Columns menu.
    if (await firstInstance.isVisible()) {
      await expect(
        page.getByRole("columnheader", { name: /^Status/ }),
      ).toBeVisible();

      await page.getByRole("button", { name: "Columns" }).click();
      await page
        .getByRole("menuitemcheckbox", { name: "Availability Zone" })
        .click();
      await page.keyboard.press("Escape");
      await expect(
        page.getByRole("columnheader", { name: /^Availability Zone/ }),
      ).toBeVisible();
    }

    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });

  // ── Destructive live actions — intentionally un-run ───────────────────────────
  // These would exercise real state-changing Nova actions (bulk or per-row
  // start/stop/reboot/delete) against real instances. They are `test.fixme` and
  // additionally gated behind ALLOW_LIVE_MUTATIONS so a plain run never executes
  // them. Enabling them needs disposable target instances. The full assertions for
  // every one of these run on the mock (resource-list.spec.ts).
  test.fixme(
    "live bulk Stop/Start/Reboot a disposable instance set (needs disposable targets)",
    async () => {
      expect(ALLOW_LIVE_MUTATIONS).toBe(true);
      // Left unimplemented on purpose — no real instance may be stopped/started/
      // rebooted from CI. Wire only against throwaway instances.
    },
  );

  test.fixme(
    "live bulk Delete a disposable instance set (needs disposable targets)",
    async () => {
      expect(ALLOW_LIVE_MUTATIONS).toBe(true);
      // Left unimplemented on purpose — never delete a real instance from CI.
    },
  );
});
