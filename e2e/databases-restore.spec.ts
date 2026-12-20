/**
 * Database RESTORE E2E — `/database-backups` → `/databases/new?backup=<id>`.
 *
 * Restore is not a backup action in Trove: it is a database create whose body
 * carries `restorePoint.backupRef`. What is worth protecting here:
 *
 *  1. **The hand-off.** The row's Restore lands on Create database with the
 *     backup's datastore type locked, its version preselected, a volume that
 *     holds it, and the backup named on the page.
 *  2. **The wire payload.** `restorePoint: { backupRef: <uuid> }` is invisible
 *     in the UI and returns 200 either way; only the captured POST body shows
 *     it was sent.
 *  3. **The gate.** A backup that cannot be restored keeps Restore in the menu,
 *     disabled, with its reason.
 */
import { test, expect, type Page } from "@playwright/test";

import { installDatabaseCreateMock, FLAVOR_MEDIUM } from "./fixtures/mock-databases-create";
import type { MockTroveBackup } from "./fixtures/mock-database-backups";

test.use({ viewport: { width: 1440, height: 1200 } });

// `version_id` is the create fixture's own MariaDB 11.4 version id, so the
// backup's version resolves on the create page.
const MARIADB_114 = { type: "MariaDB", version: "11.4", version_id: "v-114" };

const BACKUPS: MockTroveBackup[] = [
  {
    id: "7f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f",
    name: "appdb-nightly",
    status: "COMPLETED",
    size: 1.42,
    created: "2025-01-15T03:00:00",
    updated: "2025-01-15T03:02:00",
    parent_id: null,
    instance_id: "db-0000-appdb",
    datastore: MARIADB_114,
  },
  {
    id: "0b9a8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d",
    name: "appdb-broken",
    status: "FAILED",
    size: 1.1,
    created: "2025-01-14T03:00:00",
    updated: "2025-01-14T03:01:00",
    parent_id: null,
    instance_id: "db-0000-appdb",
    datastore: MARIADB_114,
  },
];

function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name}(\\s|$)`) });
}

async function openKebab(page: Page, name: string) {
  await row(page, name).getByRole("button", { name: "Actions" }).click();
  const menu = page.getByRole("menu", { name: "Actions" });
  await expect(menu).toBeVisible();
  return menu;
}

test.describe("Restore a database backup (mock)", () => {
  test("Restore opens Create database pre-filled, and the create carries the backup", async ({ page }) => {
    const ctx = await installDatabaseCreateMock(page, { backups: BACKUPS });
    await page.goto("/database-backups");
    await expect(row(page, "appdb-nightly")).toBeVisible({ timeout: 20_000 });

    const menu = await openKebab(page, "appdb-nightly");
    await menu.getByRole("menuitem", { name: /^Restore/ }).click();

    await expect(page).toHaveURL(new RegExp(`/databases/new\\?backup=${BACKUPS[0].id}$`));
    await expect(page.getByRole("heading", { name: "Create database" })).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#db-version")).toHaveValue("11.4", { timeout: 20_000 });
    await expect(page.locator("#db-volume")).toHaveValue("20");
    await expect(page.getByText("Restores backup appdb-nightly into this new database.")).toBeVisible();
    // Only the backup's own datastore is offered.
    await expect(page.getByRole("radio")).toHaveCount(1);

    await page.locator("#db-name").fill("appdb-restored");
    await page.locator("#db-flavor").selectOption(FLAVOR_MEDIUM);
    await page.getByPlaceholder("Search networks").click();
    await page.getByRole("listbox").getByRole("option", { name: "app-net" }).click();
    await page.locator("#db-schema").fill("appdb");
    await page.locator("#db-user").fill("appdb_app");
    await page.locator("#db-password").fill("s3cret-value");
    await page.getByRole("button", { name: "Create database" }).click();

    await expect.poll(() => ctx.posts.length).toBe(1);
    expect(ctx.posts[0].restorePoint).toEqual({ backupRef: BACKUPS[0].id });
    expect(ctx.posts[0].datastore).toEqual({ type: "MariaDB", version: "11.4" });
  });

  test("a failed backup's Restore is disabled with its reason", async ({ page }) => {
    await installDatabaseCreateMock(page, { backups: BACKUPS });
    await page.goto("/database-backups");
    await expect(row(page, "appdb-broken")).toBeVisible({ timeout: 20_000 });

    const menu = await openKebab(page, "appdb-broken");
    const restore = menu.getByRole("menuitem", { name: /^Restore/ });
    await expect(restore).toBeDisabled();
    await expect(restore).toContainText("the backup failed");
  });
});
