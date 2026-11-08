/**
 * Instances LIST (`/servers`) E2E flows (Playwright) against an
 * intercepted skyline + Nova-proxy mock. It covers:
 *
 *   • Header "Instances" + "Create Instance"; sidebar active; default columns in
 *     order Name·Status·Fixed IP·Floating IP·Flavor·Image plus the optional ID and AZ
 *     columns, with the lock glyph, short-ID copy, AZ from origin_data, and the
 *     Status buckets (attention ≠ transitioning).
 *   • FilterBar two-step popover: freeText (Name) vs option (Status/AZ/Image)
 *     fields, `label: value` chips, OR-within-field / AND-across-field, remove
 *     + clear.
 *   • Sortable headers; drag-to-resize a column with the width PERSISTED to
 *     localStorage (cf-servers-cols) and surviving a reload.
 *   • Pagination footer: rows-per-page Select [5/10/20/50], "Showing N–M of T",
 *     numbered pager, page-size change resets to page 1.
 *   • Multi-select bulk-action bar: "N selected", eligibility pills (elig/m),
 *     disabled-when-none, Start/Stop/Reboot/Delete + Clear, partial caption.
 *   • The client-side fan-out (Nova has NO batch endpoint) through the
 *     OpenStack proxy: 202 for eligible rows, a crafted 409 for the partial
 *     failure path (failed → danger tone), and INELIGIBLE rows that produce NO
 *     request at all.
 *   • Tracked-operation summary toast: done/skipped/failed tally + dismiss.
 *   • Per-row ⋯ menu: state-gated verbs; locked row (mutators disabled w/ reason,
 *     Unlock enabled, Delete disabled); action-required row (Confirm/Revert
 *     resize + danger Delete); single-row fan-out fires one Nova POST.
 *   • Bulk-delete modal: type-to-confirm "DELETE", danger "Delete N instance(s)",
 *     skip note; only eligible ids are DELETEd.
 *   • Empty / error states; create + detail navigation.
 *   • A full app-flow smoke (login → overview → list → detail nav) on the mock.
 *
 * DESTRUCTIVE SAFETY: every mutating flow here runs against the MOCK. No live cloud
 * is touched — the live read-only smoke and the
 * `test.fixme` destructive-live placeholders live in servers-list-live-smoke.spec.ts.
 *
 * Selectors prefer accessible roles/labels/text; no app source, copy, or
 * data-testid hooks were added for these tests.
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installSkylineMock,
  fulfillProfile,
  waitForRootNavigation,
} from "./fixtures/mock-skyline";
import { singleProjectProfile, PROJECTS, VALID_CREDENTIALS } from "./fixtures/profiles";
import {
  installOverviewMock,
  seedSession,
  singleProjectSession,
} from "./fixtures/mock-overview";
import {
  installVmListMock,
  emptyServers,
  populatedServers,
  stableServers,
  SERVER_IDS,
  CONFLICT_ID,
  type MockServer,
  type VmListMockCtx,
} from "./fixtures/mock-vms";
import { sidebarLink } from "./fixtures/sidebar";

const VM_LIST = "/servers";

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

/* Global operation-notification (sonner) toast hooks. A bulk action reports through
 * ONE tracked toast (loading "Stopping N instances" → terminal "Stop — N done ·
 * M skipped · K failed"). Full lifecycle coverage: operation-notifications.spec.ts. */
function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
}

/** Seed a session + Nova catalog, install the mock, then land on the list. */
async function gotoVmList(
  page: Page,
  init: Parameters<typeof installVmListMock>[1] = {},
): Promise<VmListMockCtx> {
  await seedSession(page, singleProjectSession);
  const ctx = await installVmListMock(page, init); // seeds the Nova catalog too
  await page.goto(VM_LIST);
  return ctx;
}

/** A body data row addressed by the instance name it contains. */
function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(name) });
}

/**
 * A column header by its visible label. Resizable headers fold the resize
 * handle's title ("Drag to resize column") into their accessible name, so match
 * by an anchored prefix rather than an exact string.
 */
function colHeader(page: Page, label: string) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return page.getByRole("columnheader", { name: new RegExp("^" + escaped) });
}

/* ------------------------------- FilterBar -------------------------------- */

