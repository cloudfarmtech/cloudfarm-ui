/**
 * Images (Glance v2) list E2E flows (Playwright) for the ImageListView → generic
 * ResourceListClient screen (route /images).
 *
 * Data is read directly from Glance via the OpenStack proxy (`/api/openstack/<region>/
 * glance/v2/...` + X-Auth-Token); there is no skyline image endpoint. This suite covers
 * the full operator list + lifecycle flow (protect / deactivate / delete, single and
 * bulk) on the Glance mock, plus every list data state. Detail and create are covered
 * by other specs — this suite never drills into /images/{id} or /images/new.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * E2E FLOW MODEL
 *
 * Each step is grounded in the Glance v2 image API (images / json-patch / actions /
 * delete) and the implementation (use-images.ts, use-image-actions.ts,
 * image-config.tsx, image-list-controller.tsx, image-cells.tsx).
 *
 * Flow: "Inventory & lifecycle of boot images"
 *  | # | User action                       | System response                                   |
 *  |---|-----------------------------------|---------------------------------------------------|
 *  | 1 | Login → open /images              | header + subtitle + Create CTA; "{filtered} of    |
 *  |   |                                   | {total} images"; 5 cols Name·Status·Visibility·    |
 *  |   |                                   | Format·Size ("—" while queued/importing)          |
 *  | 2 | Read status chips                 | active=ready · transient=spinner chip · killed=    |
 *  |   |                                   | red + failure reason · deactivated=neutral        |
 *  | 3 | Transient present                 | list auto-refresh polls (~4s) → importing settles |
 *  |   |                                   | → active; toolbar Refresh + Auto (off/10/30/60)   |
 *  | 4 | Filter (name/status/vis/format/id)| rows narrow; toolbar "{n} of {N}"; no-match → "0   |
 *  |   |                                   | of N" + empty-filtered text                       |
 *  | 5 | Row kebab Protect/Unprotect       | PATCH /protected (json-patch) → toast; label flips|
 *  | 6 | Row kebab Deactivate/Reactivate   | admin POST /actions/* → toast; status flips       |
 *  | 7 | Delete protected                  | kebab Delete DISABLED + hint; bulk skips protected|
 *  | 8 | Delete in-use (single)            | type-the-NAME → DELETE → 409 ImageInUse VERBATIM   |
 *  | 9 | Bulk delete (clean+protected+409) | type-DELETE → names the skipped; partial "X of N"  |
 *  |10 | Data states                       | loading skeleton / empty+hint+CTA / error+retry / |
 *  |   |                                   | auth 401 → /login                                 |
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import {
  installImagesMock,
  chipImages,
  steadyImages,
  settlingImages,
  emptyImages,
  IMG_IDS,
  type ImageMockCtx,
  type ImageMockInit,
} from "./fixtures/mock-images";
import { sidebarLink } from "./fixtures/sidebar";

// A taller viewport keeps the row kebab + popovers + dialogs inside the viewport.
test.use({ viewport: { width: 1440, height: 1400 } });

const LIST = "/images";

/* --------------------------------- helpers -------------------------------- */

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function gotoList(page: Page, init: ImageMockInit = {}): Promise<ImageMockCtx> {
  const ctx = await installImagesMock(page, init);
  await page.goto(LIST);
  return ctx;
}

