/**
 * Load Balancers (Octavia) LIST E2E flows (Playwright) for the `/load-balancers` screen
 * (`LoadBalancerListView.tsx`).
 *
 * The Name column links to the detail screen (`/load-balancers/[id]`); full detail-page coverage
 * (tree, PENDING_* locking, admin failover, OVN degradation, ownership gate, data states) lives in
 * `load-balancers-detail.spec.ts` and is not duplicated here. The header and empty-state CTAs both
 * route to the create screen (`/load-balancers/new`); full create-flow coverage (single-chain
 * wizard, Amphora/OVN reshape, nested POST body, detached tracked-op toast, validation gates)
 * lives in `load-balancers-create.spec.ts`.
 *
 * The load-bearing surfaces on this list screen:
 *   1. Happy-path entry → rendered/filterable/sortable list, 6 default columns,
 *      Name links to the detail page, header Create CTA → /load-balancers/new.
 *   2. The dual-status chip MATRIX (operating × provisioning, independent
 *      axes) — NO_MONITOR/DRAINING/OFFLINE are neutral (never error/warning),
 *      DEGRADED is warning (never error), ACTIVE is success, each PENDING_*
 *      keeps its own verb (Creating/Updating/Deleting), ERROR/ERROR is red on
 *      BOTH columns.
 *   3. PENDING_* action-lock — row kebab Delete disabled+hinted; excluded from
 *      bulk eligibility (not merely warned); no toolbar polling cue.
 *   4. Facets (Name free-text, Operating status, Provisioning status —
 *      PENDING_* collapse to one "In progress" option, Provider dynamic).
 *   5. VIP copy affordance.
 *   6. Single delete: type-the-NAME confirm gate, cascade=true DELETE,
 *      tracked toast.
 *   7. Bulk delete: type-the-word-DELETE confirm gate, PENDING_* exclusion
 *      from the eligible/confirmed set, partial-success accounting.
 *   8. Data states: loading, empty, error (friendly retry line), catalog-missing (a DISTINCT
 *      precondition failure from empty/error), empty-filtered, 401 → session-expiry redirect
 *      (never a list error card).
 *
 * Coverage map:
 *   A. Entry + render ................................................. describe A
 *   B. Dual-status chip matrix ......................................... describe B
 *   C. PENDING_* action-lock + absent polling cue ..................... describe C
 *   D. Facets (enum + free-text) ....................................... describe D
 *   E. Single delete (type-name gate, cascade=true) .................... describe E
 *   F. Bulk delete (type-DELETE gate, PENDING exclusion, partial) ....... describe F
 *   G. Data states (loading/empty/error/catalog-missing/empty-filtered/401) describe G
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installLoadBalancersMock,
  oneActiveLoadBalancer,
  LB_IDS,
  LB_NAME,
  OCTAVIA_FAULTS,
  type LbMockCtx,
  type LbMockInit,
} from "./fixtures/mock-load-balancers";
import { sidebarLink } from "./fixtures/sidebar";

const LB_LIST = "/load-balancers";

// A taller viewport keeps the row kebab + popovers + dialog inside the viewport.
test.use({ viewport: { width: 1440, height: 1400 } });

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function gotoList(page: Page, init: LbMockInit = {}): Promise<LbMockCtx> {
  const ctx = await installLoadBalancersMock(page, init);
  await page.goto(LB_LIST);
  return ctx;
}

/** A data row located by its (unique) load balancer name. */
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

function dialog(page: Page) {
  return page.getByRole("dialog");
}

/* sonner toast hooks — every tracked toast renders through sonner. */
function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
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
async function applyEnumFilter(page: Page, field: string, valueLabel: string) {
  await filterInput(page).click();
  const panel = filterPanel(page);
  await expect(panel).toBeVisible();
  await panel.getByRole("option", { name: new RegExp(`^${field}\\b`) }).first().click();
  await panel.getByRole("option", { name: valueLabel, exact: true }).first().click();
}


/* ========================================================================== *
 * A. ENTRY + RENDER — nav → rows + count + 6 default columns + links + CTA   *
 * ========================================================================== */

