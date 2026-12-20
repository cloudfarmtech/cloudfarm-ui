/**
 * E2E — Object Storage OBJECT BROWSER (`/buckets/[name]?prefix=…`).
 *
 * Scoped to the critical journey and the two mutations. The arithmetic and the
 * copy rules are unit-tested in
 * `buckets-detail-view.test.ts` and `use-bucket-uploads.test.ts`; what earns an
 * E2E here is behaviour that only exists once the real transport, the real
 * table and the real dialogs are wired together:
 *
 *   1. Navigate in → `..` back — the journey, and the one thing a folder
 *      browser exists to do. It also proves the `?prefix=` deep link and that
 *      Swift's `delimiter=/` collapse reaches the screen as folder rows.
 *   2. Upload → the object appears — the mutation round trip, including that
 *      the object was PUT under the destination prefix and not at the root.
 *   3. Delete an object — the other mutation, through the real confirm.
 *   4. Deleting a FOLDER expands the prefix first — the destructive path with
 *      the largest blast radius, and the one place a wrong implementation
 *      quietly deletes the wrong set.
 *   5. The `..` row is not selectable — a safety rule: select-all must not
 *      be able to sweep a navigation artefact into a bulk delete.
 *   6. System buckets expose no mutating affordance at all.
 *   7. A missing bucket is not-found; a failing LISTING is a retryable error.
 *      These come from different reads on purpose, and confusing them tells a
 *      user their data is gone when the gateway merely hiccupped.
 */
import { test, expect, type Page } from "@playwright/test";

import {
  BUCKET,
  defaultObjects,
  installBucketsMock,
  seedBucketsEnv,
  type BucketsMockCtx,
  type BucketsMockInit,
} from "./fixtures/mock-buckets";

test.use({ viewport: { width: 1440, height: 1200 } });

const ASSETS = BUCKET.assets;

async function gotoBrowser(
  page: Page,
  init: BucketsMockInit = {},
  path = `/buckets/${ASSETS}`,
): Promise<BucketsMockCtx> {
  await seedBucketsEnv(page);
  const ctx = await installBucketsMock(page, {
    objects: { [ASSETS]: defaultObjects(), ...(init.objects ?? {}) },
    ...init,
  });
  await page.goto(path);
  return ctx;
}

