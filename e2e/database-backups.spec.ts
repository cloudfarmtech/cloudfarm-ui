/**
 * Database Backups (Trove) LIST E2E for `/database-backups`.
 *
 * Scoped to the critical journeys and the Trove behaviours a unit test can't see
 * end to end:
 *   A. Entry — sidebar → list; database names resolve, a deleted database
 *      falls back to its bare id.
 *   B. Create — POST body shape, busy database disabled with its reason,
 *      accepted toast + new row; a 422 lands on the open form.
 *   C. Display by ID — the View dialog is the detail surface.
 *   D. Delete — the typed gate, the cascade stated and performed by ONE
 *      request, a running backup held back.
 *   E. Data states — loading, empty, error.
 *
 * There is no edit journey: Trove has no update route for a backup.
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import {
  installDatabaseBackupsMock,
  DB_GONE,
  DB_BACKUPS_APPDB,
  type DatabaseBackupsMockInit,
} from "./fixtures/mock-database-backups";
import { sidebarLink } from "./fixtures/sidebar";

const LIST = "/database-backups";

test.use({ viewport: { width: 1440, height: 1200 } });

async function gotoList(page: Page, init: DatabaseBackupsMockInit = {}) {
  const ctx = await installDatabaseBackupsMock(page, init);
  await page.goto(LIST);
  return ctx;
}

function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name}(\\s|$)`) });
}

async function openKebab(page: Page, name: string) {
  await row(page, name).getByRole("button", { name: "Actions" }).click();
  const menu = page.getByRole("menu", { name: "Actions" });
  await expect(menu).toBeVisible();
  return menu;
}

function successToast(page: Page, text: string) {
  return page.locator('[data-sonner-toast][data-type="success"]').filter({ hasText: text });
}

/* ========================================================================== */

test.describe("Database Backups — entry (mock)", () => {
  test("sidebar → list; names resolve, a deleted database shows its bare id", async ({ page }) => {
    await installDatabaseBackupsMock(page);
    await page.goto("/");

    const nav = await sidebarLink(page, LIST);
    await nav.click();
    await page.waitForURL(`**${LIST}`);
    await expect(page.getByRole("heading", { name: "Database Backups", exact: true })).toBeVisible();

    const nightly = row(page, "appdb-nightly");
    await expect(nightly).toBeVisible();
    await expect(nightly.getByRole("link", { name: "appdb" })).toHaveAttribute("href", `/databases/${DB_BACKUPS_APPDB}`);
    await expect(row(page, "appdb-hourly")).toContainText("Incremental");

    const legacy = row(page, "legacy-before-decommission");
    await expect(legacy).toContainText(DB_GONE);
    await expect(legacy.getByRole("link", { name: DB_GONE })).toHaveCount(0);
  });
});

test.describe("Database Backups — create (mock)", () => {
  test("pick a database → POST {name, instance, incremental:1} → accepted toast + NEW row", async ({ page }) => {
    const ctx = await gotoList(page);

    await page.getByRole("button", { name: "Create Backup", exact: true }).first().click();
    const dlg = page.getByRole("dialog", { name: "Create database backup" });
    await expect(dlg).toBeVisible();

    const source = dlg.getByRole("combobox", { name: "Database" });
    // A database already backing up is offered, disabled, with its reason.
    await expect(source.locator("option", { hasText: "reports — a backup is already running" })).toBeDisabled();

    await source.selectOption(DB_BACKUPS_APPDB);
    // Picking a database prefills a timestamped name.
    await expect(dlg.getByRole("textbox", { name: "Name" })).toHaveValue(/^appdb-\d{8}-\d{4}$/);
    await dlg.getByRole("textbox", { name: "Name" }).fill("appdb-manual");
    await dlg.getByRole("combobox", { name: "Type" }).selectOption("incremental");
    await dlg.getByRole("button", { name: "Create", exact: true }).click();

    await expect(successToast(page, "Database Backup “appdb-manual” is being created")).toBeVisible();
    await expect(dlg).toBeHidden();
    expect(ctx.posts).toEqual([{ backup: { name: "appdb-manual", instance: DB_BACKUPS_APPDB, incremental: 1 } }]);
    await expect(row(page, "appdb-manual")).toContainText("New");
  });

  test("a refused create keeps the dialog open with the verbatim fault", async ({ page }) => {
    const fault = "Instance db-0000-appdb is not currently available for an action to be performed (ACTIVE).";
    await gotoList(page, { createFail: { status: 422, body: { unprocessableEntity: { code: 422, message: fault } } } });

    await page.getByRole("button", { name: "Create Backup", exact: true }).first().click();
    const dlg = page.getByRole("dialog", { name: "Create database backup" });
    await dlg.getByRole("combobox", { name: "Database" }).selectOption(DB_BACKUPS_APPDB);
    await dlg.getByRole("button", { name: "Create", exact: true }).click();

    await expect(dlg).toContainText(`We couldn’t create the backup. ${fault}`);
    await expect(dlg).toBeVisible();
  });
});

