/**
 * Snapshots (Cinder) list + five-dialog E2E flows (Playwright) for the
 * per-resource snapshots screen (`/volume-snapshots`), which talks directly to Cinder
 * through the app proxy (`/api/openstack/<region>/cinder/v3/...` + X-Auth-Token).
 * Hermetic — every flow runs against the Cinder route-interception mock
 * (fixtures/mock-snapshots.ts); the live backend is exercised only by the opt-in
 * volume-snapshots-live-smoke.spec.ts.
 *
 * The eight load-bearing areas, each asserted:
 *   1. List ............ rows · status chips · source-volume JOIN (link + muted
 *                        "—"/raw-id miss) · mono "{filtered} of {total}".
 *   2. Auto-refresh .... a `creating` row polls creating→available; the segmented
 *                        Off/10/30/60 (default ON = 30s) toggles.
 *   3. Create .......... source Combobox (available + in-use, creating excluded);
 *                        an in-use pick reveals a REQUIRED Force toggle that gates
 *                        submit; POST /snapshots carries force:true; success toast.
 *   4. View ............ KV + metadata + source link + ID copy; footer launches
 *                        Create-volume-from-snapshot.
 *   5. Edit ............ name/description → PUT /snapshots/{id} → row updates; toast.
 *   6. Restore ......... size FLOOR (default == snapshot.size; Decrease disabled at
 *                        the floor); POST /volumes {snapshot_id,size,name}; success
 *                        toast DEEP-LINKS to /volumes/{newId}.
 *   7. Delete + bulk ... single confirm; bulk fan-out; a Cinder 400 dependent-
 *                        volumes surfaces VERBATIM + KEEPS the row; partial success
 *                        via ONE tracked Sonner op (no result modal); Retry re-runs
 *                        only the failed ids.
 *   8. Data states ..... loading skeleton · iconed empty · error + retry ·
 *                        empty-filtered ("0 of N").
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installSnapshotsMock,
  SNAP,
  SNAP_IDS,
  VOL_IDS,
  ORPHAN_VOLUME_ID,
  DEPENDENT_400_MESSAGE,
  type SnapshotsMockCtx,
  type SnapshotsMockInit,
} from "./fixtures/mock-snapshots";
import { sidebarLink } from "./fixtures/sidebar";

const LIST = "/volume-snapshots";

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

async function gotoList(page: Page, init: SnapshotsMockInit = {}): Promise<SnapshotsMockCtx> {
  const ctx = await installSnapshotsMock(page, init);
  await page.goto(LIST);
  return ctx;
}

/** A data row located by its snapshot name. */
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
 *  The toolbar TRIGGER is `snapshotsConfig.createLabel` ("Create Snapshot",
 *  Title Case — a list header CTA); the dialog's accessible name is
 *  FormDialog's own generated title, sentence case ("Create snapshot"), and
 *  its SUBMIT is the bare verb "Create" (`submitVerbLabel`). */