function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`) });
}

/* ------------------------------- navigation -------------------------------- */

test.describe("Browsing", () => {
  test("opens a folder and comes back up through the .. row", async ({ page }) => {
    await gotoBrowser(page);

    // Root: two objects and one derived folder. `releases` is not stored
    // anywhere — Swift synthesised it from the object keys.
    await expect(page.getByRole("button", { name: "Open folder releases" })).toBeVisible();
    await expect(row(page, "index.html")).toBeVisible();
    // No ".." at the root: there is nowhere up to go.
    await expect(page.getByRole("button", { name: "Up one level" })).toHaveCount(0);

    await page.getByRole("button", { name: "Open folder releases" }).click();

    await expect(page).toHaveURL(/\?prefix=releases%2F/);
    await expect(page.getByRole("button", { name: "Open folder 2026-08" })).toBeVisible();
    // The h1 stays the BUCKET; the trail carries the folder and never repeats
    // the bucket name.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(ASSETS);
    const trail = page.getByRole("navigation", { name: "Folder trail" });
    await expect(trail).toBeVisible();
    await expect(trail).not.toContainText(ASSETS);
    await expect(trail).toContainText("releases");

    await page.getByRole("button", { name: "Up one level" }).click();
    await expect(page).toHaveURL(new RegExp(`/buckets/${ASSETS}$`));
    await expect(row(page, "index.html")).toBeVisible();
  });

  test("deep-links straight into a prefix", async ({ page }) => {
    await gotoBrowser(page, {}, `/buckets/${ASSETS}?prefix=${encodeURIComponent("releases/2026-08/")}`);

    await expect(row(page, "checksums.txt")).toBeVisible();
    // A file and a folder sharing a name — Swift allows it, so BOTH must show,
    // as two distinct rows. Their row keys are namespaced by kind precisely so
    // this listing does not collapse into one.
    await expect(page.getByRole("button", { name: "Open folder report" })).toBeVisible();
    await expect(row(page, "report")).toHaveCount(2);
    // Only the object carries a size; the folder holds none.
    await expect(row(page, "report").filter({ hasText: "2.1 MiB" })).toHaveCount(1);
  });

  test("shows the whole-bucket total at the root only", async ({ page }) => {
    // The count header is per BUCKET, so inside a prefix it is absent rather
    // than being restated as if it described the folder.
    await gotoBrowser(page);
    await expect(page.getByText(/objects · .* in this bucket/)).toBeVisible();

    await page.getByRole("button", { name: "Open folder releases" }).click();
    await expect(page.getByText(/in this bucket/)).toHaveCount(0);
  });

  test("shows the creation time from the container HEAD's X-Timestamp", async ({ page }) => {
    await gotoBrowser(page);
    await expect(page.getByText(/in this bucket · Created 15 Jan 2025/)).toBeVisible();
  });

  test("the .. row is not a selection target, not even via select-all", async ({ page }) => {
    await gotoBrowser(page, {}, `/buckets/${ASSETS}?prefix=${encodeURIComponent("releases/")}`);

    const upRow = page.getByRole("row").filter({ has: page.getByRole("button", { name: "Up one level" }) });
    await expect(upRow).toBeVisible();
    await expect(upRow.getByRole("checkbox")).toHaveCount(0);

    await page.getByRole("checkbox", { name: "Select all rows" }).check();
    // Two folders under releases/ — and the navigation row is not one of them.
    await expect(page.getByText("2 selected")).toBeVisible();
  });
});

/* -------------------------------- mutations -------------------------------- */

test.describe("Upload", () => {
  test("uploads into the CURRENT folder, not the bucket root", async ({ page }) => {
    const ctx = await gotoBrowser(
      page,
      {},
      `/buckets/${ASSETS}?prefix=${encodeURIComponent("releases/2026-08/")}`,
    );

    await page.getByRole("button", { name: "Upload", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(`${ASSETS}/releases/2026-08/`);

    await dialog.locator('input[type="file"]').setInputFiles({
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("release notes"),
    });
    await dialog.getByRole("button", { name: "Upload 1 file" }).click();

    // The destination prefix is part of the object's NAME — an upload that
    // dropped it would silently write to the bucket root.
    await expect.poll(() => ctx.uploaded).toContain("releases/2026-08/notes.txt");
    await expect(row(page, "notes.txt")).toBeVisible();
  });

  // The empty panel and the table are different subtrees. The dialogs are
  // mounted once BELOW both so that the panel giving way to the table does not
  // tear down the upload report or a pending delete expansion mid-flight.
  test("uploading into an EMPTY bucket swaps the empty panel for the new row", async ({ page }) => {
    await gotoBrowser(page, { objects: { [ASSETS]: [] } });
    await expect(page.getByText("This bucket is empty")).toBeVisible();

    await page.getByRole("button", { name: "Upload", exact: true }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.locator('input[type="file"]').setInputFiles({
      name: "first.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("hello"),
    });
    await dialog.getByRole("button", { name: "Upload 1 file" }).click();

    await expect(row(page, "first.txt")).toBeVisible();
    await expect(page.getByText("This bucket is empty")).toHaveCount(0);
  });

  test("a rejected file is named in the tray rather than vanishing", async ({ page }) => {
    await gotoBrowser(page, { fail: { uploadStatus: 403 } });

    await page.getByRole("button", { name: "Upload", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator('input[type="file"]').setInputFiles({
      name: "blocked.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("nope"),
    });
    await dialog.getByRole("button", { name: "Upload 1 file" }).click();

    // The failure is named in WORDS on the tray. A rail alone would let a
    // failed upload pass for a finished one.
    const tray = page.getByRole("complementary", { name: "Transfers" });
    await expect(tray).toContainText(/didn’t upload/i);
  });

  // The transfer tray, not a toast, reports a drop. A mixed drop must not clear
  // itself, and the name of the file that failed must stay reachable.
  test("a partial drop stays put and names the failed file in the panel", async ({
    page,
  }) => {
    await gotoBrowser(page, { fail: { failUploadNames: ["blocked.txt"] } });

    await page.getByRole("button", { name: "Upload", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator('input[type="file"]').setInputFiles([
      { name: "ok.txt", mimeType: "text/plain", buffer: Buffer.from("fine") },
      { name: "blocked.txt", mimeType: "text/plain", buffer: Buffer.from("nope") },
    ]);
    await dialog.getByRole("button", { name: "Upload 2 files" }).click();

    const tray = page.getByRole("complementary", { name: "Transfers" });
    await expect(tray).toContainText(/didn’t upload/i);

    // Still there well past the window a plain success toast auto-dismisses
    // in: a summary that clears itself is how a failed upload becomes
    // invisible.
    await page.waitForTimeout(5_000);
    await expect(tray).toBeVisible();

    await tray.getByRole("button", { name: "View transfers" }).click();
    const panel = page.getByRole("dialog").filter({ hasText: "Failed" });
    await expect(panel).toBeVisible();
    await expect(panel.getByText("blocked.txt").first()).toBeVisible();
  });
});

test.describe("Delete", () => {
  test("deletes one object through the row menu", async ({ page }) => {
    const ctx = await gotoBrowser(page);

    await row(page, "index.html").getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menu").getByRole("menuitem", { name: /^Delete/ }).click();

    const confirm = page.getByRole("dialog");
    await expect(confirm).toContainText("index.html");
    await confirm.getByRole("button", { name: "Delete", exact: true }).click();

    await expect.poll(() => ctx.bulkDeleted).toContain("index.html");
    await expect(row(page, "index.html")).toHaveCount(0);
  });

  test("deleting a FOLDER expands the prefix and removes every object under it", async ({ page }) => {
    const ctx = await gotoBrowser(
      page,
      {},
      `/buckets/${ASSETS}?prefix=${encodeURIComponent("releases/2026-08/")}`,
    );

    // Select the `images` folder only.
    await row(page, "images").getByRole("checkbox").check();
    await page.getByRole("button", { name: "Delete", exact: true }).click();

    const confirm = page.getByRole("dialog");
    // The facts band states the REAL count before the destructive act — a
    // confirm that only said "contents go with it" would be an unbounded
    // action.
    await expect(confirm.getByText("2", { exact: true })).toBeVisible();
    await expect(confirm).toContainText("Everything inside a deleted folder is removed with it");
    await confirm.getByRole("button", { name: "Delete", exact: true }).click();

    await expect
      .poll(() => ctx.bulkDeleted.slice().sort())
      .toEqual(["releases/2026-08/images/hero@2x.png", "releases/2026-08/images/logo.svg"]);
    // The sibling folder and the objects beside it are untouched.
    await expect.poll(() => ctx.objects[ASSETS].some((o) => o.name.includes("checksums"))).toBe(true);
  });

  test("a MULTI-folder confirm states the expanded total in its consequence", async ({ page }) => {
    // ConfirmDialog withholds its facts band on a bulk confirm by contract, so
    // without the clause in the consequence a two-folder delete would confirm
    // an unstated number of objects — the exact guarantee list-then-confirm
    // exists to provide.
    await gotoBrowser(page, {}, `/buckets/${ASSETS}?prefix=${encodeURIComponent("releases/")}`);

    await page.getByRole("checkbox", { name: "Select all rows" }).check();
    await expect(page.getByText("2 selected")).toBeVisible();
    await page.getByRole("button", { name: "Delete", exact: true }).click();

    // 1 under 2026-07 + 6 under 2026-08 = 7 objects behind two folder rows.
    await expect(page.getByRole("dialog")).toContainText("7 objects will be deleted");
  });
});

/* --------------------------------- states ---------------------------------- */

test.describe("States", () => {
  test("a System bucket keeps every read and withholds every write", async ({ page }) => {
    await gotoBrowser(
      page,
      // A FLAT key: at the bucket root a slashed key renders as a folder, and
      // a folder row has no menu — the read items would have nowhere to be.
      { objects: { [BUCKET.volumeBackups]: [{ name: "volume-b1c4.gz", bytes: 1024 }] } },
      `/buckets/${BUCKET.volumeBackups}`,
    );

    await expect(page.getByText("System")).toBeVisible();

    // Every MUTATION is absent, not disabled: a disabled control is one
    // refactor from being re-enabled on a bucket a platform service owns.
    await expect(page.getByRole("button", { name: "Upload", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "More actions" })).toHaveCount(0);

    // The selection COLUMN stays, held closed, so the columns do not shift
    // between a System bucket and any other.
    const boxes = page.getByRole("checkbox");
    await expect(boxes.first()).toBeDisabled();

    // The row menu stays too, holding only what READS.
    await page.getByRole("button", { name: "Actions" }).first().click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Details" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Download" })).toBeVisible();
    for (const write of ["Share link", "Rename", "Move", "Delete"]) {
      await expect(menu.getByRole("menuitem", { name: write })).toHaveCount(0);
    }
  });

  test("an empty bucket and an empty folder say different things", async ({ page }) => {
    await gotoBrowser(page, { objects: { [ASSETS]: [] } });
    await expect(page.getByText("This bucket is empty")).toBeVisible();

    await gotoBrowser(
      page,
      { objects: { [ASSETS]: [{ name: "logs/", bytes: 0 }] } },
      `/buckets/${ASSETS}?prefix=${encodeURIComponent("logs/")}`,
    );
    await expect(page.getByText("This folder is empty")).toBeVisible();
    await expect(page.getByRole("button", { name: "Upload here" })).toBeVisible();
  });

  test("a missing bucket is not-found; a failing listing is a retryable error", async ({ page }) => {
    await gotoBrowser(page, { fail: { bucketMissing: true } });
    await expect(page.getByText("This bucket doesn’t exist")).toBeVisible();
    await expect(page.getByRole("button", { name: /retry/i })).toHaveCount(0);

    // The listing failing is NOT the bucket being gone — the HEAD still says
    // it is there, so the screen offers a retry instead of announcing a loss.
    await gotoBrowser(page, { fail: { objectListStatus: 503 } });
    await expect(page.getByText("Couldn’t load this folder")).toBeVisible();
    await expect(page.getByRole("button", { name: /retry/i })).toBeVisible();
  });

  // The footer counts REAL entries. Load more itself is not exercised here:
  // the client asks for `limit=10000` (Swift's own container_listing_limit) and
  // treats a short page as exhaustion, so a second page needs 10001 objects —
  // a fixture whose cost buys nothing over the cursor-accumulation unit tests
  // in `use-bucket-objects.test.ts` and the footer's own tests in
  // `buckets-detail-view.test.ts`.
  test("the footer counts entries and never counts the .. row", async ({ page }) => {
    await gotoBrowser(page, {}, `/buckets/${ASSETS}?prefix=${encodeURIComponent("releases/")}`);

    // Two folders under releases/. The navigation row above them is not one.
    await expect(page.getByText("2 entries loaded")).toBeVisible();
    await expect(page.getByRole("button", { name: "Up one level" })).toBeVisible();
    // The listing is exhausted, so a re-sort IS the whole folder's order and
    // the scope clause must stay silent.
    await page.getByRole("button", { name: /^Size/ }).click();
    await expect(page.getByText(/sorted within the loaded entries/)).toHaveCount(0);
  });
});