test.describe("Database Backups — display by ID (mock)", () => {
  test("the name opens the View dialog with the backup's id and source", async ({ page }) => {
    await gotoList(page);

    await row(page, "appdb-hourly").getByRole("button", { name: "appdb-hourly" }).click();
    const dlg = page.getByRole("dialog").filter({ hasText: "appdb-hourly" });
    await expect(dlg).toBeVisible();
    await expect(dlg).toContainText("Incremental");
    // The id sits in the collapsed technical section.
    await dlg.getByRole("button", { name: "Details" }).click();
    await expect(dlg).toContainText("bk-0002-appdb-incr");
    await expect(dlg.getByRole("link", { name: "appdb" })).toHaveAttribute("href", `/databases/${DB_BACKUPS_APPDB}`);

    await page.keyboard.press("Escape");
    await expect(dlg).toBeHidden();
    // Focus returns to the trigger.
    await expect(row(page, "appdb-hourly").getByRole("button", { name: "appdb-hourly" })).toBeFocused();
  });
});

test.describe("Database Backups — delete (mock)", () => {
  test("a full backup states its cascade, takes the typed gate, and deletes the chain with ONE request", async ({ page }) => {
    const ctx = await gotoList(page);

    const menu = await openKebab(page, "appdb-nightly");
    await menu.getByRole("menuitem", { name: /^Delete/ }).click();
    const dlg = page.getByRole("dialog", { name: "Delete Database Backup", exact: true });
    await expect(dlg).toContainText("Also deletes 1 incremental backup built on it.");

    const confirm = dlg.getByRole("button", { name: "Delete", exact: true });
    await expect(confirm).toBeDisabled();
    await dlg.getByRole("textbox").fill("appdb-nightly");
    await confirm.click();

    await expect(successToast(page, "Database Backup “appdb-nightly” is being deleted")).toBeVisible();
    expect(ctx.deletes).toEqual(["bk-0001-appdb-full"]);
    await expect(row(page, "appdb-nightly")).toHaveCount(0);
    await expect(row(page, "appdb-hourly")).toHaveCount(0);
  });

  test("an accepted delete lingers like Trove's background delete, then leaves without a manual refresh", async ({ page }) => {
    await gotoList(page, { deleteLagReads: 2 });

    const menu = await openKebab(page, "legacy-before-decommission");
    await menu.getByRole("menuitem", { name: /^Delete/ }).click();
    const dlg = page.getByRole("dialog", { name: "Delete Database Backup", exact: true });
    await dlg.getByRole("textbox").fill("legacy-before-decommission");
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(successToast(page, "Database Backup “legacy-before-decommission” is being deleted")).toBeVisible();

    // Still listed right after the 202 — and not deletable a second time.
    await expect(row(page, "legacy-before-decommission")).toBeVisible();
    const again = await openKebab(page, "legacy-before-decommission");
    await expect(again.getByRole("menuitem", { name: /^Delete/ })).toBeDisabled();
    await page.keyboard.press("Escape");

    // The list polls until Trove stops returning it.
    await expect(row(page, "legacy-before-decommission")).toHaveCount(0, { timeout: 20_000 });
  });

  test("a running backup's Delete is disabled with its reason", async ({ page }) => {
    await gotoList(page);
    const menu = await openKebab(page, "reports-now");
    const del = menu.getByRole("menuitem", { name: /^Delete/ });
    await expect(del).toBeDisabled();
    await expect(del).toContainText("still running");
  });
});

test.describe("Database Backups — data states (mock)", () => {
  test("loading shows the skeleton, then rows", async ({ page }) => {
    await gotoList(page, { delayMs: 1500 });
    await expect(page.getByRole("row", { name: /appdb-nightly/ })).toHaveCount(0);
    await expect(row(page, "appdb-nightly")).toBeVisible({ timeout: 10_000 });
  });

  test("empty offers the create action", async ({ page }) => {
    await gotoList(page, { backups: [] });
    await expect(page.getByText("No database backups yet")).toBeVisible();
    await expect(page.getByRole("button", { name: "Create Backup" })).toHaveCount(2);
  });

  test("a load failure reads Couldn't load with a retry, never a code", async ({ page }) => {
    await gotoList(page, { fail: { status: 503, body: { message: "upstream down" } } });
    await expect(page.getByText(/Couldn.t load database backups/)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: /Retry/ })).toBeVisible();
    await expect(page.getByText("503")).toHaveCount(0);
  });
});

test.describe("Database Backups — accessibility (mock)", () => {
  /** Serious/critical violations fail; contrast is report-only, so it is
   *  recorded as an annotation rather than discarded. */
  async function audit(page: Page, where: string) {
    const results = await new AxeBuilder({ page }).analyze();
    const contrast = results.violations.filter((v) => v.id === "color-contrast");
    for (const v of contrast) {
      test.info().annotations.push({ type: "color-contrast", description: `${where}: ${v.nodes.length} node(s) — ${v.help}` });
    }
    const serious = results.violations.filter(
      (v) => v.id !== "color-contrast" && (v.impact === "serious" || v.impact === "critical"),
    );
    expect(serious, serious.map((v) => `${where} ${v.id} (${v.impact}): ${v.help}`).join("\n")).toEqual([]);
  }

  test("list, create dialog and View dialog are axe-clean", async ({ page }) => {
    await gotoList(page);
    await expect(row(page, "appdb-nightly")).toBeVisible();
    await audit(page, "list");

    await page.getByRole("button", { name: "Create Backup", exact: true }).first().click();
    await expect(page.getByRole("dialog", { name: "Create database backup" })).toBeVisible();
    await audit(page, "create dialog");
    await page.keyboard.press("Escape");

    await row(page, "appdb-nightly").getByRole("button", { name: "appdb-nightly" }).click();
    await expect(page.getByRole("dialog").filter({ hasText: "appdb-nightly" })).toBeVisible();
    await audit(page, "view dialog");
  });
});
