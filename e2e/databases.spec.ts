/**
 * Managed Database (Trove) LIST E2E for `/databases` (`DatabaseListView.tsx` +
 * the list half of `database-config.tsx`) — a list with no row actions and no
 * selection bar (`selectable: false`); its header carries the create CTA.
 *
 * Scoped to the critical journeys, not to every label. The list has zero
 * mutations, so what is covered here is (a) the display-by-ID journey's entry
 * point — sidebar → list → detail link — and (b) the four data states plus the
 * two Trove-specific behaviours that unit tests cannot see end-to-end:
 *
 *   1. The conditional SECOND status chip. `operating_status` is `""` for the
 *      whole duration of every transition, so a transitional row must render
 *      exactly ONE chip while a settled row renders two. A placeholder/"Unknown"
 *      second chip is invisible to a unit test of the mapper (which correctly
 *      returns "") but obvious here.
 *   2. The flavor join keying off `str_id`, never the integer `id` — a Trove
 *      flavor can have `id: null`, and joining on it renders raw uuids in the
 *      Flavor column. Also covered: the catalogue read failing must degrade to
 *      raw ids, NOT blank the whole list.
 *
 * Coverage map:
 *   A. Entry + render + display-by-ID navigation ...................... describe A
 *   B. Status chip pair (settled vs transitional) ..................... describe B
 *   C. Flavor join + its degrade ...................................... describe C
 *   D. Data states (loading / empty / error / empty-filtered) ......... describe D
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installDatabaseListMock,
  readyInstances,
  primaryInstance,
  buildingReplica,
  publicStandalone,
  PRIMARY_ID,
  FLAVOR_MEDIUM_STR_ID,
  type DatabaseListMockInit,
} from "./fixtures/mock-databases";
import { sidebarLink } from "./fixtures/sidebar";

const DATABASES_LIST = "/databases";

test.use({ viewport: { width: 1440, height: 1200 } });

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function gotoList(page: Page, init: DatabaseListMockInit = {}) {
  const ctx = await installDatabaseListMock(page, init);
  await page.goto(DATABASES_LIST);
  return ctx;
}

/** A data row located by its (unique) instance name. */
function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name}(\\s|$)`) });
}

async function dataRowCount(page: Page): Promise<number> {
  return (await page.getByRole("row").count()) - 1;
}

/* FilterBar (shared two-step popover) — identical to every sibling list. */
function filterInput(page: Page) {
  return page.getByRole("combobox").first();
}
function filterPanel(page: Page) {
  return page.locator("[data-cf-filter-panel]");
}
async function addFreeFilter(page: Page, field: string, text: string) {
  await filterInput(page).click();
  const panel = filterPanel(page);
  await expect(panel).toBeVisible();
  await panel.getByRole("option", { name: new RegExp(`^${field}\\b`) }).first().click();
  await filterInput(page).fill(text);
  await filterInput(page).press("Enter");
}

/* ========================================================================== *
 * A. ENTRY + RENDER + DISPLAY-BY-ID                                          *
 * ========================================================================== */

test.describe("Databases — entry + render (mock)", () => {
  test("sidebar nav → rows + default columns; optional columns off by default; no console errors", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await installDatabaseListMock(page);
    await page.goto("/");

    const navLink = await sidebarLink(page, "/databases");
    await expect(navLink).toBeVisible();
    await expect(navLink).toContainText("Databases");
    await navLink.click();

    await page.waitForURL("**/databases");
    await expect(page.getByRole("heading", { name: "Databases", exact: true })).toBeVisible();
    await expect(row(page, "db-primary-eu")).toBeVisible();
    expect(await dataRowCount(page)).toBe(readyInstances().length);

    // The 7 DEFAULT-visible columns (Name/Status locked).
    for (const header of [
      "Name",
      "Status",
      "Operating Status",
      "Datastore",
      "Flavor",
      // Column headers are Title Case (docs/UI-CONVENTIONS.md, "Copy, casing
      // and terminology").
      "Volume Size",
      "Role",
    ]) {
      await expect(page.getByRole("columnheader", { name: new RegExp("^" + header) })).toBeVisible();
    }
    // Address / Access / Configuration / Created are optional (off by default).
    for (const header of ["Address", "Access", "Configuration", "Created"]) {
      await expect(page.getByRole("columnheader", { name: new RegExp("^" + header) })).toHaveCount(0);
    }

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("the create CTA routes to /databases/new", async ({ page }) => {
    // The list header carries the create CTA, which routes to the create page.
    await gotoList(page);
    await expect(page.getByRole("link", { name: "Create database" })).toHaveAttribute(
      "href",
      "/databases/new",
    );
  });

  test("display-by-ID: the name cell links to the detail route", async ({ page }) => {
    await gotoList(page);
    const link = page.getByRole("link", { name: "db-primary-eu" });
    await expect(link).toHaveAttribute("href", `/databases/${PRIMARY_ID}`);
  });

  test("renders datastore, volume size and replica role from the collection read", async ({
    page,
  }) => {
    await gotoList(page);
    const primary = row(page, "db-primary-eu");
    await expect(primary).toContainText("MariaDB 11.4");
    await expect(primary).toContainText("100 GB");
    await expect(primary).toContainText("Primary");
    await expect(row(page, "db-replica-eu-1")).toContainText("Replica");
    await expect(row(page, "analytics-eu")).toContainText("Standalone");
  });
});

/* ========================================================================== *
 * B. STATUS CHIP PAIR                                                        *
 * ========================================================================== */

test.describe("Databases — status columns (mock)", () => {
  test("a settled row fills both status columns; a transitional row leaves Operating Status blank", async ({
    page,
  }) => {
    await gotoList(page);

    // Settled: ACTIVE + HEALTHY, both columns populated.
    const primary = row(page, "db-primary-eu");
    await expect(primary).toContainText("Active");
    await expect(primary).toContainText("Healthy");

    // Transitional: BUILD with operating_status "". The Operating Status cell
    // renders the em-dash placeholder and must NOT invent a health label.
    const replica = row(page, "db-replica-eu-1");
    await expect(replica).toContainText("Building");
    await expect(replica).toContainText("—");
    await expect(replica).not.toContainText("Unknown");
    await expect(replica).not.toContainText("Healthy");
  });

  test("an unrecognized status renders verbatim rather than faking a known chip", async ({
    page,
  }) => {
    // Trove's literal "UNKNOWN" is reachable but is not a member of its own
    // status enum — it must fall through to the neutral raw-label branch.
    await gotoList(page, {
      instances: [primaryInstance({ status: "UNKNOWN", operating_status: "" })],
    });
    await expect(row(page, "db-primary-eu")).toContainText("UNKNOWN");
  });
});

/* ========================================================================== *
 * C. FLAVOR JOIN                                                             *
 * ========================================================================== */

test.describe("Databases — flavor join (mock)", () => {
  test("resolves a flavor whose integer id is null by its str_id", async ({ page }) => {
    await gotoList(page);
    const primary = row(page, "db-primary-eu");
    await expect(primary).toContainText("db.medium");
    // The raw uuid must NOT leak into the cell.
    await expect(primary).not.toContainText(FLAVOR_MEDIUM_STR_ID);
  });

  test("a failing flavor catalogue degrades to raw ids without blanking the list", async ({
    page,
  }) => {
    await gotoList(page, { failFlavors: true });
    await expect(row(page, "db-primary-eu")).toBeVisible();
    expect(await dataRowCount(page)).toBe(readyInstances().length);
    await expect(row(page, "db-primary-eu")).toContainText(FLAVOR_MEDIUM_STR_ID);
  });
});

/* ========================================================================== *
 * D. DATA STATES                                                             *
 * ========================================================================== */

test.describe("Databases — data states (mock)", () => {
  test("loading → skeleton, then rows", async ({ page }) => {
    await installDatabaseListMock(page, { delayMs: 1500 });
    await page.goto(DATABASES_LIST);
    await expect(page.getByRole("row", { name: /db-primary-eu/ })).toHaveCount(0);
    await expect(row(page, "db-primary-eu")).toBeVisible({ timeout: 10_000 });
  });

  test("empty project → empty state that offers the create action", async ({ page }) => {
    await gotoList(page, { instances: [] });
    await expect(page.getByText("No databases yet")).toBeVisible();
    // The empty-state body explains what a managed database is.
    await expect(
      page.getByText(
        "Create a managed MariaDB, MySQL or PostgreSQL database and OpenStack Trove runs the engine, storage and backups for you.",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Create database" }).first(),
    ).toHaveAttribute("href", "/databases/new");
  });

  test("collection read fails → the load-error card with Retry, which re-requests", async ({
    page,
  }) => {
    const ctx = await gotoList(page, {
      fail: { status: 503, body: { badRequest: { message: "Service unavailable.", code: 503 } } },
    });

    await expect(page.getByText(/Couldn.t load databases/)).toBeVisible();
    await expect(page.getByText(/The database service is unavailable/)).toBeVisible();

    const before = ctx.calls.list;
    ctx.fail.list = false; // recover the backend
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(row(page, "db-primary-eu")).toBeVisible({ timeout: 15_000 });
    expect(ctx.calls.list).toBeGreaterThan(before);
  });

  test("empty-filtered is distinct from a truly empty project", async ({ page }) => {
    await gotoList(page, { instances: [primaryInstance(), buildingReplica(), publicStandalone()] });
    await addFreeFilter(page, "Name", "no-such-database");
    await expect(page.getByText("No databases match your filters")).toBeVisible();
    await expect(page.getByText("No databases yet")).toHaveCount(0);
  });
});
