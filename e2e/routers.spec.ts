/**
 * Routers (Neutron L3) LIST + CREATE-MODAL E2E flows (Playwright) for
 * the routers list and the CreateRouterDialog modal launched from it.
 *
 * E2E FLOW MODEL — the operate-and-create leg of the router
 * lifecycle (create → manage → teardown). This file covers entry + list +
 * create-modal + the EXTENDED delete pre-flight; the detail manage/teardown leg
 * lives in routers-detail.spec.ts.
 *
 * Transport mocked (see fixtures/mock-routers.ts):
 *   - list read    → DIRECT Neutron  GET /v2.0/routers                    (proxy)
 *   - gw name map  → DIRECT Neutron  GET /v2.0/networks?router:external=true
 *   - del preflight→ skyline         GET /extension/ports?device_id={id}  (interfaces)
 *                  + DIRECT Neutron  GET /v2.0/floatingips?router_id={id} (FIPs)
 *                  + DIRECT Neutron  GET /v2.0/subnets                    (join)
 *   - create       → DIRECT Neutron  POST /v2.0/routers                   (modal)
 *   - delete       → DIRECT Neutron  DELETE /v2.0/routers/{id}            (proxy)
 *
 *   login → overview → open Routers (sidebar, Networking group)
 *     → rows render from the mocked Neutron read; toolbar count "{filtered} of
 *       {grandTotal} routers"; status chips Active / Building / Down / Error +
 *       a separate Admin-state chip
 *     → External-gateway derived badge (resolved ext-net name) vs "No gateway"
 *     → facet filters Status / Admin state / External gateway (Has·No) / Name
 *       → count + rows update; empty-filtered ("0 of N")
 *     → Columns popover toggles an OPTIONAL column (SNAT) on/off; Name + Status
 *       locked
 *     → row kebab Edit router / Delete; Name link / Edit router → /routers/{id}
 *     → DELETE (single) extended pre-flight (RouterDeleteDialog → the canonical
 *       patterns/ConfirmDialog; the DialogSection checklist is passed ONLY on the
 *       blocked face, and the type-to-confirm string is the router's own NAME):
 *         · prod-router (interfaces + FIPs)  → BLOCKED (multi-section checklist,
 *           teardown order, remediation deep-links, Delete gated, no gate input)
 *         · mgmt-router (gateway only, no iface/FIP) → CLEAR (no checklist, the
 *           gateway-auto-clears consequence, type the router NAME → DELETE fires
 *           → row removed → success toast)
 *     → BULK delete: mix of blocked + deletable → blocker note + eligible delete;
 *       a 409 mid-delete → partial outcome
 *     → CREATE MODAL: open → conditional reveal (pick external network → SNAT +
 *       advanced fixed-IPs) → invalid-Name block → create with gateway → POST body
 *       carries external_gateway_info → success toast → new row appears
 *     → transition poll: a BUILD router settles to ACTIVE
 *     → data states: loading skeleton · empty (Create CTA) · error (Retry recovers)
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installRoutersMock,
  makeRouters,
  stableRouters,
  ROUTER_IDS,
  type RoutersMockCtx,
  type RoutersMockInit,
} from "./fixtures/mock-routers";
import { sidebarLink } from "./fixtures/sidebar";

const ROUTER_LIST = "/routers";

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

async function gotoRouterList(
  page: Page,
  init: RoutersMockInit = {},
): Promise<RoutersMockCtx> {
  const ctx = await installRoutersMock(page, init);
  await page.goto(ROUTER_LIST);
  return ctx;
}

function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name}(\\s|$)`) });
}

/* FilterBar (shared two-step popover) — identical to networks.spec helpers. */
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

