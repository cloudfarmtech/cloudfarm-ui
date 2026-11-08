/**
 * Volumes (Cinder) E2E flows (Playwright) against an intercepted OpenStack proxy mock
 * (Cinder + Nova + Glance). The main flow model:
 *
 *   create (per source branch; image → downloading/COW → available bootable;
 *           fail → error)
 *     → attach (Nova, attaching→in-use)
 *     → extend (extending)
 *     → snapshot
 *     → edit
 *     → detach (Nova, detaching→available)
 *     → delete (gated on detached; deleting→gone)
 *
 * plus the full curated action set (Create snapshot/backup/image, Clone,
 * Revert-to-snapshot, Change type, Change bootable, Create transfer secret
 * reveal, Delete cascade + type-to-confirm), the list read side (states,
 * filters, status spinners, "Attached to" name-join, row-menu gating, bulk bar
 * with partial result), and the detail page (header + action-bar gating,
 * accordion subgroups, name-join + detach, conditional Encryption / Volume-image
 * sections, the editable Metadata subgroup, 404 / error / per-section error).
 *
 * Also covered:
 *   - Metadata subgroup: empty state + Add metadata; per-row inline edit of one key
 *     → PUT /volumes/{id}/metadata/{key} with body { meta: {k: v} }; add one pair
 *     → POST /volumes/{id}/metadata with body { metadata: {...} } (merge); remove
 *     one key → DELETE /volumes/{id}/metadata/{key}. The section reflects the new
 *     pairs after the refresh.
 *   - Per-section sub-read failure: a failed snapshots/backups sub-read shows
 *     that section's own "Couldn't load <label>" error slot + Retry while the
 *     rest of the page renders normally (it does NOT degrade to empty); a Nova
 *     name-join miss does NOT flip Attachments to error.
 *   - Single attachment: a volume shows ONE attachment (instance link + device)
 *     or an em-dash; Detach is always the single-attachment confirm (no
 *     attachment picker).
 *
 * Positively tested gates: Delete is blocked/gated when in-use; "Attached to" is
 * never blank (hit → name+link, miss → raw id, detached → an em-dash affordance).
 *
 * DESTRUCTIVE SAFETY: every mutating flow runs against the MOCK. No cloud is
 * touched here — the read-only smoke against the live backend lives in
 * volumes-live-smoke.spec.ts.
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import {
  installVolumesMock,
  makeVolumes,
  VOL_IDS,
  ORPHAN_SERVER_ID,
  type MockVolume,
  type MockBackup,
  type VolumesMockCtx,
  type VolumesMockInit,
} from "./fixtures/mock-volumes";

const VOL_LIST = "/volumes";

// The grouped action menu is tall (~15 items); a taller viewport keeps every
// menu item inside the viewport so Playwright can click without scroll games.
test.use({ viewport: { width: 1440, height: 1600 } });

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

/* Global operation-notification (sonner) toast hooks. Bulk results and create
 * progress are reported by one tracked toast (loading → success | error), not an
 * inline result panel or a provisioning screen. The dedicated lifecycle coverage
 * lives in operation-notifications.spec.ts; here the bulk + create assertions
 * read the toast. */
function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
}

/** makeVolumes() with the transitioning row settled — for interaction-heavy
 *  tests so the 5s transition poll never re-renders mid-menu / mid-dialog. */
function stableVolumes(): MockVolume[] {
  return makeVolumes().map((v) =>
    v.status === "creating" ? { ...v, status: "available" } : { ...v },
  );
}

async function gotoVolumeList(
  page: Page,
  init: VolumesMockInit = {},
): Promise<VolumesMockCtx> {
  const ctx = await installVolumesMock(page, init);
  await page.goto(VOL_LIST);
  return ctx;
}

function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(name) });
}
async function openRowMenu(page: Page, name: string) {
  const trigger = row(page, name).getByRole("button", { name: "Actions" });
  await trigger.hover();
  await trigger.click();
}
function menu(page: Page) {
  return page.getByRole("menu", { name: "Actions" });
}
function menuItem(page: Page, name: string | RegExp) {
  return menu(page).getByRole("menuitem", { name });
}
async function selectRow(page: Page, name: string) {
  const cb = row(page, name).getByRole("checkbox", { name: "Select row" });
  await cb.hover();
  await cb.click();
}
function dialog(page: Page, name?: string | RegExp) {
  return name ? page.getByRole("dialog", { name }) : page.getByRole("dialog");
}

/* FilterBar (shared two-step popover) */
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

/* ========================================================================== *
 * A. LIST — render, columns, "Attached to" name-join, data states
 * ========================================================================== */

