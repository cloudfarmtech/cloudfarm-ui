/**
 * Live, read-only smoke for the Key Pairs (Nova) LIST against the real skyline-apiserver +
 * OpenStack proxy behind the same-origin dev server.
 *
 * Needs the live backend, is opt-in and never mutates production. It is ISOLATED from the
 * hermetic mock suite (no `page.route`): it runs ONLY when `LIVE_SMOKE=1`, so a plain
 * `pnpm e2e` never contacts a backend. Run it like the other live smokes (a dev server WITHOUT
 * the mock's pinned same-origin base):
 *
 *   PORT=3100 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test key-pairs-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session, the Key Pairs LIST mounts
 * and reaches a non-error READ state from live Nova GET /os-keypairs (MV 2.79),
 * never the error card.
 *
 * HARD CONSTRAINT — READ ONLY. The Key Pairs screen carries write actions
 * (create generate POST, import POST, delete DELETE), but this smoke deliberately
 * never opens a destructive flow: it issues GET reads exclusively and never
 * mutates the live cloud. Every write — including the one-time-key reveal +
 * ack-gate and the bulk partial-success fan-out — is exercised only on the
 * hermetic mock (key-pairs.spec.ts).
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

test.describe("Live smoke — Key Pairs (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("login → the list mounts and reads real key pairs from live Nova with no shell crash", async ({
    page,
  }) => {
    await liveLogin(page);
    await page.goto("/key-pairs");

    await expect(page.getByRole("heading", { name: "Key Pairs", exact: true })).toBeVisible();

    // Settle to a non-loading READ state: either real rows or the friendly empty
    // state — never the error card.
    await expect(page.getByText(/Couldn.t load key pairs/)).toHaveCount(0, { timeout: 20_000 });
    const hasRows = await page
      .getByRole("row")
      .nth(1)
      .isVisible()
      .catch(() => false);
    const isEmpty = await page
      .getByText("No key pairs yet")
      .isVisible()
      .catch(() => false);
    expect(hasRows || isEmpty).toBeTruthy();
  });

  // Destructive live legs — intentionally NOT run against the live cloud. The generate POST +
  // reveal, import POST, and delete DELETE (single + bulk fan-out) are proven on the hermetic
  // mock (key-pairs.spec.ts). Marked fixme like the other live smokes.
  test.fixme("create with server-side generation (live POST /os-keypairs)", async () => {});
  test.fixme("import a public key (live POST /os-keypairs)", async () => {});
  test.fixme("delete a key pair (live DELETE /os-keypairs/{name})", async () => {});
});
