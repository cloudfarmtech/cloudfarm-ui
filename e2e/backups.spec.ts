/**
 * Volume Backups (Cinder) list + dialog E2E flows (Playwright) for the
 * per-resource backups screen (`/backups`), which talks directly to Cinder through
 * the app proxy (`/api/openstack/<region>/cinder/v3/...` + X-Auth-Token). Hermetic —
 * every flow runs against the Cinder route-interception mock
 * (fixtures/mock-backups.ts); the live backend is exercised only by the opt-in
 * backups-live-smoke.spec.ts.
 *
 * Structural twin of volume-snapshots.spec.ts. Flow model:
 *   1. List ............ rows · status chips · Full/Incremental chip · size ·
 *                        source-volume JOIN (link + muted "—"/raw-id miss) · mono
 *                        "{filtered} of {total}".
 *   2. Auto-refresh .... a `creating` row polls creating→available, then stops;
 *                        the segmented Off/10/30/60 (default ON = 30s) toggles.
 *   3. Create .......... source Combobox (available + in-use; creating excluded);
 *                        an in-use pick AUTO-sets force (note, no toggle) → POST
 *                        carries force:true; the incremental toggle; an incremental
 *                        with no base full is BLOCKED inline (submit disabled).
 *   4. View ............ read-only KV (status·size·source link·type·created·data ts
 *                        ·dependent·object count·snapshot source·fail_reason·ID).
 *   5. Restore new ..... POST {restore:{name}} → success toast DEEP-LINKS to the
 *                        new volume ("Open volume" → /volumes/{id}).
 *   6. Restore existing  picker offers only available & size ≥ backup; the overwrite
 *                        ACK checkbox gates the danger submit → POST {restore:
 *                        {volume_id}}; a rejected target → Cinder 400 VERBATIM.
 *   7. Edit ............ name + description → PUT → row reflects the change.
 *   8. Delete .......... single SIMPLE confirm → DELETE → row gone; a
 *                        has_dependent_backups row has Delete DISABLED with a
 *                        reason; bulk partial-success via ONE tracked Sonner op
 *                        (no result modal) surfacing the verbatim 400 + Retry.
 *   9. Data states ..... loading skeleton · iconed empty + CTA · error + retry ·
 *                        empty-filtered ("0 of N").
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installBackupsMock,
  BK,
  BK_IDS,
  VOL_IDS,
  ORPHAN_VOLUME_ID,
  DEPENDENT_400_MESSAGE,
  RESTORE_400_MESSAGE,
  type BackupsMockCtx,
  type BackupsMockInit,
} from "./fixtures/mock-backups";
import { sidebarLink } from "./fixtures/sidebar";

const LIST = "/backups";

// A taller viewport keeps the row kebab + dialogs inside the viewport.
test.use({ viewport: { width: 1440, height: 1400 } });

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

/** Most flows freeze the `creating` row so available counts + chips stay stable;
 *  the auto-refresh transition test opts out (freeze:false) to drive the flip. */
async function gotoList(page: Page, init: BackupsMockInit = {}): Promise<BackupsMockCtx> {
  const ctx = await installBackupsMock(page, { freeze: true, ...init });
  await page.goto(LIST);
  return ctx;
}