test.describe("Routers list — full flow + render (mock)", () => {
  test("authenticated → navigate to Routers via the sidebar → rows + count + all four status chips", async ({
    page,
  }) => {
    await installRoutersMock(page, { routers: makeRouters() });
    await page.goto("/");

    const navLink = await sidebarLink(page, "/routers");
    await expect(navLink).toBeVisible();
    await expect(navLink).toContainText("Routers");
    await navLink.click();

    await page.waitForURL("**/routers");
    await expect(page.getByRole("heading", { name: "Routers" })).toBeVisible();
    await expect(page.locator('a[href="/routers"][aria-current="page"]')).toBeVisible();

    await expect(row(page, "prod-router")).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("8");

    // Status chips: every Neutron router status maps to a labelled chip.
    await expect(row(page, "prod-router").getByText("Active")).toBeVisible();
    await expect(row(page, "new-router").getByText(/Building/)).toBeVisible();
    await expect(row(page, "dev-router").getByText("Down").first()).toBeVisible();
    await expect(row(page, "legacy-router").getByText("Error")).toBeVisible();
  });

  test("renders header, subtitle, Create CTA opens the modal, default columns, no console errors", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await gotoRouterList(page, { routers: stableRouters() });

    await expect(row(page, "prod-router")).toBeVisible();

    await expect(page.getByRole("heading", { name: "Routers" })).toBeVisible();
    await expect(page.getByText(/Virtual routers that connect your subnets/)).toBeVisible();

    // Default (visible) columns: Name · Status · Admin state · External gateway.
    for (const header of ["Name", "Status", "Admin State", "External Gateway"]) {
      await expect(
        page.getByRole("columnheader", { name: new RegExp("^" + header) }),
      ).toBeVisible();
    }
    // Optional columns hidden by default.
    await expect(page.getByRole("columnheader", { name: /^SNAT/ })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: /^Interfaces/ })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: /^ID/ })).toHaveCount(0);

    // Create Router opens the create MODAL (it is not a /routers/new link).
    await page.getByRole("button", { name: "Create Router" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByRole("dialog").getByRole("heading", { name: "Create router" })).toBeVisible();

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  // SNAT is plain Enabled/Disabled text, no dot/pill: it is operator-set, never a
  // status dot.
  test("Admin-state chip is distinct from Status; optional SNAT blanks are never fabricated", async ({
    page,
  }) => {
    await gotoRouterList(page, { routers: stableRouters() });

    // dev-router is DOWN (lifecycle, neutral status chip "Down") AND
    // admin-down — but the Admin-state column reads "Enabled"/"Disabled"
    // (not Up/Down), so only the status chip contributes a "Down" text; the two
    // are still distinct cells.
    const dev = row(page, "dev-router");
    await expect(dev.getByText("Down")).toHaveCount(1); // status only
    await expect(dev.getByText("Disabled")).toBeVisible(); // admin-state

    // Turn the SNAT column on → a no-gateway router renders the em-dash (never a
    // fabricated SNAT value), a gateway+snat router renders the plain "Enabled" text.
    await page.getByRole("button", { name: "Columns" }).click();
    await page.getByRole("menuitemcheckbox", { name: "SNAT" }).click();
    await page.keyboard.press("Escape");

    await expect(page.getByRole("columnheader", { name: /^SNAT/ })).toBeVisible();
    await expect(row(page, "dev-router").getByText("—").first()).toBeVisible();
    // .last(): prod-router's Admin-state cell also reads "Enabled", and
    // SNAT is an optional column appended after it, so the SNAT cell's own
    // "Enabled" is the LAST match in DOM order within the row.
    await expect(row(page, "prod-router").getByText("Enabled").last()).toBeVisible();
  });
});

/* ========================================================================== *
 * B. EXTERNAL-GATEWAY DERIVED BADGE — resolved ext-net name vs "No gateway"
 * ========================================================================== */

test.describe("Routers list — external gateway badge (mock)", () => {
  test("gateway routers show the resolved external-network name; gateway-less show 'No gateway'", async ({
    page,
  }) => {
    await gotoRouterList(page, { routers: stableRouters() });

    // prod / mgmt → ext-public; staging → ext-staging; dmz → ext-dmz.
    await expect(row(page, "prod-router").getByText("ext-public")).toBeVisible();
    await expect(row(page, "staging-router").getByText("ext-staging")).toBeVisible();
    await expect(row(page, "dmz-router").getByText("ext-dmz")).toBeVisible();
    // dev / legacy have no gateway → the muted "No gateway" state.
    await expect(row(page, "dev-router").getByText("No gateway")).toBeVisible();
    await expect(row(page, "legacy-router").getByText("No gateway")).toBeVisible();
  });
});