test.describe("Load Balancers — entry + render (mock)", () => {
  test("authenticated → sidebar nav → rows + count + default columns; no console errors", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await installLoadBalancersMock(page);
    await page.goto("/");

    const navLink = await sidebarLink(page, "/load-balancers");
    await expect(navLink).toBeVisible();
    await expect(navLink).toContainText("Load Balancers");
    await navLink.click();

    await page.waitForURL("**/load-balancers");
    await expect(page.getByRole("heading", { name: "Load Balancers", exact: true })).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("10");

    // The 6 DEFAULT-visible columns (Name/Operating/Provisioning locked).
    for (const header of ["Name", "Operating Status", "Provisioning Status", "VIP Address", "Provider", "Created"]) {
      await expect(page.getByRole("columnheader", { name: new RegExp("^" + header) })).toBeVisible();
    }
    // Optional (off-by-default) columns are NOT shown until toggled.
    for (const header of ["Listeners", "Pools", "Availability Zone"]) {
      await expect(page.getByRole("columnheader", { name: new RegExp("^" + header) })).toHaveCount(0);
    }

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("Name cell is a real link to /load-balancers/[id] (detail-page coverage lives in load-balancers-detail.spec.ts)", async ({
    page,
  }) => {
    await gotoList(page);
    const nameLink = row(page, LB_NAME[LB_IDS.online]).getByRole("link", {
      name: LB_NAME[LB_IDS.online],
    });
    await expect(nameLink).toBeVisible();
    await expect(nameLink).toHaveAttribute("href", `/load-balancers/${LB_IDS.online}`);
  });

  test("header 'Create Load Balancer' CTA routes to /load-balancers/new (create-flow coverage lives in load-balancers-create.spec.ts)", async ({
    page,
  }) => {
    await gotoList(page);
    const cta = page.getByRole("link", { name: "Create Load Balancer" });
    await expect(cta).toBeVisible();
    await expect(cta).toHaveAttribute("href", "/load-balancers/new");
  });

  test("row kebab offers View details AND Delete; View details navigates to /load-balancers/[id]", async ({
    page,
  }) => {
    await gotoList(page);
    const menu = await openKebab(page, LB_NAME[LB_IDS.online]);
    await expect(menu.getByRole("menuitem", { name: "View details" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Delete" })).toBeVisible();

    await menu.getByRole("menuitem", { name: "View details" }).click();
    await page.waitForURL(`**/load-balancers/${LB_IDS.online}`);
  });

  test("VIP address cell is copyable — writes the full address to the clipboard and toasts", async ({
    page,
  }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await gotoList(page);

    const targetRow = row(page, LB_NAME[LB_IDS.online]);
    await expect(targetRow.getByText("10.0.4.40")).toBeVisible();
    await targetRow.getByRole("button", { name: "Copy VIP address" }).click();

    await expect(successToast(page, "Copied VIP address")).toBeVisible();
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toBe("10.0.4.40");
  });
});

function successToast(page: Page, text: string) {
  return page.locator('[data-sonner-toast][data-type="success"]').filter({ hasText: text });
}

/* ========================================================================== *
 * B. DUAL-STATUS CHIP MATRIX — operating × provisioning, independent axes     *
 * ========================================================================== */

test.describe("Load Balancers — dual-status chip matrix (mock)", () => {
  test("operating status: ONLINE=success, DEGRADED=warning (not error), DRAINING/NO_MONITOR/OFFLINE=neutral (never error/warning), ERROR=error", async ({
    page,
  }) => {
    await gotoList(page);

    const online = row(page, LB_NAME[LB_IDS.online]);
    await expect(online.getByText("Online", { exact: true })).toBeVisible();
    await expect(online.locator('[class*="dotSuccess"]').first()).toBeVisible();

    const degraded = row(page, LB_NAME[LB_IDS.degraded]);
    await expect(degraded.getByText("Degraded", { exact: true })).toBeVisible();
    await expect(degraded.locator('[class*="dotWarning"]').first()).toBeVisible();
    await expect(degraded.locator('[class*="dotError"]')).toHaveCount(0);

    const draining = row(page, LB_NAME[LB_IDS.draining]);
    await expect(draining.getByText("Draining", { exact: true })).toBeVisible();
    await expect(draining.locator('[class*="dotError"]')).toHaveCount(0);
    await expect(draining.locator('[class*="dotWarning"]')).toHaveCount(0);

    // NO_MONITOR is a routine "no health check configured"
    // state, never an error, even though it sounds alarming.
    const noMonitor = row(page, LB_NAME[LB_IDS.noMonitor]);
    await expect(noMonitor.getByText("No monitor", { exact: true })).toBeVisible();
    await expect(noMonitor.locator('[class*="dotError"]')).toHaveCount(0);
    await expect(noMonitor.locator('[class*="dotWarning"]')).toHaveCount(0);

    const offline = row(page, LB_NAME[LB_IDS.offline]);
    await expect(offline.getByText("Offline", { exact: true })).toBeVisible();
    await expect(offline.locator('[class*="dotError"]')).toHaveCount(0);
  });

  test("provisioning status: ACTIVE=success (not neutral), each PENDING_* keeps its own verb, ERROR/ERROR is red on BOTH columns", async ({
    page,
  }) => {
    await gotoList(page);

    const online = row(page, LB_NAME[LB_IDS.online]);
    await expect(online.getByText("Active", { exact: true })).toBeVisible();
    // Two independent success dots: Operating "Online" + Provisioning "Active".
    await expect(online.locator('[class*="dotSuccess"]')).toHaveCount(2);

    // Distinct verb labels — never a generic "Working" bucket word. The
    // "progress" chip kind always appends its own trailing ellipsis.
    await expect(row(page, LB_NAME[LB_IDS.pendingCreate]).getByText("Creating…", { exact: true })).toBeVisible();
    await expect(row(page, LB_NAME[LB_IDS.pendingUpdate]).getByText("Updating…", { exact: true })).toBeVisible();
    await expect(row(page, LB_NAME[LB_IDS.pendingDelete]).getByText("Deleting…", { exact: true })).toBeVisible();

    // The ERROR/ERROR row: BOTH columns render red, and BOTH read "Error".
    const errorRow = row(page, LB_NAME[LB_IDS.errorBoth]);
    await expect(errorRow.getByText("Error", { exact: true })).toHaveCount(2);
    await expect(errorRow.locator('[class*="dotError"]')).toHaveCount(2);
  });
});

/* ========================================================================== *
 * C. PENDING_* ACTION-LOCK — row kebab disabled+hinted; no polling cue        *
 * ========================================================================== */

test.describe("Load Balancers — PENDING_* action-lock (mock)", () => {
  test("a PENDING_UPDATE row's kebab Delete is DISABLED, label only, and keeps the TRASH glyph (owned — never the ownership padlock)", async ({
    page,
  }) => {
    await gotoList(page);
    const menu = await openKebab(page, LB_NAME[LB_IDS.pendingUpdate]);
    const del = menu.getByRole("menuitem", { name: "Delete" });
    await expect(del).toBeDisabled();
    // A PENDING_* lock is an obvious transient state — the greyed item carries
    // no trailing reason hint (sibling lists do the same).
    await expect(del).not.toContainText("update in progress");
    await expect(del).not.toContainText("operation in progress");
    // The caller owns this LB (mock rows carry no foreign project_id), so a
    // mid-operation row keeps the trash glyph — the padlock is for OWNERSHIP
    // only (`LbDeleteGlyph` in load-balancer-config.tsx), never a transient state.
    // Assert the glyph by its path signature: trash present, lock absent.
    await expect(del.locator('svg path[d^="M14.74 9"]')).toBeVisible();
    await expect(del.locator('svg path[d^="M16.5 10.5V6.75"]')).toHaveCount(0);
  });

  // A PENDING_* row reports exactly what Octavia reports, however long it has
  // been running: the spinner and the state verb, and a greyed Delete with no
  // reason. The product never times a transition and never annotates a status
  // from a clock.
  test("a PENDING_* row is the spinner and the verb, with no elapsed-time note", async ({
    page,
  }) => {
    await gotoList(page);
    const fresh = row(page, LB_NAME[LB_IDS.pendingUpdate]);
    await expect(fresh.getByText("Updating…", { exact: true })).toBeVisible();
    await expect(fresh.locator('[class*="dotWarning"]')).toHaveCount(0);

    const menu = await openKebab(page, LB_NAME[LB_IDS.pendingUpdate]);
    await expect(menu.getByRole("menuitem", { name: "Delete" })).not.toContainText(
      "an administrator may need to look",
    );
  });

  test("an ACTIVE row's kebab Delete is enabled (not action-locked)", async ({ page }) => {
    await gotoList(page);
    const menu = await openKebab(page, LB_NAME[LB_IDS.online]);
    await expect(menu.getByRole("menuitem", { name: "Delete" })).toBeEnabled();
  });

  // The toolbar shows no state-dependent "Polling · N updating" cue. PENDING_* rows
  // still lock their actions and still drive the refetch — this asserts the CUE is
  // absent, not the polling.
  test("no polling cue in the toolbar, with rows mid-operation and with Auto on", async ({
    page,
  }) => {
    await gotoList(page); // 3 PENDING_* rows seeded (create/update/delete)
    await expect(page.getByText(/updating/)).toHaveCount(0);
    await expect(page.getByText(/Polling/)).toHaveCount(0);

    await page.getByRole("tablist", { name: "Auto-refresh interval" }).getByRole("tab", { name: "30s" }).click();

    await expect(page.getByText(/updating/)).toHaveCount(0);
    await expect(page.getByText(/Polling/)).toHaveCount(0);
    // The rows themselves still report their PENDING_* lifecycle.
    await expect(page.getByText("Working").first()).toBeVisible();
  });
});

/* ========================================================================== *
 * D. FACETS — Name free-text, Operating status, Provisioning status           *
 *    (PENDING_* collapse to "In progress"), Provider (dynamic)                *
 * ========================================================================== */

test.describe("Load Balancers — facets (mock)", () => {
  test("free-text Name filter narrows to the matching row", async ({ page }) => {
    await gotoList(page);
    await expect(toolbarCount(page)).toHaveText("10");

    await addFreeFilter(page, "Name", LB_NAME[LB_IDS.errorBoth]);

    await expect(toolbarCount(page)).toHaveText("1");
    await expect(row(page, LB_NAME[LB_IDS.errorBoth])).toBeVisible();
    await expect(row(page, LB_NAME[LB_IDS.online])).toHaveCount(0);
  });

  test("Operating status = No monitor → isolates the NO_MONITOR row only", async ({ page }) => {
    await gotoList(page);
    await applyEnumFilter(page, "Operating Status", "No monitor");
    await expect(toolbarCount(page)).toHaveText("1");
    await expect(row(page, LB_NAME[LB_IDS.noMonitor])).toBeVisible();
  });

  test("Provisioning status = In progress → collapses ALL THREE PENDING_* rows into one option", async ({
    page,
  }) => {
    await gotoList(page);
    await applyEnumFilter(page, "Provisioning Status", "In progress");
    await expect(toolbarCount(page)).toHaveText("3");
    await expect(row(page, LB_NAME[LB_IDS.pendingCreate])).toBeVisible();
    await expect(row(page, LB_NAME[LB_IDS.pendingUpdate])).toBeVisible();
    await expect(row(page, LB_NAME[LB_IDS.pendingDelete])).toBeVisible();
    await expect(row(page, LB_NAME[LB_IDS.online])).toHaveCount(0);
  });

  test("Provider is a DYNAMIC facet — filtering to 'ovn' isolates the one ovn-provisioned row", async ({
    page,
  }) => {
    await gotoList(page);
    await applyEnumFilter(page, "Provider", "ovn");
    await expect(toolbarCount(page)).toHaveText("1");
    await expect(row(page, LB_NAME[LB_IDS.ovn])).toBeVisible();
  });
});

/* ========================================================================== *
 * E. SINGLE DELETE — type-the-NAME confirm gate, cascade=true DELETE          *
 * ========================================================================== */

test.describe("Load Balancers — single delete (mock)", () => {
  test("kebab Delete → confirm gated until the LOAD BALANCER'S NAME is typed exactly; DELETE carries cascade=true", async ({
    page,
  }) => {
    const ctx = await gotoList(page, { lbs: oneActiveLoadBalancer() });
    const name = LB_NAME[LB_IDS.online];

    const menu = await openKebab(page, name);
    await menu.getByRole("menuitem", { name: "Delete" }).click();

    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole("heading", { name: "Delete Load Balancer" })).toBeVisible();
    await expect(dlg.getByText(/Cascades its listeners, pools, members, and health monitors/)).toBeVisible();

    const confirmBtn = dlg.getByRole("button", { name: "Delete", exact: true });
    await expect(confirmBtn).toBeDisabled();

    // A near-miss (wrong case) keeps it gated.
    await dlg.getByLabel(`Type ${name} to confirm`).fill(name.toUpperCase());
    await expect(confirmBtn).toBeDisabled();

    await dlg.getByLabel(`Type ${name} to confirm`).fill(name);
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    await expect(toastTitle(page, "success")).toContainText(`Load Balancer “${name}” is being deleted`);
    expect(ctx.calls.deletes).toHaveLength(1);
    expect(ctx.calls.deletes[0]).toMatchObject({ id: LB_IDS.online, cascade: true });
  });

  test("delete a row whose confirm-typed name has a mismatched value (a different LB's name) never enables the button", async ({
    page,
  }) => {
    await gotoList(page);
    const menu = await openKebab(page, LB_NAME[LB_IDS.online]);
    await menu.getByRole("menuitem", { name: "Delete" }).click();
    const dlg = dialog(page);

    // Typing a DIFFERENT load balancer's name (not this row's) must not gate-pass.
    await dlg.getByLabel(`Type ${LB_NAME[LB_IDS.online]} to confirm`).fill(LB_NAME[LB_IDS.degraded]);
    await expect(dlg.getByRole("button", { name: "Delete", exact: true })).toBeDisabled();
  });

  test("Octavia 404 on delete (already gone) → error toast surfaces the fault; row is untouched by the client", async ({
    page,
  }) => {
    const name = LB_NAME[LB_IDS.errorBoth];
    const ctx = await gotoList(page, {
      fail: { deleteFaults: new Map([[LB_IDS.errorBoth, OCTAVIA_FAULTS.deleteNotFound]]) },
    });

    const menu = await openKebab(page, name);
    await menu.getByRole("menuitem", { name: "Delete" }).click();
    const dlg = dialog(page);
    await dlg.getByLabel(`Type ${name} to confirm`).fill(name);
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toastTitle(page, "error")).toContainText(`Failed to delete Load Balancer ${name}`);
    expect(ctx.calls.deletes[0]).toMatchObject({ id: LB_IDS.errorBoth, cascade: true });
    // The row was never removed from the client's cache (the mutation failed).
    await expect(row(page, name)).toBeVisible();
  });
});

/* ========================================================================== *
 * F. BULK DELETE — type-DELETE gate, PENDING_* exclusion, partial success     *
 * ========================================================================== */

test.describe("Load Balancers — bulk delete (mock)", () => {
  test("select ACTIVE + PENDING mixed → bar shows the X/Y count pill; dialog names the PENDING row as skipped, not silently", async ({
    page,
  }) => {
    const ctx = await gotoList(page);

    await selectRow(page, LB_NAME[LB_IDS.online]); // eligible
    await selectRow(page, LB_NAME[LB_IDS.degraded]); // eligible
    await selectRow(page, LB_NAME[LB_IDS.pendingUpdate]); // PENDING — excluded

    await expect(page.getByText("3 selected")).toBeVisible();
    // The selection-bar button carries the "2/3" eligibility count pill next
    // to "Delete" — matching every sibling list controller (networks, ports,
    // routers, images, servers, volumes, security-groups) — plus the same
    // ratio in its ReasonTooltip.
    const barDelete = page.getByRole("button", { name: "Delete 2/3" });
    await expect(barDelete).toBeVisible();
    await expect(barDelete).toBeEnabled();
    // "or locked": Delete is gated on ownership, so the skipped rest can be
    // excluded for being locked, not only for being mid-operation.
    await barDelete.hover();
    await expect(page.getByRole("tooltip")).toHaveText(
      "Deletes 2 of 3. The rest are working or locked.",
    );
    await barDelete.click();

    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole("heading", { name: "Delete Load Balancers" })).toBeVisible();
    // Every selected target is named in the bulk body line, including the
    // PENDING one — it is disclosed in the skipped box below, with its own
    // reason, never silently dropped from the dialog entirely.
    await expect(dlg.getByText(LB_NAME[LB_IDS.online])).toBeVisible();
    await expect(dlg.getByText(LB_NAME[LB_IDS.degraded])).toBeVisible();
    await expect(dlg.getByText("1 load balancer will be skipped")).toBeVisible();
    await expect(dlg.getByText(LB_NAME[LB_IDS.pendingUpdate]).first()).toBeVisible();
    await expect(dlg.getByText("still updating")).toBeVisible();

    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dlg.getByRole("button", { name: "Delete 2 load balancers", exact: true }).click();

    await expect(toastTitle(page, "success")).toContainText("2 Load Balancers are being deleted");
    // Exactly the 2 eligible ids were sent — the PENDING row was NEVER issued a DELETE.
    expect(ctx.calls.deletes.map((d) => d.id)).toEqual(
      expect.arrayContaining([LB_IDS.online, LB_IDS.degraded]),
    );
    expect(ctx.calls.deletes.map((d) => d.id)).not.toContain(LB_IDS.pendingUpdate);
    expect(ctx.calls.deletes.every((d) => d.cascade)).toBe(true);
  });

  test("selecting ONLY PENDING_* rows disables the bulk Delete with the 409-lock reason", async ({
    page,
  }) => {
    await gotoList(page);
    await selectRow(page, LB_NAME[LB_IDS.pendingCreate]);
    await selectRow(page, LB_NAME[LB_IDS.pendingUpdate]);

    const barDelete = page.getByRole("button", { name: /^Delete$/ });
    await expect(barDelete).toBeDisabled();
    // The bulk bar's empty-eligible reason is the generic cross-screen wording
    // shared by every sibling ListView. It cannot claim "all in progress"
    // because ownership locks can also empty the eligible set.
    await barDelete.hover();
    await expect(page.getByRole("tooltip")).toHaveText(
      "None of your selected load balancers can be deleted right now",
    );
  });

  test("bulk confirm is gated on the LITERAL word DELETE — a load balancer's name does not satisfy it", async ({
    page,
  }) => {
    await gotoList(page);
    await selectRow(page, LB_NAME[LB_IDS.online]);
    await selectRow(page, LB_NAME[LB_IDS.ovn]);

    await page.getByRole("button", { name: "Delete", exact: true }).click();
    const dlg = dialog(page);
    const confirmBtn = dlg.getByRole("button", { name: "Delete 2 load balancers", exact: true });

    await dlg.getByLabel("Type DELETE to confirm").fill(LB_NAME[LB_IDS.online]);
    await expect(confirmBtn).toBeDisabled();

    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await expect(confirmBtn).toBeEnabled();
  });

  test("partial success — one 202, one 409 (raced into PENDING) → '1 of 2 Load Balancers are being deleted'; failed row survives", async ({
    page,
  }) => {
    const ctx = await gotoList(page, {
      fail: { deleteFaults: new Map([[LB_IDS.degraded, OCTAVIA_FAULTS.stillProvisioning]]) },
    });

    await selectRow(page, LB_NAME[LB_IDS.online]); // will succeed (202)
    await selectRow(page, LB_NAME[LB_IDS.degraded]); // will 409 (raced into provisioning)

    const barDelete = page.getByRole("button", { name: "Delete", exact: true });
    await barDelete.click();
    const dlg = dialog(page);
    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dlg.getByRole("button", { name: "Delete 2 load balancers", exact: true }).click();

    await expect(toastTitle(page, "success")).toContainText("1 of 2 Load Balancers are being deleted");
    expect(ctx.calls.deletes).toHaveLength(2);
    // The failed row is still present — the client never assumed success.
    await expect(row(page, LB_NAME[LB_IDS.degraded])).toBeVisible();
  });
});

/* ========================================================================== *
 * G. DATA STATES — loading · empty · error (friendly retry line) ·             *
 *    catalog-missing (distinct precondition failure) · empty-filtered · 401   *
 * ========================================================================== */

test.describe("Load Balancers — data states (mock)", () => {
  test("loading shows the skeleton before rows resolve", async ({ page }) => {
    await installLoadBalancersMock(page, { delayMs: 1200 });
    await page.goto(LB_LIST);

    await expect(page.getByRole("heading", { name: "Load Balancers", exact: true })).toBeVisible();
    await expect(page.locator('[class*="skeletonRow"], [class*="skelRow"]').first()).toBeVisible();
    await expect(row(page, LB_NAME[LB_IDS.online])).toHaveCount(0);

    await expect(row(page, LB_NAME[LB_IDS.online])).toBeVisible({ timeout: 5_000 });
  });

  test("empty (zero load balancers) → 'No load balancers yet' with a 'Create Load Balancer' CTA → /load-balancers/new", async ({
    page,
  }) => {
    await gotoList(page, { lbs: [] });
    await expect(page.getByText("No load balancers yet")).toBeVisible();
    await expect(page.getByText(/distribute traffic across a pool of members/)).toBeVisible();
    // Two "Create Load Balancer" CTAs render (header + empty-state body) — both
    // route to the create screen.
    const ctas = page.getByRole("link", { name: "Create Load Balancer" });
    await expect(ctas).toHaveCount(2);
    await expect(ctas.last()).toHaveAttribute("href", "/load-balancers/new");
  });

  test("error (Octavia 503) → 'Couldn’t load load balancers' + a FRIENDLY retry line (never the verbatim faultstring / HTTP code); Retry recovers", async ({
    page,
  }) => {
    const ctx = await gotoList(page, { fail: { list: OCTAVIA_FAULTS.serviceUnavailable } });

    await expect(page.getByText("Couldn’t load load balancers")).toBeVisible();
    // A list-load fault is infrastructure — friendly line only.
    await expect(
      page.getByText("The load-balancing service is unavailable — retry in a moment."),
    ).toBeVisible();
    await expect(page.getByText(OCTAVIA_FAULTS.serviceUnavailable.body.faultstring)).toHaveCount(0);
    await expect(page.getByText(/\(HTTP/)).toHaveCount(0);
    // The internal faultcode ("Server") is never rendered as user copy.
    await expect(page.getByText("Server", { exact: true })).toHaveCount(0);

    const beforeRetry = ctx.calls.list;
    ctx.fail.list = null;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(row(page, LB_NAME[LB_IDS.online])).toBeVisible();
    expect(ctx.calls.list).toBeGreaterThan(beforeRetry);
  });

  test("error (Octavia 404 on the collection) still renders the error card, never crashes", async ({
    page,
  }) => {
    await gotoList(page, { fail: { list: OCTAVIA_FAULTS.notFound } });
    await expect(page.getByText("Couldn’t load load balancers")).toBeVisible();
    await expect(
      page.getByText("The load-balancing service is unavailable — retry in a moment."),
    ).toBeVisible();
    await expect(page.getByText(OCTAVIA_FAULTS.notFound.body.faultstring)).toHaveCount(0);
  });

  test("catalog-missing (Octavia absent from the service catalog) → a DISTINCT error message, no (HTTP …) suffix", async ({
    page,
  }) => {
    await gotoList(page, { includeOctavia: false });

    await expect(page.getByText("Load balancing isn’t available in this region")).toBeVisible();
    // Distinct from the outage line, so the two are never conflated.
    await expect(
      page.getByText("The load-balancing service is unavailable — retry in a moment."),
    ).toHaveCount(0);
    // No service token, no endpoint path in user copy (docs/UI-CONVENTIONS.md,
    // "Copy, casing and terminology").
    await expect(page.getByText(/octavia/i)).toHaveCount(0);
    await expect(page.getByText(/\/api\/v1\/profile/)).toHaveCount(0);
    // A plain thrown Error carries no HTTP code — never fabricate one.
    await expect(page.getByText(/\(HTTP/)).toHaveCount(0);
    // Distinct from the true-empty state — never conflated.
    await expect(page.getByText("No load balancers yet")).toHaveCount(0);
  });

  test("empty-filtered is distinct from true-empty; clearing the filter restores rows", async ({
    page,
  }) => {
    await gotoList(page);
    await expect(toolbarCount(page)).toHaveText("10");

    await addFreeFilter(page, "Name", "zzz-no-such-load-balancer");
    await expect(page.getByText("No load balancers match your filters")).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("0");
    await expect(page.getByText("No load balancers yet")).toHaveCount(0);

    await page.reload();
    await expect(row(page, LB_NAME[LB_IDS.online])).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("10");
  });

  test("401 on the list GET → session-expiry redirect to /login (NEVER surfaced as a list error card)", async ({
    page,
  }) => {
    await installLoadBalancersMock(page, { fail: { listUnauthorized: true } });
    await page.goto(LB_LIST);

    await page.waitForURL(/\/login(\?|$)/, { timeout: 10_000 });
    await expect(page.getByText("Couldn’t load load balancers")).toHaveCount(0);
  });
});