/** Match a table row by the (escaped) image name surrounded by word boundaries. */
function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${escapeRe(name)}(\\s|$)`) });
}

function dialog(page: Page) {
  return page.getByRole("dialog");
}
function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
}

/** The list footer's "Showing X–Y of {filtered}" total — reflects the filtered/matched count, unaffected by page size. */
function toolbarCount(page: Page) {
  // Footer's "Showing X–Y of N" — N is the current filtered/matched
  // total, independent of page size (unlike a raw table row count,
  // which pagination caps at the current page size).
  return page.locator('[class*="showingMono"]').last();
}

/* FilterBar (shared two-step popover) — identical to routers/networks specs. */
function filterInput(page: Page) {
  return page.getByRole("combobox").first();
}
function filterPanel(page: Page) {
  return page.locator("[data-cf-filter-panel]");
}
async function addOptionFilter(page: Page, field: string, value: string) {
  await filterInput(page).click();
  const panel = filterPanel(page);
  await expect(panel).toBeVisible();
  await panel.getByRole("option", { name: field }).first().click();
  await panel.getByRole("option", { name: value, exact: true }).first().click();
}
async function addFreeFilter(page: Page, field: string, text: string) {
  await filterInput(page).click();
  const panel = filterPanel(page);
  await expect(panel).toBeVisible();
  await panel.getByRole("option", { name: field }).first().click();
  await filterInput(page).fill(text);
  await filterInput(page).press("Enter");
}

/** Open a row's kebab and return the menu. */
async function openKebab(page: Page, name: string) {
  await row(page, name).getByRole("button", { name: "Actions" }).click();
  const menu = page.getByRole("menu", { name: "Actions" });
  await expect(menu).toBeVisible();
  return menu;
}

async function selectRow(page: Page, name: string) {
  await row(page, name).getByRole("checkbox", { name: "Select row" }).click();
}

/** Basic axe sweep — color-contrast is report-only (CONTRIBUTING.md, "Accessibility baseline"). */
async function expectNoSeriousAxe(page: Page) {
  const results = await new AxeBuilder({ page }).disableRules(["color-contrast"]).analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(serious, serious.map((v) => `${v.id} (${v.impact}): ${v.help}`).join("\n")).toEqual([]);
}

/* ========================================================================== *
 * A. FULL FLOW — authenticated session → sidebar nav → list render
 * ========================================================================== */

test.describe("Images list — full flow + render (mock)", () => {
  test("authenticated → navigate via the sidebar → header, subtitle, count, 5 default columns", async ({
    page,
  }) => {
    await installImagesMock(page);
    await page.goto("/");

    const navLink = await sidebarLink(page, "/images");
    await expect(navLink).toBeVisible();
    await expect(navLink).toContainText("Images");
    await navLink.click();

    await page.waitForURL("**/images");
    await expect(page.getByRole("heading", { name: "Images" })).toBeVisible();
    await expect(page.locator('a[href="/images"][aria-current="page"]')).toBeVisible();
    await expect(page.getByText("Boot images for launching instances")).toBeVisible();

    // "{filtered} of {grandTotal} images" — 13 seeded.
    await expect(toolbarCount(page)).toHaveText("13");

    // The 5 default columns are present; an optional column (Protected) is hidden.
    // Header cells carry sort affordances, so match by name prefix (per networks).
    for (const col of ["Name", "Status", "Visibility", "Format", "Size"]) {
      await expect(page.getByRole("columnheader", { name: new RegExp("^" + col) })).toBeVisible();
    }
    await expect(page.getByRole("columnheader", { name: /^Protected/ })).toHaveCount(0);

    // A sample of rows render (active + transient). Page-1 rows (pageSize 10).
    await expect(row(page, "ubuntu-22.04-server")).toBeVisible();
    await expect(row(page, "fedora-40-importing")).toBeVisible();
  });

  test("Size cell shows an em-dash while the data hasn't landed (importing)", async ({ page }) => {
    await gotoList(page);
    // fedora is importing → size null → "—" in the Size column.
    await expect(row(page, "fedora-40-importing").getByText("—", { exact: true }).first()).toBeVisible();
    // An active image shows a derived size instead.
    await expect(row(page, "ubuntu-22.04-server").getByText("2.4 GiB")).toBeVisible();
  });

  test("the list view has no serious/critical axe violations", async ({ page }) => {
    await gotoList(page, { images: steadyImages() });
    await expect(row(page, "ubuntu-22.04-server")).toBeVisible();
    await expectNoSeriousAxe(page);
  });
});

/* ========================================================================== *
 * B. STATUS CHIPS — ready / transient / killed-reason / neutral
 * ========================================================================== */

test.describe("Images list — status chips (mock)", () => {
  test("active=ready · importing=transient spinner · killed=failure reason · deactivated=neutral", async ({
    page,
  }) => {
    await gotoList(page, { images: chipImages() });

    // active → "Active"
    await expect(row(page, "ubuntu-22.04-server").getByText("Active", { exact: true })).toBeVisible();
    // transient (importing) → spinner chip "Importing…"
    await expect(row(page, "fedora-40-importing").getByText(/Importing/)).toBeVisible();
    // saving → "Saving…"
    await expect(row(page, "ci-runner-build").getByText(/Saving/)).toBeVisible();
    // deactivated → neutral "Deactivated"
    await expect(row(page, "legacy-appliance-v3").getByText("Deactivated", { exact: true })).toBeVisible();
    // pending_delete → neutral "Pending delete"
    await expect(row(page, "old-ubuntu-20.04").getByText("Pending delete", { exact: true })).toBeVisible();
  });

  test("killed row surfaces the import failure reason on the chip", async ({ page }) => {
    await gotoList(page, { images: chipImages() });
    const killed = row(page, "broken-import-test");
    // The chip label is "Failed" and the trailing danger glyph carries the
    // reason in an accessible ReasonTooltip, not a native title= (invisible to
    // keyboard users).
    const failedChip = killed.getByText("Failed", { exact: true });
    await expect(failedChip).toBeVisible();
    // Scope to the trigger that wraps the status chip specifically — the row
    // also has other ReasonTooltip triggers (e.g. the Visibility badge), so an
    // unscoped `[data-slot='tooltip-trigger']` would match more than one.
    //
    // The `has:` locator must be page-rooted. A locator built from `killed`
    // carries that row's own selector chain, and `has:` runs the inner
    // selector against each candidate — it would look for a whole row nested
    // inside the trigger span and silently match nothing. Scoping is already
    // done by the outer `killed.locator(...)`.
    const failTrigger = killed
      .locator("[data-slot='tooltip-trigger']")
      .filter({ has: page.getByText("Failed", { exact: true }) });
    await expect(failTrigger).toBeVisible();
    await failTrigger.hover();
    await expect(page.getByRole("tooltip")).toHaveText(
      "web-download failed: 404 fetching source URI.",
    );
  });
});

/* ========================================================================== *
 * C. TRANSIENT AUTO-REFRESH POLL + Refresh button + Auto cadence
 * ========================================================================== */

test.describe("Images list — auto-refresh (mock)", () => {
  test("a transient (importing) row settles to active via the always-on poll", async ({ page }) => {
    const ctx = await gotoList(page, {
      images: settlingImages(),
      settleImportingAt: 2, // flip importing → active on the 2nd list GET (the first poll)
    });

    const importing = row(page, "fedora-40-importing");
    await expect(importing.getByText(/Importing/)).toBeVisible();

    // The list polls (~4s while transient) → the row settles to Active with a size.
    await expect(importing.getByText("Active", { exact: true })).toBeVisible({ timeout: 12_000 });
    await expect(importing.getByText("3 GiB")).toBeVisible();
    expect(ctx.calls.list).toBeGreaterThanOrEqual(2);
  });

  test("the Refresh button refetches the list and confirms with a toast", async ({ page }) => {
    const ctx = await gotoList(page, { images: steadyImages() });
    await expect(row(page, "ubuntu-22.04-server")).toBeVisible();
    const before = ctx.calls.list;

    await page.getByRole("button", { name: "Refresh" }).click();

    await expect(toastTitle(page, "success")).toContainText("List refreshed");
    await expect.poll(() => ctx.calls.list).toBeGreaterThan(before);
  });

  test("Auto-refresh segmented (10s) drives a manual cadence", async ({ page }) => {
    const ctx = await gotoList(page, { images: steadyImages() });
    await expect(row(page, "ubuntu-22.04-server")).toBeVisible();
    const before = ctx.calls.list;

    // Select the 10s cadence (off/10/30/60). Steady rows ⇒ no always-on poll, so
    // any extra GET is attributable to the chosen interval.
    const seg = page.getByRole("tablist", { name: "Auto-refresh interval" });
    await seg.getByRole("tab", { name: "10s" }).click();
    await expect(seg.getByRole("tab", { name: "10s" })).toHaveAttribute("aria-selected", "true");

    // Within ~13s the interval fires at least one extra refetch.
    await expect.poll(() => ctx.calls.list, { timeout: 14_000 }).toBeGreaterThan(before);
  });
});

/* ========================================================================== *
 * D. FILTERS — name / status / visibility / format / id + empty-filtered
 * ========================================================================== */

test.describe("Images list — filters (mock)", () => {
  // Steady set (10 rows: 8 active + 1 deactivated + 1 killed) for deterministic
  // counts with no background poll.
  test("name free-text narrows + clears", async ({ page }) => {
    await gotoList(page, { images: steadyImages() });
    await expect(toolbarCount(page)).toHaveText("10");

    await addFreeFilter(page, "Name", "ubuntu");
    await expect(toolbarCount(page)).toHaveText("2");
    await expect(row(page, "ubuntu-22.04-server")).toBeVisible();
    await expect(row(page, "ubuntu-24.04-server")).toBeVisible();
    await expect(row(page, "debian-12-genericcloud")).toHaveCount(0);
  });

  test("status facet (Active) narrows to active images", async ({ page }) => {
    await gotoList(page, { images: steadyImages() });
    await addOptionFilter(page, "Status", "Active");
    await expect(toolbarCount(page)).toHaveText("8");
    await expect(row(page, "legacy-appliance-v3")).toHaveCount(0); // deactivated
    await expect(row(page, "broken-import-test")).toHaveCount(0); // killed
  });

  test("visibility facet (Public) narrows to public images", async ({ page }) => {
    await gotoList(page, { images: steadyImages() });
    await addOptionFilter(page, "Visibility", "Public");
    await expect(toolbarCount(page)).toHaveText("3");
    await expect(row(page, "windows-server-2022")).toHaveCount(0); // private
  });

  test("format facet (vhd, render-derived) narrows to the single vhd image", async ({ page }) => {
    await gotoList(page, { images: steadyImages() });
    await addOptionFilter(page, "Format", "vhd");
    await expect(toolbarCount(page)).toHaveText("1");
    await expect(row(page, "windows-server-2022")).toBeVisible();
  });

  test("ID free-text facet narrows by id fragment", async ({ page }) => {
    await gotoList(page, { images: steadyImages() });
    // First 8 chars of debian-12's id.
    await addFreeFilter(page, "ID", IMG_IDS.debian12.slice(0, 8));
    await expect(toolbarCount(page)).toHaveText("1");
    await expect(row(page, "debian-12-genericcloud")).toBeVisible();
  });

  test("no-match filter → '0 of N' + empty-filtered text", async ({ page }) => {
    await gotoList(page, { images: steadyImages() });
    await addFreeFilter(page, "Name", "zzz-nope-nomatch");
    await expect(toolbarCount(page)).toHaveText("0");
    await expect(page.getByText("No images match your filters")).toBeVisible();
  });
});

/* ========================================================================== *
 * E. ROW KEBAB — Protect/Unprotect (json-patch) + admin Deactivate/Reactivate
 * ========================================================================== */

test.describe("Images list — protect / deactivate (mock)", () => {
  test("Protect an unprotected image → PATCH /protected:true → toast → label flips to Unprotect", async ({
    page,
  }) => {
    const ctx = await gotoList(page, { images: steadyImages() });

    let menu = await openKebab(page, "debian-12-genericcloud");
    await menu.getByRole("menuitem", { name: "Protect" }).click();

    await expect(toastTitle(page, "success")).toContainText("Protected Image debian-12-genericcloud");
    expect(ctx.calls.patch).toHaveLength(1);
    expect(ctx.calls.patch[0]).toMatchObject({ id: IMG_IDS.debian12 });
    expect(ctx.calls.patch[0].ops).toMatchObject([
      { op: "replace", path: "/protected", value: true },
    ]);

    // After the invalidate refetch the same row offers Unprotect.
    await expect(toast(page, "success")).toBeVisible();
    menu = await openKebab(page, "debian-12-genericcloud");
    await expect(menu.getByRole("menuitem", { name: "Unprotect", exact: true })).toBeVisible();
  });

  test("admin: Deactivate an active image → POST /actions/deactivate → status flips", async ({
    page,
  }) => {
    const ctx = await gotoList(page, { images: steadyImages(), admin: true });

    const menu = await openKebab(page, "debian-12-genericcloud");
    await menu.getByRole("menuitem", { name: "Deactivate" }).click();

    await expect(toastTitle(page, "success")).toContainText("Deactivated Image debian-12-genericcloud");
    expect(ctx.calls.deactivate).toContain(IMG_IDS.debian12);
    await expect(
      row(page, "debian-12-genericcloud").getByText("Deactivated", { exact: true }),
    ).toBeVisible({ timeout: 10_000 });
  });

  test("admin: Reactivate a deactivated image → POST /actions/reactivate → status flips", async ({
    page,
  }) => {
    const ctx = await gotoList(page, { images: steadyImages(), admin: true });

    const menu = await openKebab(page, "legacy-appliance-v3");
    await menu.getByRole("menuitem", { name: "Reactivate" }).click();

    await expect(toastTitle(page, "success")).toContainText("Reactivated Image legacy-appliance-v3");
    expect(ctx.calls.reactivate).toContain(IMG_IDS.legacyDeactivated);
    await expect(
      row(page, "legacy-appliance-v3").getByText("Active", { exact: true }),
    ).toBeVisible({ timeout: 10_000 });
  });

  test("non-admin sees no Deactivate/Reactivate actions", async ({ page }) => {
    await gotoList(page, { images: steadyImages() });
    const menu = await openKebab(page, "debian-12-genericcloud");
    await expect(menu.getByRole("menuitem", { name: "Deactivate" })).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: "Reactivate" })).toHaveCount(0);
  });
});

/* ========================================================================== *
 * F. DELETE — protected blocked · in-use 409 verbatim · clean success
 * ========================================================================== */

test.describe("Images list — single delete (mock)", () => {
  // The row menu does not dead-end on a protected image. Delete stays clickable and
  // opens the same blocked confirm the detail screen shows — an explanation whose
  // primary action is the remedy, Unprotect — instead of a disabled item the operator
  // cannot act on. Nothing is deleted on this path; the DELETE-request assertion below
  // pins that.
  test("Delete on a protected image opens the unprotect-first blocker, and deletes nothing", async ({
    page,
  }) => {
    await gotoList(page, { images: steadyImages() });
    const deletes: string[] = [];
    await page.route("**/glance/v2/images/*", async (route) => {
      if (route.request().method() === "DELETE") deletes.push(route.request().url());
      await route.fallback();
    });

    const menu = await openKebab(page, "ubuntu-22.04-server"); // protected
    const del = menu.getByRole("menuitem", { name: "Delete" });
    await expect(del).toBeEnabled();
    await del.click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("A protected image can’t be deleted");
    // The remedy is offered as the confirm's own action, not buried elsewhere.
    await expect(dialog.getByRole("button", { name: /unprotect/i })).toBeVisible();
    expect(deletes).toEqual([]);
  });

  test("Delete an in-use image → type DELETE → 409 ImageInUse surfaced VERBATIM", async ({
    page,
  }) => {
    const ctx = await gotoList(page, {
      images: steadyImages(),
      fail: { deleteInUse: new Set([IMG_IDS.rocky9]) },
    });

    const menu = await openKebab(page, "rocky-9-cloud");
    await menu.getByRole("menuitem", { name: "Delete" }).click();

    const dlg = dialog(page);
    // Generated: singular title, a lede naming the image, and a bare-verb
    // confirm — the count belongs to a bulk confirm.
    await expect(dlg.getByRole("heading", { name: "Delete Image" })).toBeVisible();
    await dlg.getByLabel("Type rocky-9-cloud to confirm").fill("rocky-9-cloud");
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    // Glance's 409 message is surfaced verbatim on the error toast.
    await expect(toast(page, "error")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "error")).toContainText("Failed to delete Image rocky-9-cloud");
    await expect(toast(page, "error")).toContainText("is in use by one or more instances (ImageInUse)");
    expect(ctx.calls.deleteAttempt).toContain(IMG_IDS.rocky9);
    // The row survives (delete rejected).
    await expect(row(page, "rocky-9-cloud")).toBeVisible();
  });

  test("Delete a clean image → type DELETE → 204 → row removed", async ({ page }) => {
    const ctx = await gotoList(page, { images: steadyImages() });

    const menu = await openKebab(page, "debian-12-genericcloud");
    await menu.getByRole("menuitem", { name: "Delete" }).click();

    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Delete Image" })).toBeVisible();
    // One target, so the gate expects that image's own name.
    const confirmBtn = dlg.getByRole("button", { name: "Delete", exact: true });
    await expect(confirmBtn).toBeDisabled();
    await dlg
      .getByLabel("Type debian-12-genericcloud to confirm")
      .fill("debian-12-genericcloud");
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    await expect(toastTitle(page, "success")).toContainText("Deleted Image debian-12-genericcloud");
    expect(ctx.calls.deleteOk).toContain(IMG_IDS.debian12);
    await expect(row(page, "debian-12-genericcloud")).toHaveCount(0, { timeout: 10_000 });
  });
});

test.describe("Images list — bulk delete (mock)", () => {
  test("selecting ONLY protected images disables the bulk Delete", async ({ page }) => {
    await gotoList(page, { images: steadyImages() });
    await selectRow(page, "ubuntu-22.04-server"); // protected
    await selectRow(page, "ubuntu-24.04-server"); // protected
    await expect(page.getByText("2 selected")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Delete/ })).toBeDisabled();
  });

  test("mixed selection → bar skips protected; type DELETE → partial 'X of N' with 409 sibling", async ({
    page,
  }) => {
    const ctx = await gotoList(page, {
      images: steadyImages(),
      fail: { deleteInUse: new Set([IMG_IDS.rocky9]) },
    });

    await selectRow(page, "ubuntu-22.04-server"); // protected → skipped
    await selectRow(page, "debian-12-genericcloud"); // clean → 204
    await selectRow(page, "web-golden-2026-06"); // clean → 204
    await selectRow(page, "rocky-9-cloud"); // attempted → 409 in use

    // 4 selected, but the Delete badge shows 3/4 (the protected one is skipped).
    await expect(page.getByText("4 selected")).toBeVisible();
    const barDelete = page.getByRole("button", { name: /Delete\s*3\s*\/\s*4/ });
    await expect(barDelete).toBeVisible();
    await barDelete.click();

    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Delete Images" })).toBeVisible();
    // Every selected image is named, and the skipped box names the held-back one
    // again with its reason (hence the exact match here).
    await expect(dlg.getByText("debian-12-genericcloud")).toBeVisible();
    await expect(dlg.getByText("1 image will be skipped")).toBeVisible();
    await expect(dlg.getByText("ubuntu-22.04-server", { exact: true })).toBeVisible();
    await expect(dlg.getByText("protected, unprotect first")).toBeVisible();

    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dlg.getByRole("button", { name: "Delete 3 images" }).click();

    // Partial success: 2 of 3 deletable removed, 1 (rocky) rejected (409).
    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Deleted 2 of 3 Images");
    await expect(toast(page, "success")).toContainText(/1 failed/);

    // The protected image was NEVER sent; the three deletable were attempted.
    expect(ctx.calls.deleteAttempt).not.toContain(IMG_IDS.ubuntu22);
    expect(ctx.calls.deleteAttempt).toEqual(
      expect.arrayContaining([IMG_IDS.debian12, IMG_IDS.webGolden, IMG_IDS.rocky9]),
    );

    // Clean ones gone; rocky (409) + protected survive.
    await expect(row(page, "debian-12-genericcloud")).toHaveCount(0, { timeout: 10_000 });
    await expect(row(page, "web-golden-2026-06")).toHaveCount(0);
    await expect(row(page, "rocky-9-cloud")).toBeVisible();
    await expect(row(page, "ubuntu-22.04-server")).toBeVisible();
  });

  test("selecting ONLY images owned by another project disables the bulk Delete", async ({
    page,
  }) => {
    await gotoList(page, { images: steadyImages() });
    // centos-stream-9 is active and unprotected — the ONLY thing blocking its
    // delete is that another project owns it (community visibility ≠ write).
    await selectRow(page, "centos-stream-9");
    await expect(page.getByText("1 selected")).toBeVisible();
    const barDelete = page.getByRole("button", { name: /^Delete/ });
    await expect(barDelete).toBeDisabled();
    // The reason lives on a ReasonTooltip wrapping the button (not a native
    // title=) — hover reveals it via the accessible Radix tooltip.
    await barDelete.hover();
    await expect(page.getByRole("tooltip")).toHaveText(
      "None of your selected images can be deleted right now",
    );
  });

  test("a locked image is skipped by the bulk fan-out — never sent to DELETE", async ({
    page,
  }) => {
    const ctx = await gotoList(page, { images: steadyImages() });

    await selectRow(page, "debian-12-genericcloud"); // owned + clean → 204
    await selectRow(page, "centos-stream-9"); // owned by another project → skipped

    await expect(page.getByText("2 selected")).toBeVisible();
    const barDelete = page.getByRole("button", { name: /Delete\s*1\s*\/\s*2/ });
    await expect(barDelete).toBeVisible();
    await barDelete.click();

    const dlg = dialog(page);
    // The user selected two, so both are named and the dialog wears the bulk face
    // (plural title, DELETE gate); the locked one is named again in the skipped box,
    // and the confirm counts only the one that runs (a count of 1 drops back to the
    // bare verb).
    await expect(dlg.getByRole("heading", { name: "Delete Images" })).toBeVisible();
    await expect(dlg.getByText("debian-12-genericcloud")).toBeVisible();
    await expect(dlg.getByText("1 image will be skipped")).toBeVisible();
    await expect(dlg.getByText("centos-stream-9", { exact: true })).toBeVisible();
    await expect(dlg.getByText("owned by another project")).toBeVisible();

    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });

    // The ownership gate held: Glance never saw a DELETE it would answer 403.
    expect(ctx.calls.deleteAttempt).not.toContain(IMG_IDS.centos9);
    expect(ctx.calls.deleteAttempt).toEqual([IMG_IDS.debian12]);
    await expect(row(page, "debian-12-genericcloud")).toHaveCount(0, { timeout: 10_000 });
    await expect(row(page, "centos-stream-9")).toBeVisible();
  });
});

/* ========================================================================== *
 * G. DATA STATES — loading · empty · error+retry · auth 401
 * ========================================================================== */

test.describe("Images list — data states (mock)", () => {
  test("loading skeleton resolves to rows", async ({ page }) => {
    await installImagesMock(page, { images: steadyImages(), delayMs: 1200 });
    await page.goto(LIST);
    // Header is always present; rows are absent until the read resolves.
    await expect(page.getByRole("heading", { name: "Images" })).toBeVisible();
    await expect(row(page, "ubuntu-22.04-server")).toHaveCount(0);
    await expect(row(page, "ubuntu-22.04-server")).toBeVisible({ timeout: 6_000 });
  });

  test("empty state — 'instances can't be booted without an image' hint + Create CTA", async ({
    page,
  }) => {
    await gotoList(page, { images: emptyImages() });
    await expect(page.getByRole("heading", { name: "No images yet" })).toBeVisible();
    // Typographic apostrophe, as in the product copy.
    await expect(page.getByText(/Instances can’t be booted without an image/)).toBeVisible();
    // Two Create CTAs (page header + empty-state body) — assert the body one.
    await expect(page.getByRole("button", { name: "Create image" }).last()).toBeVisible();
  });

  test("error state — image-specific danger card + Retry recovers", async ({ page }) => {
    const ctx = await installImagesMock(page, { images: steadyImages(), fail: { list: true } });
    await page.goto(LIST);
    await expect(page.getByText("Couldn’t load images")).toBeVisible({ timeout: 10_000 });
    const retry = page.getByRole("button", { name: "Retry" });
    await expect(retry).toBeVisible();

    ctx.fail.list = false;
    await retry.click();
    await expect(row(page, "ubuntu-22.04-server")).toBeVisible({ timeout: 10_000 });
  });

  test("auth failure (401) on the list read signs out → redirect to /login", async ({ page }) => {
    await installImagesMock(page, { fail: { listAuth: true } });
    await page.goto(LIST);
    await page.waitForURL("**/login", { timeout: 10_000 });
    await expect(page.getByRole("button", { name: /sign in/i })).toBeVisible();
  });
});