/* ========================================================================== *
 * C. SEARCH + FACET FILTERS — Status / Admin state / External gateway / Name
 * ========================================================================== */

test.describe("Routers list — search + facet filters (mock)", () => {
  test("free-text name search narrows, clears, and shows the empty-filtered state", async ({
    page,
  }) => {
    await gotoRouterList(page, { routers: stableRouters() });
    await expect(toolbarCount(page)).toHaveText("8");

    await addFreeFilter(page, "Name", "staging-router");
    await expect(row(page, "staging-router")).toBeVisible();
    await expect(row(page, "prod-router")).toHaveCount(0);
    await expect(toolbarCount(page)).toHaveText("1");

    await page.reload();
    await expect(row(page, "prod-router")).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("8");

    await addFreeFilter(page, "Name", "zzz-no-such-router");
    await expect(page.getByText("No routers match your filters")).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("0");
  });

  test("Status facet narrows to Building, the count updates", async ({ page }) => {
    await gotoRouterList(page, { routers: makeRouters(), settleBuildAfterFirstRead: false });
    await expect(toolbarCount(page)).toHaveText("8");

    await addOptionFilter(page, "Status", "Building");
    await expect(row(page, "new-router")).toBeVisible();
    await expect(row(page, "prod-router")).toHaveCount(0);
    await expect(toolbarCount(page)).toHaveText("1");
  });

  test("External gateway facet narrows to Has gateway, then No gateway", async ({ page }) => {
    await gotoRouterList(page, { routers: stableRouters() });

    await addOptionFilter(page, "External Gateway", "Has gateway");
    // prod / edge / staging / mgmt / dmz have a gateway.
    await expect(row(page, "prod-router")).toBeVisible();
    await expect(row(page, "dev-router")).toHaveCount(0);
    await expect(toolbarCount(page)).toHaveText("5");

    await page.reload();
    await addOptionFilter(page, "External Gateway", "No gateway");
    // dev / legacy / new have no gateway.
    await expect(row(page, "dev-router")).toBeVisible();
    await expect(row(page, "prod-router")).toHaveCount(0);
    await expect(toolbarCount(page)).toHaveText("3");
  });

  test("Admin state facet (Disabled) narrows to admin-disabled routers", async ({ page }) => {
    await gotoRouterList(page, { routers: stableRouters() });
    await addOptionFilter(page, "Admin State", "Disabled");
    // dev-router + legacy-router are admin_state_up=false.
    await expect(row(page, "dev-router")).toBeVisible();
    await expect(row(page, "legacy-router")).toBeVisible();
    await expect(row(page, "prod-router")).toHaveCount(0);
    await expect(toolbarCount(page)).toHaveText("2");
  });
});

/* ========================================================================== *
 * D. COLUMNS POPOVER — optional toggle on/off; Name + Status locked
 * ========================================================================== */

