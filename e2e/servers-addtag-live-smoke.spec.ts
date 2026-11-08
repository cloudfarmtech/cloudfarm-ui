/**
 * Live smoke for the Add tag action on the Instances list (`/servers`) against the
 * real skyline-apiserver + OpenStack proxy.
 *
 * Add tag is NON-DESTRUCTIVE and reversible (it only ADDS a tag to an instance;
 * the instance's state, disks, and networking are untouched), so a single real
 * tag-add is acceptable here — unlike Start/Stop/Reboot/Delete, which stay
 * un-run live (see servers-list-live-smoke.spec.ts `test.fixme`).
 *
 * Isolated from the hermetic mock suite (no `page.route`): it needs the live backend
 * and is opt-in — it only runs when `LIVE_SMOKE=1`, so a plain `playwright test`
 * never contacts a backend and never mutates a real cloud. Run it like the other
 * live smokes:
 *
 *   PORT=3100 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     LIVE_USERNAME=… LIVE_PASSWORD=… \
 *     pnpm exec playwright test servers-addtag-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session, ONE per-row Add tag against
 * the first live instance reaches the success path — `PUT /servers/{id}/tags/{tag}`
 * resolves (201/204) and the shared partial-result panel reports "1 done" with
 * the per-instance `tag "<x>" added` detail.
 *
 * SIDE EFFECT: the instance keeps a `cf-e2e-smoke-<ts>` tag afterward (tags are
 * cheap, namespaced, and removable from the instance-detail Tags surface). If
 * the backend is unreachable / auth fails / there is no instance to tag, the
 * test records itself SKIPPED (never a failure) — the MOCK flow in
 * servers-addtag.spec.ts is the gating coverage.
 */
import { test, expect, type Page } from "@playwright/test";
import { assertLiveCredentials } from "./fixtures/live-env";

const LIVE = process.env.LIVE_SMOKE === "1";
const LIVE_USERNAME = process.env.LIVE_USERNAME ?? "";
const LIVE_PASSWORD = process.env.LIVE_PASSWORD ?? "";

async function liveLogin(page: Page): Promise<boolean> {
  // OUTSIDE the try on purpose: this function converts every failure into
  // `return false`, which the caller turns into a test.skip with an unrelated
  // reason. A missing credential has to throw out of the function instead.
  assertLiveCredentials();
  try {
    await page.goto("/login");
    const region = page.getByLabel("Region");
    await expect(region).toBeEnabled({ timeout: 15_000 });
    await page.getByLabel("Username").fill(LIVE_USERNAME);
    await page.getByLabel("Password").fill(LIVE_PASSWORD);
    await page.getByRole("button", { name: /^sign in$/i }).click();
    await page.waitForURL((url) => url.pathname === "/", { timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
}

test.describe("Live smoke — Add tag (single, reversible mutation)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("a per-row Add tag on the first live instance reaches the success path", async ({
    page,
  }) => {
    const ok = await liveLogin(page);
    test.skip(!ok, "live login unreachable / auth failed — Add-tag mock is the gate");

    await page.goto("/servers");
    await expect(page.getByRole("heading", { name: "Instances" })).toBeVisible();
    await expect(page.getByText(/Couldn.t load this list/)).toHaveCount(0);

    // Need at least one instance to tag; a true-empty project is a valid SKIP.
    const firstRow = page.locator("tbody tr").first();
    const emptyState = page.getByRole("heading", { name: /No instances yet/ });
    await expect(firstRow.or(emptyState)).toBeVisible({ timeout: 20_000 });
    test.skip(
      await emptyState.isVisible(),
      "no live instances to tag — nothing to smoke",
    );

    // Open the first row's ⋯ menu → Add tag (enabled regardless of state/lock).
    const actions = firstRow.getByRole("button", { name: "Actions" });
    await actions.hover();
    await actions.click();
    await page.getByRole("menuitem", { name: "Add tag", exact: true }).click();

    // A unique, namespaced tag so reruns never collide and it is easy to spot.
    const tag = `cf-e2e-smoke-${Date.now()}`;
    const d = page.getByRole("dialog");
    // The chips dialog is the shared FormDialog: a generated "Add tags" title
    // and a `TagField` addressed by its placeholder (it carries no id).
    await expect(d.getByRole("heading", { name: "Add tags" })).toBeVisible();
    const input = d.getByPlaceholder("e.g. team-payments");
    await input.fill(tag);
    // The draft must be committed as a chip before the submit enables.
    await input.press("Enter");
    const submit = d.getByRole("button", { name: "Add", exact: true });
    await expect(submit).toBeEnabled();
    await submit.click();

    // Success path: the shared result panel reports the single instance "done".
    await expect(page.getByText("Add tag — result")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("1 done", { exact: true })).toBeVisible();
    await expect(page.getByText("0 failed")).toHaveCount(0);
    await expect(
      page.getByText(new RegExp(`tag .*${tag}.* added`)),
    ).toBeVisible();
  });
});