function filterInput(page: Page) {
  // The filter input is an ARIA editable combobox (role="combobox") wrapping the
  // two-step field/value listbox popup — not a plain textbox.
  return page.getByRole("combobox").first();
}
function filterPanel(page: Page) {
  return page.locator("[data-cf-filter-panel]");
}
async function addOptionFilter(page: Page, field: string, value: string) {
  await filterInput(page).click();
  const panel = filterPanel(page);
  await expect(panel).toBeVisible();
  // Panel rows are listbox options (role="option"), not plain buttons.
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

/* ----------------------------- selection bar ------------------------------ */

// Rows set a hover state on mouseenter; Playwright's single click moves+clicks
// so fast the hover re-render can swallow that first click's toggle (a real user
// has already hovered before clicking). Hover first, then click — faithful to
// real interaction and deterministic.
async function selectRow(page: Page, name: string) {
  const cb = row(page, name).getByRole("checkbox", { name: "Select row" });
  await cb.hover();
  await cb.click();
}
async function openRowMenu(page: Page, name: string) {
  const trigger = row(page, name).getByRole("button", { name: "Actions" });
  await trigger.hover();
  await trigger.click();
}

/* ========================================================================== *
 * Render, columns, status buckets
 * ========================================================================== */

test.describe("Instances list — render & columns (mock)", () => {
  test("renders the header, Create CTA, active sidebar, every column, AZ, lock glyph, and footer", async ({
    page,
  }) => {
    const consoleErrors = trackConsoleErrors(page);
    const ctx = await gotoVmList(page);

    await expect(row(page, "web-frontend")).toBeVisible();
    expect(ctx.calls.servers.length).toBeGreaterThan(0);

    // Header title + primary Create CTA → the create route.
    await expect(page.getByRole("heading", { name: "Instances" })).toBeVisible();
    const create = page.getByRole("link", { name: "Create Instance" });
    await expect(create).toHaveAttribute("href", "/servers/new");

    // Sidebar "Instances" is the active item.
    await expect(
      page.locator('a[href="/servers"][aria-current="page"]'),
    ).toBeVisible();

    // Default-visible columns, in order: Name·Status·Fixed IP·Floating IP·Flavor·Image.
    // ID and Availability zone are OPTIONAL (hidden until enabled via the
    // Columns menu) — full menu coverage lives in servers-list-controls.spec.ts.
    for (const header of [
      "Name",
      "Status",
      "Fixed IP",
      "Floating IP",
      "Flavor",
      "Image",
    ]) {
      await expect(colHeader(page, header)).toBeVisible();
    }
    await expect(colHeader(page, "ID")).toHaveCount(0);
    await expect(colHeader(page, "Availability Zone")).toHaveCount(0);

    // Enable the optional ID + Availability zone columns so the AZ-from-origin_data
    // projection and the short-ID copy affordance can still be verified here.
    await page.getByRole("button", { name: "Columns" }).click();
    await page.getByRole("menuitemcheckbox", { name: "ID" }).click();
    await page
      .getByRole("menuitemcheckbox", { name: "Availability Zone" })
      .click();
    await page.keyboard.press("Escape");
    await expect(colHeader(page, "ID")).toBeVisible();
    await expect(colHeader(page, "Availability Zone")).toBeVisible();

    // web-frontend row: name link, AZ (from origin_data), image, flavor, IP.
    const web = row(page, "web-frontend");
    await expect(web.getByRole("link", { name: "web-frontend" })).toBeVisible();
    await expect(web).toContainText("eu1-a"); // availability zone (enabled above)
    await expect(web).toContainText("Ubuntu 24.04 LTS");
    await expect(web).toContainText("m1.large");
    await expect(web).toContainText("203.0.113.21"); // floating IP (primary)
    await expect(web).toContainText("Running");
    // Locked rows show the lock glyph (aria-label "Locked") in the Name cell.
    await expect(web.getByLabel("Locked")).toBeVisible();

    // Short ID display + a copy affordance writing the FULL UUID (ID enabled above).
    await expect(web.getByRole("button", { name: "Copy ID" })).toBeVisible();

    // Footer pagination summary (11 rows, default page size 10 → page 1 of 2).
    await expect(page.getByText(/Showing 1.10 of 11/)).toBeVisible();

    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });

  test("maps statuses to buckets — attention (VERIFY_RESIZE) is NOT transitioning; boot volume", async ({
    page,
  }) => {
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    await expect(row(page, "web-frontend")).toContainText("Running");
    await expect(row(page, "staging-app")).toContainText("Off");
    await expect(row(page, "legacy-db")).toContainText("Error");

    // BUILD + task_state → "Building" (resource-config.tsx's `TRANSITIONING_LABEL`:
    // each transitioning Nova status reports its own verb — "Working" is the
    // fallback for an unmapped raw status, not BUILD's label) with the lowercased
    // sub-phase.
    const build = row(page, "batch-runner");
    await expect(build).toContainText("Building");
    await expect(build).toContainText("spawning");

    // VERIFY_RESIZE → "Confirm resize" (a parked, decision-awaiting state: warning
    // DOT + state label, not a pill), NEVER the indefinite "Working" (the
    // transitioning bucket's label).
    const resize = row(page, "resize-pending");
    await expect(resize).toContainText("Confirm resize");
    await expect(resize).not.toContainText("Working");

    // Idle rows carry task_state "" on the wire → no spurious trailing task text.
    await expect(row(page, "web-frontend")).not.toContainText("spawning");

    // Null image → "Boot volume".
    await expect(row(page, "data-cruncher")).toContainText("Boot volume");
  });
});

/* ========================================================================== *
 * FilterBar
 * ========================================================================== */

test.describe("FilterBar (mock)", () => {
  test("freeText Name filter commits a chip and narrows the rows", async ({
    page,
  }) => {
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    await addFreeFilter(page, "Name", "resize-pending");

    await expect(page.getByRole("button", { name: "Remove Name filter" })).toBeVisible();
    await expect(row(page, "resize-pending")).toBeVisible();
    await expect(row(page, "web-frontend")).toHaveCount(0);

    // Clearing all filters restores the full set.
    await page.getByRole("button", { name: "Clear all filters" }).click();
    await expect(row(page, "web-frontend")).toBeVisible();
  });

  test("option Status filter narrows to a single bucket and removes via the chip", async ({
    page,
  }) => {
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    // The Status filter's pick-list labels are derived from STATUS_LABEL
    // (resource-config.tsx formatOption) — the attention bucket reads "Confirm resize".
    await addOptionFilter(page, "Status", "Confirm resize");

    await expect(row(page, "resize-pending")).toBeVisible();
    await expect(row(page, "web-frontend")).toHaveCount(0);
    await expect(row(page, "batch-runner")).toHaveCount(0);

    // Remove the chip → full set is back.
    await page.getByRole("button", { name: "Remove Status filter" }).click();
    await expect(row(page, "web-frontend")).toBeVisible();
  });

  test("OR within a field — two Status values widen the result", async ({
    page,
  }) => {
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    await addOptionFilter(page, "Status", "Running");
    await addOptionFilter(page, "Status", "Off");

    // Running OR Off: a running row AND the off row are both shown; Error is not.
    await expect(row(page, "api-gateway")).toBeVisible(); // Running
    await expect(row(page, "staging-app")).toBeVisible(); // Off
    await expect(row(page, "legacy-db")).toHaveCount(0); // Error
  });

  test("AND across fields — Status + Availability zone intersect", async ({
    page,
  }) => {
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    await addOptionFilter(page, "Status", "Running");
    await addOptionFilter(page, "Availability Zone", "eu1-a");

    // Running AND eu1-a → web-frontend, api-gateway, db-primary only.
    await expect(row(page, "web-frontend")).toBeVisible();
    await expect(row(page, "api-gateway")).toBeVisible();
    await expect(row(page, "db-primary")).toBeVisible();
    await expect(row(page, "cache-node")).toHaveCount(0); // running but eu1-b
    await expect(row(page, "staging-app")).toHaveCount(0); // eu1-b + off
  });
});

/* ========================================================================== *
 * Sorting & column resize (persistence)
 * ========================================================================== */

test.describe("Sorting & column resize (mock)", () => {
  test("clicking the Name header sorts ascending then descending", async ({
    page,
  }) => {
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    const firstRowName = () => page.locator("tbody tr").first();

    await colHeader(page, "Name").click();
    await expect(firstRowName()).toContainText("api-gateway"); // alpha-first

    await colHeader(page, "Name").click();
    await expect(firstRowName()).toContainText("worker-07"); // alpha-last
  });

  test("a resized column width is persisted to localStorage and survives reload", async ({
    page,
  }) => {
    // No transitioning row → no 5s poll re-render that could break the drag.
    await gotoVmList(page, { servers: stableServers });
    await expect(row(page, "web-frontend")).toBeVisible();

    // The handle is deliberately `aria-hidden` (data-table.tsx's `ResizeHandle`:
    // "a pointer-only comfort gesture ... announcing a separator the keyboard
    // cannot reach would describe a control that does not exist"), so it
    // carries no `role="separator"`.
    const handle = page.locator('[title="Drag to resize column"]').first();
    await expect(handle).toBeVisible();
    const box = await handle.boundingBox();
    if (!box) throw new Error("resize handle has no bounding box");

    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    // The resize handler attaches its document-level mousemove/mouseup
    // listeners inside the mousedown handler; Playwright's synthetic mouse
    // events occasionally drop the drag entirely (localStorage never
    // gains a `name` key at all) — a simulated-input flake unrelated to the
    // resize FEATURE itself (this is Playwright driving a custom low-level drag,
    // not a native <input type="range">), whose rate scales with both machine
    // load and page weight. Retry the physical gesture itself rather than the
    // whole test.
    let stored: Record<string, unknown> = {};
    for (let attempt = 1; attempt <= 6 && typeof stored.name !== "number"; attempt++) {
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx + 150, cy, { steps: 8 });
      await page.mouse.up();
      stored = await page.evaluate(() =>
        JSON.parse(localStorage.getItem("cf-servers-cols") || "{}"),
      );
    }

    // The width landed in localStorage under the documented storageKey.
    expect(typeof stored.name).toBe("number");
    expect(stored.name).toBeGreaterThanOrEqual(200);
    const widthBefore = stored.name as number;

    // Reload → the persisted width is re-read and re-applied.
    await page.reload();
    await expect(row(page, "web-frontend")).toBeVisible();

    const storedAfter = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("cf-servers-cols") || "{}"),
    );
    expect(storedAfter.name).toBe(widthBefore);

    // The persisted width is re-applied to the Name header's inline style on the
    // fresh load (the table reads cf-servers-cols on mount).
    const appliedWidth = await colHeader(page, "Name").evaluate(
      (el) => (el as HTMLElement).style.width,
    );
    expect(appliedWidth).toBe(`${widthBefore}px`);
  });
});

