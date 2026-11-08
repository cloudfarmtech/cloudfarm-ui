/**
 * Live smoke for the Instance create screen's two boot pickers (boot-from-volume
 * and boot-from-snapshot) against the real skyline-apiserver behind the same-origin
 * proxy.
 *
 * Isolated from the hermetic mock suite (no `page.route`): it needs the live backend
 * and is opt-in — it only runs when `LIVE_SMOKE=1`, so a plain `playwright test`
 * never contacts a backend. Run it the same way as live-smoke.spec.ts:
 *
 *   PORT=3100 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test servers-create-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session, `/servers/new` mounts and
 * both boot pickers reach a non-error data state (ready options or an honest
 * empty) against the live `GET /extension/volumes` +
 * `GET /extension/volume_snapshots`. The submit and the remaining controls are
 * not exercised.
 */
import { test, expect } from "@playwright/test";
import { assertLiveCredentials } from "./fixtures/live-env";

const LIVE = process.env.LIVE_SMOKE === "1";
const LIVE_REGION = process.env.LIVE_REGION ?? "";
const LIVE_USERNAME = process.env.LIVE_USERNAME ?? "";
const LIVE_PASSWORD = process.env.LIVE_PASSWORD ?? "";

/** A picker has settled when it is NOT in its loading skeleton or error state. */
async function expectPickerSettled(
  page: import("@playwright/test").Page,
  tabName: "Volume" | "Snapshot",
) {
  await page.getByRole("tab", { name: tabName }).click();
  // Either ready (a <select> with options) or the honest empty state — but never
  // the error surface, and never stuck loading.
  await expect(page.getByText("Couldn’t load these options")).toHaveCount(0);
  await expect
    .poll(
      async () => {
        const empty = await page.getByText("Nothing to choose from yet.").count();
        const loading = await page.locator('[aria-busy="true"]').count();
        const options = await page.locator("select option").count();
        if (loading > 0) return "loading";
        if (empty > 0) return "empty";
        return options > 0 ? "ready" : "loading";
      },
      { timeout: 20_000 },
    )
    .not.toBe("loading");
}

test.describe("Live smoke — Instance create live boot pickers", () => {
  test.skip(!LIVE, "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)");

  test("both live boot pickers settle to a non-error state on /servers/new", async ({
    page,
  }) => {
    assertLiveCredentials();
    // Real login through the same-origin proxy (no route interception).
    await page.goto("/login");
    const region = page.getByLabel("Region");
    await expect(region).toBeEnabled({ timeout: 15_000 });
    await expect(region).toHaveValue(LIVE_REGION);
    await page.getByLabel("Username").fill(LIVE_USERNAME);
    await page.getByLabel("Password").fill(LIVE_PASSWORD);
    await page.getByRole("button", { name: /^sign in$/i }).click();
    await page.waitForURL((url) => url.pathname === "/", { timeout: 20_000 });

    // Straight to the create screen.
    await page.goto("/servers/new");
    await expect(
      page.getByRole("heading", { level: 1, name: "Create Instance" }),
    ).toBeVisible();

    await expectPickerSettled(page, "Volume");
    await expectPickerSettled(page, "Snapshot");
  });
});
