/**
 * Networks (Neutron) LIST E2E flows (Playwright).
 *
 * E2E flow model implemented here — the LIST screen with its full operate-and-delete journey. The
 * list carries WRITE actions; it is not navigation-only.
 *
 * Transport mocked (see fixtures/mock-networks.ts):
 *   - list read   → DIRECT Neutron  GET /v2.0/networks            (proxy)
 *   - del preflight→ skyline         GET /extension/ports?network_id={id}
 *   - delete      → DIRECT Neutron  DELETE /v2.0/networks/{id}    (proxy)
 *
 *   login → overview → open Networks (sidebar, Networking group)
 *     → rows render from the mocked Neutron read; toolbar count "{filtered} of
 *       {grandTotal} networks"; status chips Active / Building(spinner) / Down /
 *       Error + a separate Admin-state chip
 *     → Visibility badge derivation: External / Shared / Project on real rows
 *     → a 0-subnet row shows the same neutral count badge as any other value
 *     → filter by Status / Visibility / Admin state / free-text Name → count +
 *       rows update; empty-filtered state ("0 of N")
 *     → Columns popover toggles an OPTIONAL column (Network type) on/off; the
 *       locked Name + Status toggles are disabled
 *     → row Name link / kebab Manage subnets / kebab Edit network → /networks/{id}
 *     → DELETE (single) with the ports PRE-FLIGHT blocker:
 *         · a network with a compute:nova port → Delete is BLOCKED (skipped, no
 *           DELETE fired — an explanatory blocker note, not a bare 409)
 *         · a network whose only ports are ones Neutron cascades (dhcp,
 *           distributed) → Delete PROCEEDS (type-to-confirm the network NAME,
 *           DELETE fires, row removed, success toast)
 *     → BULK Delete: a mix of in-use + deletable → blocker note lists the skipped
 *       in-use ones; the eligible ones delete; PARTIAL result surfaced
 *     → data states: loading skeleton · empty (Create CTA) · error (Retry recovers)
 *
 * The full happy-path login leg is covered end-to-end in login.spec.ts; this
 * suite enters from an authenticated session (the established list-spec harness
 * pattern, mirroring volumes.spec.ts / servers-list-controls.spec.ts) and
 * exercises the sidebar-navigation leg explicitly.
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installNetworksMock,
  makeNetworks,
  stableNetworks,
  NET_IDS,
  type NetworksMockCtx,
  type NetworksMockInit,
} from "./fixtures/mock-networks";
import { sidebarLink } from "./fixtures/sidebar";

const NET_LIST = "/networks";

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

async function gotoNetworkList(
  page: Page,
  init: NetworksMockInit = {},
): Promise<NetworksMockCtx> {
  const ctx = await installNetworksMock(page, init);
  await page.goto(NET_LIST);
  return ctx;
}

function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name}(\\s|$)`) });
}

/* FilterBar (shared two-step popover) — identical to volumes.spec helpers. */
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

/** The list footer's "Showing X–Y of {filtered}" total — reflects the filtered/matched count, unaffected by page size. */
function toolbarCount(page: Page) {
  // Footer's "Showing X–Y of N" — N is the current filtered/matched
  // total, independent of page size (unlike a raw table row count,
  // which pagination caps at the current page size).
  return page.locator('[class*="showingMono"]').last();
}

/* sonner tracked-toast hooks (same attributes the op-notifications suite uses). */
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

/* ========================================================================== *
 * A. FULL FLOW — authenticated session → sidebar nav → list render + chips
 * ========================================================================== */