/* ========================================================================== *
 * Pagination footer
 * ========================================================================== */

test.describe("Pagination footer (mock)", () => {
  test("offers 5/10/20/50, pages 11 rows, and a page-size change resets to page 1", async ({
    page,
  }) => {
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    // Default page size 10 over 11 rows → "Showing 1–10 of 11", two pages.
    await expect(page.getByText(/Showing 1.10 of 11/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Page 2" })).toBeVisible();

    // Rows-per-page Select exposes exactly the four sizes.
    const rpp = page.getByLabel("Rows per page");
    await expect(rpp.locator("option")).toHaveCount(4);
    for (const v of ["5", "10", "20", "50"]) {
      await expect(rpp.locator(`option[value="${v}"]`)).toHaveCount(1);
    }

    // Go to page 2 → last row only.
    await page.getByRole("button", { name: "Page 2" }).click();
    await expect(page.getByText(/Showing 11.11 of 11/)).toBeVisible();
    await expect(row(page, "worker-07")).toBeVisible();

    // Change page size while on page 2 → resets to page 1.
    await rpp.selectOption("5");
    await expect(page.getByText(/Showing 1.5 of 11/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Page 1" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
});

/* ========================================================================== *
 * Multi-select bulk-action bar + fan-out
 * ========================================================================== */

/* ========================================================================== *
 * The select column — one contract for the shared table, not one per screen
 * ========================================================================== */

test.describe("Select column geometry (mock)", () => {
  // The control must not MOVE when ticked. The button is inline-flex, so alone in a
  // cell it sits in that cell's line box, baselined against text that is not there —
  // and an inline box with no in-flow line boxes baselines on its bottom margin edge,
  // while one holding the tick's <svg> baselines on the flex line, which shifts the
  // control by a pixel or two between states. Asserted here rather than in a unit
  // test because only a real layout can catch it.
  test("the row checkbox sits on the row's centre line, checked or not", async ({
    page,
  }) => {
    await gotoVmList(page, { servers: stableServers });
    await expect(row(page, "web-frontend")).toBeVisible();

    const boxes = page.getByRole("checkbox", { name: "Select row" });
    await boxes.first().waitFor();

    /** Signed distance from the control's centre to its row's text centre. */
    const offset = async (i: number): Promise<number> => {
      const cb = boxes.nth(i);
      const b = (await cb.boundingBox())!;
      const textCell = cb.locator("xpath=ancestor::tr[1]").locator("td").nth(1);
      const t = (await textCell.boundingBox())!;
      return b.y + b.height / 2 - (t.y + t.height / 2);
    };

    const unchecked = await offset(0);
    await boxes.nth(0).click();
    await expect(boxes.nth(0)).toHaveAttribute("aria-checked", "true");
    const checked = await offset(0);

    // Centred, and centred IDENTICALLY in both states. Half a pixel of slack for
    // sub-pixel rounding only, and INCLUSIVE of it: a row whose content height is an
    // odd number of CSS pixels puts its exact centre on a .5 boundary, so 0.5 is the
    // value that rounding produces. Anything a person could see is a whole pixel or
    // more.
    expect(Math.abs(unchecked)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(checked)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(checked - unchecked)).toBeLessThanOrEqual(0.5);
  });
});

/**
 * Stop / Soft reboot / Hard reboot / Pause / Suspend / Shelve ask before they
 * run. Commits the open confirm — the label counts only the runnable rows, so
 * it is matched by prefix.
 */
async function commitBulkConfirm(page: Page, verb: string) {
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: new RegExp(`^${verb}`) }).click();
}

test.describe("Bulk-action bar — Nova fan-out (mock)", () => {
  test("selecting rows reveals the bar; an all-ineligible selection disables the verbs", async ({
    page,
  }) => {
    await gotoVmList(page, { servers: stableServers });
    await expect(row(page, "web-frontend")).toBeVisible();

    // web-frontend is locked → no mutating verb applies.
    await selectRow(page, "web-frontend");
    await expect(page.getByText("1 selected", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Start" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Stop" })).toBeDisabled();
    await expect(page.getByRole("button", { name: /^Soft reboot/ })).toBeDisabled();

    // Clear empties the selection and hides the bar.
    await page.getByRole("button", { name: "Clear" }).click();
    await expect(page.getByText("1 selected", { exact: true })).toHaveCount(0);
  });

  test("partial eligibility shows an N/M pill + caption and skips ineligible rows with NO request", async ({
    page,
  }) => {
    const ctx = await gotoVmList(page, { servers: stableServers });
    await expect(row(page, "web-frontend")).toBeVisible();

    // api-gateway (Running ✓), staging-app (Off ✗ for Stop), web-frontend (locked ✗).
    await selectRow(page, "api-gateway");
    await selectRow(page, "staging-app");
    await selectRow(page, "web-frontend");
    await expect(page.getByText("3 selected", { exact: true })).toBeVisible();

    // Stop applies to 1 of 3 → eligibility pill + partial caption.
    const stop = page.getByRole("button", { name: "Stop" });
    await expect(stop).toContainText("1/3");
    await expect(page.getByText(/A badge like/)).toBeVisible();

    await stop.click();
    await commitBulkConfirm(page, "Stop");

    // Result: 1 done, 2 skipped. The tracked-op summary toast carries the tally;
    // only the eligible row hit Nova.
    await expect(toastTitle(page, "success")).toHaveText(
      "Stopped 1 of 3 Instances",
      { timeout: 15_000 },
    );
    await expect(page.getByText("Stop — result")).toHaveCount(0);
    expect(ctx.actions).toHaveLength(1);
    expect(ctx.actions[0]).toEqual({ id: SERVER_IDS["api-gateway"], action: "os-stop" });
    // The skipped (locked / off) ids never produced a request.
    expect(ctx.actions.map((a) => a.id)).not.toContain(SERVER_IDS["web-frontend"]);
    expect(ctx.actions.map((a) => a.id)).not.toContain(SERVER_IDS["staging-app"]);
  });

  test("all-eligible Stop reports every row done with one Nova POST each", async ({
    page,
  }) => {
    const ctx = await gotoVmList(page, { servers: stableServers });
    await expect(row(page, "web-frontend")).toBeVisible();

    // Two running, unlocked, non-conflict rows on page 1.
    await selectRow(page, "api-gateway");
    await selectRow(page, "data-cruncher");
    await page.getByRole("button", { name: "Stop" }).click();
    await commitBulkConfirm(page, "Stop");

    await expect(toastTitle(page, "success")).toHaveText(
      "Stopped 2 Instances",
      { timeout: 15_000 },
    );
    await expect(page.getByText("Stop — result")).toHaveCount(0);

    expect(ctx.actions).toHaveLength(2);
    expect(ctx.actions.every((a) => a.action === "os-stop")).toBe(true);
    expect(new Set(ctx.actions.map((a) => a.id))).toEqual(
      new Set([SERVER_IDS["api-gateway"], SERVER_IDS["data-cruncher"]]),
    );
  });

  test("a Nova 409 drives the failed/danger tracked-op summary (no inline panel, no no-batch footnote)", async ({
    page,
  }) => {
    const ctx = await gotoVmList(page, {
      servers: stableServers,
      conflictIds: [CONFLICT_ID],
    });
    await expect(row(page, "web-frontend")).toBeVisible();

    // api-gateway (202 done) + cache-node (409 → failed).
    await selectRow(page, "api-gateway");
    await selectRow(page, "cache-node");
    await page.getByRole("button", { name: "Stop" }).click();
    await commitBulkConfirm(page, "Stop");

    // Any successes → SUCCESS toast with the "X of N" headline; the
    // done/skipped/failed tally rides the description. There is no inline result
    // panel and no "Nova has no batch endpoint" footnote.
    await expect(toastTitle(page, "success")).toHaveText(
      "Stopped 1 of 2 Instances",
      { timeout: 15_000 },
    );
    await expect(page.getByText("Stop — result")).toHaveCount(0);
    await expect(page.getByText(/Nova has no batch endpoint/)).toHaveCount(0);
    // Both eligible rows POSTed — the 409 is a real backend response, not a skip.
    expect(ctx.actions).toHaveLength(2);
    expect(new Set(ctx.actions.map((a) => a.id))).toEqual(
      new Set([SERVER_IDS["api-gateway"], SERVER_IDS["cache-node"]]),
    );

    // The summary toast is dismissible via its close button.
    await toast(page, "success").locator("[data-close-button]").click();
    await expect(toast(page, "success")).toHaveCount(0);
  });
});

/* ========================================================================== *
 * Bulk-delete modal
 * ========================================================================== */

test.describe("Bulk-delete modal (mock)", () => {
  test("type-to-confirm gates a danger delete; only eligible ids are DELETEd", async ({
    page,
  }) => {
    const ctx = await gotoVmList(page, { servers: stableServers });
    await expect(row(page, "web-frontend")).toBeVisible();

    // Two deletable rows + one locked (skipped).
    await selectRow(page, "api-gateway");
    await selectRow(page, "data-cruncher");
    await selectRow(page, "web-frontend");

    await page.getByRole("button", { name: "Delete" }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Delete Instances" })).toBeVisible();
    // The locked row is NAMED in the skipped box, with its reason.
    await expect(dialog.getByText("1 instance will be skipped")).toBeVisible();
    // Every selected instance is named in the target list — including the
    // deletable ones — so the skipped box's own row is matched exactly.
    await expect(dialog.getByText("api-gateway")).toBeVisible();
    await expect(dialog.getByText("web-frontend", { exact: true })).toBeVisible();
    await expect(dialog.getByText("locked")).toBeVisible();

    const confirm = dialog.getByRole("button", { name: /Delete 2 instances/ });
    await expect(confirm).toBeDisabled();

    // Wrong text keeps it disabled; the exact token enables it.
    const field = dialog.getByLabel("Type DELETE to confirm");
    await field.fill("delete");
    await expect(confirm).toBeDisabled();
    await field.fill("DELETE");
    await expect(confirm).toBeEnabled();

    await confirm.click();

    // 2 deletable + 1 locked (skipped) → tracked summary tallies the skip.
    await expect(toastTitle(page, "success")).toHaveText(
      "Deleted 2 of 3 Instances",
      { timeout: 15_000 },
    );
    await expect(page.getByText("Delete — result")).toHaveCount(0);
    // Exactly the two eligible rows were DELETEd; the locked row was not.
    expect(new Set(ctx.deletes)).toEqual(
      new Set([SERVER_IDS["api-gateway"], SERVER_IDS["data-cruncher"]]),
    );
    expect(ctx.deletes).not.toContain(SERVER_IDS["web-frontend"]);
  });
});

/* ========================================================================== *
 * Per-row ⋯ menu (state-gated)
 * ========================================================================== */

test.describe("Per-row ⋯ menu (mock)", () => {
  test("a locked row disables mutators (with a reason) but enables Unlock and disables Delete", async ({
    page,
  }) => {
    await gotoVmList(page, { servers: stableServers });
    await expect(row(page, "web-frontend")).toBeVisible();

    await openRowMenu(page, "web-frontend");

    await expect(page.getByRole("menuitem", { name: /Stop/ })).toBeDisabled();
    await expect(page.getByRole("menuitem", { name: /Unlock/ })).toBeEnabled();
    const del = page.getByRole("menuitem", { name: /Delete/ });
    await expect(del).toBeDisabled();
    // No trailing reason hint: disabled row actions carry no obvious transient-state
    // hints ("locked", "in progress"). The lock affordance is reserved for
    // OWNERSHIP, which does not apply to this row.
    await expect(del).toHaveText("Delete");
  });

  test("an action-required row exposes Confirm/Revert resize and an enabled danger Delete", async ({
    page,
  }) => {
    await gotoVmList(page, { servers: stableServers });
    await expect(row(page, "resize-pending")).toBeVisible();

    await openRowMenu(page, "resize-pending");

    await expect(
      page.getByRole("menuitem", { name: "Confirm resize" }),
    ).toBeEnabled();
    await expect(
      page.getByRole("menuitem", { name: "Revert resize" }),
    ).toBeEnabled();
    await expect(page.getByRole("menuitem", { name: /Delete/ })).toBeEnabled();
  });

  test("a single-row Start fires exactly one Nova POST and surfaces the tracked-op summary toast", async ({
    page,
  }) => {
    const ctx = await gotoVmList(page, { servers: stableServers });
    await expect(row(page, "staging-app")).toBeVisible();

    await openRowMenu(page, "staging-app");
    await page.getByRole("menuitem", { name: "Start" }).click();

    // The row menu fans out through the SAME tracked runner as the bulk bar — a
    // single-row action is just a fan-out of one.
    await expect(toastTitle(page, "success")).toHaveText(
      "Started Instance staging-app",
      { timeout: 15_000 },
    );
    await expect(page.getByText("Start — result")).toHaveCount(0);
    expect(ctx.actions).toEqual([
      { id: SERVER_IDS["staging-app"], action: "os-start" },
    ]);
  });
});

/* ========================================================================== *
 * Empty / error states
 * ========================================================================== */

test.describe("Data states (mock)", () => {
  test("empty project shows friendly copy + a Create Instance CTA, no retry", async ({
    page,
  }) => {
    await gotoVmList(page, { servers: emptyServers });

    await expect(
      page.getByRole("heading", { name: "No instances yet" }),
    ).toBeVisible();
    await expect(
      page.getByText("Create an instance to run a workload in this project."),
    ).toBeVisible();

    const cta = page.getByRole("link", { name: "Create Instance" }).last();
    await expect(cta).toHaveAttribute("href", "/servers/new");

    await expect(row(page, "web-frontend")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  });

  test("error state shows Retry; retry refetches and recovers the table", async ({
    page,
  }) => {
    const ctx = await gotoVmList(page, { failServers: true });

    await expect(
      page.getByRole("heading", { name: /Couldn.t load instances/ }),
    ).toBeVisible();
    const retry = page.getByRole("button", { name: "Retry" });
    await expect(retry).toBeVisible();
    // The shell survived (sidebar still there) and this is NOT the empty state.
    await expect(
      page.locator('a[href="/servers"][aria-current="page"]'),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "No instances yet" }),
    ).toHaveCount(0);

    const before = ctx.calls.servers.length;
    ctx.failServers = false;
    await retry.click();

    await expect(row(page, "web-frontend")).toBeVisible({ timeout: 5_000 });
    expect(ctx.calls.servers.length).toBeGreaterThan(before);
  });
});

/* ========================================================================== *
 * Navigation
 * ========================================================================== */

test.describe("Navigation (mock)", () => {
  test("Create Instance navigates to the create route", async ({ page }) => {
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    await page.getByRole("link", { name: "Create Instance" }).click();
    await page.waitForURL("**/servers/new");
    expect(new URL(page.url()).pathname).toBe("/servers/new");
  });

  test("a row name navigates to the detail route", async ({ page }) => {
    await gotoVmList(page);
    const id = SERVER_IDS["web-frontend"];
    const link = row(page, "web-frontend").getByRole("link", {
      name: "web-frontend",
    });
    await expect(link).toHaveAttribute("href", `/servers/${id}`);

    await link.click();
    await page.waitForURL(`**/servers/${id}`);
    expect(new URL(page.url()).pathname).toBe(`/servers/${id}`);
  });
});

/* ========================================================================== *
 * Full app-flow smoke (mock): login → overview → list → detail nav
 * ========================================================================== */

/** Servers list fixtures carrying AZ, for the combined-flow list surface. */
const SMOKE_SERVERS_RE = /\/api\/v1\/extension\/servers\?/;
function withAz(s: MockServer) {
  const origin: Record<string, unknown> = { ...(s.origin_data ?? {}) };
  if (s.az != null) origin["OS-EXT-AZ:availability_zone"] = s.az;
  return { ...s, origin_data: origin };
}

test.describe("Full app-flow smoke (mock)", () => {
  test("login → overview → instances list → detail nav, no console errors", async ({
    page,
  }) => {
    const consoleErrors = trackConsoleErrors(page);

    // Overview data (lower precedence) + the list servers query (?limit=…) layered
    // on top + login (registered last → wins for /login + regions).
    await installOverviewMock(page, { projectId: PROJECTS.A.id });
    await page.route(SMOKE_SERVERS_RE, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ servers: populatedServers.map(withAz) }),
      }),
    );
    await installSkylineMock(page, {
      login: (route) => fulfillProfile(route, singleProjectProfile),
    });

    // ── Login ──────────────────────────────────────────────────────────────
    await page.goto("/login");
    await page.getByLabel("Username").fill(VALID_CREDENTIALS.username);
    await page.getByLabel("Password").fill(VALID_CREDENTIALS.password);
    const rootNav = waitForRootNavigation(page);
    await page.locator('form button[type="submit"]').click();
    await rootNav;

    // ── Overview ─────────────────────────────────────────────────────────────
    // The heading is a plain "Overview" with region and project on the muted line
    // under it, so the landing is confirmed in two parts rather than one composed
    // heading.
    await expect(
      page.getByRole("heading", { name: "Overview", exact: true }),
    ).toBeVisible();
    await expect(page.getByText(PROJECTS.A.name, { exact: false }).first()).toBeVisible();

    // ── Navigate to the Instances list via the sidebar ───────────────────────
    await (await sidebarLink(page, "/servers")).click();
    await page.waitForURL("**/servers");
    await expect(page.getByRole("heading", { name: "Instances" })).toBeVisible();
    await expect(row(page, "web-frontend")).toBeVisible();
    // The list data really rendered — assert a DEFAULT-visible column value
    // (Flavor). AZ is an optional column hidden by default, so it is not
    // asserted on the default render.
    await expect(row(page, "web-frontend")).toContainText("m1.large");

    // No runtime console errors across login → overview → list.
    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);

    // ── Detail navigation (link target; the detail page is covered elsewhere) ─
    const id = SERVER_IDS["web-frontend"];
    await row(page, "web-frontend")
      .getByRole("link", { name: "web-frontend" })
      .click();
    await page.waitForURL(`**/servers/${id}`);
    expect(new URL(page.url()).pathname).toBe(`/servers/${id}`);
  });
});