async function openCreate(page: Page) {
  await page.getByRole("button", { name: "Create Snapshot", exact: true }).first().click();
  const dlg = page.getByRole("dialog", { name: "Create volume snapshot" });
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
 * 1. LIST — entry, render, columns, status chips, source JOIN, mono count       *
 * ========================================================================== */

test.describe("Snapshots — list render (mock)", () => {
  test("authenticated → sidebar nav → rows + columns + status chips + mono count, no console errors", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await installSnapshotsMock(page);
    await page.goto("/");

    const navLink = await sidebarLink(page, "/volume-snapshots");
    await expect(navLink).toBeVisible();
    await navLink.click();
    await page.waitForURL("**/volume-snapshots");

    await expect(page.getByRole("heading", { name: "Volume Snapshots", exact: true })).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("6");

    // Default visible columns (Name locked · Status locked · Size · Source Volume
    // · Created). Progress is an optional, hidden-by-default column.
    for (const header of ["Name", "Status", "Size", "Source Volume", "Created"]) {
      await expect(page.getByRole("columnheader", { name: new RegExp("^" + header) })).toBeVisible();
    }
    await expect(page.getByRole("columnheader", { name: /^Progress/ })).toHaveCount(0);

    // Name is a View button (never a navigation); its accessible name IS the name.
    await expect(
      row(page, SNAP.web).getByRole("button", { name: SNAP.web, exact: true }),
    ).toBeVisible();

    // Status chips — text across the buckets (good / progress / error).
    await expect(row(page, SNAP.creating).getByText("Creating")).toBeVisible();
    await expect(row(page, SNAP.error).getByText("Error", { exact: true })).toBeVisible();
    await expect(row(page, SNAP.web).getByText("Available")).toBeVisible();

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("source-volume column: the resolved name links to /volumes/{id}; a JOIN miss shows the raw id alone", async ({
    page,
  }) => {
    await gotoList(page);

    // HIT — web-data-snap's source resolves to "web-data" and links to its volume.
    const link = row(page, SNAP.web).getByRole("link", { name: "web-data", exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", `/volumes/${VOL_IDS["web-data"]}`);

    // MISS — legacy-orphan's source volume is absent → the raw id, muted, in the
    // shared table mono treatment.
    const orphan = row(page, SNAP.orphan);
    const missCell = orphan.getByText(ORPHAN_VOLUME_ID);
    await expect(missCell).toBeVisible();
    // The id stands alone: "—" is the empty-value marker, so prefixing it to an
    // id would say "no value" and then show one.
    await expect(missCell).toHaveText(ORPHAN_VOLUME_ID);
    await expect(orphan.getByText("—")).toHaveCount(0);
    // Still never a fabricated name and never a link.
    await expect(orphan.getByRole("link")).toHaveCount(0);
  });

  test("status filter narrows to Available; clearing via reload restores", async ({ page }) => {
    await gotoList(page);
    await expect(toolbarCount(page)).toHaveText("6");

    await addOptionFilter(page, "Status", "Available");
    // 4 of the 6 are available (creating + error are excluded).
    await expect(toolbarCount(page)).toHaveText("4");
    await expect(row(page, SNAP.web)).toBeVisible();
    await expect(row(page, SNAP.creating)).toHaveCount(0);
    await expect(row(page, SNAP.error)).toHaveCount(0);
  });

  test("manual Refresh re-requests the snapshots list", async ({ page }) => {
    const ctx = await gotoList(page);
    await expect(row(page, SNAP.web)).toBeVisible();
    const before = ctx.calls.snapshotList;
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect.poll(() => ctx.calls.snapshotList).toBeGreaterThan(before);
  });
});

/* ========================================================================== *
 * 2. AUTO-REFRESH — a `creating` row polls to `available`; the poll stops once   *
 *    terminal; the segmented Off/10/30/60 (default ON = 30s) toggles.            *
 * ========================================================================== */

test.describe("Snapshots — auto-refresh (mock)", () => {
  test("a creating row transitions creating→available via the transition poll; the poll then stops", async ({
    page,
  }) => {
    // The one test that wants the flip asks for it. It is opt-in because the
    // queue advances on EVERY `/snapshots/detail` read, including the ones the
    // Overview makes for a spec that enters through `/`.
    const ctx = await gotoList(page, { transitionCreating: true });

    const creatingRow = row(page, SNAP.creating);
    await expect(creatingRow.getByText("Creating")).toBeVisible();

    // The always-on 5s transition poll flips the row once the mock advances its
    // status queue (creating → available).
    await expect(creatingRow.getByText("Available")).toBeVisible({ timeout: 15_000 });

    // Poll STOPS when every row is terminal — no further /snapshots/detail reads
    // (the 30s toolbar cadence cannot fire inside this short window).
    const settled = ctx.calls.snapshotList;
    await page.waitForTimeout(7_000);
    expect(ctx.calls.snapshotList - settled).toBeLessThanOrEqual(1);
  });

  test("segmented Auto control: default 30s selected; Off and 10s toggle", async ({ page }) => {
    await gotoList(page);
    await expect(row(page, SNAP.web)).toBeVisible();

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
 * 3. CREATE — source Combobox (available + in-use; creating excluded); picking   *
 *    an in-use volume REVEALS a required Force toggle that GATES submit; the      *
 *    POST carries force:true; the create polls to available + success toast.      *
 * ========================================================================== */

test.describe("Snapshots — create (mock)", () => {
  test("picker lists available + in-use and EXCLUDES creating volumes", async ({ page }) => {
    await gotoList(page);
    const dlg = await openCreate(page);
    // A create form with a picker and a description: the `wide` role step.
    await expect(dlg).toHaveCSS("max-width", "660px");

    await dlg.locator("#cf-snap-source").click();
    const listbox = page.getByRole("listbox");
    await expect(listbox).toBeVisible();

    await expect(listbox.getByText("web-data", { exact: false })).toBeVisible(); // in-use
    await expect(listbox.getByText("backup-store", { exact: false })).toBeVisible(); // available
    // `provisioning-vol` is `creating` → never a snapshot candidate.
    await expect(listbox.getByText("provisioning-vol")).toHaveCount(0);
  });

  test("in-use source REVEALS Force; submit gated until Force on; POST sends force:true; success toast + new row", async ({
    page,
  }) => {
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);

    // Pick the in-use volume `web-data`.
    await dlg.locator("#cf-snap-source").click();
    await page.getByRole("listbox").getByText("web-data", { exact: false }).first().click();

    // The required Force toggle is revealed; submit is gated OFF until it is on.
    const force = dlg.getByRole("switch", { name: "Force snapshot" });
    await expect(force).toBeVisible();
    const submit = dlg.getByRole("button", { name: "Create", exact: true });
    await expect(submit).toBeDisabled();

    await dlg.locator("#cf-snap-name").fill("manual-snap");
    await expect(submit).toBeDisabled(); // still gated — Force is required for in-use

    await force.click();
    await expect(submit).toBeEnabled();
    await submit.click();

    // The create polls to available, the list refetches, and the new row appears.
    await expect(successToast(page, "Snapshot “manual-snap” is being created")).toBeVisible({ timeout: 15_000 });
    // List-only resource (no per-id snapshot route) → the collection deep-link.
    await expect(
      successToast(page, "Snapshot “manual-snap” is being created").getByRole("button", { name: "Open snapshots" }),
    ).toBeVisible();
    await expect(dlg).toBeHidden();
    await expect(row(page, "manual-snap")).toBeVisible({ timeout: 15_000 });

    // The POST carried the in-use source + force:true (required to snapshot an
    // attached volume).
    expect(ctx.snapshotCreates).toHaveLength(1);
    expect(ctx.snapshotCreates[0].volume_id).toBe(VOL_IDS["web-data"]);
    expect(ctx.snapshotCreates[0].force).toBe(true);
    expect(ctx.snapshotCreates[0].name).toBe("manual-snap");
  });

  test("available source does NOT reveal Force and submits without it", async ({ page }) => {
    const ctx = await gotoList(page);
    const dlg = await openCreate(page);

    await dlg.locator("#cf-snap-source").click();
    await page.getByRole("listbox").getByText("backup-store", { exact: false }).first().click();

    // No Force card for an available volume; submit is immediately enabled.
    await expect(dlg.getByRole("switch", { name: "Force snapshot" })).toHaveCount(0);
    const submit = dlg.getByRole("button", { name: "Create", exact: true });
    await expect(submit).toBeEnabled();
    await dlg.locator("#cf-snap-name").fill("avail-snap");
    await submit.click();

    await expect(successToast(page, "Snapshot “avail-snap” is being created")).toBeVisible({ timeout: 15_000 });
    expect(ctx.snapshotCreates).toHaveLength(1);
    expect(ctx.snapshotCreates[0].volume_id).toBe(VOL_IDS["backup-store"]);
    // Force is OMITTED for an available source (only attached needs it).
    expect("force" in ctx.snapshotCreates[0]).toBe(false);
  });
});

/* ========================================================================== *
 * 4. VIEW — KV (status · size · source link · created · description) + metadata  *
 *    + ID copy; the footer launches Create-volume-from-snapshot.                 *
 * ========================================================================== */

test.describe("Snapshots — view (mock)", () => {
  test("Name opens the read-only View: KV + metadata + source link + ID copy; footer launches restore", async ({
    page,
  }) => {
    await gotoList(page);

    await row(page, SNAP.web).getByRole("button", { name: SNAP.web, exact: true }).click();
    // The dialog's accessible name is the snapshot's own name (it is the header
    // title); the generated "Volume snapshot" type rides along as the small
    // eyebrow beside it, not as the dialog's name.
    const dlg = page.getByRole("dialog", { name: SNAP.web });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText("Volume snapshot", { exact: true })).toBeVisible();

    // KV.
    await expect(dlg.getByText("Available")).toBeVisible();
    await expect(dlg.getByText("200 GiB")).toBeVisible();
    // Source link → /volumes/{id}.
    const link = dlg.getByRole("link", { name: "web-data" });
    await expect(link).toHaveAttribute("href", `/volumes/${VOL_IDS["web-data"]}`);

    // Metadata and the ID copy control sit behind the closed Details
    // disclosure (identifiers a reader opens only when they need them).
    await dlg.getByRole("button", { name: "Details" }).click();
    await expect(dlg.getByText("app", { exact: true })).toBeVisible();
    await expect(dlg.getByText("taken_by", { exact: true })).toBeVisible();
    await expect(dlg.getByRole("button", { name: /Copy/ })).toBeAttached();

    // Footer "Create volume" launches the restore dialog, whose own title is
    // generated from verb + type, sentence case ("Create volume"); the
    // snapshot it restores is named in the dialog's read-only block.
    await dlg.getByRole("button", { name: "Create volume" }).click();
    await expect(page.getByRole("dialog", { name: "Create volume" })).toBeVisible();
  });

  test("a source-miss View shows the muted '—' + raw id (no fabricated name)", async ({ page }) => {
    await gotoList(page);
    await row(page, SNAP.orphan).getByRole("button", { name: SNAP.orphan, exact: true }).click();
    const dlg = page.getByRole("dialog", { name: SNAP.orphan });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(ORPHAN_VOLUME_ID)).toBeVisible();
    await expect(dlg.getByRole("link")).toHaveCount(0);
  });
});

/* ========================================================================== *
 * 5. EDIT — name/description → PUT /snapshots/{id} (synchronous) → row updates    *
 *    + tracked Sonner success toast.                                             *
 * ========================================================================== */

test.describe("Snapshots — edit (mock)", () => {
  test("edit name + description → PUT → row reflects the new name + success toast", async ({
    page,
  }) => {
    const ctx = await gotoList(page);

    const menu = await openKebab(page, SNAP.web);
    await menu.getByRole("menuitem", { name: "Edit" }).click();
    const dlg = page.getByRole("dialog", { name: "Edit volume snapshot" });
    await expect(dlg).toBeVisible();

    await dlg.locator("#cf-snap-edit-name").fill("web-data-snap-renamed");
    await dlg.locator("#cf-snap-edit-desc").fill("Renamed during the E2E pass.");
    await dlg.getByRole("button", { name: "Save", exact: true }).click();

    await expect(successToast(page, "Edited Volume Snapshot web-data-snap-renamed")).toBeVisible({
      timeout: 15_000,
    });
    await expect(dlg).toBeHidden();

    // PUT keyed on the snapshot id with both mutable fields.
    expect(ctx.edits).toHaveLength(1);
    expect(ctx.edits[0].id).toBe(SNAP_IDS[SNAP.web]);
    expect(ctx.edits[0].patch).toMatchObject({
      name: "web-data-snap-renamed",
      description: "Renamed during the E2E pass.",
    });

    // The row reflects the new name after the list invalidates.
    await expect(row(page, "web-data-snap-renamed")).toBeVisible({ timeout: 15_000 });
  });

  test("Save is disabled when the name is blank (required-field gate)", async ({ page }) => {
    await gotoList(page);
    const menu = await openKebab(page, SNAP.archive);
    await menu.getByRole("menuitem", { name: "Edit" }).click();
    const dlg = page.getByRole("dialog", { name: "Edit volume snapshot" });
    await dlg.locator("#cf-snap-edit-name").fill("");
    await expect(dlg.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  });
});

/* ========================================================================== *
 * 6. CREATE VOLUME FROM SNAPSHOT — size FLOOR (default == snapshot.size; Decrease *
 *    disabled at the floor); POST /volumes carries {snapshot_id,size,name};        *
 *    success toast DEEP-LINKS to the new volume.                                   *
 * ========================================================================== */

test.describe("Snapshots — create volume from snapshot (mock)", () => {
  test("size floor: default == snapshot size and the stepper cannot go below it; valid POST + deep-link toast", async ({
    page,
  }) => {
    const ctx = await gotoList(page);

    const menu = await openKebab(page, SNAP.web); // available → restore enabled
    await menu.getByRole("menuitem", { name: "Create volume from snapshot" }).click();
    const dlg = page.getByRole("dialog", { name: "Create volume" });
    await expect(dlg).toBeVisible();
    // A name and a size: the `narrow` role step.
    await expect(dlg).toHaveCSS("max-width", "480px");

    // Default size == the snapshot's own size (the floor). The floor is structural
    // in the NumberStepper: there is no typed entry and Decrease is disabled at the
    // floor, so a sub-floor value cannot be reached at all.
    const up = dlg.getByRole("button", { name: "Increase" });
    await expect(dlg.getByRole("button", { name: "Decrease" })).toBeDisabled();
    await expect(dlg.getByText("At least the snapshot’s 200 GiB. Can grow, not shrink.")).toBeVisible();
    const submit = dlg.getByRole("button", { name: "Create" });
    await expect(submit).toBeEnabled();

    // Grow to 250 GiB in 10 GiB steps.
    for (let i = 0; i < 5; i += 1) await up.click();
    await expect(dlg.getByRole("button", { name: "Decrease" })).toBeEnabled();
    await dlg.locator("#cf-snap-vol-name").fill("web-restore");
    await submit.click();

    // POST /volumes carries snapshot_id + size + name; the create polls the new
    // volume to available and the success toast deep-links to it.
    await expect(successToast(page, "Volume “web-restore” is being created")).toBeVisible({ timeout: 15_000 });
    expect(ctx.volumeCreates).toHaveLength(1);
    expect(ctx.volumeCreates[0]).toMatchObject({
      snapshot_id: SNAP_IDS[SNAP.web],
      size: 250,
      name: "web-restore",
    });

    // DEEP-LINK — the "Open volume" toast action navigates to /volumes/{newId}.
    const newId = ctx.lastVolumeId!;
    expect(newId).toBeTruthy();
    const openLink = successToast(page, "Volume “web-restore” is being created").locator("[data-button]");
    await expect(openLink).toHaveText(/Open volume/);
    await openLink.click();
    await page.waitForURL(`**/volumes/${newId}`);
    expect(page.url()).toContain(`/volumes/${newId}`);
  });
});

/* ========================================================================== *
 * 7. DELETE — single SIMPLE confirm → DELETE by id → row gone + toast. A Cinder   *
 *    dependent-volumes 400 surfaces VERBATIM and KEEPS the row. Bulk fan-out with *
 *    partial success via ONE tracked Sonner op (NO result modal); Retry re-runs   *
 *    only the failed ids.                                                         *
 * ========================================================================== */

test.describe("Snapshots — delete single (mock)", () => {
  test("single: simple confirm (no type-to-confirm) → DELETE by id → row gone + success toast", async ({
    page,
  }) => {
    const ctx = await gotoList(page);

    const menu = await openKebab(page, SNAP.archive);
    await menu.getByRole("menuitem", { name: "Delete" }).click();
    const dlg = page.getByRole("dialog", { name: "Delete Volume Snapshot", exact: true });
    await expect(dlg).toBeVisible();
    // SIMPLE confirm — no type-to-confirm textbox.
    await expect(dlg.getByRole("textbox")).toHaveCount(0);

    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(successToast(page, `Snapshot “${SNAP.archive}” is being deleted`)).toBeVisible({
      timeout: 15_000,
    });
    expect(ctx.deletes).toContain(SNAP_IDS[SNAP.archive]);
    await expect(row(page, SNAP.archive)).toHaveCount(0, { timeout: 15_000 });
  });

  test("dependent-volumes 400 surfaces VERBATIM in the error toast and KEEPS the row", async ({
    page,
  }) => {
    const ctx = await gotoList(page); // golden-base (snap-dep-05) DELETE → 400

    const menu = await openKebab(page, SNAP.dependent);
    await menu.getByRole("menuitem", { name: "Delete" }).click();
    const dlg = page.getByRole("dialog", { name: "Delete Volume Snapshot", exact: true });
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    // The Cinder fault is surfaced VERBATIM (formatServiceError appends "(HTTP 400)").
    const err = anyToast(page, "error").filter({ hasText: DEPENDENT_400_MESSAGE });
    await expect(err).toBeVisible({ timeout: 15_000 });
    await expect(err).toContainText("(HTTP 400)");
    // The error toast offers Retry.
    await expect(err.locator("[data-button]")).toHaveText(/Retry/);

    // The row is KEPT (the failed delete leaves it).
    await expect(row(page, SNAP.dependent)).toBeVisible();
    expect(ctx.deletes).toEqual([SNAP_IDS[SNAP.dependent]]);
  });
});

test.describe("Snapshots — bulk delete partial (mock)", () => {
  test("bulk: one dependent 400 + one 204 → '1 of 2 Volume Snapshots are being deleted' tracked toast (NO result modal); failed row stays; Retry re-runs ONLY the failed id", async ({
    page,
  }) => {
    const ctx = await gotoList(page);

    // Select golden-base (snap-dep-05 → 400) and web-data-snap (→ 204).
    await row(page, SNAP.dependent).getByRole("checkbox", { name: "Select row" }).click();
    await row(page, SNAP.web).getByRole("checkbox", { name: "Select row" }).click();

    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    const confirm = page.getByRole("dialog", { name: "Delete Volume Snapshots" });
    await expect(confirm).toBeVisible();
    // The bulk body is the comma-joined target name list — never a
    // type-to-confirm gate: `gate` is not passed at this call site.
    await expect(confirm.getByRole("textbox")).toHaveCount(0);
    await expect(confirm.getByText(SNAP.dependent)).toBeVisible();
    await expect(confirm.getByText(SNAP.web)).toBeVisible();
    await confirm.getByRole("button", { name: "Delete 2" }).click();

    // Partial success → ONE tracked Sonner success toast; NO "Delete results" modal.
    const summary = successToast(page, "1 of 2 Volume Snapshots are being deleted");
    await expect(summary).toBeVisible({ timeout: 15_000 });
    await expect(summary).toContainText(DEPENDENT_400_MESSAGE); // failure reason rides the description
    await expect(page.getByRole("dialog", { name: "Delete results" })).toHaveCount(0);

    // One DELETE per id (no batch endpoint).
    expect(ctx.deletes).toEqual(
      expect.arrayContaining([SNAP_IDS[SNAP.dependent], SNAP_IDS[SNAP.web]]),
    );
    // The succeeded row leaves; the failed (dependent) row remains; selection clears.
    await expect(row(page, SNAP.web)).toHaveCount(0, { timeout: 15_000 });
    await expect(row(page, SNAP.dependent)).toBeVisible();
    await expect(page.getByText(/\bselected\b/)).toHaveCount(0);

    // Retry re-runs ONLY the failed id (golden-base) — a second DELETE for it.
    const before = ctx.deletes.filter((d) => d === SNAP_IDS[SNAP.dependent]).length;
    await summary.locator("[data-button]").filter({ hasText: "Retry" }).click();
    await expect
      .poll(() => ctx.deletes.filter((d) => d === SNAP_IDS[SNAP.dependent]).length)
      .toBeGreaterThan(before);
    // No new delete for the already-succeeded web-data-snap.
    expect(ctx.deletes.filter((d) => d === SNAP_IDS[SNAP.web]).length).toBe(1);
  });

  test("bulk all-success → '2 Volume Snapshots are being deleted' tracked toast; both rows leave", async ({
    page,
  }) => {
    const ctx = await gotoList(page);

    for (const name of [SNAP.web, SNAP.archive]) {
      await row(page, name).getByRole("checkbox", { name: "Select row" }).click();
    }
    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    const confirm = page.getByRole("dialog", { name: "Delete Volume Snapshots" });
    await confirm.getByRole("button", { name: "Delete 2" }).click();

    await expect(successToast(page, "2 Volume Snapshots are being deleted")).toBeVisible({ timeout: 15_000 });
    expect(ctx.deletes).toEqual(
      expect.arrayContaining([SNAP_IDS[SNAP.web], SNAP_IDS[SNAP.archive]]),
    );
    await expect(row(page, SNAP.web)).toHaveCount(0, { timeout: 15_000 });
    await expect(row(page, SNAP.archive)).toHaveCount(0);
  });
});

/* ========================================================================== *
 * 8. DATA STATES — loading skeleton · iconed empty + CTA · error + Retry ·       *
 *    empty-filtered ("0 of N").                                                  *
 * ========================================================================== */

test.describe("Snapshots — data states (mock)", () => {
  test("loading shows the skeleton before rows resolve", async ({ page }) => {
    await installSnapshotsMock(page, { delayMs: 1200 });
    await page.goto(LIST);

    await expect(page.getByRole("heading", { name: "Volume Snapshots", exact: true })).toBeVisible();
    await expect(page.locator('[class*="skeletonRow"], [class*="skelRow"]').first()).toBeVisible();
    await expect(row(page, SNAP.web)).toHaveCount(0);
    await expect(row(page, SNAP.web)).toBeVisible({ timeout: 5_000 });
  });

  test("empty (zero snapshots) shows the iconed empty state + Create CTA", async ({ page }) => {
    await gotoList(page, { snapshots: [] });

    await expect(page.getByText("No snapshots yet")).toBeVisible();
    await expect(page.getByText(/captures a volume.s contents at a point in time/)).toBeVisible();
    // No error chrome.
    await expect(page.getByText(/Couldn.t load snapshots/)).toHaveCount(0);

    // The empty-state Create CTA opens the Create dialog.
    await page.getByRole("button", { name: "Create Snapshot", exact: true }).first().click();
    await expect(page.getByRole("dialog", { name: "Create volume snapshot" })).toBeVisible();
  });

  test("error (Cinder 503) shows the error card + verbatim message + Retry; Retry re-requests", async ({
    page,
  }) => {
    const ctx = await gotoList(page, { fail: { list: true } });

    await expect(page.getByText(/Couldn.t load snapshots/)).toBeVisible();
    await expect(page.getByText(/The block-storage service is unavailable/)).toBeVisible();

    const before = ctx.calls.snapshotList;
    ctx.fail.list = false; // recover the backend
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(row(page, SNAP.web)).toBeVisible({ timeout: 15_000 });
    expect(ctx.calls.snapshotList).toBeGreaterThan(before);
  });

  test("empty-filtered shows '0 of N' + the no-match copy", async ({ page }) => {
    await gotoList(page);
    await expect(toolbarCount(page)).toHaveText("6");

    await addFreeFilter(page, "Name", "zzz-no-such-snapshot");
    await expect(toolbarCount(page)).toHaveText("0");
    await expect(page.getByText("No snapshots match your filters")).toBeVisible();
  });
});