test.describe("Networks list — full flow + render (mock)", () => {
  test("authenticated → navigate to Networks via the sidebar → rows + count + all four status chips", async ({
    page,
  }) => {
    // Enter the shell from the overview, then click the Networking-group sidebar
    // entry. The mock serves the overview reads empty; we only assert the navigation and the
    // Networks list render.
    await installNetworksMock(page, { networks: makeNetworks() });
    await page.goto("/");

    const navLink = await sidebarLink(page, "/networks");
    await expect(navLink).toBeVisible();
    await expect(navLink).toContainText("Networks");
    await navLink.click();

    await page.waitForURL("**/networks");
    await expect(page.getByRole("heading", { name: "Networks" })).toBeVisible();
    await expect(page.locator('a[href="/networks"][aria-current="page"]')).toBeVisible();

    // Rows render from the mocked Neutron read; the toolbar shows the mono
    // count (9 networks, none filtered yet).
    await expect(row(page, "public")).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("9");

    // Status chips: every Neutron status maps to a labelled chip (text label,
    // never color alone). BUILD renders as Building with the spinner + ellipsis.
    await expect(row(page, "public").getByText("Active")).toBeVisible();
    await expect(row(page, "provisioning-net").getByText(/Building/)).toBeVisible();
    await expect(row(page, "edge-uplink").getByText("Down")).toBeVisible();
    await expect(row(page, "legacy-flat").getByText("Error")).toBeVisible();
  });

  test("renders header, subtitle, Create CTA opens the modal, default columns, no console errors", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await gotoNetworkList(page, { networks: stableNetworks() });

    await expect(row(page, "public")).toBeVisible();

    await expect(page.getByRole("heading", { name: "Networks" })).toBeVisible();
    await expect(page.getByText(/Virtual networks and their subnets/)).toBeVisible();

    // Create Network opens the create MODAL (it is a button, not a link).
    await expect(page.getByRole("link", { name: "Create Network" })).toHaveCount(0);
    await page.getByRole("button", { name: "Create Network" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(
      page.getByRole("dialog").getByRole("heading", { name: "Create network" }),
    ).toBeVisible();
    // Dismiss so the modal doesn't shadow the rest of the render assertions.
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();

    await expect(page.locator('a[href="/networks"][aria-current="page"]')).toBeVisible();

    // Default (visible) columns: Name · Status · Admin state · Subnets ·
    // Visibility (a single Visibility badge covers Shared + External).
    for (const header of ["Name", "Status", "Admin State", "Subnets", "Visibility"]) {
      await expect(
        page.getByRole("columnheader", { name: new RegExp("^" + header) }),
      ).toBeVisible();
    }
    // There are no separate Shared / External columns; optional columns are hidden by default.
    await expect(page.getByRole("columnheader", { name: /^Shared/ })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: /^External/ })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: /^Network Type/ })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: /^ID/ })).toHaveCount(0);

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("Admin-state chip is distinct from Status; optional blanks are never fabricated", async ({
    page,
  }) => {
    await gotoNetworkList(page, { networks: stableNetworks() });

    // db-backend is ACTIVE (lifecycle) but admin-DISABLED → its Admin-state
    // chip reads "Disabled" independently of its green Active status chip
    // (plain Enabled/Disabled text, never an Up/Down chip).
    const db = row(page, "db-backend");
    await expect(db.getByText("Active")).toBeVisible();
    await expect(db.getByText("Disabled")).toBeVisible();

    // mgmt has NO optional fields → turn the Network type column on and assert
    // the em-dash blank path (never a fabricated value).
    await page.getByRole("button", { name: "Columns" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Network Type" }).click();
    await page.keyboard.press("Escape");

    await expect(row(page, "mgmt").getByText("—").first()).toBeVisible();
  });
});

/* ========================================================================== *
 * B. VISIBILITY BADGE — single derived External / Shared / Project pill
 * ========================================================================== */

test.describe("Networks list — Visibility badge (mock)", () => {
  test("External (router:external) / Shared (shared) / Project (neither) derive on representative rows", async ({
    page,
  }) => {
    await gotoNetworkList(page, { networks: stableNetworks() });

    // public + edge-uplink are router:external → External (external wins over shared).
    await expect(row(page, "public").getByText("External", { exact: true })).toBeVisible();
    await expect(row(page, "edge-uplink").getByText("External", { exact: true })).toBeVisible();
    // tenant-shared is shared (not external) → Shared.
    await expect(row(page, "tenant-shared").getByText("Shared", { exact: true })).toBeVisible();
    // prod-internal is neither → Project.
    await expect(row(page, "prod-internal").getByText("Project", { exact: true })).toBeVisible();
  });
});

/* ========================================================================== *
 * C. SUBNETS — 0-subnet row renders an ordinary neutral count (no amber)
 * ========================================================================== */

test.describe("Networks list — subnets zero cell (mock)", () => {
  test("a network with 0 subnets shows a plain neutral count, not an amber warning", async ({
    page,
  }) => {
    await gotoNetworkList(page, { networks: stableNetworks() });
    // edge-uplink has 0 subnets → the same neutral count badge as any other row.
    await expect(row(page, "edge-uplink").getByText("0", { exact: true })).toBeVisible();
    // There is no amber "no subnets" warning affordance.
    await expect(page.getByTitle("No subnets — instances can't get IPs")).toHaveCount(0);
  });
});

