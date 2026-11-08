/**
 * Routers (Neutron L3) DETAIL E2E flows (Playwright) for the
 * RoutersDetailClient screen (route /routers/[id]).
 *
 * Proves the full operator MANAGE + TEARDOWN flow on the OpenAPI mock.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * E2E FLOW MODEL
 *
 * Each step is grounded in the Neutron L3 API (routers / add_router_interface /
 * add_extraroutes / external_gateway_info / floatingips) and the implementation
 * (use-router-detail.ts, use-router-detail-actions.ts, RoutersDetailClient.tsx).
 *
 * Flow: "Manage & tear down one router"
 *  | # | User action                          | System response                                  |
 *  |---|--------------------------------------|--------------------------------------------------|
 *  | 1 | Open /routers/[id]                   | identity header (name, status chip, copyable     |
 *  |   |                                      | ID), action bar (Edit router · Set/Edit gateway  |
 *  |   |                                      | · Add interface · Add static route · Delete),   |
 *  |   |                                      | accordion (Overview/External Gateway/Interfaces/ |
 *  |   |                                      | Static routes/Floating IPs)                      |
 *  | 2 | (mounts)                             | PRIMARY GET /routers/{id} drives loading→ready;  |
 *  |   |                                      | sub-reads (ports/subnets/fips/ext-nets) settle   |
 *  |   |                                      | independently → 404 = not-found, 500 = error     |
 *  | 3 | Add interface (pick subnet)          | PUT /routers/{id}/add_router_interface → refetch |
 *  | 4 | Add static route (CIDR + hop net/    | 4-field cascade; invalid next hop blocks; valid  |
 *  |   |  subnet + next hop)                  | → add_extraroutes                                |
 *  | 5 | Remove interface                     | confirm → remove_router_interface → refetch      |
 *  | 6 | Edit gateway (SNAT / network)        | PUT /routers/{id} (external_gateway_info)        |
 *  | 7 | Clear gateway (inside gw dialog)     | no FIPs → PUT external_gateway_info=null;        |
 *  |   |                                      | FIPs present → blocker dialog, NO PUT            |
 *  | 8 | Edit router / Edit tags              | PUT /routers/{id} ; PUT /routers/{id}/tags       |
 *  | 9 | Delete (extended pre-flight)         | interfaces/FIPs present → BLOCKED checklist, no  |
 *  |   |                                      | DELETE; clear → type the router NAME →           |
 *  |   |                                      | DELETE /routers/{id} → navigate to /routers      |
 *
 * Transport mocked (fixtures/mock-routers.ts → installRouterDetailMock): the
 * reads + every write the screen issues; writes mutate the stored state so the
 * post-invalidate refetch reflects the change.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installRouterDetailMock,
  detailRouter,
  type MockRouter,
  type RouterDetailMockCtx,
  type RouterDetailMockInit,
} from "./fixtures/mock-routers";

test.use({ viewport: { width: 1440, height: 1400 } });

const PROD_ID = "a1f7c93e-2b04-4f51-9c2a-7e1f0a4b6d33";

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function gotoDetail(
  page: Page,
  init: RouterDetailMockInit = {},
): Promise<RouterDetailMockCtx> {
  const ctx = await installRouterDetailMock(page, init);
  const id = (init.router ?? detailRouter()).id;
  await page.goto(`/routers/${id}`);
  return ctx;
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
/** Click an accordion section trigger by its label (name includes the meta). */
async function expandSection(page: Page, label: RegExp) {
  await page.getByRole("button", { name: label }).click();
}

/** Open the header's "More" dropdown (Add interface / Add static route / Delete). */
async function openMore(page: Page) {
  await page.getByRole("button", { name: "More", exact: true }).click();
}

/**
 * DetailHeader's title splits the name into two flex-item spans (head/tail,
 * for the middle-truncate affordance) — Chromium's accessible-name
 * computation inserts a space at that flex-item boundary even though the DOM
 * has none. Matches the h1 by a regex tolerant of that optional inserted
 * space, rather than the exact rendered string.
 */
