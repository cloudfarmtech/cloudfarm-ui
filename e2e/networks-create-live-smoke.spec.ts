/**
 * Live, DRY smoke for the Networks (Neutron) create dialog against the real skyline-apiserver +
 * OpenStack proxy behind the same-origin dev server. It needs the live backend, is opt-in, and
 * never mutates production.
 *
 * Isolated from the hermetic mock suite (no `page.route`): runs ONLY when `LIVE_SMOKE=1`, so a
 * plain `pnpm e2e` never contacts a backend.
 *
 *   PORT=3100 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test networks-create-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session (region from `LIVE_REGION`), the
 * Create-Network modal (CreateNetworkDialog) opens from the /networks list,
 * renders its Name + Create-subnet + Admin-state controls, and surfaces the inline name-required
 * error on an empty submit — i.e. the live shell wires the modal without a console crash.
 *
 * Constraint — dry, no write. Submitting would create a real network (and possibly a subnet) on
 * the live cloud, and a network delete is not safe to perform unattended from a smoke test, so
 * this NEVER clicks the dialog's "Create" submit with a valid form. It only proves the modal opens
 * and self-validates, then closes, leaving zero orphaned live resources. Create outcomes are
 * exercised only on the hermetic mock.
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

test.describe("Live smoke — Networks create (dry / no write)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("the Create-Network modal opens from the list, renders, and self-validates without ever submitting", async ({
    page,
  }) => {
    await liveLogin(page);
    await page.goto("/networks");

    // Open the create MODAL from the list header CTA.
    await page.getByRole("button", { name: "Create Network" }).first().click();
    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole("heading", { name: "Create network" })).toBeVisible();

    // Core controls render: Name, the Create-subnet toggle (ON by default), the
    // Admin-state switch, and the submit button.
    await expect(dlg.locator("#cf-net-name")).toBeVisible();
    await expect(dlg.getByRole("checkbox", { name: "Create subnet" })).toBeChecked();
    await expect(dlg.getByRole("switch", { name: "Admin state" })).toBeVisible();

    // Empty submit self-validates inline (the CTA is always clickable but no-ops
    // when invalid) — exactly like the mock contract. We STOP here: filling a
    // valid form and clicking would create a real network (no safe cleanup).
    await dlg.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dlg.getByText("Name is required")).toBeVisible();
    await expect(dlg).toBeVisible();

    // Intentionally no valid Create — leave the live cloud untouched.
    await dlg.getByRole("button", { name: "Cancel" }).click();
    await expect(dlg).toBeHidden();
  });
});
