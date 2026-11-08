/**
 * Live, read-only smoke for the Managed Database (Trove) list against the real
 * skyline-apiserver + OpenStack proxy behind the same-origin dev server.
 *
 * Isolated from the hermetic mock suite (no `page.route`): runs only when
 * `LIVE_SMOKE=1`, so a plain `pnpm e2e` never contacts a backend.
 *
 *   LIVE_SMOKE=1 pnpm exec playwright test e2e/databases-live-smoke.spec.ts
 *
 * What it proves, and why each assertion exists — each is checked against a
 * real row:
 *
 *  1. The list mounts and reads live Trove `GET /instances/detail`, never the
 *     error card — which also proves the catalog carries a `trove` entry and
 *     that `troveBase()`'s project-in-path form is right (omitting the project
 *     segment 403s rather than 404s).
 *  2. **The `str_id` flavor join.** Trove flavors can carry `id: null`, and
 *     joining on the integer `id` renders a raw uuid in the Flavor column. This
 *     is the single highest-value live assertion in the file.
 *  3. **No OpenStack jargon leaks** — a raw Trove status enum in the Status
 *     column would mean the vocabulary map missed a live value
 *     (docs/UI-CONVENTIONS.md, "Copy, casing and terminology").
 *
 * Read-only. This list ships no mutations, and the smoke adds none: no create,
 * no delete, no instance action. Trove instance creation is a multi-minute,
 * quota-consuming write.
 *
 * Fixture dependency: the live cloud carries a Managed Database instance. The
 * row-shape assertions below key off whichever instance is first rather than a
 * hardcoded name, so they survive the fixture being renamed or replaced — but
 * the suite DOES require at least one instance, and fails loudly rather than
 * silently passing if the project is empty.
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

async function gotoLiveList(page: Page) {
  await liveLogin(page);
  await page.goto("/databases");
  await expect(page.getByRole("heading", { name: "Databases", exact: true })).toBeVisible();
  await expect(page.getByText(/Couldn.t load databases/)).toHaveCount(0, { timeout: 20_000 });
}

test.describe("Live smoke — Managed Databases (read-only)", () => {
  test.skip(
    !LIVE,
    "LIVE_SMOKE!=1 — live backend smoke is opt-in (keeps the mock suite hermetic)",
  );

  test("login → the list mounts and reads real instances from live Trove with no shell crash", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });

    await gotoLiveList(page);

    // At least one real data row — the live cloud carries a database instance.
    await expect(page.getByRole("row").nth(1)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("No databases yet")).toHaveCount(0);

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("the Flavor column resolves a real name — the str_id join, against an id:null flavor", async ({
    page,
  }) => {
    await gotoLiveList(page);

    const firstRow = page.getByRole("row").nth(1);
    await expect(firstRow).toBeVisible({ timeout: 20_000 });

    // A resolved flavor renders "<name> · N vCPU · N GB". An unresolved one
    // renders the bare uuid the instance record carries — which is exactly
    // what joining on the integer `id` would produce for a flavor whose `id`
    // is null.
    await expect(firstRow).toContainText(/vCPU/);
    await expect(firstRow).not.toContainText(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/,
    );
  });

  test("live status values render as product copy, never a raw Trove enum", async ({ page }) => {
    await gotoLiveList(page);

    const firstRow = page.getByRole("row").nth(1);
    await expect(firstRow).toBeVisible({ timeout: 20_000 });

    // Any SCREAMING_SNAKE token in the row means a live status value has no
    // entry in TROVE_INSTANCE_STATUS / TROVE_OPERATING_STATUS and fell through
    // to the raw-label branch.
    await expect(firstRow.getByText(/^[A-Z]+(_[A-Z]+)+$/)).toHaveCount(0);
  });

  test("the datastore column renders type and version as one value", async ({ page }) => {
    await gotoLiveList(page);

    const firstRow = page.getByRole("row").nth(1);
    await expect(firstRow).toBeVisible({ timeout: 20_000 });
    // e.g. "MariaDB 11.4" — one value, not two columns and not a bare type.
    await expect(firstRow).toContainText(/[A-Za-z]+ \d+\.\d+/);
  });
});