/* ========================================================================== *
 * D. SEARCH + FACET FILTERS — Status / Visibility / Admin state / Name + count
 * ========================================================================== */

test.describe("Networks list — search + facet filters (mock)", () => {
  test("free-text name search narrows, clears, and shows the empty-filtered state", async ({
    page,
  }) => {
    await gotoNetworkList(page, { networks: stableNetworks() });
    await expect(row(page, "public")).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("9");

    await addFreeFilter(page, "Name", "prod-internal");
    await expect(row(page, "prod-internal")).toBeVisible();
    await expect(row(page, "public")).toHaveCount(0);
    await expect(toolbarCount(page)).toHaveText("1");

    // Clear (filters are component state) → reload restores the full set.
    await page.reload();
    await expect(row(page, "public")).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("9");

    // No-match → the empty-filtered message + "0 of 9".
    await addFreeFilter(page, "Name", "zzz-no-such-net");
    await expect(page.getByText("No networks match your filters")).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("0");
  });

  test("Status facet narrows to Building and the count updates", async ({ page }) => {
    // The full set keeps the BUILD (Building) row present.
    await gotoNetworkList(page, { networks: makeNetworks() });
    await expect(toolbarCount(page)).toHaveText("9");

    await addOptionFilter(page, "Status", "Building");
    await expect(row(page, "provisioning-net")).toBeVisible();
    await expect(row(page, "public")).toHaveCount(0);
    await expect(toolbarCount(page)).toHaveText("1");
  });

  test("Visibility facet narrows to External, then Shared", async ({ page }) => {
    await gotoNetworkList(page, { networks: stableNetworks() });

    await addOptionFilter(page, "Visibility", "External");
    // public + edge-uplink are external → External.
    await expect(row(page, "public")).toBeVisible();
    await expect(row(page, "edge-uplink")).toBeVisible();
    await expect(row(page, "prod-internal")).toHaveCount(0);
    await expect(toolbarCount(page)).toHaveText("2");

    await page.reload();
    await addOptionFilter(page, "Visibility", "Shared");
    // tenant-shared is the only shared-not-external network.
    await expect(row(page, "tenant-shared")).toBeVisible();
    await expect(row(page, "public")).toHaveCount(0);
    await expect(toolbarCount(page)).toHaveText("1");
  });

  test("Admin state facet (Disabled) narrows to admin-disabled networks", async ({ page }) => {
    await gotoNetworkList(page, { networks: stableNetworks() });
    await addOptionFilter(page, "Admin State", "Disabled");
    // db-backend + legacy-flat have admin_state_up=false.
    await expect(row(page, "db-backend")).toBeVisible();
    await expect(row(page, "legacy-flat")).toBeVisible();
    await expect(row(page, "public")).toHaveCount(0);
    await expect(toolbarCount(page)).toHaveText("2");
  });
});

/* ========================================================================== *
 * E. COLUMNS POPOVER — optional toggle on/off; Name + Status locked
 * ========================================================================== */