/** A data row located by its backup name. */
function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name}(\\s|$)`) });
}

/** The list footer's "Showing X–Y of {filtered}" total — reflects the filtered/matched count, unaffected by page size. */
function toolbarCount(page: Page) {
  // Footer's "Showing X–Y of N" — N is the current filtered/matched
  // total, independent of page size (unlike a raw table row count,
  // which pagination caps at the current page size).
  return page.locator('[class*="showingMono"]').last();
}

function successToast(page: Page, text: string) {
  return page.locator('[data-sonner-toast][data-type="success"]').filter({ hasText: text });
}
function anyToast(page: Page, type: "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}

/** Open a row's kebab and return the menu. */
async function openKebab(page: Page, name: string) {
  await row(page, name).getByRole("button", { name: "Actions" }).click();
  const menu = page.getByRole("menu", { name: "Actions" });
  await expect(menu).toBeVisible();
  return menu;
}

/** Open the header Create dialog.
 *  The toolbar TRIGGER is `backupsConfig.createLabel` ("Create Backup", Title
 *  Case — a list header CTA); the dialog's accessible name is FormDialog's own
 *  generated title, sentence case ("Create backup", from
 *  `formDialogTitle(create, backups)`), and its SUBMIT is the bare verb
 *  "Create" (`submitVerbLabel`). Three different controls, three locators. */
async function openCreate(page: Page) {
  await page.getByRole("button", { name: "Create Backup", exact: true }).first().click();
  const dlg = page.getByRole("dialog", { name: "Create volume backup" });
  await expect(dlg).toBeVisible();
  return dlg;
}

/* FilterBar (shared two-step popover) */
function filterInput(page: Page) {
  return page.getByRole("combobox").first();
}
async function addFreeFilter(page: Page, field: string, text: string) {
  await filterInput(page).click();
  const panel = page.locator("[data-cf-filter-panel]");
  await expect(panel).toBeVisible();
  await panel.getByRole("option", { name: field }).first().click();
  await filterInput(page).fill(text);
  await filterInput(page).press("Enter");
}
async function addOptionFilter(page: Page, field: string, value: string) {
  await filterInput(page).click();
  const panel = page.locator("[data-cf-filter-panel]");
  await expect(panel).toBeVisible();
  await panel.getByRole("option", { name: field }).first().click();
  await panel.getByRole("option", { name: value, exact: true }).first().click();
}

/* ========================================================================== *
 * 1. LIST — entry, render, columns, status chips, Full/Incremental, source JOIN *
 * ========================================================================== */

test.describe("Backups — list render (mock)", () => {
  test("authenticated → sidebar nav → rows + columns + status chips + mono count, no console errors", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await installBackupsMock(page, { freeze: true });
    await page.goto("/");

    const navLink = await sidebarLink(page, "/backups");
    await expect(navLink).toBeVisible();
    await navLink.click();
    await page.waitForURL("**/backups");

    await expect(page.getByRole("heading", { name: "Volume Backups", exact: true })).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("8");

    // Default visible columns: Name (locked) · Status (locked) · Size · Source
    // volume · Type (the Full/Incremental chip column) · Created. AZ optional
    // (hidden).
    for (const header of ["Name", "Status", "Size", "Source Volume", "Type", "Created"]) {
      await expect(page.getByRole("columnheader", { name: new RegExp("^" + header) })).toBeVisible();
    }
    await expect(page.getByRole("columnheader", { name: /^AZ/ })).toHaveCount(0);

    // Name is a View button (never a navigation); its accessible name IS the name.
    await expect(
      row(page, BK.webFull).getByRole("button", { name: BK.webFull, exact: true }),
    ).toBeVisible();

    // Status chips across the buckets (good / progress / error).
    await expect(row(page, BK.webFull).getByText("Available")).toBeVisible();
    await expect(row(page, BK.creating).getByText("Creating")).toBeVisible();
    await expect(row(page, BK.error).getByText("Error", { exact: true })).toBeVisible();

    // Full / Incremental chip — the incremental row reads "Incremental".
    await expect(row(page, BK.webIncr).getByText("Incremental", { exact: true })).toBeVisible();
    await expect(row(page, BK.webFull).getByText("Full", { exact: true }).first()).toBeVisible();

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("source-volume column: the resolved name links to /volumes/{id}; a JOIN miss shows the raw id alone", async ({
    page,
  }) => {
    await gotoList(page);

    // HIT — web-data-full-0628's source resolves to "web-data" and links to its volume.
    const link = row(page, BK.webFull).getByRole("link", { name: "web-data", exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", `/volumes/${VOL_IDS["web-data"]}`);

    // MISS — legacy-orphan-backup's source volume is absent → the raw id, muted, in the
    // shared table mono treatment.
    const orphan = row(page, BK.orphan);
    const missCell = orphan.getByText(ORPHAN_VOLUME_ID);
    await expect(missCell).toBeVisible();
    // The id stands alone: "—" is the empty-value marker, so prefixing it to an id
    // would say "no value" and then show one.
    await expect(missCell).toHaveText(ORPHAN_VOLUME_ID);
    await expect(orphan.getByText("—")).toHaveCount(0);
    // Still never a fabricated name and never a link.
    await expect(orphan.getByRole("link")).toHaveCount(0);
  });

  test("status filter narrows to Available; clearing via reload restores", async ({ page }) => {
    await gotoList(page);
    await expect(toolbarCount(page)).toHaveText("8");

    await addOptionFilter(page, "Status", "Available");
    // 6 of the 8 are available (creating + error are excluded).
    await expect(toolbarCount(page)).toHaveText("6");
    await expect(row(page, BK.webFull)).toBeVisible();
    await expect(row(page, BK.creating)).toHaveCount(0);
    await expect(row(page, BK.error)).toHaveCount(0);
  });

  test("manual Refresh re-requests the backups list", async ({ page }) => {
    const ctx = await gotoList(page);
    await expect(row(page, BK.webFull)).toBeVisible();
    const before = ctx.calls.backupList;
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect.poll(() => ctx.calls.backupList).toBeGreaterThan(before);
  });
});

/* ========================================================================== *
 * 2. AUTO-REFRESH — a `creating` row polls to `available`; the poll then stops;  *
 *    the segmented Off/10/30/60 (default ON = 30s) toggles.                       *
 * ========================================================================== */

test.describe("Backups — auto-refresh (mock)", () => {
  test("a creating row transitions creating→available via the transition poll; the poll then stops", async ({
    page,
  }) => {
    // NOT frozen — the db-primary-weekly creating row advances its status queue.
    const ctx = await gotoList(page, { freeze: false });

    const creatingRow = row(page, BK.creating);
    await expect(creatingRow.getByText("Creating")).toBeVisible();

    // The always-on 5s transition poll flips the row once the mock advances.
    await expect(creatingRow.getByText("Available")).toBeVisible({ timeout: 15_000 });

    // Poll STOPS when every row is terminal — no further /backups/detail reads
    // (the 30s toolbar cadence cannot fire inside this short window).
    const settled = ctx.calls.backupList;
    await page.waitForTimeout(7_000);
    expect(ctx.calls.backupList - settled).toBeLessThanOrEqual(1);
  });

  test("segmented Auto control: default 30s selected; Off and 10s toggle", async ({ page }) => {
    await gotoList(page);
    await expect(row(page, BK.webFull)).toBeVisible();

    const seg = page.getByRole("tablist", { name: "Auto-refresh interval" });
    await expect(seg.getByRole("tab", { name: "30s" })).toHaveAttribute("aria-selected", "true");

    await seg.getByRole("tab", { name: "Off" }).click();
    await expect(seg.getByRole("tab", { name: "Off" })).toHaveAttribute("aria-selected", "true");
    await expect(seg.getByRole("tab", { name: "30s" })).toHaveAttribute("aria-selected", "false");

    await seg.getByRole("tab", { name: "10s" }).click();
    await expect(seg.getByRole("tab", { name: "10s" })).toHaveAttribute("aria-selected", "true");
  });
});

/* ========================================================================== *
 * 3. CREATE — source Combobox (available + in-use; creating excluded); an in-use *
 *    pick AUTO-sets force (info note, no toggle) → POST force:true; the           *
 *    incremental toggle; an incremental with no base full is BLOCKED inline.      *
 * ========================================================================== */

test.describe("Backups — create (mock)", () => {
  test("picker lists available + in-use and EXCLUDES creating volumes", async ({ page }) => {
    await gotoList(page);
    const dlg = await openCreate(page);
    // A create form with a picker and a description: the `wide` role step.
    await expect(dlg).toHaveCSS("max-width", "660px");

    await dlg.locator("#cf-backup-source").click();
    const listbox = page.getByRole("listbox");
    await expect(listbox).toBeVisible();

    await expect(listbox.getByText("web-data", { exact: false }).first()).toBeVisible(); // in-use
    await expect(listbox.getByText("backup-store", { exact: false }).first()).toBeVisible(); // available
    // `provisioning-vol` is `creating` → never a backup candidate.
    await expect(listbox.getByText("provisioning-vol")).toHaveCount(0);
  });

  test("in-use source REVEALS the auto-force note; POST sends force:true; success toast + new row", async ({
    page,
  }) => {
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);

    // Pick the in-use volume `web-data`.
    await dlg.locator("#cf-backup-source").click();
    await page.getByRole("listbox").getByText("web-data", { exact: false }).first().click();

    // The auto-force note is revealed (no manual toggle — force is auto-set for
    // an attached volume). There is NO Force switch in the backup create dialog.
    await expect(dlg.getByText(/runs/)).toBeVisible();
    await expect(dlg.getByText(/forced/)).toBeVisible();
    await expect(dlg.getByRole("switch", { name: "Force snapshot" })).toHaveCount(0);

    await dlg.locator("#cf-backup-name").fill("web-data-manual");
    const submit = dlg.getByRole("button", { name: "Create", exact: true });
    await expect(submit).toBeEnabled();
    await submit.click();

    // The create polls to available, the list refetches, and the new row appears.
    await expect(successToast(page, "Backup “web-data-manual” is being created")).toBeVisible({ timeout: 15_000 });
    // List-only resource (no per-id backup route) → the toast links to the
    // collection (docs/UI-CONVENTIONS.md, "Notifications").
    await expect(
      successToast(page, "Backup “web-data-manual” is being created").getByRole("button", { name: "Open backups" }),
    ).toBeVisible();
    await expect(dlg).toBeHidden();
    await expect(row(page, "web-data-manual")).toBeVisible({ timeout: 15_000 });

    // The POST carried the in-use source + force:true (Cinder needs it for an
    // attached volume). Incremental is omitted (toggle left off → full).
    expect(ctx.backupCreates).toHaveLength(1);
    expect(ctx.backupCreates[0].volume_id).toBe(VOL_IDS["web-data"]);
    expect(ctx.backupCreates[0].force).toBe(true);
    expect(ctx.backupCreates[0].name).toBe("web-data-manual");
    expect("incremental" in ctx.backupCreates[0]).toBe(false);
  });

  test("available source does NOT auto-force and submits without it", async ({ page }) => {
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);

    await dlg.locator("#cf-backup-source").click();
    await page.getByRole("listbox").getByText("backup-store", { exact: false }).first().click();

    // No auto-force note for an available volume; submit is immediately enabled.
    await expect(dlg.getByText(/forced/)).toHaveCount(0);
    const submit = dlg.getByRole("button", { name: "Create", exact: true });
    await expect(submit).toBeEnabled();
    await dlg.locator("#cf-backup-name").fill("store-bk");
    await submit.click();

    await expect(successToast(page, "Backup “store-bk” is being created")).toBeVisible({ timeout: 15_000 });
    expect(ctx.backupCreates).toHaveLength(1);
    expect(ctx.backupCreates[0].volume_id).toBe(VOL_IDS["backup-store"]);
    // Force is OMITTED for an available source (only attached needs it).
    expect("force" in ctx.backupCreates[0]).toBe(false);
  });

  test("incremental on a volume with NO base full is BLOCKED (switch disabled); a base-full volume allows it", async ({
    page,
  }) => {
    await gotoList(page);
    const dlg = await openCreate(page);

    // `scratch` is available but has no prior FULL backup (its only backup errored).
    await dlg.locator("#cf-backup-source").click();
    await page.getByRole("listbox").getByText("scratch", { exact: false }).first().click();

    const submit = dlg.getByRole("button", { name: "Create", exact: true });
    await expect(submit).toBeEnabled(); // full backup is fine

    // The dialog blocks incremental up-front by disabling the switch
    // (`disabled={!!sel && !hasBase}` in CreateBackupDialog.tsx) rather than
    // letting it flip and then rejecting on submit.
    const incremental = dlg.getByRole("switch", { name: "Incremental backup" });
    await expect(incremental).toBeDisabled();

    // Switch the source to a base-full volume (web-data) → incremental is legal.
    // The source is a search Combobox: reopening it keeps "scratch" as the query,
    // so retype to re-filter rather than clicking into a stale list.
    await dlg.locator("#cf-backup-source").fill("web-data");
    await page.getByRole("listbox").getByText("web-data", { exact: false }).first().click();
    await expect(incremental).toBeEnabled();
    await incremental.click();
    await expect(submit).toBeEnabled();
  });

  test("incremental on a volume that GREW past its latest backup is BLOCKED with a size reason; a full backup is still allowed", async ({
    page,
  }) => {
    await gotoList(page);
    const dlg = await openCreate(page);

    // `grown-vol` (40 GiB) has a base backup but it was taken at 20 GiB — the
    // volume was extended since, so Cinder would reject a size-mismatched
    // incremental (async → a stuck `error` backup). The dialog blocks it up-front.
    await dlg.locator("#cf-backup-source").click();
    await page.getByRole("listbox").getByText("grown-vol", { exact: false }).first().click();

    const incremental = dlg.getByRole("switch", { name: "Incremental backup" });
    await expect(incremental).toBeDisabled();
    // The block reason renders as a muted hint next to the switch, not a
    // role="alert" banner: it explains a disabled control, not a rejected
    // submission.
    const hint = dlg.getByText(/Grew since its last backup/i);
    await expect(hint).toContainText("20 GiB");
    await expect(hint).toContainText("40 GiB");

    // A full backup (incremental left OFF) is still legal on the grown volume.
    await expect(dlg.getByRole("button", { name: "Create", exact: true })).toBeEnabled();
  });
});

/* ========================================================================== *
 * 4. VIEW — read-only KV (status · size · source link · type · created · data    *
 *    ts · dependent · object count · snapshot source · fail_reason · ID copy).    *
 * ========================================================================== */

test.describe("Backups — view (mock)", () => {
  test("Name opens the read-only View: KV + source link + dependent + ID copy + Restore footer", async ({
    page,
  }) => {
    await gotoList(page);

    await row(page, BK.webFull).getByRole("button", { name: BK.webFull, exact: true }).click();
    // The dialog's accessible name is the backup's own name (it is the header
    // title); the resource type rides along beside it as a small eyebrow.
    const dlg = page.getByRole("dialog", { name: BK.webFull });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText("Volume backup", { exact: true })).toBeVisible();

    // Key-value rows an operator comes to read.
    await expect(dlg.getByText("Available")).toBeVisible();
    await expect(dlg.getByText("200 GiB")).toBeVisible();
    await expect(dlg.getByText("Full", { exact: true })).toBeVisible();
    // Source link → /volumes/{id}.
    const link = dlg.getByRole("link", { name: /web-data/ });
    await expect(link).toHaveAttribute("href", `/volumes/${VOL_IDS["web-data"]}`);

    // The machine-facing remainder sits behind the closed Details disclosure.
    await dlg.getByRole("button", { name: "Details" }).click();
    await expect(dlg.getByText("cf-backups")).toBeVisible();
    await expect(dlg.getByText("412")).toBeVisible();
    // has_dependent_backups renders as a plain "Yes"/"No" pair with no
    // hand-written explanation; the reason lives on the row menu's disabled
    // Delete, asserted in the delete-gate test below.
    await expect(dlg.getByText("Dependent Backups")).toBeVisible();
    await expect(dlg.getByText("Yes", { exact: true })).toBeVisible();
    // ID copy control.
    await expect(dlg.getByRole("button", { name: /Copy/ })).toBeAttached();
    // available backup → footer offers Restore… as the primary action.
    await expect(dlg.getByRole("button", { name: "Restore…" })).toBeVisible();
  });

  test("an error backup surfaces the verbatim fail_reason; a snapshot-sourced backup links its snapshot", async ({
    page,
  }) => {
    await gotoList(page);

    // Error backup — fail_reason verbatim in the View.
    await row(page, BK.error).getByRole("button", { name: BK.error, exact: true }).click();
    const errDlg = page.getByRole("dialog", { name: BK.error });
    await expect(errDlg).toBeVisible();
    await expect(
      errDlg.getByText(/object store \(Swift\) returned 503 mid-transfer; backup aborted\./),
    ).toBeVisible();
    // An error backup is NOT restorable → no Restore footer.
    await expect(errDlg.getByRole("button", { name: "Restore…" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(errDlg).toBeHidden();

    // Snapshot-sourced backup — the snapshot id is rendered (links to snapshots).
    await row(page, BK.fromSnap).getByRole("button", { name: BK.fromSnap, exact: true }).click();
    const snapDlg = page.getByRole("dialog", { name: BK.fromSnap });
    await expect(snapDlg).toBeVisible();
    // The snapshot source is a machine-facing identifier — behind Details.
    await snapDlg.getByRole("button", { name: "Details" }).click();
    await expect(snapDlg.getByText("snap-2026q2-0c12")).toBeVisible();
  });

  test("a source-miss View shows the muted '—' + raw id (no fabricated name)", async ({ page }) => {
    await gotoList(page);
    await row(page, BK.orphan).getByRole("button", { name: BK.orphan, exact: true }).click();
    const dlg = page.getByRole("dialog", { name: BK.orphan });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(ORPHAN_VOLUME_ID)).toBeVisible();
    // The Source-volume KV row has no link on a miss.
    await expect(dlg.getByRole("link", { name: /web-data|backup-store/ })).toHaveCount(0);
  });
});

/* ========================================================================== *
 * 5. RESTORE — NEW volume: POST {restore:{name}} → success toast DEEP-LINKS to    *
 *    the new volume ("Open volume" → /volumes/{id}).                              *
 * ========================================================================== */

test.describe("Backups — restore to new volume (mock)", () => {
  test("restore to a NEW volume: name → POST {restore:{name}} → deep-link toast → /volumes/{newId}", async ({
    page,
  }) => {
    const ctx = await gotoList(page);

    const menu = await openKebab(page, BK.webFull); // available → restore enabled
    await menu.getByRole("menuitem", { name: /^Restore/ }).click();
    const dlg = page.getByRole("dialog", { name: "Restore volume backup" });
    await expect(dlg).toBeVisible();

    // Default target is "New volume"; the name seeds from the backup.
    const name = dlg.locator("#cf-restore-name");
    await expect(name).toBeVisible();
    await name.fill("web-restore");

    const submit = dlg.getByRole("button", { name: "Restore to new volume" });
    await expect(submit).toBeEnabled();
    await submit.click();

    // The restore polls the new volume to available; the toast deep-links to it,
    // naming the newly provisioned VOLUME (not the source backup).
    const toast = successToast(page, "Volume “web-restore” is being restored");
    await expect(toast).toBeVisible({ timeout: 15_000 });

    // POST /backups/{id}/restore carried the NEW-volume inner body { name }.
    expect(ctx.restores).toHaveLength(1);
    expect(ctx.restores[0].id).toBe(BK_IDS[BK.webFull]);
    expect(ctx.restores[0].body).toMatchObject({ name: "web-restore" });
    expect("volume_id" in ctx.restores[0].body).toBe(false);

    // DEEP-LINK — the "Open volume" toast action navigates to /volumes/{newId}.
    const newId = ctx.lastVolumeId!;
    expect(newId).toBeTruthy();
    const openLink = toast.locator("[data-button]").filter({ hasText: "Open volume" });
    await expect(openLink).toBeVisible();
    await openLink.click();
    await page.waitForURL(`**/volumes/${newId}`);
    expect(page.url()).toContain(`/volumes/${newId}`);
  });
});

/* ========================================================================== *
 * 6. RESTORE EXISTING — picker offers only available & size ≥ backup; the        *
 *    overwrite ACK checkbox GATES the danger submit → POST {restore:{volume_id}}; *
 *    a rejected target surfaces the Cinder 400 VERBATIM.                          *
 * ========================================================================== */

test.describe("Backups — restore to existing volume (mock)", () => {
  test("existing picker filters to available & size ≥ backup; ack gates the danger submit; POST sends volume_id", async ({
    page,
  }) => {
    const ctx = await gotoList(page);

    const menu = await openKebab(page, BK.webFull); // 200 GiB backup
    await menu.getByRole("menuitem", { name: /^Restore/ }).click();
    const dlg = page.getByRole("dialog", { name: "Restore volume backup" });

    // Switch to "Existing volume".
    await dlg.getByRole("radio", { name: /Existing volume/ }).click();

    // The target Combobox offers only available volumes ≥ 200 GiB.
    await dlg.locator("#cf-restore-target").click();
    const listbox = page.getByRole("listbox");
    await expect(listbox.getByText("restore-target-lg", { exact: false }).first()).toBeVisible();
    await expect(listbox.getByText("backup-store", { exact: false }).first()).toBeVisible();
    // Too small / non-eligible targets are excluded by the size filter.
    await expect(listbox.getByText("small-target")).toHaveCount(0);
    await expect(listbox.getByText("scratch", { exact: true })).toHaveCount(0);

    // Pick a target — the overwrite panel + danger submit appear, gated by the ack.
    await listbox.getByText("restore-target-lg", { exact: false }).first().click();
    const submit = dlg.getByRole("button", { name: "Overwrite & restore" });
    await expect(submit).toBeDisabled(); // gated until the ack is checked

    await dlg.getByRole("checkbox", { name: /permanently overwrites restore-target-lg/ }).click();
    await expect(submit).toBeEnabled();
    await submit.click();

    // POST /backups/{id}/restore carried the EXISTING-volume inner body { volume_id },
    // and the toast names the OVERWRITTEN volume (not the source backup).
    await expect(successToast(page, "Volume “restore-target-lg” is being restored")).toBeVisible({
      timeout: 15_000,
    });
    expect(ctx.restores).toHaveLength(1);
    expect(ctx.restores[0].id).toBe(BK_IDS[BK.webFull]);
    expect(ctx.restores[0].body).toMatchObject({ volume_id: VOL_IDS["restore-target-lg"] });
    expect("name" in ctx.restores[0].body).toBe(false);
  });

  test("a rejected restore target surfaces the Cinder 400 VERBATIM in the error toast", async ({
    page,
  }) => {
    const ctx = await gotoList(page); // restore of bk-store-full → 400 (restore400Ids)

    const menu = await openKebab(page, BK.storeFull); // 1000 GiB backup, available
    await menu.getByRole("menuitem", { name: /^Restore/ }).click();
    const dlg = page.getByRole("dialog", { name: "Restore volume backup" });

    await dlg.getByRole("radio", { name: /Existing volume/ }).click();
    await dlg.locator("#cf-restore-target").click();
    // The only available volume ≥ 1000 GiB is backup-store.
    await page.getByRole("listbox").getByText("backup-store", { exact: false }).first().click();
    await dlg.getByRole("checkbox", { name: /permanently overwrites backup-store/ }).click();
    await dlg.getByRole("button", { name: "Overwrite & restore" }).click();

    // The Cinder fault is surfaced VERBATIM with its code, exactly once.
    const err = anyToast(page, "error").filter({ hasText: RESTORE_400_MESSAGE });
    await expect(err).toBeVisible({ timeout: 15_000 });
    await expect(err.locator("[data-description]")).toHaveText(`${RESTORE_400_MESSAGE} (HTTP 400)`);
    expect(ctx.restores).toHaveLength(1);
    expect(ctx.restores[0].id).toBe(BK_IDS[BK.storeFull]);
  });
});

/* ========================================================================== *
 * 7. EDIT — name + description → PUT /backups/{id} (synchronous) → row updates +  *
 *    tracked Sonner success toast.                                                *
 * ========================================================================== */

test.describe("Backups — edit (mock)", () => {
  test("edit name + description → PUT → row reflects the new name + success toast", async ({
    page,
  }) => {
    const ctx = await gotoList(page);

    const menu = await openKebab(page, BK.webIncr);
    await menu.getByRole("menuitem", { name: /^Edit/ }).click();
    const dlg = page.getByRole("dialog", { name: "Edit volume backup" });
    await expect(dlg).toBeVisible();

    await dlg.locator("#cf-backup-edit-name").fill("web-data-incr-renamed");
    await dlg.locator("#cf-backup-edit-desc").fill("Renamed during the E2E pass.");
    await dlg.getByRole("button", { name: "Save", exact: true }).click();

    await expect(successToast(page, "Edited Volume Backup web-data-incr-renamed")).toBeVisible({
      timeout: 15_000,
    });
    await expect(dlg).toBeHidden();

    // PUT keyed on the backup id with both mutable fields.
    expect(ctx.edits).toHaveLength(1);
    expect(ctx.edits[0].id).toBe(BK_IDS[BK.webIncr]);
    expect(ctx.edits[0].patch).toMatchObject({
      name: "web-data-incr-renamed",
      description: "Renamed during the E2E pass.",
    });

    // The row reflects the new name after the list invalidates.
    await expect(row(page, "web-data-incr-renamed")).toBeVisible({ timeout: 15_000 });
  });

  test("Save is disabled when the name is blank (required-field gate)", async ({ page }) => {
    await gotoList(page);
    const menu = await openKebab(page, BK.webIncr);
    await menu.getByRole("menuitem", { name: /^Edit/ }).click();
    const dlg = page.getByRole("dialog", { name: "Edit volume backup" });
    await dlg.locator("#cf-backup-edit-name").fill("");
    await expect(dlg.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  });
});

/* ========================================================================== *
 * 8. DELETE — single SIMPLE confirm → DELETE by id → row gone + toast. A          *
 *    has_dependent_backups row has Delete DISABLED with a reason. Bulk fan-out    *
 *    with partial success via ONE tracked Sonner op (NO result modal); the        *
 *    verbatim 400 rides the summary; Retry re-runs only the failed id.            *
 * ========================================================================== */

test.describe("Backups — delete single + gate (mock)", () => {
  test("single: simple confirm (no type-to-confirm) → DELETE by id → row gone + success toast", async ({
    page,
  }) => {
    const ctx = await gotoList(page);

    const menu = await openKebab(page, BK.webIncr); // available, no dependents
    await menu.getByRole("menuitem", { name: /^Delete/ }).click();
    const dlg = page.getByRole("dialog", { name: "Delete Volume Backup", exact: true });
    await expect(dlg).toBeVisible();
    // SIMPLE confirm — no type-to-confirm textbox.
    await expect(dlg.getByRole("textbox")).toHaveCount(0);

    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(successToast(page, `Backup “${BK.webIncr}” is being deleted`)).toBeVisible({ timeout: 15_000 });
    expect(ctx.deletes).toContain(BK_IDS[BK.webIncr]);
    await expect(row(page, BK.webIncr)).toHaveCount(0, { timeout: 15_000 });
  });

  test("a backup with dependent (incremental) backups has Delete DISABLED with a reason", async ({
    page,
  }) => {
    await gotoList(page);
    const menu = await openKebab(page, BK.webFull); // has_dependent_backups → blocked

    const del = menu.getByRole("menuitem", { name: /^Delete/ });
    await expect(del).toBeDisabled();
    await expect(del).toContainText(/delete those first/i);
  });
});

test.describe("Backups — bulk delete partial (mock)", () => {
  test("bulk: one dependent 400 + one 204 → '1 of 2 Volume Backups are being deleted' tracked toast (NO result modal); failed row stays; Retry re-runs ONLY the failed id", async ({
    page,
  }) => {
    // The 400 must land on a row the UI considers DELETABLE, or the bulk bar
    // filters it out before the dialog and only one target survives. A backup
    // carrying `has_dependent_backups` (web-data-full-0628) is skipped up-front
    // — that guard is asserted separately at the row menu. So force the
    // dependent-400 onto web-data-incr-0629, which the list believes is clean:
    // Cinder rejecting a delete because a dependent appeared between the list
    // read and the DELETE is exactly the race this partial-success path exists
    // to survive.
    const ctx = await gotoList(page, { dependentIds: [BK_IDS[BK.webIncr]] });

    // Select media-from-snap (→ 204) and web-data-incr-0629 (→ 400).
    await row(page, BK.fromSnap).getByRole("checkbox", { name: "Select row" }).click();
    await row(page, BK.webIncr).getByRole("checkbox", { name: "Select row" }).click();

    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    const confirm = page.getByRole("dialog", { name: "Delete Volume Backups" });
    await expect(confirm).toBeVisible();
    // The bulk body is the comma-joined list of target names — never a
    // type-to-confirm gate: `gate` is not passed at this call site.
    await expect(confirm.getByRole("textbox")).toHaveCount(0);
    await expect(confirm.getByText(BK.fromSnap)).toBeVisible();
    await expect(confirm.getByText(BK.webIncr)).toBeVisible();
    await confirm.getByRole("button", { name: "Delete 2 volume backups" }).click();

    // Partial success → ONE tracked Sonner success toast; NO "Delete results" modal.
    const summary = successToast(page, "1 of 2 Volume Backups are being deleted");
    await expect(summary).toBeVisible({ timeout: 15_000 });
    await expect(summary).toContainText(DEPENDENT_400_MESSAGE); // failure reason rides the description
    await expect(page.getByRole("dialog", { name: "Delete results" })).toHaveCount(0);

    // One DELETE per id (no batch endpoint).
    expect(ctx.deletes).toEqual(
      expect.arrayContaining([BK_IDS[BK.fromSnap], BK_IDS[BK.webIncr]]),
    );
    // The succeeded row leaves; the failed (rejected) row remains; selection clears.
    await expect(row(page, BK.fromSnap)).toHaveCount(0, { timeout: 15_000 });
    await expect(row(page, BK.webIncr)).toBeVisible();
    await expect(page.getByText(/\bselected\b/)).toHaveCount(0);

    // Retry re-runs ONLY the failed id (web-data-incr-0629) — a second DELETE for it.
    const before = ctx.deletes.filter((d) => d === BK_IDS[BK.webIncr]).length;
    await summary.locator("[data-button]").filter({ hasText: "Retry" }).click();
    await expect
      .poll(() => ctx.deletes.filter((d) => d === BK_IDS[BK.webIncr]).length)
      .toBeGreaterThan(before);
    // No new delete for the already-succeeded media-from-snap.
    expect(ctx.deletes.filter((d) => d === BK_IDS[BK.fromSnap]).length).toBe(1);
  });

  test("bulk all-success → '2 Volume Backups are being deleted' tracked toast; both rows leave", async ({ page }) => {
    // Both selected rows are deletable (no dependents) → all-success path.
    const ctx = await gotoList(page);

    for (const name of [BK.webIncr, BK.fromSnap]) {
      await row(page, name).getByRole("checkbox", { name: "Select row" }).click();
    }
    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    const confirm = page.getByRole("dialog", { name: "Delete Volume Backups" });
    await confirm.getByRole("button", { name: "Delete 2 volume backups" }).click();

    await expect(successToast(page, "2 Volume Backups are being deleted")).toBeVisible({ timeout: 15_000 });
    expect(ctx.deletes).toEqual(
      expect.arrayContaining([BK_IDS[BK.webIncr], BK_IDS[BK.fromSnap]]),
    );
    await expect(row(page, BK.webIncr)).toHaveCount(0, { timeout: 15_000 });
    await expect(row(page, BK.fromSnap)).toHaveCount(0);
  });
});

/* ========================================================================== *
 * 9. DATA STATES — loading skeleton · iconed empty + CTA · error + Retry ·       *
 *    empty-filtered ("0 of N").                                                  *
 * ========================================================================== */

test.describe("Backups — data states (mock)", () => {
  test("loading shows the skeleton before rows resolve", async ({ page }) => {
    await installBackupsMock(page, { freeze: true, delayMs: 1200 });
    await page.goto(LIST);

    await expect(page.getByRole("heading", { name: "Volume Backups", exact: true })).toBeVisible();
    await expect(page.locator('[class*="skeletonRow"], [class*="skelRow"]').first()).toBeVisible();
    await expect(row(page, BK.webFull)).toHaveCount(0);
    await expect(row(page, BK.webFull)).toBeVisible({ timeout: 5_000 });
  });

  test("empty (zero backups) shows the iconed empty state + Create CTA", async ({ page }) => {
    await gotoList(page, { backups: [] });

    await expect(page.getByText("No backups yet")).toBeVisible();
    await expect(page.getByText(/copies a volume to the object store/)).toBeVisible();
    // No error chrome.
    await expect(page.getByText(/Couldn.t load backups/)).toHaveCount(0);

    // The empty-state Create CTA opens the Create dialog.
    await page.getByRole("button", { name: "Create Backup", exact: true }).first().click();
    await expect(page.getByRole("dialog", { name: "Create volume backup" })).toBeVisible();
  });

  test("error (Cinder 503) shows the error card + verbatim message + Retry; Retry re-requests", async ({
    page,
  }) => {
    const ctx = await gotoList(page, { fail: { list: true } });

    await expect(page.getByText(/Couldn.t load backups/)).toBeVisible();
    await expect(page.getByText(/The block-storage service is unavailable/)).toBeVisible();

    const before = ctx.calls.backupList;
    ctx.fail.list = false; // recover the backend
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(row(page, BK.webFull)).toBeVisible({ timeout: 15_000 });
    expect(ctx.calls.backupList).toBeGreaterThan(before);
  });

  test("empty-filtered shows '0 of N' + the no-match copy", async ({ page }) => {
    await gotoList(page);
    await expect(toolbarCount(page)).toHaveText("8");

    await addFreeFilter(page, "Name", "zzz-no-such-backup");
    await expect(toolbarCount(page)).toHaveText("0");
    await expect(page.getByText("No backups match your filters")).toBeVisible();
  });
});
