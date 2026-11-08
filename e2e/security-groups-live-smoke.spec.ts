/**
 * Live, read-only smoke for the Security Groups (Neutron) list and detail (plus
 * associated ports) against the real skyline-apiserver + OpenStack proxy behind the
 * same-origin dev server.
 *
 * Isolated from the hermetic mock suite (no `page.route`): it needs the live backend
 * and is opt-in — it runs only when `LIVE_SMOKE=1`, so a plain `pnpm e2e` never
 * contacts a backend. Run it like the other live smokes:
 *
 *   PORT=3100 pnpm dev
 *   LIVE_SMOKE=1 E2E_BASE_URL=http://localhost:3100 \
 *     pnpm exec playwright test security-groups-live-smoke.spec.ts
 *
 * What it proves: with a real authenticated session, the Security Groups list
 * mounts and reaches a non-error read state from live Neutron
 * GET /v2.0/security-groups, and a row drills into the detail page, which settles
 * to a non-error read (rules table + the independent associated-ports surface).
 *
 * Read-only. The screens carry write actions (create / edit / delete group, add /
 * delete rule), but this smoke never opens a destructive flow: it issues GET reads
 * exclusively and never mutates the live cloud. The writes are covered on the
 * hermetic mock (security-groups.spec.ts / security-groups-detail.spec.ts); the live
 * destructive legs are marked test.fixme below.
 *
 * The login helper asserts the Region field holds `LIVE_REGION` (required).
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

test.describe("Live smoke — Security Groups (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("the list mounts and reads real security groups from live Neutron with no shell crash", async ({
    page,
  }) => {
    await liveLogin(page);
    await page.goto("/security-groups");

    await expect(page.getByRole("heading", { name: "Security Groups" })).toBeVisible();

    // Settle to a non-error READ state: real rows OR the friendly empty state —
    // never the SG error card. (Every project has at least a `default` group, so
    // rows are expected, but the assertion tolerates an empty project.) The live
    // Neutron read can be slow, so poll until it lands rather than a one-shot check.
    await expect(page.getByText("Couldn’t load security groups")).toHaveCount(0, { timeout: 20_000 });
    await expect
      .poll(
        async () => {
          const hasRows = await page.getByRole("row").nth(1).isVisible().catch(() => false);
          const isEmpty = await page.getByText("No security groups yet").isVisible().catch(() => false);
          return hasRows || isEmpty;
        },
        { timeout: 20_000 },
      )
      .toBe(true);
  });

  test("a group row drills into the detail page, which settles to a non-error read", async ({
    page,
  }) => {
    await liveLogin(page);
    await page.goto("/security-groups");
    await expect(page.getByRole("heading", { name: "Security Groups" })).toBeVisible();
    await expect(page.getByText("Couldn’t load security groups")).toHaveCount(0, { timeout: 20_000 });

    // Poll until the live read settles to rows or the empty state.
    await expect
      .poll(
        async () => {
          const hasRows = await page.getByRole("row").nth(1).isVisible().catch(() => false);
          const isEmpty = await page.getByText("No security groups yet").isVisible().catch(() => false);
          return hasRows || isEmpty;
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    const firstName = page.getByRole("row").nth(1).getByRole("link").first();
    const hasRow = await firstName.isVisible().catch(() => false);
    test.skip(!hasRow, "no security groups in the live project — nothing to drill into");

    await firstName.click();
    await page.waitForURL(/\/security-groups\/[^/]+$/, { timeout: 20_000 });

    // The detail page settles to a non-error read (no not-found chrome) and the
    // action bar renders → the page reached the ready state.
    await expect(page.getByRole("heading", { name: "Security group not found" })).toHaveCount(0, {
      timeout: 20_000,
    });
    await expect(page.getByRole("button", { name: "Add rule" }).first()).toBeVisible({ timeout: 20_000 });

    // The independent associated-ports surface settles to one of its read states
    // (ready / empty) and never strands on its error card.
    await expect(page.getByText("Couldn’t load associated ports")).toHaveCount(0, { timeout: 20_000 });
  });

  // Destructive live legs — intentionally not run against the live cloud. The
  // create / edit / delete group + add / delete rule writes are covered on the
  // hermetic mock. Marked fixme like the routers/networks/servers live smokes.
  test.fixme("create a group via the modal (live POST /v2.0/security-groups)", async () => {});
  test.fixme("add / delete a rule (live POST/DELETE /v2.0/security-group-rules)", async () => {});
  test.fixme("delete an unused group (live DELETE /v2.0/security-groups/{id})", async () => {});
});