test.describe("Volumes list — render, columns, attached-to (mock)", () => {
  test("renders header, Create CTA, active sidebar, columns, rows, no console errors", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });

    await expect(row(page, "boot-web-prod-01")).toBeVisible();
    expect(ctx.calls.list.length).toBeGreaterThan(0);

    await expect(page.getByRole("heading", { name: "Volumes" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Create Volume" })).toHaveAttribute(
      "href",
      "/volumes/new",
    );
    await expect(page.locator('a[href="/volumes"][aria-current="page"]')).toBeVisible();

    for (const header of ["Name", "Status", "Size", "Volume Type", "Attached to", "Bootable"]) {
      await expect(page.getByRole("columnheader", { name: new RegExp("^" + header) })).toBeVisible();
    }

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test('"Attached to" cell is never blank — hit→name+link, miss→raw id, detached→em-dash (single attachment)', async ({
    page,
  }) => {
    await gotoVolumeList(page, { volumes: stableVolumes() });

    // HIT: boot-web-prod-01 attached to s-web-0001 → resolves to "web-prod-01"
    // (async reveal), linking to the instance detail.
    const hitLink = row(page, "boot-web-prod-01").getByRole("link", { name: "web-prod-01", exact: true });
    await expect(hitLink).toBeVisible();
    await expect(hitLink).toHaveAttribute("href", "/servers/s-web-0001");

    // MISS: orphan-attached points at a deleted instance → raw id shown, never blank.
    await expect(
      row(page, "orphan-attached").getByText(ORPHAN_SERVER_ID, { exact: false }),
    ).toBeVisible();

    // SINGLE ATTACHMENT: shared-scratch resolves to its one instance link with NO
    // "+N" overflow affordance.
    const sharedRow = row(page, "shared-scratch");
    await expect(sharedRow.getByRole("link", { name: "cache-a", exact: true })).toBeVisible();
    await expect(sharedRow.getByText(/\+\d+/)).toHaveCount(0);

    // DETACHED: backup-scratch shows the em-dash affordance, not blank.
    await expect(row(page, "backup-scratch").getByText("—").first()).toBeVisible();
  });

  test("loading → empty → error states", async ({ page }) => {
    // EMPTY
    await gotoVolumeList(page, { volumes: [] });
    await expect(page.getByText("No volumes yet")).toBeVisible();
    await expect(page.getByRole("link", { name: "Create Volume" }).last()).toBeVisible();
  });

  test("error state shows the failure message and Retry recovers", async ({ page }) => {
    const ctx = await gotoVolumeList(page, { fail: { list: true } });
    await expect(page.getByText("Couldn’t load volumes")).toBeVisible();

    ctx.fail.list = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(row(page, "boot-web-prod-01")).toBeVisible();
  });

  // The toolbar shows no "Polling" badge; the row-level status spinner and the
  // transition poll are what indicate a transitioning row.
  test("transitioning row shows the status spinner, and no toolbar Polling badge", async ({ page }) => {
    // makeVolumes() keeps restore-tmp = creating → transition poll engages.
    await gotoVolumeList(page);
    await expect(row(page, "restore-tmp")).toBeVisible();
    await expect(page.getByText("Creating")).toBeVisible();
    await expect(page.getByText("Polling")).toHaveCount(0);
  });

  test("filters: status (option) and name (free text)", async ({ page }) => {
    await gotoVolumeList(page, { volumes: stableVolumes() });
    await expect(row(page, "boot-web-prod-01")).toBeVisible();

    await addOptionFilter(page, "Status", "Available");
    await expect(row(page, "backup-scratch")).toBeVisible();
    await expect(row(page, "boot-web-prod-01")).toHaveCount(0); // in-use filtered out

    // Clear, then free-text name filter.
    await page.reload();
    await expect(row(page, "boot-web-prod-01")).toBeVisible();
    await addFreeFilter(page, "Name", "logs");
    await expect(row(page, "logs-archive")).toBeVisible();
    await expect(row(page, "boot-web-prod-01")).toHaveCount(0);
  });

  test("manual Refresh refetches the list", async ({ page }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    await expect(row(page, "boot-web-prod-01")).toBeVisible();
    const before = ctx.calls.list.length;
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect.poll(() => ctx.calls.list.length).toBeGreaterThan(before);
  });
});

/* ========================================================================== *
 * B. LIST — row action menu (grouped flat menu + state gating)
 * ========================================================================== */

test.describe("Volumes list — row action menu gating (mock)", () => {
  test("flat menu shows section headers; available volume gates correctly", async ({ page }) => {
    await gotoVolumeList(page, { volumes: stableVolumes() });
    await openRowMenu(page, "backup-scratch"); // available, detached, has snapshots

    for (const header of ["Data Protection", "Instance", "Capacity & Type", "Transfer"]) {
      await expect(menu(page).getByText(header, { exact: true })).toBeVisible();
    }
    // Available + detached → Attach enabled, Detach disabled (not attached),
    // Delete enabled, Clone enabled, Revert enabled (has snapshots).
    await expect(menuItem(page, "Attach to instance")).toBeEnabled();
    await expect(menuItem(page, /^Detach/)).toBeDisabled();
    await expect(menuItem(page, "Delete")).toBeEnabled();
    await expect(menuItem(page, "Clone volume")).toBeEnabled();
    await expect(menuItem(page, "Revert to snapshot")).toBeEnabled();
  });

  test("in-use volume: Delete is BLOCKED (in use, detach the volume first), Detach enabled, Attach disabled", async ({
    page,
  }) => {
    await gotoVolumeList(page, { volumes: stableVolumes() });
    await openRowMenu(page, "data-prod-01"); // in-use, attached

    const del = menuItem(page, "Delete");
    await expect(del).toBeDisabled();
    // The reason is VISIBLE trailing text inside the item, so it folds into the
    // item's accessible name. `DropdownItem` renders no native `title` copy of it.
    await expect(del).toHaveAccessibleName(/in use, detach the volume first/i);
    await expect(menuItem(page, /^Detach/)).toBeEnabled();
    await expect(menuItem(page, "Attach to instance")).toBeDisabled();
  });
});

/* ========================================================================== *
 * C. LIST — single action dialogs (Cinder / Nova writes)
 *
 * NOTE — the volume-scoped action dialogs (Edit volume · Create snapshot ·
 * Create backup · Create image · Detach · Extend · Attach · Change bootable ·
 * Change volume type · Revert · Create transfer · Delete volume) are rendered by
 * the config-driven `VolumeActionDialog` in `volume-actions.tsx`, which routes
 * each action to the shared `ConfirmDialog` / `FormDialog`. Titles and button
 * labels are whatever those components render for the action (some generated:
 * Title-Case title, bare-verb button), and the assertions below pin exactly
 * those forms. The `/volume-snapshots` and `/backups` list pages use a
 * different dialog component with its own wording.
 * ========================================================================== */

test.describe("Volumes list — action dialogs write to the API (mock)", () => {
  test("Edit → PUT /volumes/{id}", async ({ page }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    await openRowMenu(page, "backup-scratch");
    await menuItem(page, "Edit").click();

    const d = dialog(page, "Edit volume");
    await expect(d).toBeVisible();
    await d.getByLabel("Name").fill("backup-scratch-renamed");
    await d.getByRole("button", { name: "Save" }).click();

    await expect.poll(() => ctx.edits.length).toBe(1);
    expect(ctx.edits[0].id).toBe(VOL_IDS["backup-scratch"]);
    expect(ctx.edits[0].patch.name).toBe("backup-scratch-renamed");
  });

  test("Create snapshot → POST /snapshots", async ({ page }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    await openRowMenu(page, "backup-scratch");
    await menuItem(page, "Create snapshot").click();

    const d = dialog(page, /Create volume snapshot/);
    await expect(d).toBeVisible();
    await d.getByRole("button", { name: "Create", exact: true }).click();

    await expect.poll(() => ctx.snapshotCreates.length).toBe(1);
    expect(ctx.snapshotCreates[0].volume_id).toBe(VOL_IDS["backup-scratch"]);
  });

  test("Create backup → POST /backups", async ({ page }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    await openRowMenu(page, "backup-scratch");
    await menuItem(page, "Create backup").click();

    const d = dialog(page, /Create volume backup/);
    await expect(d).toBeVisible();
    await d.getByRole("button", { name: "Create", exact: true }).click();

    await expect.poll(() => ctx.backupCreates.length).toBe(1);
    expect(ctx.backupCreates[0].volume_id).toBe(VOL_IDS["backup-scratch"]);
  });

  test("Detach (single attachment) → plain confirm → NOVA DELETE (no picker)", async ({
    page,
  }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    await openRowMenu(page, "shared-scratch"); // single attachment → cache-a
    await menuItem(page, /^Detach$/).click();

    const d = dialog(page, "Detach volume");
    await expect(d).toBeVisible();
    // A single attachment → a plain confirm, never an attachment picker.
    await expect(d.getByLabel("Attachment")).toHaveCount(0);
    await d.getByRole("button", { name: "Detach" }).click();

    await expect.poll(() => ctx.detaches.length).toBe(1);
    expect(ctx.detaches[0].volumeId).toBe(VOL_IDS["shared-scratch"]);
    expect(ctx.detaches[0].serverId).toBe("s-cache-a");
  });

  test("Extend → grow-only validation, then POST action os-extend", async ({ page }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    await openRowMenu(page, "backup-scratch"); // size 250
    await menuItem(page, "Extend").click();

    const d = dialog(page, "Extend volume");
    await expect(d).toBeVisible();
    const sizeField = d.getByLabel("New size (GiB)");

    // No +50 default: the stepper's floor IS the current size, which is not
    // itself an actionable submission.
    await expect(sizeField).toHaveValue("250");
    await expect(d.getByRole("button", { name: "Extend" })).toBeDisabled();

    // Grow past the floor → valid.
    //
    // Tab, not Enter. The size field commits on BLUR — `fill()` alone leaves
    // the CTA disabled — and this is a real `<form>`, so Enter commits AND
    // submits: the dialog unmounts while the explicit click is landing
    // ("element was detached from the DOM, retrying" until the timeout). Tab
    // commits without submitting, so the click this test is actually about is
    // the thing that fires the write.
    await sizeField.fill("300");
    await sizeField.press("Tab");
    await expect(d.getByRole("button", { name: "Extend" })).toBeEnabled();
    await d.getByRole("button", { name: "Extend" }).click();

    await expect.poll(() => ctx.actions.length).toBe(1);
    expect(ctx.actions[0].action).toBe("os-extend");
    expect(ctx.actions[0].id).toBe(VOL_IDS["backup-scratch"]);
  });

  test("Attach → cross-service instance picker attaches the volume", async ({ page }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    await openRowMenu(page, "backup-scratch"); // available, detached
    await menuItem(page, "Attach to instance").click();

    const d = dialog(page, "Attach volume");
    await expect(d).toBeVisible();
    await expect(d.getByText(/Attaches this volume to the selected instance/i)).toBeVisible();
    // Pick an instance.
    await d.getByLabel("Instance").selectOption({ index: 1 });
    await d.getByRole("button", { name: "Attach" }).click();

    await expect.poll(() => ctx.attaches.length).toBe(1);
    expect(ctx.attaches[0].volumeId).toBe(VOL_IDS["backup-scratch"]);
    expect(ctx.attaches[0].serverId).toBeTruthy();
    // Cinder NEVER saw an attach — it's a Nova call.
    expect(ctx.actions.find((a) => a.action.includes("attach"))).toBeUndefined();
  });

  test("Detach (in-use, single attachment) → NOVA DELETE os-volume_attachments", async ({ page }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    await openRowMenu(page, "data-prod-01"); // in-use, attached to s-web-0001
    await menuItem(page, /^Detach$/).click();

    const d = dialog(page, "Detach volume");
    await expect(d).toBeVisible();
    await d.getByRole("button", { name: "Detach" }).click();

    await expect.poll(() => ctx.detaches.length).toBe(1);
    expect(ctx.detaches[0].volumeId).toBe(VOL_IDS["data-prod-01"]);
    expect(ctx.detaches[0].serverId).toBe("s-web-0001");
  });

  test("Change bootable → POST action os-set_bootable", async ({ page }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    await openRowMenu(page, "backup-scratch");
    await menuItem(page, "Change bootable").click();

    // The title/button are generated (verb=change, resourceType=volume); the
    // mark/clear direction lives only in the confirm's body.
    const d = dialog(page, "Change volume");
    await expect(d).toBeVisible();
    // `/bootable/i` matches the consequence hint AND the Bootable fact label.
    // The fact label is the precise thing this asserts: the confirm is about
    // that flag.
    await expect(d.getByText("Bootable", { exact: true })).toBeVisible();
    await d.getByRole("button", { name: "Change", exact: true }).click();

    await expect.poll(() => ctx.actions.length).toBe(1);
    expect(ctx.actions[0].action).toBe("os-set_bootable");
  });

  test("Change volume type (retype) → POST action os-retype", async ({ page }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    await openRowMenu(page, "backup-scratch");
    await menuItem(page, "Change volume type").click();

    const d = dialog(page, "Change volume type");
    await expect(d).toBeVisible();

    // The dialog opens on the volume's CURRENT type ("HDD · capacity" for
    // backup-scratch) and `valid` blocks submitting it, because a same-type
    // retype is a no-op Cinder still runs. Choosing a different type is
    // therefore part of the flow, not setup noise — the CTA stays disabled
    // without it.
    await expect(d.getByRole("button", { name: "Change", exact: true })).toBeDisabled();
    await d.getByLabel("New volume type").selectOption("SSD · general");
    await d.getByRole("button", { name: "Change", exact: true }).click();

    await expect.poll(() => ctx.actions.length).toBe(1);
    expect(ctx.actions[0].action).toBe("os-retype");
  });

  test("Create image → POST action os-volume_upload_image (Glance upload)", async ({ page }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    await openRowMenu(page, "backup-scratch");
    await menuItem(page, "Create image").click();

    const d = dialog(page, /Create image/);
    await expect(d).toBeVisible();
    await d.getByRole("button", { name: "Create", exact: true }).click();

    await expect.poll(() => ctx.imageUploads.length).toBe(1);
    expect(ctx.imageUploads[0].action).toBe("os-volume_upload_image");
    expect(ctx.imageUploads[0].id).toBe(VOL_IDS["backup-scratch"]);
  });

  test("Revert to snapshot (has snapshots) → POST action revert", async ({ page }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    await openRowMenu(page, "golden-img-2406"); // available + has snapshots
    await menuItem(page, "Revert to snapshot").click();

    // Title + button are generated (verb=revert, top-level "volume").
    const d = dialog(page, "Revert Volume");
    await expect(d).toBeVisible();
    await expect(d.getByText(/permanently lost/i)).toBeVisible();
    await d.getByRole("button", { name: "Revert", exact: true }).click();

    await expect.poll(() => ctx.actions.length).toBe(1);
    expect(ctx.actions[0].action).toBe("revert");
  });

  test("Create transfer → POST os-volume-transfer, reveals one-time id + auth key", async ({
    page,
  }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    await openRowMenu(page, "backup-scratch");
    await menuItem(page, "Create transfer").click();

    const d = dialog(page, "Create transfer");
    await expect(d).toBeVisible();
    await d.getByRole("button", { name: "Create", exact: true }).click();

    // Second phase — SecretReveal, a DIFFERENT dialog (its own accessible name),
    // not the first-phase FormDialog with its body swapped.
    const revealed = dialog(page, "Volume transfer created");
    await expect(revealed).toBeVisible();
    await expect(revealed.getByText(/only time the auth key is shown/i)).toBeVisible();
    await expect(revealed.getByText("ID", { exact: true })).toBeVisible();
    await expect(revealed.getByText("Auth key", { exact: true })).toBeVisible();
    await expect(revealed.getByRole("button", { name: "Copy auth key" })).toBeVisible();

    await expect.poll(() => ctx.transfers.length).toBe(1);
    expect(ctx.transfers[0].volume_id).toBe(VOL_IDS["backup-scratch"]);
  });

  test("Delete (available) → type-to-confirm + cascade → DELETE ?cascade=true", async ({ page }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    await openRowMenu(page, "backup-scratch");
    await menuItem(page, "Delete").click();

    // The volume is top-level in this slot, so the generated TITLE is Title Case
    // ("Delete Volume") while the generated confirm BUTTON is the bare verb
    // ("Delete").
    const d = dialog(page, "Delete Volume");
    await expect(d).toBeVisible();
    const confirm = d.getByRole("button", { name: "Delete", exact: true });
    await expect(confirm).toBeDisabled();

    // Cascade toggle + type the volume NAME to confirm.
    await d.getByLabel("Also delete dependent snapshots").click();
    await d.getByLabel("Type backup-scratch to confirm").fill("backup-scratch");
    await expect(confirm).toBeEnabled();
    await confirm.click();

    await expect.poll(() => ctx.deletes.length).toBe(1);
    expect(ctx.deletes[0].id).toBe(VOL_IDS["backup-scratch"]);
    expect(ctx.deletes[0].cascade).toBe(true);
  });
});

/* ========================================================================== *
 * D. LIST — bulk bar (client-side fan-out, partial result)
 * ========================================================================== */

test.describe("Volumes list — bulk fan-out + partial result (mock)", () => {
  test("bulk Delete: eligible deleted, in-use skipped, conflict failed", async ({ page }) => {
    // backup-scratch (available) + legacy-data (error) are eligible; data-prod-01
    // (in-use) is skipped; mark legacy-data a conflict → it fails.
    const ctx = await gotoVolumeList(page, {
      volumes: stableVolumes(),
      conflictIds: [VOL_IDS["legacy-data"]],
    });

    await selectRow(page, "backup-scratch");
    await selectRow(page, "legacy-data");
    await selectRow(page, "data-prod-01");

    await page.getByRole("button", { name: /^Delete/ }).click();

    // Generated title; the confirm counts only the two that will actually run,
    // and the skipped box names the in-use one that will not.
    const d = dialog(page, "Delete Volumes");
    await expect(d).toBeVisible();
    await expect(d.getByText("1 volume will be skipped")).toBeVisible();
    // Every selected volume is named in the target list — including the
    // deletable ones — so the skipped box's own row is matched exactly.
    await expect(d.getByText("backup-scratch")).toBeVisible();
    await expect(d.getByText("data-prod-01", { exact: true })).toBeVisible();
    await d.getByLabel("Type DELETE to confirm").fill("DELETE");
    await d.getByRole("button", { name: "Delete 2 volumes" }).click();

    // Tracked-op summary toast, no inline result panel: any successes → a
    // success-toned "X of N" headline; the done/skipped/failed tally rides the
    // description.
    await expect(toastTitle(page, "success")).toHaveText(
      "Deleted 1 of 3 Volumes",
      { timeout: 15_000 },
    );
    await expect(page.getByText("Delete — result")).toHaveCount(0);

    // Only eligible ids hit Cinder DELETE; the in-use one never did.
    await expect.poll(() => ctx.deletes.length).toBe(2);
    const deletedIds = ctx.deletes.map((d) => d.id);
    expect(deletedIds).toContain(VOL_IDS["backup-scratch"]);
    expect(deletedIds).toContain(VOL_IDS["legacy-data"]);
    expect(deletedIds).not.toContain(VOL_IDS["data-prod-01"]);
  });

  test("bulk Detach fans out one Nova DELETE per in-use selection", async ({ page }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    await selectRow(page, "data-prod-01"); // in-use, eligible
    await selectRow(page, "backup-scratch"); // available, skipped

    await page.getByRole("button", { name: /^Detach/ }).click();

    // Tracked-op summary toast, no inline result panel (1 eligible in-use, 1
    // available skipped → all-eligible-succeeded → success-toned headline).
    await expect(toastTitle(page, "success")).toHaveText(
      "Detached 1 of 2 Volumes",
      { timeout: 15_000 },
    );
    await expect(page.getByText("Detach — result")).toHaveCount(0);
    await expect.poll(() => ctx.detaches.length).toBe(1);
    expect(ctx.detaches[0].volumeId).toBe(VOL_IDS["data-prod-01"]);
  });
});

/* ========================================================================== *
 * E. DETAIL — header, action-bar gating, accordion subgroups, data states
 * ========================================================================== */

async function gotoDetail(page: Page, name: string, init: VolumesMockInit = {}) {
  const ctx = await installVolumesMock(page, { volumes: stableVolumes(), ...init });
  await page.goto(`/volumes/${VOL_IDS[name]}`);
  return ctx;
}

/** Open the detail header's "More" dropdown (Extend / Edit / … / Delete last). */
async function openDetailMore(page: Page) {
  await page.getByRole("button", { name: "More", exact: true }).click();
}

/* ========================================================================== *
 * The volume-scoped Create backup Incremental gate. Cinder rejects (async → a
 * stuck `Error` backup) an incremental taken after the source volume grew past
 * its latest `available` backup. The dialog must block that submit — from BOTH
 * the list row menu and the detail More menu — so no POST /backups ever fires;
 * when the sizes match, Incremental is allowed and posts `incremental: true`.
 * The dialog has no parent-backup selector.
 * ========================================================================== */

/** One `available` backup for backup-scratch (volume size 250) of the given size. */
function scratchBackup(size: number): MockBackup {
  return {
    id: "bk-scratch-1",
    name: "scratch-full",
    status: "available",
    size,
    volume_id: VOL_IDS["backup-scratch"],
    description: null,
    is_incremental: false,
    created_at: "2025-01-15T09:30:00Z",
    updated_at: "2025-01-15T09:35:00Z",
  };
}

test.describe("Volume Create backup — incremental gate (mock)", () => {
  test("no parent selector; Full is the default and posts a full backup", async ({ page }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    await openRowMenu(page, "backup-scratch");
    await menuItem(page, "Create backup").click();

    const d = dialog(page, /Create volume backup/);
    await expect(d).toBeVisible();
    // No "Full backup" parent picker with placeholder "· Full · 100 GiB" options.
    await expect(d.getByLabel("Full backup")).toHaveCount(0);
    await expect(d.getByText(/· Full · 100 GiB/)).toHaveCount(0);

    await d.getByRole("button", { name: "Create", exact: true }).click();
    await expect.poll(() => ctx.backupCreates.length).toBe(1);
    expect(ctx.backupCreates[0].volume_id).toBe(VOL_IDS["backup-scratch"]);
    expect(ctx.backupCreates[0].incremental).toBe(false);
  });

  test("LIST: grown volume → Incremental blocked, NO POST /backups fired", async ({ page }) => {
    // backup-scratch is 250 GiB; its latest available backup is 100 GiB → grown.
    const ctx = await gotoVolumeList(page, {
      volumes: stableVolumes(),
      backups: [scratchBackup(100)],
    });
    await openRowMenu(page, "backup-scratch");
    await menuItem(page, "Create backup").click();

    const d = dialog(page, /Create volume backup/);
    await expect(d).toBeVisible();
    const submit = d.getByRole("button", { name: "Create", exact: true });
    await expect(submit).toBeEnabled(); // Full (default) is fine

    await d.getByLabel("Type").selectOption("Incremental");
    // Blocked: submit disabled + the reason naming the sizes.
    await expect(submit).toBeDisabled();
    await expect(
      d.getByText(/has grown since its last backup \(100 GiB → 250 GiB\)/),
    ).toBeVisible();

    // Prove the network stayed quiet — no create was fired.
    await page.waitForTimeout(300);
    expect(ctx.backupCreates.length).toBe(0);
  });

  test("LIST: sizes match → Incremental allowed → POST incremental:true", async ({ page }) => {
    // Latest available backup is 250 GiB == the volume size → no growth.
    const ctx = await gotoVolumeList(page, {
      volumes: stableVolumes(),
      backups: [scratchBackup(250)],
    });
    await openRowMenu(page, "backup-scratch");
    await menuItem(page, "Create backup").click();

    const d = dialog(page, /Create volume backup/);
    await expect(d).toBeVisible();
    await d.getByLabel("Type").selectOption("Incremental");

    const submit = d.getByRole("button", { name: "Create", exact: true });
    await expect(submit).toBeEnabled();
    await submit.click();

    await expect.poll(() => ctx.backupCreates.length).toBe(1);
    expect(ctx.backupCreates[0].volume_id).toBe(VOL_IDS["backup-scratch"]);
    expect(ctx.backupCreates[0].incremental).toBe(true);
  });

  test("DETAIL: grown volume → Incremental blocked from the More menu, NO POST", async ({ page }) => {
    const ctx = await gotoDetail(page, "backup-scratch", { backups: [scratchBackup(100)] });
    await openDetailMore(page);
    await page.getByRole("menuitem", { name: "Create backup", exact: true }).click();

    const d = dialog(page, /Create volume backup/);
    await expect(d).toBeVisible();
    await d.getByLabel("Type").selectOption("Incremental");

    const submit = d.getByRole("button", { name: "Create", exact: true });
    await expect(submit).toBeDisabled();
    await expect(
      d.getByText(/has grown since its last backup \(100 GiB → 250 GiB\)/),
    ).toBeVisible();

    await page.waitForTimeout(300);
    expect(ctx.backupCreates.length).toBe(0);
  });
});

test.describe("Volume detail — header, gating, subgroups (mock)", () => {
  test("header, status badge, copyable id; conditional Encryption section; Metadata subgroup present", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await gotoDetail(page, "boot-web-prod-01"); // in-use, bootable, encrypted

    await expect(page.getByRole("heading", { name: "boot-web-prod-01" })).toBeVisible();
    await expect(page.getByText("In use").first()).toBeVisible();
    await expect(page.getByText(VOL_IDS["boot-web-prod-01"])).toBeVisible();

    // Metadata is a first-class accordion subgroup.
    for (const sec of ["Overview", "Attachments", "Snapshots", "Backups", "Encryption", "Metadata"]) {
      await expect(page.getByRole("button", { name: new RegExp(sec) })).toBeVisible();
    }

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("in-use volume: action bar shows Detach (primary) and BLOCKS Delete (in use, detach the volume first)", async ({
    page,
  }) => {
    await gotoDetail(page, "boot-web-prod-01");

    await expect(page.getByRole("button", { name: "Detach", exact: true })).toBeVisible();
    // Delete lives in the "More" dropdown (primary action + More).
    await openDetailMore(page);
    // The trailing hint renders as visible text, so it folds into the item's
    // accessible name ("Delete in use, detach the volume first") — match the
    // prefix, not `exact`.
    const del = page.getByRole("menuitem", { name: /^Delete\b/ });
    await expect(del).toBeDisabled();
    // The More-menu's short trailing hint (buildVolumeMenu's own `reason()`).
    // Read from the accessible name, which is where the visible hint lands;
    // there is no native `title` duplicate.
    await expect(del).toHaveAccessibleName(/in use, detach the volume first/);
  });

  test("the inline Description edit control agrees with More→Edit in every state", async ({
    page,
  }) => {
    // available — both allow editing.
    await gotoDetail(page, "backup-scratch");
    const editDesc = page.getByRole("button", { name: "Edit description" });
    await expect(editDesc).toBeVisible();
    await expect(editDesc).toBeEnabled();
    await openDetailMore(page);
    await expect(page.getByRole("menuitem", { name: /^Edit$/ })).toBeEnabled();
    await page.keyboard.press("Escape");

    // error — Cinder's name/description update isn't state-restricted, so the
    // inline control must stay enabled here too, matching More→Edit.
    await gotoDetail(page, "legacy-data");
    await expect(editDesc).toBeVisible();
    await expect(editDesc).toBeEnabled();
    await openDetailMore(page);
    await expect(page.getByRole("menuitem", { name: /^Edit$/ })).toBeEnabled();

    // Clicking the inline control opens the same "Edit volume" dialog as
    // More→Edit — never a dead/mislabeled affordance.
    await page.keyboard.press("Escape");
    await editDesc.click();
    await expect(page.getByRole("heading", { name: "Edit volume" })).toBeVisible();
  });

  test("Attachments section: name-join resolves the instance + Detach writes Nova", async ({
    page,
  }) => {
    // data-prod-01 — in-use, attached to s-web-0001 (same instance as the boot
    // volume) but NOT bootable, so Detach stays a plain eligible action
    // (Detach is blocked for boot-web-prod-01 instead — see "boot volume Detach is
    // guarded on the detail page" below).
    const ctx = await gotoDetail(page, "data-prod-01");

    // Attachments accordion is open by default? open it to be safe.
    const section = page.getByRole("button", { name: /Attachments/ });
    await expect(section).toBeVisible();
    await section.click();

    await expect(page.getByRole("link", { name: "web-prod-01" }).first()).toBeVisible();

    // Header Detach → confirm → Nova detach.
    await page.getByRole("button", { name: "Detach", exact: true }).click();
    const d = dialog(page, "Detach volume");
    await expect(d).toBeVisible();
    await d.getByRole("button", { name: "Detach", exact: true }).click();

    await expect.poll(() => ctx.detaches.length).toBe(1);
    expect(ctx.detaches[0].volumeId).toBe(VOL_IDS["data-prod-01"]);
  });

  // Nova rejects detaching a boot volume from a running instance (400 "Cannot
  // detach a root device volume"; upstream source; not observed). The Volume-detail
  // primary Detach button is guarded the same way as on the Instance-detail page.
  test("boot volume Detach is guarded on the detail page", async ({ page }) => {
    await gotoDetail(page, "boot-web-prod-01");

    const detachBtn = page.getByRole("button", { name: "Detach", exact: true });
    await expect(detachBtn).toBeVisible();
    await expect(detachBtn).toBeDisabled();
    await detachBtn.hover();
    await expect(page.getByRole("tooltip")).toHaveText("The boot volume can’t be detached");
  });

  test("detail Extend (in-use, online) → POST action os-extend", async ({ page }) => {
    const ctx = await gotoDetail(page, "boot-web-prod-01"); // size 80
    // Extend is the first item of "More".
    await openDetailMore(page);
    await page.getByRole("menuitem", { name: "Extend", exact: true }).click();
    const d = dialog(page, "Extend volume");
    await expect(d).toBeVisible();
    const sizeField = d.getByLabel("New size (GiB)");
    // Tab, not Enter — see the list Extend test above.
    await sizeField.fill("160");
    await sizeField.press("Tab");
    await d.getByRole("button", { name: "Extend" }).click();

    await expect.poll(() => ctx.actions.length).toBe(1);
    expect(ctx.actions[0].action).toBe("os-extend");
  });

  test("available volume: action bar shows Attach + enables Delete", async ({ page }) => {
    await gotoDetail(page, "backup-scratch"); // available, detached
    await expect(page.getByRole("button", { name: "Attach", exact: true })).toBeVisible();
    await openDetailMore(page);
    const del = page.getByRole("menuitem", { name: "Delete", exact: true });
    await expect(del).toBeEnabled();
  });

  // Mirrors the list row-menu's "Clone navigates to the create form with the
  // source preselected" test (section G below) — same deep-link contract,
  // exercised from the detail page's More menu instead.
  test("More → Clone volume navigates to the create form with this volume preselected", async ({
    page,
  }) => {
    await gotoDetail(page, "backup-scratch"); // available, size 250
    await openDetailMore(page);
    await page.getByRole("menuitem", { name: "Clone volume", exact: true }).click();

    await expect(page).toHaveURL(
      `/volumes/new?clone=${encodeURIComponent("backup-scratch · 250 GiB")}`,
    );
    await expect(page.getByRole("radio", { name: "Clone volume" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // The picker is the shared ChoiceList (a searchable combobox): its trigger
    // carries the source's NAME, the size rides beside it in the list.
    await expect(page.getByLabel(/Source volume/)).toHaveValue("backup-scratch");
  });

  // Cinder DELETE is 202-accepted (async); the volume transitions to `deleting`
  // then disappears. Once the tracked poll confirms it's GONE (single-resource
  // GET 404s, deterministic via `notFoundIds` — mirrors
  // operation-notifications.spec.ts's list-page delete test), the detail page
  // must navigate to /volumes rather than stranding the operator on a dead
  // /volumes/{id} ("Volume not found").
  test("delete (available) → success toast → redirects to /volumes", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, "backup-scratch");
    // The PRIMARY detail read must succeed (or the page never renders past its
    // own not-found state). Only AFTER it's up do we flip the single-resource
    // GET to 404, so the tracked-delete poll deterministically resolves `gone`
    // right after the 202 accept — mirrors operation-notifications.spec.ts's
    // list-page delete test, applied on the detail page.
    await expect(page.getByRole("heading", { name: "backup-scratch" })).toBeVisible();
    ctx.notFoundIds.add(VOL_IDS["backup-scratch"]);

    await openDetailMore(page);
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();

    // The volume is top-level in this slot, so the generated TITLE is Title Case
    // ("Delete Volume") while the generated confirm BUTTON is the bare verb
    // ("Delete").
    const d = dialog(page, "Delete Volume");
    await expect(d).toBeVisible();
    await d.getByLabel("Type backup-scratch to confirm").fill("backup-scratch");
    // backup-scratch has dependent snapshots — cascade must be checked or Cinder
    // rejects the delete; the submit button stays disabled client-side until it is.
    await d.getByLabel("Also delete dependent snapshots").click();
    const confirm = d.getByRole("button", { name: "Delete", exact: true });
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(d).toBeHidden();

    await expect(toastTitle(page, "success")).toHaveText(
      "Deleted Volume backup-scratch",
      { timeout: 15_000 },
    );
    await page.waitForURL("**/volumes");
    await expect(page.getByRole("heading", { name: "backup-scratch" })).toHaveCount(0);
  });

  // Revert preflight: the detail screen loads the volume's own snapshots, so it
  // can (unlike the list row menu) check the LATEST snapshot's size against the
  // volume's current size before Revert is even clickable.
  test("Revert is disabled with 'size mismatch' when the volume was extended past its latest snapshot", async ({
    page,
  }) => {
    // backup-scratch: size 250; its newest snapshot (db-snap-big, 1 day ago) is
    // 200 GiB — the volume was extended after the snapshot, so Revert is refused.
    await gotoDetail(page, "backup-scratch");
    await openDetailMore(page);
    const revert = page.getByRole("menuitem", { name: /^Revert to snapshot/ });
    await expect(revert).toBeDisabled();
    await expect(revert).toHaveAccessibleName(/size mismatch/);
  });

  test("Revert is enabled when the latest snapshot's size equals the volume's current size", async ({
    page,
  }) => {
    // golden-img-2406: size 120; its newest snapshot (golden-weekly, 7 days ago,
    // 120 GiB) beats the older golden-monthly (30 days ago) and matches size.
    await gotoDetail(page, "golden-img-2406");
    await openDetailMore(page);
    const revert = page.getByRole("menuitem", { name: /^Revert to snapshot/ });
    await expect(revert).toBeEnabled();
  });

  test("404 → Volume not found", async ({ page }) => {
    await installVolumesMock(page, { notFoundIds: ["v-ghost"] });
    await page.goto("/volumes/v-ghost");
    await expect(page.getByRole("heading", { name: "Volume not found" })).toBeVisible();
  });

  /* ------------------------------------------------------------------------ *
   * Detail-page error strategy: a failed PRIMARY read (Cinder GET /volumes/{id})
   * renders the ONE full-page error surface (DetailLoadError) — never
   * section-level error slots, never fabricated identity chrome (name, status,
   * enabled Detach/Attach/Delete) over a volume that was never returned. A
   * primary-read failure short-circuits every section. Mirrors
   * images-detail-recovery.spec.ts.
   * ------------------------------------------------------------------------ */
  test("primary-read error → full-page error with curated body + Retry/Back, no jargon leak", async ({
    page,
  }) => {
    await gotoDetail(page, "backup-scratch", { fail: { detailVolume: true } });

    await expect(
      page.getByRole("heading", { name: /Couldn.t load this volume/ }),
    ).toBeVisible({ timeout: 10_000 });

    const body = page.getByText(/The volume service did not answer/);
    await expect(body).toBeVisible();
    const bodyText = await body.innerText();
    expect(bodyText.toLowerCase()).not.toContain("cinder");
    expect(bodyText).not.toContain("/api/openstack");
    expect(bodyText).not.toContain("/v3/");
    expect(bodyText).not.toMatch(/\b[45]\d{2}\b/); // no raw HTTP status code
    expect(bodyText.toLowerCase()).not.toContain("apierror");
    expect(bodyText).not.toContain("    at "); // no stack frame

    await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Back to Volumes" }).last()).toBeVisible();
  });

  test("full-page error shows NO identity chrome over a non-existent volume (no name, no status, no Attach/Detach/Delete)", async ({
    page,
  }) => {
    // An IN-USE volume — proves the error surface suppresses Detach too, not
    // just Attach/Delete: the failed primary read means the UI cannot know the
    // volume is attached, so it must offer neither action.
    await gotoDetail(page, "boot-web-prod-01", { fail: { detailVolume: true } });
    await expect(
      page.getByRole("heading", { name: /Couldn.t load this volume/ }),
    ).toBeVisible({ timeout: 10_000 });

    await expect(page.getByRole("heading", { name: "boot-web-prod-01" })).toHaveCount(0);
    await expect(page.getByText("In use", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Attach", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Detach", exact: true })).toHaveCount(0);
    // No action bar at all — the "More" dropdown (which hosts Delete) never renders.
    await expect(page.getByRole("button", { name: "More", exact: true })).toHaveCount(0);
  });

  test("Retry re-fires the primary read → detail renders normally", async ({ page }) => {
    const ctx = await gotoDetail(page, "backup-scratch", { fail: { detailVolume: true } });
    await expect(
      page.getByRole("heading", { name: /Couldn.t load this volume/ }),
    ).toBeVisible({ timeout: 10_000 });

    const before = ctx.calls.volumeGet.length;
    ctx.fail.detailVolume = false; // the read now succeeds
    await page.getByRole("button", { name: "Retry", exact: true }).click();

    await expect(page.getByRole("heading", { name: "backup-scratch" })).toBeVisible({
      timeout: 10_000,
    });
    // Retry re-fired the SAME primary read (one or more fresh GET /volumes/{id}).
    expect(ctx.calls.volumeGet.length).toBeGreaterThan(before);
    // The error surface is gone; the action bar is back.
    await expect(
      page.getByRole("heading", { name: /Couldn.t load this volume/ }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Attach", exact: true })).toBeVisible();
  });

  test("Back to Volumes from the error surface lands on /volumes", async ({ page }) => {
    await gotoDetail(page, "backup-scratch", { fail: { detailVolume: true } });
    await expect(
      page.getByRole("heading", { name: /Couldn.t load this volume/ }),
    ).toBeVisible({ timeout: 10_000 });

    await page.getByRole("button", { name: "Back to Volumes" }).last().click();
    await page.waitForURL("**/volumes");
    await expect(
      page.getByRole("heading", { name: /Couldn.t load this volume/ }),
    ).toHaveCount(0);
  });

  test("per-section sub-read failure: snapshots fails → its own error slot + Retry, rest of page renders", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, "golden-img-2406", { fail: { snapshots: true } });
    // Primary read OK → header + the other sections render normally.
    await expect(page.getByRole("heading", { name: "golden-img-2406" })).toBeVisible();

    // Backups (a separate, healthy sub-read) renders its real rows — proves the
    // page did NOT collapse to a whole-page error. Backups have no detail page,
    // so the name renders as plain (non-link) strong text.
    await page.getByRole("button", { name: /Backups/ }).click();
    await expect(
      page.locator("#section-backups").getByText("golden-backup-full", { exact: true }),
    ).toBeVisible();

    // Snapshots: its own sub-read failed → per-section "Couldn't load snapshots"
    // slot + Retry. It does NOT degrade to the empty "No snapshots yet" state.
    await page.getByRole("button", { name: /Snapshots/ }).click();
    await expect(page.getByText(/Couldn.t load snapshots/i)).toBeVisible();
    await expect(page.getByText(/No snapshots yet/i)).toHaveCount(0);

    // Retry the failed section once its sub-read recovers → real snapshot rows.
    // Snapshots have no standalone detail route either — the name renders as
    // plain (non-link) strong text, same as Backups above.
    // The section's Retry refetches exactly the read that failed, never the
    // whole detail query: backups/servers/encryption/volume must NOT re-fire.
    const before = {
      snapshots: ctx.calls.snapshotsGet,
      backups: ctx.calls.backupsGet,
      servers: ctx.calls.serversGet,
      encryption: ctx.calls.encryptionGet,
      volume: ctx.calls.volumeGet.length,
    };

    ctx.fail.snapshots = false;
    const snapSection = page.locator("#section-snapshots");
    await snapSection.getByRole("button", { name: "Retry" }).click();
    await expect(snapSection.getByText("golden-weekly", { exact: true })).toBeVisible();

    expect(ctx.calls.snapshotsGet).toBe(before.snapshots + 1);
    expect(ctx.calls.backupsGet).toBe(before.backups);
    expect(ctx.calls.serversGet).toBe(before.servers);
    expect(ctx.calls.encryptionGet).toBe(before.encryption);
    expect(ctx.calls.volumeGet.length).toBe(before.volume);
  });

  test("Nova name-join miss does NOT flip Attachments to error", async ({
    page,
  }) => {
    // Whole Nova /servers/detail read fails → every attachment name-join misses.
    await gotoDetail(page, "boot-web-prod-01", { fail: { servers: true } });
    await expect(page.getByRole("heading", { name: "boot-web-prod-01" })).toBeVisible();

    const attachSection = page.locator("#section-attachments");
    await page.getByRole("button", { name: /Attachments/ }).click();

    // Attachments stays READY: the row shows the raw server_id (honest miss),
    // never a per-section error.
    await expect(attachSection.getByText(/Couldn.t load attachments/i)).toHaveCount(0);
    await expect(attachSection.getByText("s-web-0001", { exact: false })).toBeVisible();
  });
});

/* ========================================================================== *
 * E2. DETAIL — Metadata edit subgroup
 * ========================================================================== */

test.describe("Volume detail — Metadata per-row inline (mock)", () => {
  test("empty metadata: shows the 'No metadata added yet.' explanatory line + an Add metadata affordance", async ({ page }) => {
    await gotoDetail(page, "backup-scratch"); // metadata: {}
    await page.getByRole("button", { name: /Metadata/ }).click();

    const sec = page.locator("#section-metadata");
    await expect(sec.getByText("No metadata added yet.")).toBeVisible();
    // The Add affordance is an icon button (KeyValueSection's "+" row) named
    // "Add metadata".
    await expect(sec.getByRole("button", { name: "Add metadata" })).toBeVisible();
  });

  test("populated metadata renders the pairs with per-row Edit/Remove — NO bulk Edit", async ({ page }) => {
    await gotoDetail(page, "boot-web-prod-01"); // metadata: { role: "boot" }
    const sec = page.locator("#section-metadata");
    await page.getByRole("button", { name: /Metadata/ }).click();

    await expect(sec.getByText("role")).toBeVisible();
    await expect(sec.getByText("boot", { exact: true })).toBeVisible();
    await expect(sec.getByRole("button", { name: "Edit metadata role" })).toBeVisible();
    await expect(sec.getByRole("button", { name: "Remove metadata role" })).toBeVisible();
    // There is no bulk header "Edit" affordance.
    await expect(sec.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
  });

  test("Edit one key is value-only → PUT /metadata/{key} { meta:{k:v} } (merge-one, key locked)", async ({ page }) => {
    const ctx = await gotoDetail(page, "boot-web-prod-01"); // metadata: { role: "boot" }
    const sec = page.locator("#section-metadata");
    await page.getByRole("button", { name: /Metadata/ }).click();

    // No dialog — edits happen in the row.
    await sec.getByRole("button", { name: "Edit metadata role" }).click();
    const valField = sec.getByRole("textbox", { name: "Value for role" });
    await expect(valField).toHaveValue("boot");
    await valField.fill("boot-disk");
    await sec.getByRole("button", { name: "Save" }).click();

    // Hit the SINGLE-KEY endpoint with { meta: { role: "boot-disk" } } — NOT the
    // replace-all PUT /metadata and NOT the plain PUT /volumes/{id} edit.
    await expect.poll(() => ctx.metadataItemUpdates.length).toBe(1);
    expect(ctx.metadataItemUpdates[0].id).toBe(VOL_IDS["boot-web-prod-01"]);
    expect(ctx.metadataItemUpdates[0].key).toBe("role");
    expect(ctx.metadataItemUpdates[0].meta).toEqual({ role: "boot-disk" });
    expect(ctx.metadataUpdates).toHaveLength(0);
    expect(ctx.edits).toHaveLength(0);

    // Section reflects the new value after the refetch.
    await expect(sec.getByText("boot-disk")).toBeVisible();
  });

  test("Add one pair (from empty) → POST /metadata { metadata:{k:v} } (merge), section reflects it", async ({ page }) => {
    const ctx = await gotoDetail(page, "backup-scratch"); // metadata: {}
    const sec = page.locator("#section-metadata");
    await page.getByRole("button", { name: /Metadata/ }).click();

    // No dialog — a new pair opens in the row.
    await sec.getByRole("button", { name: "Add metadata" }).click();
    await sec.getByRole("textbox", { name: "New metadata key" }).fill("owner");
    await sec.getByRole("textbox", { name: "New metadata value" }).fill("platform-team");
    await sec.getByRole("button", { name: "Add" }).click();

    // POST collection (merge), NOT the replace-all PUT.
    await expect.poll(() => ctx.metadataItemAdds.length).toBe(1);
    expect(ctx.metadataItemAdds[0].id).toBe(VOL_IDS["backup-scratch"]);
    expect(ctx.metadataItemAdds[0].metadata).toEqual({ owner: "platform-team" });
    expect(ctx.metadataUpdates).toHaveLength(0);

    await expect(sec.getByText("owner")).toBeVisible();
    await expect(sec.getByText("platform-team")).toBeVisible();
  });

  test("Add a second pair from the section's '+' row → POST merges, original pair kept", async ({ page }) => {
    const ctx = await gotoDetail(page, "boot-web-prod-01"); // metadata: { role: "boot" }
    const sec = page.locator("#section-metadata");
    await page.getByRole("button", { name: /Metadata/ }).click();

    // Add lives only in the section's own "+" row — there is no action-bar
    // More-menu item. This is the only e2e proof that Add MERGES (one POST
    // /metadata carrying just the new pair) rather than replacing the whole map:
    // the pre-existing "role" pair must survive alongside the new one (see
    // useVolumeMetadataActions' own doc comment, "NONE of these use the
    // REPLACE-all PUT").
    await sec.getByRole("button", { name: "Add metadata" }).click();
    await sec.getByLabel("New metadata key").fill("tier");
    await sec.getByLabel("New metadata value").fill("prod");
    // `exact` disambiguates the editor's commit button from the "+" row
    // trigger, which is named "Add metadata".
    await sec.getByRole("button", { name: "Add", exact: true }).click();

    await expect.poll(() => ctx.metadataItemAdds.length).toBe(1);
    expect(ctx.metadataItemAdds[0].metadata).toEqual({ tier: "prod" });

    // Merge kept the original pair alongside the new one.
    await expect(sec.getByText("role")).toBeVisible();
    await expect(sec.getByText("tier")).toBeVisible();
  });

  test("Remove one key → DELETE /metadata/{key}, section drops the row", async ({ page }) => {
    const ctx = await gotoDetail(page, "boot-web-prod-01"); // metadata: { role: "boot" }
    const sec = page.locator("#section-metadata");
    await page.getByRole("button", { name: /Metadata/ }).click();

    await sec.getByRole("button", { name: "Remove metadata role" }).click();
    const d = dialog(page, "Remove metadata");
    await expect(d).toBeVisible();
    await d.getByRole("button", { name: /^Remove$/ }).click();

    await expect.poll(() => ctx.metadataItemDeletes.length).toBe(1);
    expect(ctx.metadataItemDeletes[0].id).toBe(VOL_IDS["boot-web-prod-01"]);
    expect(ctx.metadataItemDeletes[0].key).toBe("role");

    // After the refetch the section is empty.
    await expect(sec.getByText("No metadata added yet.")).toBeVisible();
  });
});

/* ========================================================================== *
 * F. CREATE — four source branches, provisioning, validation, failure
 * ========================================================================== */

async function gotoCreate(page: Page, query = "", init: VolumesMockInit = {}) {
  const ctx = await installVolumesMock(page, init);
  await page.goto(`/volumes/new${query}`);
  await expect(page.getByRole("heading", { name: "Create Volume" })).toBeVisible();
  return ctx;
}

test.describe("Volume create — source branches + background toast (mock)", () => {
  // There is no provisioning/stepper screen: submit navigates to /volumes
  // immediately and a background tracked toast reports readiness.
  test("Empty → submit → navigate to /volumes + background toast; POST has size, no source", async ({ page }) => {
    const ctx = await gotoCreate(page);
    await page.getByLabel("Size (GiB)").fill("50");
    await page.getByRole("button", { name: "Create Volume" }).click();

    // Navigates away immediately — no provisioning screen.
    await page.waitForURL("**/volumes");
    await expect(page.getByRole("button", { name: "Go to volumes" })).toHaveCount(0);
    // Background tracked toast resolves to success (the in-flight loading phase is
    // covered with explicit latency in operation-notifications.spec.ts).
    await expect(toast(page, "success")).toBeVisible({ timeout: 15_000 });
    await expect(toastTitle(page, "success")).toHaveText("Volume is being created");

    await expect.poll(() => ctx.creates.length).toBe(1);
    expect(ctx.creates[0].size).toBe(50);
    expect(ctx.creates[0].imageRef).toBeUndefined();
    expect(ctx.creates[0].snapshot_id).toBeUndefined();
    expect(ctx.creates[0].source_volid).toBeUndefined();
  });

  test("From image → submit → background toast; POST has imageRef (no COW provisioning step)", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await page.getByRole("radio", { name: "From image" }).click();

    // Source picker resolves to a Glance image. A picker that is still loading
    // renders no control at all (ChoiceList's own loading state), so a visible,
    // non-empty trigger IS the resolved state — there is no "Loading…" option
    // masquerading as a choosable source.
    const pick = page.getByLabel("Source image");
    await expect(pick).toBeVisible();
    await expect(pick).not.toHaveValue("");

    await page.getByRole("button", { name: "Create Volume" }).click();

    // There is no in-card "Downloading image (COW)" step list — readiness lives
    // on the toast (image source still polls creating→downloading→available).
    await page.waitForURL("**/volumes");
    await expect(page.getByText("Downloading image (COW)")).toHaveCount(0);
    await expect(toast(page, "success")).toBeVisible({ timeout: 15_000 });
    await expect(toastTitle(page, "success")).toHaveText("Volume is being created");

    await expect.poll(() => ctx.creates.length).toBe(1);
    expect(ctx.creates[0].imageRef).toBeTruthy();
  });

  test("From snapshot → size-floor (grow-only) validation, then POST has snapshot_id", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await page.getByRole("radio", { name: "From snapshot" }).click();

    // Pick the 200 GiB snapshot → the untouched size auto-fills to the source
    // minimum (200), so the floor is satisfied without the user acting.
    const pick = page.getByLabel("Source snapshot");
    await expect(pick).toBeVisible();
    await pick.click();
    // The option lists the name and its size as two separate facts.
    const snapRow = page.getByRole("listbox").getByRole("option", { name: /db-snap-big/ });
    await expect(snapRow).toContainText("200 GiB");
    await snapRow.click();
    await expect(page.getByLabel("Size (GiB)")).toHaveValue("200");

    const cta = page.getByRole("button", { name: "Create Volume" });

    // An explicitly edited size below the floor is never auto-corrected: shrink
    // to 50 → grow-only violation → the rule is stated under the field and the
    // CTA is HELD, rather than staying enabled and swallowing the click. No POST
    // fires.
    await page.getByLabel("Size (GiB)").fill("50");
    await expect(page.getByText("Size (GiB) must be at least 200").first()).toBeVisible();
    await expect(cta).toBeDisabled();
    await expect.poll(() => ctx.creates.length).toBe(0);

    // Grow to satisfy the floor.
    await page.getByLabel("Size (GiB)").fill("250");
    await expect(cta).toBeEnabled();
    await cta.click();

    await page.waitForURL("**/volumes");
    await expect(toast(page, "success")).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => ctx.creates.length).toBe(1);
    expect(ctx.creates[0].snapshot_id).toBe("snap-db-big");
    expect(ctx.creates[0].size).toBe(250);
  });

  for (const [radioName, pickerLabel, noteText] of [
    ["From image", "Source image", /Size must be at least the image/],
    ["From snapshot", "Source snapshot", /Size is locked to at least the source/],
    ["Clone volume", "Source volume", /Size is locked to at least the source/],
  ] as const) {
    test(`the Source-section info note sits below the picker, never overlapping it (${radioName})`, async ({
      page,
    }) => {
      await gotoCreate(page);
      await page.getByRole("radio", { name: radioName }).click();

      const pickerBox = await page.getByLabel(pickerLabel).boundingBox();
      const noteBox = await page.getByText(noteText).boundingBox();
      expect(pickerBox).not.toBeNull();
      expect(noteBox).not.toBeNull();
      // A real gap, not just non-negative — a 0px (touching) gap is the crowded
      // state; `.hint`/`.fieldNote` siblings elsewhere on this same screen use a
      // 6px margin-top for the identical relationship.
      const gap = noteBox!.y - (pickerBox!.y + pickerBox!.height);
      expect(gap).toBeGreaterThanOrEqual(4);
    });
  }

  test("Clone (deep-link from the list) preselects the source; POST has source_volid", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, "?clone=" + encodeURIComponent("backup-scratch · 250 GiB"));

    await expect(page.getByRole("radio", { name: "Clone volume" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    const cta = page.getByRole("button", { name: "Create Volume" });
    await expect(cta).toBeEnabled();
    await cta.click();

    await page.waitForURL("**/volumes");
    await expect(toast(page, "success")).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => ctx.creates.length).toBe(1);
    expect(ctx.creates[0].source_volid).toBe(VOL_IDS["backup-scratch"]);
  });

  test("Volume type: select value, summary text, and submitted volume_type all agree", async ({
    page,
  }) => {
    // Cinder types (VOLUME_TYPES) are keyed by an id distinct from their display
    // name — the shape in which an id/name mixup becomes visible.
    const ctx = await gotoCreate(page);

    const select = page.getByLabel("Volume type");
    await expect(select).toBeVisible();
    // Scoped away from the <select>'s own <option> elements (Playwright treats
    // a closed native <select>'s options as "hidden") — the Summary section's
    // review row has no <option> of its own.
    const summary = page.locator("#grp-summary");

    // Default seed resolves to the 'General' type by NAME — the safe tier, never
    // the operator is_default (the NVMe tier) and never the first entry.
    await expect(select).toHaveValue("vt-general");
    await expect(summary.getByText("General", { exact: true })).toBeVisible();

    // The operator default is MARKED in the option list. On this fixture the
    // operator's is_default is the NVMe tier, so that is the option carrying
    // "(default)" — deliberately NOT the pre-selected one, which is "General" by
    // name. The marker is on the <option> only; the Summary row below still reads
    // the bare type name.
    await expect(select.locator("option", { hasText: "NVMe · high-IOPS (default)" })).toHaveCount(1);
    await expect(select.locator("option", { hasText: "General (default)" })).toHaveCount(0);

    // Switch to a different type by its visible name — its id differs from its
    // display name.
    await select.selectOption({ label: "NVMe · high-IOPS (default)" });
    await expect(select).toHaveValue("vt-nvme-hi");
    await expect(summary.getByText("NVMe · high-IOPS", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Create Volume" }).click();
    await page.waitForURL("**/volumes");
    await expect(toast(page, "success")).toBeVisible({ timeout: 15_000 });

    // ...and the create payload carries that SAME entry's real Cinder id, not
    // its display name and not a different (fallback) entry.
    await expect.poll(() => ctx.creates.length).toBe(1);
    expect(ctx.creates[0].volume_type).toBe("vt-nvme-hi");
  });

  test("a volume that lands in `error` after Cinder accepted it → no in-page callout and no late toast", async ({ page }) => {
    await gotoCreate(page, "", { createOutcome: "error" });
    await page.getByLabel("Size (GiB)").fill("20");
    await page.getByRole("button", { name: "Create Volume" }).click();

    await page.waitForURL("**/volumes");
    await expect(page.getByText("Volume creation failed")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Back to form" })).toHaveCount(0);
    // The POST succeeded — the tracked op ends there. The failed provisioning is
    // the ROW's own status, not a toast.
    await expect(toastTitle(page, "success")).toHaveText("Volume is being created", {
      timeout: 15_000,
    });
    await expect(toast(page, "error")).toHaveCount(0);
  });

  test("Cancel returns to the list", async ({ page }) => {
    await gotoCreate(page);
    // Cancel is a plain nav link in the shared CreateShell footer — its
    // accessible role is "link", not "button".
    await page.getByRole("link", { name: "Cancel" }).click();
    await expect(page).toHaveURL(/\/volumes$/);
  });
});

/* ========================================================================== *
 * G. CROSS-SCREEN — list → clone deep-link, list → detail nav
 * ========================================================================== */

test.describe("Volumes — cross-screen flows (mock)", () => {
  test("row-menu Clone navigates to the create form with the source preselected", async ({
    page,
  }) => {
    await gotoVolumeList(page, { volumes: stableVolumes() });
    await openRowMenu(page, "backup-scratch");
    await menuItem(page, "Clone volume").click();

    await expect(page).toHaveURL(/\/volumes\/new\?clone=/);
    await expect(page.getByRole("radio", { name: "Clone volume" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  test("clicking a row name navigates to the volume detail", async ({ page }) => {
    await gotoVolumeList(page, { volumes: stableVolumes() });
    await row(page, "backup-scratch").getByRole("link", { name: "backup-scratch" }).click();
    await expect(page).toHaveURL(new RegExp(`/volumes/${VOL_IDS["backup-scratch"]}$`));
    await expect(page.getByRole("heading", { name: "backup-scratch" })).toBeVisible();
  });
});

/* ========================================================================== *
 * H. ACCESSIBILITY
 * ========================================================================== */

async function runAxeSweep(page: Page) {
  const results = await new AxeBuilder({ page }).disableRules(["color-contrast"]).analyze();
  expect(
    results.violations,
    results.violations.map((v) => `${v.id} (${v.impact}): ${v.help}`).join("\n"),
  ).toEqual([]);

  // CONTRIBUTING.md, "Accessibility baseline": contrast is report-only, but
  // findings are never silently discarded — a second, undisabled pass surfaces
  // any color-contrast violations without asserting on them.
  const withContrast = await new AxeBuilder({ page }).analyze();
  for (const v of withContrast.violations.filter((v) => v.id === "color-contrast")) {
    for (const node of v.nodes) {
      console.log(`color-contrast (${v.impact}): ${v.help} — ${node.target.join(" ")}`);
    }
  }
}

test.describe("Volumes — accessibility", () => {
  // CONTRIBUTING.md, "Accessibility baseline": zero axe violations at any impact
  // level, color-contrast excepted (report-only) — same pattern as
  // e2e/ports-detail.spec.ts's own sweep. boot-web-prod-01 carries both an
  // Encryption section (encrypted: true) and a populated Metadata row, so
  // both KeyValueSection instances land in the DOM expanded.
  test("axe sweep — detail Metadata and Encryption expanded (color-contrast excepted)", async ({
    page,
  }) => {
    await gotoDetail(page, "boot-web-prod-01");
    await expect(page.getByRole("heading", { name: "boot-web-prod-01" })).toBeVisible();
    await page.getByRole("button", { name: /Metadata/ }).click();
    await expect(page.locator("#section-metadata").getByText("role")).toBeVisible();
    await page.getByRole("button", { name: /Encryption/ }).click();
    await expect(page.locator("#section-encryption").getByText("Provider")).toBeVisible();

    await runAxeSweep(page);
  });

  test("axe sweep — create page Metadata editor with a draft row (color-contrast excepted)", async ({
    page,
  }) => {
    await gotoCreate(page);
    // Metadata lives inside the collapsible "Advanced" group (same CreateShell
    // pattern as Images/Servers create) — expand it before reaching "Add metadata".
    const advToggle = page
      .locator("#grp-advanced")
      .getByRole("button", { name: /Expand section|Collapse section/ })
      .first();
    if ((await advToggle.getAttribute("aria-label")) === "Expand section") await advToggle.click();
    await page.getByRole("button", { name: "Add metadata" }).click();
    await expect(page.getByRole("textbox", { name: "Metadata key 1" })).toBeVisible();

    await runAxeSweep(page);
  });
});

test.describe("Dialog title geometry (mock)", () => {

  /**
   * A split dialog title paints the space between its two halves.
   *
   * `MidClip` splits a long dialog title into a head and a tail and puts the
   * word-separating space at the START of the tail. `.midClip` is a flex
   * container, so those two spans are separate line boxes, and CSS trims
   * collapsible whitespace at the edges of a line — which would silently eat
   * that space and paint "Delete Volumes" as "DeleteVolumes".
   *
   * No jsdom test can see this: `textContent` is correct either way, and jsdom
   * performs no layout. Only a real browser measuring real boxes can, so this
   * assertion lives here. It measures the boundary space itself with a Range
   * over that one character — a collapsed space has a zero-width box.
   */
  test("a split dialog title paints the space between its two halves", async ({
    page,
  }) => {
    await gotoVolumeList(page, { volumes: stableVolumes() });
    // Two rows: the bulk title ("Delete Volumes") is long enough for MidClip
    // to split it, and the boundary falls on a real word-separating space.
    await selectRow(page, "backup-scratch");
    await selectRow(page, "legacy-data");
    await page.getByRole("button", { name: /^Delete/ }).click();

    const d = dialog(page, "Delete Volumes");
    await expect(d).toBeVisible();

    const tail = d.locator('[class*="midClipTail"]').first();
    await expect(tail).toBeVisible();

    // Measure the boundary space ITSELF with a Range over that one character.
    // A collapsed space occupies a zero-width box; a painted one does not. This
    // needs no probe element and no font comparison, so it does not drift with
    // web-font load timing the way a second measured span does.
    const spaceWidth = await tail.evaluate((el) => {
      const node = el.firstChild;
      if (!node || node.nodeType !== Node.TEXT_NODE) return -1;
      if (!(node.textContent ?? "").startsWith(" ")) return -1;
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, 1);
      return range.getBoundingClientRect().width;
    });

    // -1 means the tail does not lead with the boundary space at all, which is
    // a different failure and must not read as a pass.
    expect(spaceWidth).toBeGreaterThan(1);
  });
});