test.describe("Routers list — columns popover (mock)", () => {
  test("toggling Interfaces shows/hides it; locked Name + Status cannot hide", async ({
    page,
  }) => {
    await gotoRouterList(page, { routers: stableRouters() });
    await expect(page.getByRole("columnheader", { name: /^Interfaces/ })).toHaveCount(0);

    await page.getByRole("button", { name: "Columns" }).click();

    await expect(page.getByRole("menuitemcheckbox", { name: "Name" })).toBeDisabled();
    await expect(page.getByRole("menuitemcheckbox", { name: "Status" })).toBeDisabled();
    await expect(page.getByRole("menuitemcheckbox", { name: "Name" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    await page.getByRole("menuitemcheckbox", { name: "Interfaces" }).click();
    await expect(page.getByRole("columnheader", { name: /^Interfaces/ })).toBeVisible();

    await page.getByRole("menuitemcheckbox", { name: "Interfaces" }).click();
    await expect(page.getByRole("columnheader", { name: /^Interfaces/ })).toHaveCount(0);
  });
});

/* ========================================================================== *
 * E. ROW NAVIGATION — kebab Edit/Manage/Delete; Name + Manage → /routers/{id}
 * ========================================================================== */

test.describe("Routers list — row navigation (mock)", () => {
  test("the row kebab exposes Edit router · Delete (Manage is gone)", async ({ page }) => {
    await gotoRouterList(page, { routers: stableRouters() });
    const menu = await openKebab(page, "prod-router");
    await expect(menu.getByRole("menuitem", { name: "Edit router" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Delete" })).toBeVisible();
    // There is no standalone "Manage" item; Edit router carries the navigation to
    // the detail page.
    await expect(menu.getByRole("menuitem", { name: "Manage" })).toHaveCount(0);
  });

  test("Name link href targets /routers/{id} and clicking it navigates there", async ({
    page,
  }) => {
    await gotoRouterList(page, { routers: stableRouters() });

    const link = row(page, "prod-router").getByRole("link", { name: "prod-router" });
    await expect(link).toHaveAttribute("href", `/routers/${ROUTER_IDS["prod-router"]}`);
    const link2 = row(page, "staging-router").getByRole("link", { name: "staging-router" });
    await expect(link2).toHaveAttribute("href", `/routers/${ROUTER_IDS["staging-router"]}`);

    await link.click();
    await page.waitForURL(`**/routers/${ROUTER_IDS["prod-router"]}`);
  });

  test("kebab Edit router navigates to /routers/{id}", async ({ page }) => {
    await gotoRouterList(page, { routers: stableRouters() });
    const menu = await openKebab(page, "prod-router");
    await menu.getByRole("menuitem", { name: "Edit router" }).click();
    await page.waitForURL(`**/routers/${ROUTER_IDS["prod-router"]}`);
  });
});

/* ========================================================================== *
 * F. DELETE (single) with the EXTENDED pre-flight (interfaces + FIPs + gateway)
 * ========================================================================== */

test.describe("Routers list — single delete pre-flight (mock)", () => {
  test("prod-router (interfaces + FIPs) is BLOCKED — multi-section checklist, teardown order, no DELETE", async ({
    page,
  }) => {
    const ctx = await gotoRouterList(page, { routers: stableRouters() });

    const menu = await openKebab(page, "prod-router");
    await menu.getByRole("menuitem", { name: "Delete" }).click();

    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    // BLOCKED face: the title stays the generated "Delete Router" (a screen cannot
    // hand-write one), and the blocker is said by the lede.
    await expect(dlg.getByRole("heading", { name: "Delete Router" })).toBeVisible();
    await expect(
      dlg.getByText(
        /prod-router can.t be deleted yet — it still has interfaces or associated floating IPs/,
      ),
    ).toBeVisible();
    await expect(
      dlg.getByText(
        /Teardown order: release floating IPs → remove static routes that hop via those subnets → remove interfaces → clear gateway → delete/,
      ),
    ).toBeVisible();

    // The pre-flight ran the parallel reads for this router.
    expect(ctx.calls.ports.some((u) => u.includes(ROUTER_IDS["prod-router"]))).toBeTruthy();
    expect(ctx.calls.fips.some((u) => u.includes(ROUTER_IDS["prod-router"]))).toBeTruthy();

    // FIP section (2 associated) + Interface section (2 connected) with remediation.
    await expect(dlg.getByText("2 associated")).toBeVisible();
    await expect(dlg.getByText("2 connected")).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Go to Floating IP" }).first()).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Remove interface" }).first()).toBeVisible();
    // The gateway section is informational — auto-clears, never blocks.
    await expect(dlg.getByText(/Auto-clears on delete/)).toBeVisible();

    // Delete is gated (disabled) and no type-to-confirm input is offered —
    // `gate={!blocked}`, so the blocked face has no gate. Matched on the
    // invariant tail of the label: the expected string is derived, so pinning
    // "DELETE" here would be true by construction and would catch nothing.
    await expect(dlg.getByRole("button", { name: "Delete", exact: true })).toBeDisabled();
    await expect(dlg.getByLabel(/to confirm/)).toHaveCount(0);

    await dlg.getByRole("button", { name: "Cancel" }).click();
    await expect(dlg).toBeHidden();
    expect(ctx.calls.deletes).toHaveLength(0);
  });

  test("mgmt-router (gateway only, no iface/FIP) is CLEAR — type the router name → DELETE fires → row removed → success toast", async ({
    page,
  }) => {
    const ctx = await gotoRouterList(page, { routers: stableRouters() });

    const menu = await openKebab(page, "mgmt-router");
    await menu.getByRole("menuitem", { name: "Delete" }).click();

    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    // CLEAR face: RouterDeleteDialog passes `preflight` ONLY when blocked, so
    // there is no checklist at all here — no all-clear sections ("No
    // floating IPs routed via this router." / "No subnets connected." /
    // "Auto-clears on delete."). What a clear router says is the
    // generated lede plus the gateway consequence.
    await expect(dlg.getByRole("heading", { name: "Delete Router" })).toBeVisible();
    await expect(dlg.getByText(/Delete router mgmt-router\?/)).toBeVisible();
    await expect(
      dlg.getByText(/Its external gateway port is cleared automatically as part of the delete\./),
    ).toBeVisible();
    await expect(dlg.getByText("No subnets connected.")).toHaveCount(0);

    // Type-to-confirm gate — ONE target ⇒ the resource's own name, not DELETE.
    const confirm = dlg.getByRole("button", { name: "Delete", exact: true });
    await expect(confirm).toBeDisabled();
    await dlg.getByLabel("Type mgmt-router to confirm").fill("mgmt-router");
    await expect(confirm).toBeEnabled();
    await confirm.click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Deleted Router mgmt-router");
    expect(ctx.calls.deletes).toContain(ROUTER_IDS["mgmt-router"]);
    await expect(row(page, "mgmt-router")).toHaveCount(0, { timeout: 10_000 });
  });
});

/* ========================================================================== *
 * G. BULK DELETE — mix of blocked + deletable, plus a partial outcome
 * ========================================================================== */

test.describe("Routers list — bulk delete (mock)", () => {
  async function selectRow(page: Page, name: string) {
    await row(page, name).getByRole("checkbox", { name: "Select row" }).click();
  }

  test("mix of blocked + deletable → blocker lists the skipped one; the eligible ones delete", async ({
    page,
  }) => {
    const ctx = await gotoRouterList(page, { routers: stableRouters() });

    await selectRow(page, "prod-router"); // blocked (interfaces + FIPs)
    await selectRow(page, "mgmt-router"); // deletable
    await selectRow(page, "dev-router"); // deletable

    await page.getByRole("button", { name: "Delete", exact: true }).click();

    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    // ONE titled box names the skipped router and its reason; there is no prose
    // blocker box or appended skip clause.
    await expect(dlg.getByText("1 router will be skipped")).toBeVisible();
    // Every selected router is named in the target list — including the
    // deletable ones — so the skipped box's own row is matched exactly.
    await expect(dlg.getByText("mgmt-router")).toBeVisible();
    await expect(dlg.getByText("prod-router", { exact: true })).toBeVisible();
    await expect(dlg.getByText("interfaces or floating IPs attached")).toBeVisible();

    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dlg.getByRole("button", { name: /Delete 2 routers/ }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Deleted 2 Routers");
    expect(ctx.calls.deletes).toEqual(
      expect.arrayContaining([ROUTER_IDS["mgmt-router"], ROUTER_IDS["dev-router"]]),
    );
    expect(ctx.calls.deletes).not.toContain(ROUTER_IDS["prod-router"]);

    await expect(row(page, "mgmt-router")).toHaveCount(0, { timeout: 10_000 });
    await expect(row(page, "dev-router")).toHaveCount(0);
    await expect(row(page, "prod-router")).toBeVisible();
  });

  test("partial outcome — one deletable router 409s mid-delete → 'Deleted 1 of 2 Routers'", async ({
    page,
  }) => {
    const ctx = await gotoRouterList(page, {
      routers: stableRouters(),
      fail: { deleteIds: new Set([ROUTER_IDS["dev-router"]]) },
    });

    await selectRow(page, "mgmt-router"); // deletable
    await selectRow(page, "dev-router"); // deletable by pre-flight, but 409s on delete
    await page.getByRole("button", { name: "Delete", exact: true }).click();

    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(/will be skipped/)).toHaveCount(0);
    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dlg.getByRole("button", { name: /Delete 2 routers/ }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Deleted 1 of 2 Routers");
    expect(ctx.calls.deletes).toEqual(
      expect.arrayContaining([ROUTER_IDS["mgmt-router"], ROUTER_IDS["dev-router"]]),
    );

    await expect(row(page, "mgmt-router")).toHaveCount(0, { timeout: 10_000 });
    await expect(row(page, "dev-router")).toBeVisible();
  });
});

/* ========================================================================== *
 * H. CREATE MODAL — conditional reveal, invalid-Name block, create with gateway
 * ========================================================================== */

test.describe("Routers list — create modal (mock)", () => {
  async function openCreate(page: Page) {
    await page.getByRole("button", { name: "Create Router" }).click();
    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    return dlg;
  }

  /** External network is a ChoiceList (Combobox), not a native <select>: click
   *  the field, then the option row in the portaled listbox. The closed field
   *  then shows the network's NAME, which is what the assertion reads. */
  async function pickExternalNetwork(page: Page, name: string) {
    await page.getByLabel("External network").click();
    await page.locator("[role=listbox]").getByText(name, { exact: true }).click();
    await expect(page.getByLabel("External network")).toHaveValue(name);
  }

  test("(admin) picking an external network reveals SNAT + the advanced fixed-IPs disclosure", async ({
    page,
  }) => {
    // SNAT (Neutron enable_snat) is an ADMIN-only attribute, so
    // the SNAT-reveal path is exercised under an admin session. The non-admin
    // gating is asserted in its own test below.
    await gotoRouterList(page, { routers: stableRouters(), admin: true });
    const dlg = await openCreate(page);

    // Before a gateway is picked, SNAT + advanced are hidden.
    await expect(dlg.getByLabel("SNAT")).toHaveCount(0);
    await expect(dlg.getByLabel("Set external fixed IPs")).toHaveCount(0);

    await pickExternalNetwork(page, "ext-public");

    // Now SNAT + the advanced disclosure appear.
    await expect(dlg.getByLabel("SNAT")).toBeVisible();
    const advanced = dlg.getByLabel("Set external fixed IPs");
    await expect(advanced).toBeVisible();

    // Toggling the advanced disclosure reveals the External fixed IPs input.
    await expect(dlg.locator("#cf-router-fixed")).toHaveCount(0);
    await advanced.click();
    await expect(dlg.locator("#cf-router-fixed")).toBeVisible();

    // An invalid fixed IP surfaces the inline error.
    await dlg.locator("#cf-router-fixed").fill("not-an-ip");
    await expect(dlg.getByText(/Enter valid IP addresses on the external subnet/)).toBeVisible();
  });

  test("an empty Name holds submit closed with a hover reason; the field marks itself only once engaged", async ({
    page,
  }) => {
    const ctx = await gotoRouterList(page, { routers: stableRouters() });
    const dlg = await openCreate(page);

    // A pristine dialog holds submit closed with a hover reason ALONE — it is not
    // pressable, and a Name nobody has touched is not marked. FormDialog generates the
    // submit label from the verb → the bare "Create"; `exact` keeps it off the list's
    // own "Create Router" trigger.
    const cta = dlg.getByRole("button", { name: "Create", exact: true });
    await expect(cta).toBeDisabled();
    await expect(cta).toHaveAttribute("title", "Name is required");
    await expect(dlg.getByText("Name is required")).toHaveCount(0);

    // Engaging the field and leaving it empty is what marks it.
    await dlg.locator("#cf-router-name").click();
    await dlg.locator("#cf-router-name").blur();
    // The same message also rides the disabled submit's hidden reason span —
    // scope to the field's own error slot to avoid a strict-mode collision
    // (the same shape as the security-groups and buckets create-name assertions).
    await expect(dlg.locator("#cf-router-name-error")).toHaveText("Name is required");

    await expect(dlg).toBeVisible();
    expect(ctx.calls.createPost).toHaveLength(0);
  });

  test("(admin) create with an external gateway → POST carries external_gateway_info → success toast → new row appears", async ({
    page,
  }) => {
    // Run as admin so the SNAT switch is exposed and its enabled value rides the
    // external_gateway_info in the POST body (SNAT is admin-only).
    const ctx = await gotoRouterList(page, { routers: stableRouters(), admin: true });
    const dlg = await openCreate(page);

    await dlg.locator("#cf-router-name").fill("test-router");
    await pickExternalNetwork(page, "ext-public");
    // SNAT defaults Enabled — leave it on.
    await expect(dlg.getByLabel("SNAT")).toBeVisible();

    await dlg.getByRole("button", { name: "Create", exact: true }).click();
    // The modal closes on SUCCESS, not on submit. It stays open through the
    // request so the `submitting` and `submit-error` states have a
    // dialog to render on, and a fault lands on a form the operator can retry
    // from — so this wait is for the create to come back, not for a click.
    await expect(dlg).toBeHidden({ timeout: 10_000 });

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Created Router test-router");

    // The POST body carried the gateway + SNAT.
    expect(ctx.calls.createPost).toHaveLength(1);
    const body = ctx.calls.createPost[0] as {
      name?: string;
      external_gateway_info?: { network_id?: string; enable_snat?: boolean };
    };
    expect(body.name).toBe("test-router");
    expect(body.external_gateway_info?.network_id).toBe("ext-public");
    expect(body.external_gateway_info?.enable_snat).toBe(true);

    // The invalidated list refetched → the new router row appears.
    await expect(row(page, "test-router")).toBeVisible({ timeout: 10_000 });
  });

  test("Cancel closes the modal without creating", async ({ page }) => {
    const ctx = await gotoRouterList(page, { routers: stableRouters() });
    const dlg = await openCreate(page);
    await dlg.locator("#cf-router-name").fill("scratch-router");
    await dlg.getByRole("button", { name: "Cancel" }).click();
    await expect(dlg).toBeHidden();
    expect(ctx.calls.createPost).toHaveLength(0);
  });

  /* ------------------------------------------------------------------ *
   * SNAT gating + header/Admin-state layout: SNAT is hidden for project
   * (non-admin) users even after a gateway is picked; the modal header
   * carries NO sub-title paragraph; Admin state is the very last field in
   * the body.
   * ------------------------------------------------------------------ */
  test("(non-admin) SNAT is hidden even after an external network is picked", async ({
    page,
  }) => {
    // Default session is a project (non-admin) user — roles ["member"].
    const ctx = await gotoRouterList(page, { routers: stableRouters() });
    const dlg = await openCreate(page);

    // Default state (no gateway) → SNAT absent.
    await expect(dlg.getByLabel("SNAT")).toHaveCount(0);

    // Pick an external network (the mock provides ext-public/ext-staging/ext-dmz),
    // so the gateway-picked branch IS exercised. SNAT must STAY absent for a
    // non-admin — enable_snat is an admin-only Neutron attribute.
    await pickExternalNetwork(page, "ext-public");
    // Neither SNAT nor the advanced fixed-IPs disclosure appears: Neutron makes
    // BOTH admin-only (`update_router:external_gateway_info:enable_snat` and
    // `…:external_fixed_ips` are rule:admin_only), so offering either to a
    // member is offering a guaranteed 403.
    await expect(dlg.getByLabel("Set external fixed IPs")).toHaveCount(0);
    await expect(dlg.getByLabel("SNAT")).toHaveCount(0);

    // The Admin-only block (DVR / HA / flavor) is likewise hidden for a project user.
    await expect(dlg.getByText("Admin only")).toHaveCount(0);

    await dlg.getByRole("button", { name: "Cancel" }).click();
    expect(ctx.calls.createPost).toHaveLength(0);
  });

  test("the modal header has no sub-title paragraph and Admin state is the last field", async ({
    page,
  }) => {
    await gotoRouterList(page, { routers: stableRouters() });
    const dlg = await openCreate(page);

    // Title present, with no descriptive header sub-line.
    await expect(dlg.getByRole("heading", { name: "Create router" })).toBeVisible();
    await expect(
      dlg.getByText(/A router becomes a usable list row as soon as it/),
    ).toHaveCount(0);
    // No descriptive paragraph anywhere in the modal (the Create-Network modal
    // keeps one; this one must not). The footer note is a <span>, not a <p>.
    await expect(dlg.locator("p")).toHaveCount(0);

    // Admin state renders LAST in the body — below every other field. Compare the
    // vertical position of the Admin-state label against the fields above it.
    const adminStateBox = await dlg.getByText("Admin state", { exact: true }).boundingBox();
    const nameBox = await dlg.locator("#cf-router-name").boundingBox();
    const extNetBox = await dlg.locator("#cf-router-extnet").boundingBox();
    expect(adminStateBox).not.toBeNull();
    expect(nameBox).not.toBeNull();
    expect(extNetBox).not.toBeNull();
    expect(adminStateBox!.y).toBeGreaterThan(nameBox!.y);
    expect(adminStateBox!.y).toBeGreaterThan(extNetBox!.y);
    // The Admin-state switch itself sits above only the footer actions.
    const footerBtnBox = await dlg
      .getByRole("button", { name: "Create", exact: true })
      .boundingBox();
    expect(footerBtnBox!.y).toBeGreaterThan(adminStateBox!.y);
  });
});

/* ========================================================================== *
 * I. TRANSITION POLL — a BUILD router settles to ACTIVE
 * ========================================================================== */

test.describe("Routers list — transition poll (mock)", () => {
  test("a BUILD router shows Building, then settles to Active via the always-on poll", async ({
    page,
  }) => {
    await gotoRouterList(page, { routers: makeRouters(), settleBuildAfterFirstRead: true });

    // First read: new-router is mid-provision.
    await expect(row(page, "new-router").getByText(/Building/)).toBeVisible();
    // The 5s transition poll re-reads → it settles to Active.
    await expect(row(page, "new-router").getByText("Active")).toBeVisible({ timeout: 12_000 });
  });
});

/* ========================================================================== *
 * J. REFRESH — manual refresh re-reads Neutron + confirms
 * ========================================================================== */

test.describe("Routers list — refresh (mock)", () => {
  test("the Refresh button re-reads Neutron and confirms with a toast", async ({ page }) => {
    const ctx = await gotoRouterList(page, { routers: stableRouters() });
    await expect(row(page, "prod-router")).toBeVisible();
    const before = ctx.calls.list.length;

    await page.getByRole("button", { name: "Refresh" }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("List refreshed");
    expect(ctx.calls.list.length).toBeGreaterThan(before);
  });
});

/* ========================================================================== *
 * K. DATA STATES — loading · empty · error (+ Retry recovery)
 * ========================================================================== */

test.describe("Routers list — data states (mock)", () => {
  test("loading shows the skeleton before rows resolve", async ({ page }) => {
    await installRoutersMock(page, { routers: stableRouters(), delayMs: 1200 });
    await page.goto(ROUTER_LIST);

    await expect(page.getByRole("heading", { name: "Routers" })).toBeVisible();
    await expect(page.locator('[class*="skeletonRow"]').first()).toBeVisible();
    await expect(row(page, "prod-router")).toHaveCount(0);

    await expect(row(page, "prod-router")).toBeVisible({ timeout: 5_000 });
  });

  test("empty (zero routers) shows the friendly empty state + Create Router CTA", async ({
    page,
  }) => {
    await gotoRouterList(page, { routers: [] });
    await expect(page.getByText("No routers yet")).toBeVisible();
    // The empty-state CTA opens the create modal.
    await page.getByRole("button", { name: "Create Router" }).last().click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("error (failed Neutron read) shows the error card + Retry recovers", async ({ page }) => {
    const ctx = await gotoRouterList(page, { fail: { list: true } });
    await expect(page.getByText("Couldn’t load routers")).toBeVisible();

    ctx.fail.list = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(row(page, "prod-router")).toBeVisible();
  });
});