function headingName(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped.slice(0, -7)} ?${escaped.slice(-7)}$`);
}

/** A no-gateway clone (for the Set-gateway + No-gateway empty-card flows). */
function noGatewayRouter(): MockRouter {
  return { ...detailRouter(), name: "fresh-router", external_gateway_info: null, routes: [] };
}

/* ============================ 1 · render + identity ====================== */

test.describe("Routers detail — entry & identity", () => {
  test("the populated detail page renders the identity header, gateway accordion, and sections", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await gotoDetail(page);

    // Identity header — title, status chip, copyable ID. (The admin-state chip
    // lives in the Overview section, not in the header.)
    await expect(page.getByRole("heading", { name: headingName("prod-router") })).toBeVisible();
    await expect(page.getByText("Active", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(PROD_ID, { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy router ID" })).toBeVisible();

    // Overview is open by default → the admin-state value renders there.
    await expect(page.getByText("Admin State").first()).toBeVisible();

    // Action bar (DetailHeader convention) — two visible buttons, Edit router
    // (primary) · Set/Edit gateway, plus a single "More" dropdown holding
    // Add interface · Add static route · Delete (last, destructive).
    await expect(page.getByRole("button", { name: "Edit router" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Edit gateway" })).toBeVisible();
    await openMore(page);
    await expect(page.getByRole("menuitem", { name: "Add interface" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Add static route" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Delete" })).toBeVisible();
    await page.keyboard.press("Escape");

    // Gateway is an accordion section: its trigger shows the resolved
    // external-network name as meta; expanding it reveals the SNAT chip.
    const gwTrigger = page.getByRole("button", { name: /External Gateway/ });
    await expect(gwTrigger).toBeVisible();
    await expect(page.getByText("ext-public").first()).toBeVisible();
    await gwTrigger.click();
    await expect(page.getByText("Enabled").first()).toBeVisible();

    // The remaining accordion sections.
    await expect(page.getByRole("button", { name: /Interfaces/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Static Routes/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Floating IPs/ })).toBeVisible();

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("data states — loading skeleton, not-found, and error+Retry", async ({ page }) => {
    // Loading: a delayed primary read keeps the name out until it resolves.
    await installRouterDetailMock(page, { delayMs: 1500 });
    await page.goto(`/routers/${PROD_ID}`);
    await expect(page.getByText("Back to Routers")).toBeVisible();
    await expect(page.getByRole("heading", { name: headingName("prod-router") })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: headingName("prod-router") })).toBeVisible({
      timeout: 5_000,
    });

    // Not found.
    await installRouterDetailMock(page, { fail: { notFound: true } });
    await page.goto(`/routers/${PROD_ID}`);
    await expect(page.getByRole("heading", { name: "Router not found" })).toBeVisible();

    // Error + Retry recovers.
    const ctx = await installRouterDetailMock(page, { fail: { routerGet: true } });
    await page.goto(`/routers/${PROD_ID}`);
    await expect(page.getByRole("heading", { name: "Couldn’t load this router" })).toBeVisible();
    ctx.fail.routerGet = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByRole("heading", { name: headingName("prod-router") })).toBeVisible();
  });
});

/* ======================== 1b · per-section data states ==================== */

test.describe("Routers detail — per-section data states", () => {
  test("an interfaces sub-read failure shows ONLY the interfaces error slot + Retry; Retry refetches exactly that read", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, { fail: { ports: true } });
    await expect(page.getByRole("heading", { name: headingName("prod-router") })).toBeVisible();

    await expandSection(page, /Interfaces/);
    await expect(page.getByText(/Couldn.t load interfaces/)).toBeVisible();

    // Static routes rides a SEPARATE read (subnets) and stays healthy — no
    // global blanking from the interfaces (ports) failure.
    await expandSection(page, /Static Routes/);
    await expect(page.getByText("10.50.0.0/16")).toBeVisible();

    // The section's Retry refetches exactly the read that failed, never
    // the whole detail query: subnets/fips/extNets/router must NOT re-fire.
    const before = {
      ports: ctx.calls.portsGet,
      subnets: ctx.calls.subnetsGet,
      fips: ctx.calls.fipsGet,
      extNets: ctx.calls.extNetsGet,
      router: ctx.calls.routerGet,
    };

    ctx.fail.ports = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.locator("#section-interfaces").getByText("prod-net").first()).toBeVisible();

    expect(ctx.calls.portsGet).toBe(before.ports + 1);
    expect(ctx.calls.subnetsGet).toBe(before.subnets);
    expect(ctx.calls.fipsGet).toBe(before.fips);
    expect(ctx.calls.extNetsGet).toBe(before.extNets);
    expect(ctx.calls.routerGet).toBe(before.router);
  });
});

/* ============================ 2 · interfaces ============================= */

test.describe("Routers detail — interfaces (add / remove)", () => {
  test("Add interface → PUT add_router_interface(subnet_id) → toast → the interface appears", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page);

    await expandSection(page, /Interfaces/);
    // The two seeded interfaces are present.
    await expect(page.getByText("prod-web")).toBeVisible();
    await expect(page.getByText("prod-app")).toBeVisible();

    // The action-bar opener is "Add interface", tucked in the "More" menu;
    // the dialog submit stays "Add interface".
    await openMore(page);
    await page.getByRole("menuitem", { name: "Add interface" }).click();
    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    // The picker excludes already-attached subnets → prod-db is selectable.
    // The dialog is a FormDialog, which generates the title/submit from
    // verb+resourceType — "Add" + "Interface".
    await dlg.getByLabel("Subnet").selectOption({ label: "prod-db · 10.20.20.0/24" });
    await dlg.getByRole("button", { name: "Add", exact: true }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Attached Interface to Router prod-router");
    // The PUT carried the picked subnet, and the refetch shows the new interface.
    expect(ctx.calls.addIface).toHaveLength(1);
    expect(ctx.calls.addIface[0]).toMatchObject({ subnet_id: "sn-prod-db" });
    // Wait for the dialog to fully unmount first — its own Subnet <option>
    // for "prod-db" otherwise strict-mode-collides with the new row's text.
    await expect(dlg).toBeHidden();
    await expect(page.getByText("prod-db")).toBeVisible({ timeout: 10_000 });
  });

  test("Remove interface → confirm → PUT remove_router_interface(port_id) → the row disappears", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page);
    await expandSection(page, /Interfaces/);
    await expect(page.getByText("prod-web")).toBeVisible();

    await page.getByRole("button", { name: "Remove interface prod-web" }).click();
    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    // The dialog is a ConfirmDialog, which generates "<Verb> <type> <target>?"
    // (see RoutersDetailClient.remove-iface.test.tsx).
    await expect(dlg.getByText("prod-web · 10.20.0.0/24")).toBeVisible();
    await dlg.getByRole("button", { name: "Remove", exact: true }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Removed Interface from Router prod-router");
    expect(ctx.calls.removeIface).toHaveLength(1);
    expect(ctx.calls.removeIface[0]).toMatchObject({ port_id: "if-prod-1" });
    await expect(page.getByText("prod-web")).toHaveCount(0, { timeout: 10_000 });
  });
});

/* ============================ 3 · static routes ========================= */

test.describe("Routers detail — static routes (add)", () => {
  test("invalid next hop blocks Add static route; a reachable route fires add_extraroutes", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page);

    // The action-bar opener is "Add static route", tucked in the "More" menu.
    // The dialog title reads "Add static route" (formDialogTitle has no
    // "Static Route" special-case) and the submit is the bare-verb label — "Add",
    // not the full phrase. The dialog is a 4-field cascade:
    // Destination CIDR · Hop Network (select) · Hop Subnet (select) · Next hop
    // (validated input, disabled until a hop subnet is chosen).
    await openMore(page);
    await page.getByRole("menuitem", { name: "Add static route" }).click();
    const dlg = dialog(page);
    await expect(dlg).toBeVisible();

    await dlg.getByLabel("Destination CIDR").fill("10.60.0.0/16");
    // Next hop is gated until the cascade selects a connected subnet.
    await expect(dlg.getByLabel("Next hop")).toBeDisabled();
    await dlg.getByLabel("Hop Network").selectOption({ label: "prod-net" });
    await dlg.getByLabel("Hop Subnet").selectOption({ label: "prod-web · 10.20.0.0/24" });
    await expect(dlg.getByLabel("Next hop")).toBeEnabled();

    // A next hop outside the chosen connected prefix (10.20.0.0/24) blocks submit.
    await dlg.getByLabel("Next hop").fill("10.99.0.5");
    await expect(dlg.getByText(/Next hop must be an address inside 10\.20\.0\.0\/24/)).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Add", exact: true })).toBeDisabled();

    // A next hop inside that subnet is accepted.
    await dlg.getByLabel("Next hop").fill("10.20.0.5");
    const add = dlg.getByRole("button", { name: "Add", exact: true });
    await expect(add).toBeEnabled();
    await add.click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Added Route 10.60.0.0/16");
    expect(ctx.calls.addRoutes).toHaveLength(1);
    expect(ctx.calls.addRoutes[0]).toMatchObject([{ destination: "10.60.0.0/16", nexthop: "10.20.0.5" }]);
  });
});

/* ============================ 4 · gateway =============================== */

test.describe("Routers detail — gateway (SNAT / change / clear / set)", () => {
  test("Edit gateway → toggle SNAT off → Update gateway → PUT enable_snat=false → chip flips", async ({
    page,
  }) => {
    // SNAT is a Neutron admin-only field (enable_snat policy = rule:admin_only)
    // — the switch is gated behind an admin session, so this flow needs an
    // admin-roled mock session to see it.
    const ctx = await gotoDetail(page, { admin: true });

    // SNAT lives inside the Set/Edit-gateway dialog (no action-bar SNAT
    // button). Open Edit gateway, flip the SNAT switch, then submit. The
    // dialog's own verb is VERBS.edit, whose submit label is the shared
    // edit→"Save" substitution — not a bespoke "Update gateway" (the toast uses
    // VERBS.update and is unaffected below).
    await page.getByRole("button", { name: "Edit gateway" }).click();
    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByLabel("SNAT")).toBeVisible();
    await dlg.getByLabel("SNAT").click();
    await dlg.getByRole("button", { name: "Save", exact: true }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Updated Gateway on Router prod-router");

    expect(ctx.calls.put).toHaveLength(1);
    const gw = (ctx.calls.put[0].body as { external_gateway_info?: { enable_snat?: boolean } })
      .external_gateway_info;
    expect(gw?.enable_snat).toBe(false);
    // After the refetch the gateway section reflects SNAT off.
    await page.getByRole("button", { name: /External Gateway/ }).click();
    await expect(page.getByText("Disabled").first()).toBeVisible({ timeout: 10_000 });
  });

  test("Edit gateway → Clear gateway (no FIPs) → PUT external_gateway_info=null → Set gateway appears", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page); // detailRouter has no FIPs

    // The gateway teardown is a secondary button INSIDE the Set/Edit-gateway
    // dialog, labelled "Delete gateway" to match its confirm dialog and toast.
    await page.getByRole("button", { name: "Edit gateway" }).click();
    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    await dlg.getByRole("button", { name: "Delete gateway" }).click();

    // The zero-FIP path routes through a destructive confirm before mutating.
    // The confirm is a ConfirmDialog: title and confirm label are generated from
    // verb=VERBS.delete + resourceType="External Gateway" ("External Gateway" is
    // not a TOP_LEVEL_TYPE_LABELS entry, so it renders sentence case).
    const confirm = dialog(page);
    // Scoped to the heading — the generated lede paragraph text ("Delete
    // external gateway prod-router?") also matches this substring and, on
    // this dialog, so does an unrelated field's title attribute.
    await expect(confirm.getByRole("heading", { name: "Delete external gateway" })).toBeVisible();
    await confirm.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Deleted Gateway on Router prod-router");

    expect(ctx.calls.put).toHaveLength(1);
    expect(ctx.calls.put[0].body).toMatchObject({ external_gateway_info: null });
    // The refetched action bar offers Set gateway (the router is now gateway-less).
    await expect(page.getByRole("button", { name: "Set gateway" })).toBeVisible({ timeout: 10_000 });
  });

  test("Clear gateway is BLOCKED while floating IPs are associated → blocker dialog, NO PUT", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, {
      fips: [
        { id: "fip-1", floating_ip_address: "203.0.113.30", floating_network_id: "ext-public", port_id: "p1", fixed_ip_address: "10.20.0.21", status: "ACTIVE" },
      ],
    });

    await page.getByRole("button", { name: "Edit gateway" }).click();
    const gwDlg = dialog(page);
    await expect(gwDlg).toBeVisible();
    await gwDlg.getByRole("button", { name: "Delete gateway" }).click();
    // The gateway dialog closes and the FIP blocker dialog opens instead. It is the
    // ConfirmDialog blocker variant, whose title/lede/row shape are all generated or
    // fixed by the shared component — confirmDisabled is set, so the PUT is never
    // reachable from here (asserted below).
    const blocker = dialog(page);
    await expect(blocker.getByText("Delete external gateway")).toBeVisible();
    await expect(blocker.locator("p").first()).toHaveText(
      // No trailing period: ConfirmDialog's blocker lede only appends "." when
      // there's no reason clause; here the " — <reason>" clause is present, so the
      // sentence ends on "it".
      /external gateway can.t be deleted yet — 1 floating IP routes through it$/,
    );
    // Per-FIP remedy row: the floating IP is the row identity, the fixed IP +
    // instance (instance name is DASH — mapRouterFloatingIp never joins the
    // owning server) sit on the sub-line, plus a per-row remedy link.
    await expect(blocker.getByText("203.0.113.30")).toBeVisible();
    await expect(blocker.getByText("10.20.0.21 · —")).toBeVisible();
    // The preflight item's action label is "Go to Floating IP", not "Open".
    await expect(blocker.getByRole("button", { name: "Go to Floating IP" })).toBeVisible();
    // No clear-gateway PUT was issued.
    expect(ctx.calls.put).toHaveLength(0);
  });

  test("Set gateway on a gateway-less router → PUT external_gateway_info → the section populates", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, { router: noGatewayRouter() });

    // The action bar offers Set gateway when the router has no gateway. The
    // dialog itself (SetGatewayDialog, no `view.gateway`) uses verb=VERBS.add —
    // generated title "Add external gateway", bare submit "Add".
    await page.getByRole("button", { name: "Set gateway" }).click();
    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText("Add external gateway")).toBeVisible();
    await dlg.getByLabel("External network").selectOption({ label: "ext-dmz" });
    await dlg.getByRole("button", { name: "Add", exact: true }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Updated Gateway on Router fresh-router");
    expect(ctx.calls.put).toHaveLength(1);
    const gw = (ctx.calls.put[0].body as { external_gateway_info?: { network_id?: string } })
      .external_gateway_info;
    expect(gw?.network_id).toBe("ext-dmz");
    await expect(page.getByText("ext-dmz").first()).toBeVisible({ timeout: 10_000 });
  });
});

/* ============================ 5 · edit + tags =========================== */

test.describe("Routers detail — edit router & tags", () => {
  test("Edit router → change name → PUT /routers/{id} → header reflects it", async ({ page }) => {
    const ctx = await gotoDetail(page);

    await page.getByRole("button", { name: "Edit router" }).first().click();
    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    await dlg.locator("input").first().fill("prod-router-renamed");
    await dlg.getByRole("button", { name: "Save" }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Edited Router");
    expect(ctx.calls.put).toHaveLength(1);
    expect(ctx.calls.put[0].body).toMatchObject({ name: "prod-router-renamed" });
    await expect(page.getByRole("heading", { name: headingName("prod-router-renamed") })).toBeVisible({
      timeout: 10_000,
    });
  });

  test("Edit tags → add a tag → PUT /routers/{id}/tags", async ({ page }) => {
    const ctx = await gotoDetail(page);

    // The Tags OvField Edit button (the Overview Tags row; icon-only, accessible name "Edit tags").
    await page.getByRole("button", { name: "Edit Tags" }).click();
    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    // The canonical TagField commits a chip on Enter (or blur) — there is no
    // "Add" button — and the submit label is generated ("edit" → "Save").
    const draft = dlg.getByPlaceholder("Add a tag…");
    await draft.fill("blue");
    await draft.press("Enter");
    await dlg.getByRole("button", { name: "Save", exact: true }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Edited Tags on Router prod-router");
    expect(ctx.calls.tags).toHaveLength(1);
    expect(ctx.calls.tags[0]).toContain("blue");
  });
});

/* ============================ 6 · delete (extended pre-flight) ========== */

test.describe("Routers detail — delete extended pre-flight", () => {
  test("Delete is BLOCKED while interfaces remain — multi-section checklist, no DELETE", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page); // 2 interfaces present

    await openMore(page);
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    // The title is the generated "Delete Router" on both faces (a screen cannot
    // hand-write one under the schema API); the blocker is said by the lede.
    await expect(dlg.getByRole("heading", { name: "Delete Router" })).toBeVisible();
    await expect(
      dlg.getByText(
        /prod-router can.t be deleted yet — it still has interfaces or associated floating IPs/,
      ),
    ).toBeVisible();
    await expect(dlg.getByText("2 connected")).toBeVisible();
    await expect(
      dlg.getByText(
        /Teardown order: release floating IPs → remove static routes that hop via those subnets → remove interfaces → clear gateway → delete/,
      ),
    ).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Delete", exact: true })).toBeDisabled();

    await dlg.getByRole("button", { name: "Cancel" }).click();
    expect(ctx.calls.delete).toBe(0);
  });

  test("Delete on a CLEAR router → type the router name → DELETE /routers/{id} → navigate back to /routers", async ({
    page,
  }) => {
    // A clear router: gateway set (informational, auto-clears), no interfaces, no FIPs.
    const ctx = await gotoDetail(page, { router: detailRouter(), ports: [], fips: [] });

    await openMore(page);
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    // RouterDeleteDialog passes the DialogSection checklist ONLY on the blocked
    // face, so a clear router shows no sections at all — the all-clear rows
    // ("No subnets connected." / "Auto-clears on delete.") do not render. It says
    // the generated lede plus the gateway consequence instead.
    await expect(dlg.getByRole("heading", { name: "Delete Router" })).toBeVisible();
    await expect(dlg.getByText(/Delete router prod-router\?/)).toBeVisible();
    await expect(
      dlg.getByText(/Its external gateway port is cleared automatically as part of the delete\./),
    ).toBeVisible();
    await expect(dlg.getByText("No subnets connected.")).toHaveCount(0);

    // ONE target ⇒ the gate expects the router's own name, not DELETE.
    const confirm = dlg.getByRole("button", { name: "Delete", exact: true });
    await expect(confirm).toBeDisabled();
    await dlg.getByLabel("Type prod-router to confirm").fill("prod-router");
    await expect(confirm).toBeEnabled();
    await confirm.click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Deleted Router prod-router");
    expect(ctx.calls.delete).toBe(1);
    await page.waitForURL("**/routers");
  });
});

test.describe("Routers detail — floating IPs table (SubResourceTable column sizing)", () => {
  test("clip-prone cells carry a native title equal to the full value", async ({ page }) => {
    // SubResourceTable: every column track is minmax(floor, fr)
    // so a narrow card overflows and scrolls to the end. A plain-string cell is
    // still auto-titled by SubResourceTable while it is not actually truncated
    // (that component's own defensive fallback); a resource LINK never is — its
    // text is its accessible name, and a clipped one reveals through the shared
    // clip tooltip. Assert both halves on the FIP table.
    await gotoDetail(page, {
      fips: [
        { id: "fip-1", floating_ip_address: "203.0.113.30", floating_network_id: "ext-public", port_id: "p-x1", fixed_ip_address: "10.20.0.21", status: "ACTIVE" },
      ],
    });
    await expandSection(page, /Floating IPs/);
    await expect(page.getByText("10.20.0.21", { exact: true })).toHaveAttribute("title", "10.20.0.21");
    await expect(page.getByText("prod-web", { exact: true })).not.toHaveAttribute("title");
  });
});