test.describe("Networks list — columns popover (mock)", () => {
  test("toggling the Network type column shows/hides it; locked Name + Status cannot hide", async ({
    page,
  }) => {
    await gotoNetworkList(page, { networks: stableNetworks() });
    await expect(page.getByRole("columnheader", { name: /^Network Type/ })).toHaveCount(0);

    await page.getByRole("button", { name: "Columns" }).click();

    // Locked columns: their toggles are disabled (always shown).
    await expect(page.getByRole("menuitemcheckbox", { name: "Name" })).toBeDisabled();
    await expect(page.getByRole("menuitemcheckbox", { name: "Status" })).toBeDisabled();
    await expect(page.getByRole("menuitemcheckbox", { name: "Name" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    // Toggle Network type ON → the header appears.
    await page.getByRole("menuitemcheckbox", { name: "Network Type" }).click();
    await expect(page.getByRole("columnheader", { name: /^Network Type/ })).toBeVisible();

    // Toggle Network type OFF → the header disappears.
    await page.getByRole("menuitemcheckbox", { name: "Network Type" }).click();
    await expect(page.getByRole("columnheader", { name: /^Network Type/ })).toHaveCount(0);
  });
});

/* ========================================================================== *
 * F. ROW NAVIGATION — Name link + kebab Edit/Manage → /networks/{id}
 * ========================================================================== */

test.describe("Networks list — row navigation (mock)", () => {
  test("the row kebab exposes Edit network · Manage subnets · Delete (write actions, not nav-only)", async ({
    page,
  }) => {
    await gotoNetworkList(page, { networks: stableNetworks() });

    const menu = await openKebab(page, "public");
    await expect(menu.getByRole("menuitem", { name: "Edit network" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Manage subnets" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Delete" })).toBeVisible();
    // No navigation-only "View details" item.
    await expect(menu.getByRole("menuitem", { name: "View details" })).toHaveCount(0);
  });

  test("Name link href targets /networks/{id} and clicking it navigates there", async ({
    page,
  }) => {
    await gotoNetworkList(page, { networks: stableNetworks() });

    const link = row(page, "public").getByRole("link", { name: "public" });
    await expect(link).toHaveAttribute("href", `/networks/${NET_IDS["public"]}`);
    // Prove the per-row id binding (not a constant) on a second row, then navigate.
    const link2 = row(page, "edge-uplink").getByRole("link", { name: "edge-uplink" });
    await expect(link2).toHaveAttribute("href", `/networks/${NET_IDS["edge-uplink"]}`);

    await link.click();
    await page.waitForURL(`**/networks/${NET_IDS["public"]}`);
  });

  test("kebab Manage subnets navigates to /networks/{id}", async ({ page }) => {
    await gotoNetworkList(page, { networks: stableNetworks() });
    const menu = await openKebab(page, "public");
    await menu.getByRole("menuitem", { name: "Manage subnets" }).click();
    await page.waitForURL(`**/networks/${NET_IDS["public"]}`);
  });

  test("kebab Edit network navigates to /networks/{id}", async ({ page }) => {
    await gotoNetworkList(page, { networks: stableNetworks() });
    const menu = await openKebab(page, "public");
    await menu.getByRole("menuitem", { name: "Edit network" }).click();
    await page.waitForURL(`**/networks/${NET_IDS["public"]}`);
  });
});

/* ========================================================================== *
 * G. DELETE (single) with the ports PRE-FLIGHT blocker
 * ========================================================================== */

test.describe("Networks list — single delete pre-flight (mock)", () => {
  test("a network with a compute:nova port is BLOCKED — blocker note, no DELETE fired (not a 409)", async ({
    page,
  }) => {
    // prod-internal's ports include compute:nova (default fixture) → in use.
    const ctx = await gotoNetworkList(page, { networks: stableNetworks() });

    const menu = await openKebab(page, "prod-internal");
    await menu.getByRole("menuitem", { name: "Delete" }).click();

    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    // The pre-flight ran against skyline /extension/ports for this network.
    expect(ctx.calls.ports.some((u) => u.includes(NET_IDS["prod-internal"]))).toBeTruthy();

    // The explanation is one titled box naming the network and its reason;
    // a skip, never a bare 409.
    await expect(dlg.getByText("1 network will be skipped")).toBeVisible();
    await expect(dlg.getByText("prod-internal").first()).toBeVisible();
    await expect(dlg.getByText("ports attached")).toBeVisible();

    // Nothing is deletable → the confirm button is held closed. Its label is the
    // bare verb: the count belongs to a bulk confirm that will actually run.
    await expect(dlg.getByRole("button", { name: "Delete", exact: true })).toBeDisabled();

    // No DELETE call was fired — the network is genuinely skipped up front.
    expect(ctx.calls.deletes).toHaveLength(0);

    await dlg.getByRole("button", { name: "Cancel" }).click();
    await expect(dlg).toBeHidden();
  });

  test("a network with only auto-cascaded ports PROCEEDS — type the name → DELETE fired → row removed → success toast", async ({
    page,
  }) => {
    // public's ports are dhcp-only (default fixture) → deletable.
    const ctx = await gotoNetworkList(page, { networks: stableNetworks() });

    const menu = await openKebab(page, "public");
    await menu.getByRole("menuitem", { name: "Delete" }).click();

    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    // One deletable, nothing skipped.
    await expect(dlg.getByText("Delete network public?")).toBeVisible();
    await expect(dlg.getByText(/will be skipped/)).toHaveCount(0);

    // Type-to-confirm gate — ONE target ⇒ the network's own name.
    const confirm = dlg.getByRole("button", { name: "Delete", exact: true });
    await expect(confirm).toBeDisabled();
    await dlg.getByLabel("Type public to confirm").fill("public");
    await expect(confirm).toBeEnabled();
    await confirm.click();

    // The tracked toast runs pending → success; the DELETE call fired against Neutron.
    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Deleted Network public");
    expect(ctx.calls.deletes).toContain(NET_IDS["public"]);

    // The list refetched after invalidation → the row is gone.
    await expect(row(page, "public")).toHaveCount(0, { timeout: 10_000 });
  });
});

/* ========================================================================== *
 * H. BULK DELETE — mix of in-use + deletable, plus a partial outcome
 * ========================================================================== */

test.describe("Networks list — bulk delete (mock)", () => {
  async function selectRow(page: Page, name: string) {
    await row(page, name).getByRole("checkbox", { name: "Select row" }).click();
  }

  test("mix of in-use + deletable → blocker lists the in-use one; the eligible ones delete", async ({
    page,
  }) => {
    // prod-internal = in use (compute:nova); staging-net = deletable (its only
    // ports are the dhcp + distributed ones Neutron cascades); mgmt = deletable
    // (no ports).
    const ctx = await gotoNetworkList(page, { networks: stableNetworks() });

    await selectRow(page, "prod-internal");
    await selectRow(page, "staging-net");
    await selectRow(page, "mgmt");

    // Selection bar Delete → runs the ports pre-flight → opens the confirm dialog.
    await page.getByRole("button", { name: "Delete", exact: true }).click();

    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    // The skipped box names the in-use network; 1 skipped, 2 deletable.
    await expect(dlg.getByText("1 network will be skipped")).toBeVisible();
    await expect(dlg.getByText("prod-internal").first()).toBeVisible();
    await expect(dlg.getByText("ports attached")).toBeVisible();

    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dlg.getByRole("button", { name: /Delete 2 networks/ }).click();

    // Only the two eligible networks were sent to Neutron — the in-use one wasn't.
    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Deleted 2 Networks");
    expect(ctx.calls.deletes).toEqual(
      expect.arrayContaining([NET_IDS["staging-net"], NET_IDS["mgmt"]]),
    );
    expect(ctx.calls.deletes).not.toContain(NET_IDS["prod-internal"]);

    // The two deleted rows are gone; the skipped in-use one remains.
    await expect(row(page, "staging-net")).toHaveCount(0, { timeout: 10_000 });
    await expect(row(page, "mgmt")).toHaveCount(0);
    await expect(row(page, "prod-internal")).toBeVisible();
  });

  test("partial outcome — one deletable network 409s mid-delete → '1 deleted · 1 failed' surfaced", async ({
    page,
  }) => {
    // Both deletable by pre-flight, but Neutron 409s mgmt (the race it stays the
    // authority on) → partial: staging-net removed, mgmt stays.
    const ctx = await gotoNetworkList(page, {
      networks: stableNetworks(),
      fail: { deleteIds: new Set([NET_IDS["mgmt"]]) },
    });

    await selectRow(page, "staging-net");
    await selectRow(page, "mgmt");
    await page.getByRole("button", { name: "Delete", exact: true }).click();

    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    // Nothing skipped — the pre-flight cleared both; the 409 only happens on delete.
    await expect(dlg.getByText(/will be skipped/)).toHaveCount(0);
    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dlg.getByRole("button", { name: /Delete 2 networks/ }).click();

    // Partial reads as a success-toned "X of N" summary; both DELETEs
    // were attempted and the description carries the failure count.
    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Deleted 1 of 2 Networks");
    expect(ctx.calls.deletes).toEqual(
      expect.arrayContaining([NET_IDS["staging-net"], NET_IDS["mgmt"]]),
    );

    // The succeeded row is gone; the 409'd row survives.
    await expect(row(page, "staging-net")).toHaveCount(0, { timeout: 10_000 });
    await expect(row(page, "mgmt")).toBeVisible();
  });
});

/* ========================================================================== *
 * I. REFRESH — manual refresh re-reads Neutron + confirms
 * ========================================================================== */

test.describe("Networks list — refresh (mock)", () => {
  test("the Refresh button re-reads Neutron and confirms with a toast", async ({ page }) => {
    const ctx = await gotoNetworkList(page, { networks: stableNetworks() });
    await expect(row(page, "public")).toBeVisible();
    const before = ctx.calls.list.length;

    await page.getByRole("button", { name: "Refresh" }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("List refreshed");
    expect(ctx.calls.list.length).toBeGreaterThan(before);
  });
});

/* ========================================================================== *
 * J. DATA STATES — loading · empty · error (+ Retry recovery)
 * ========================================================================== */

test.describe("Networks list — data states (mock)", () => {
  test("loading shows the skeleton before rows resolve", async ({ page }) => {
    await installNetworksMock(page, { networks: stableNetworks(), delayMs: 1200 });
    await page.goto(NET_LIST);

    // The header renders immediately; the skeleton placeholder shows while the
    // Neutron read is in flight, and real rows are not yet present.
    await expect(page.getByRole("heading", { name: "Networks" })).toBeVisible();
    await expect(page.locator('[class*="skeletonRow"]').first()).toBeVisible();
    await expect(row(page, "public")).toHaveCount(0);

    // Once the read resolves the skeleton gives way to real rows.
    await expect(row(page, "public")).toBeVisible({ timeout: 5_000 });
  });

  test("empty (zero networks) shows the friendly empty state + Create Network CTA", async ({
    page,
  }) => {
    await gotoNetworkList(page, { networks: [] });
    await expect(page.getByText("No networks yet")).toBeVisible();
    // The empty-state CTA is a modal trigger (button), not a /networks/new link.
    const cta = page.getByRole("button", { name: "Create Network" }).last();
    await expect(cta).toBeVisible();
    await cta.click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("error (failed Neutron read) shows the error card + Retry recovers", async ({ page }) => {
    const ctx = await gotoNetworkList(page, { fail: { list: true } });
    await expect(page.getByText("Couldn’t load networks")).toBeVisible();

    // Flip the failure off and Retry → the list reads successfully.
    ctx.fail.list = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(row(page, "public")).toBeVisible();
  });
});

/* ========================================================================== *
 * K. ROW KEBAB MENU — viewport positioning, in a real browser
 *
 * `src/components/ui/dropdown.tsx` is built on Radix's DropdownMenu. Positioning is Radix's own
 * Popper (`strategy: "fixed"` + `flip`/`shift`/`collisionPadding`), computed against real layout
 * via floating-ui — jsdom has no real layout, so this coverage cannot live in a unit test. This is
 * the only place that proves the menu never spills off the viewport.
 * ========================================================================== */

test.describe("Networks list — row kebab menu positioning (mock)", () => {
  test("edge-clamp: a kebab near the right edge at a narrow viewport keeps the menu on-screen", async ({
    page,
  }) => {
    // The shell's sidebar is fixed-width, not responsive/collapsible, so a
    // viewport much narrower than this pushes the Actions column outside the
    // table's own initial view, and Playwright's click() then scrolls that
    // inner `overflow-x: auto` container to reach it. That inner scroll's
    // `scroll` event is not guaranteed to land before the click opens the
    // menu.
    // 1080px keeps the kebab reachable without that inner scroll while still
    // sitting close to the true viewport edge (~49px of margin here). The
    // menu is right-aligned to the trigger, so it grows LEFTWARD and is not
    // actually forced to shift at this margin — the assertion below is the
    // real-browser non-overflow invariant, not a contrived clamp trigger.
    await page.setViewportSize({ width: 1080, height: 900 });
    await gotoNetworkList(page, { networks: stableNetworks() });

    const menu = await openKebab(page, "public");
    const viewport = page.viewportSize();
    const box = await menu.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width);
  });

  test("flip-up: a kebab on the last row at a short viewport opens above the trigger", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 500 });
    await gotoNetworkList(page, { networks: stableNetworks() });

    const trigger = row(page, "mgmt").getByRole("button", { name: "Actions" });
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    const menu = page.getByRole("menu", { name: "Actions" });
    await expect(menu).toBeVisible();

    const viewport = page.viewportSize();
    const menuBox = await menu.boundingBox();
    const triggerBox = await trigger.boundingBox();
    expect(menuBox).not.toBeNull();
    expect(triggerBox).not.toBeNull();
    expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(viewport!.height);
    // Opened above the trigger, not below it.
    expect(menuBox!.y).toBeLessThan(triggerBox!.y);
  });
});
