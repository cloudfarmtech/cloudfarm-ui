/**
 * Ports (Neutron) LIST E2E flows (Playwright) for `/ports`
 * (`PortListView` → `ResourceListClient` + `ports-config.tsx` + `ports-list-controller.tsx`).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * E2E FLOW MODEL — an attached port's destructive control is a "Detach" BUTTON,
 * not a disabled "Delete", so there is no reachable "click Delete on an attached
 * port → 409" path from this list; the only 409 this suite exercises is a race on
 * an ostensibly-editable row.
 *
 * Ground truth used for every assertion:
 *   - port-model.ts: `attachmentOf` translation + `portStatusMeta` (DOWN=neutral);
 *     `network:router_centralized_snat` → klass "system", NOT "router".
 *   - port-edit-gate.ts: exact disabled-menu-item `hint` strings per class
 *     (instance "managed by its instance" · router "managed by its router" ·
 *     system "system-managed port").
 *   - ports-list-controller.tsx: row Delete gating, bulk selection-bar 3-state
 *     eligibility (all-eligible / mixed w/ count pill / all-ineligible disabled),
 *     type-`DELETE` confirm gate, skip caption copy.
 *   - ports-config.tsx: default columns (Name/Status/Network/Fixed IPs/Attachment —
 *     Status in position #2), optional columns (Admin State/MAC/Security Groups/
 *     Port Security/ID), Attachment facet (Unattached/Instance/Router/System);
 *     create is a DIALOG (CreatePortDialog), so the header + empty-state CTA are
 *     dialog triggers.
 *   - use-ports.ts: DIRECT Neutron `GET /v2.0/ports` + `GET /v2.0/networks`
 *     (name join) + Nova `GET /servers/{id}` (compute:nova name join); NOT the
 *     skyline `/extension/ports` enriched read.
 *   - use-port-actions.ts: bulk delete fan-out, partial-success tracked toast.
 *
 * Transport mocked: see fixtures/mock-ports.ts → installPortsMock.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installPortsMock,
  makePorts,
  PORT_IDS,
  type PortsMockCtx,
  type PortsMockInit,
} from "./fixtures/mock-ports";
import { sidebarLink } from "./fixtures/sidebar";

const PORT_LIST = "/ports";

test.use({ viewport: { width: 1440, height: 1400 } });

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function gotoPortList(page: Page, init: PortsMockInit = {}): Promise<PortsMockCtx> {
  const ctx = await installPortsMock(page, init);
  await page.goto(PORT_LIST);
  return ctx;
}

function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name}(\\s|$)`) });
}
/** Mirrors `src/lib/format.ts#shortId` — strips dashes and takes the first 8
 *  hex chars, unbroken, e.g. "d3e4f5a6-3c…" → "d3e4f5a6". */
function shortId(id: string): string {
  const hex = id.replace(/-/g, "").slice(0, 8);
  if (hex.length < 8) return id;
  return hex;
}
/** Match a row by its short-id fallback (unnamed system ports). */
function rowById(page: Page, id: string) {
  return page.getByRole("row", { name: new RegExp(shortId(id)) });
}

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

function toolbarCount(page: Page) {
  // Footer's "Showing X–Y of N" — N is the current filtered/matched
  // total, independent of page size (unlike a raw table row count,
  // which pagination caps at the current page size).
  return page.locator('[class*="showingMono"]').last();
}

function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
}

async function openKebab(page: Page, name: string) {
  await row(page, name).getByRole("button", { name: "Actions" }).click();
  const menu = page.getByRole("menu", { name: "Actions" });
  await expect(menu).toBeVisible();
  return menu;
}
async function openKebabById(page: Page, id: string) {
  await rowById(page, id).getByRole("button", { name: "Actions" }).click();
  const menu = page.getByRole("menu", { name: "Actions" });
  await expect(menu).toBeVisible();
  return menu;
}

/* ========================================================================== *
 * A. FULL FLOW — entry, sidebar nav, rows, status + attachment translation
 * ========================================================================== */

test.describe("Ports list — full flow + render (mock)", () => {
  test("authenticated → navigate to Ports via the sidebar → rows + count render", async ({
    page,
  }) => {
    await installPortsMock(page, { ports: makePorts() });
    await page.goto("/");

    const navLink = await sidebarLink(page, "/ports");
    await expect(navLink).toBeVisible();
    await expect(navLink).toContainText("Ports");
    await navLink.click();

    await page.waitForURL("**/ports");
    await expect(page.getByRole("heading", { name: "Ports" })).toBeVisible();
    await expect(page.locator('a[href="/ports"][aria-current="page"]')).toBeVisible();

    await expect(row(page, "reserved-db-vip")).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("10");
  });

  test("renders header, default columns, no console errors, no raw device_owner tokens", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await gotoPortList(page, { ports: makePorts() });
    await expect(row(page, "reserved-db-vip")).toBeVisible();

    await expect(page.getByRole("heading", { name: "Ports" })).toBeVisible();

    for (const header of ["Name", "Network", "Fixed IPs", "Attachment", "Status"]) {
      await expect(
        page.getByRole("columnheader", { name: new RegExp("^" + header) }),
      ).toBeVisible();
    }
    // Optional columns hidden by default.
    for (const header of ["Admin State", "MAC Address", "Security Groups", "Port Security", "ID"]) {
      await expect(page.getByRole("columnheader", { name: new RegExp("^" + header) })).toHaveCount(0);
    }

    // Create Port is a DIALOG trigger (button), not a route link.
    const createBtn = page.getByRole("button", { name: "Create Port" });
    await expect(createBtn).toBeVisible();
    await expect(page.getByRole("link", { name: "Create Port" })).toHaveCount(0);

    // The raw device_owner token must NEVER render anywhere on the page.
    await expect(page.getByText("compute:nova", { exact: false })).toHaveCount(0);
    await expect(page.getByText("network:router_interface", { exact: false })).toHaveCount(0);
    await expect(page.getByText("network:dhcp", { exact: false })).toHaveCount(0);

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("status buckets: DOWN is neutral (not error), every Neutron status renders a labelled chip", async ({
    page,
  }) => {
    await gotoPortList(page, { ports: makePorts() });

    await expect(row(page, "reserved-db-vip").getByText("Down").first()).toBeVisible();
    await expect(row(page, "web-01-eth0").getByText("Active").first()).toBeVisible();
    await expect(row(page, "staging-reserved").getByText(/Building/)).toBeVisible();
    await expect(row(page, "broken-port").getByText("Error")).toBeVisible();
  });

  test("attachment names the attached resource: instance link, router link by short id, system labels — never raw tokens", async ({
    page,
  }) => {
    await gotoPortList(page, { ports: makePorts() });

    // compute:nova → link to the instance, named after the INSTANCE (not an
    // "Attached to …" sentence).
    const instanceLink = row(page, "web-01-eth0").getByRole("link", { name: "web-01", exact: true });
    await expect(instanceLink).toHaveAttribute("href", "/servers/srv-web-01");

    // router_interface (unnamed port) → the ROUTER, named by the batched
    // `GET /v2.0/routers` join — not "Router interface", and not the raw id.
    const rIface = rowById(page, PortIdFor("network:router_interface"));
    await expect(
      rIface.getByRole("link", { name: "edge-router", exact: true }),
    ).toHaveAttribute("href", "/routers/rtr-edge-01");

    // dhcp (unnamed, system, no navigable link) → plain "DHCP" text.
    const dhcpRow = rowById(page, PortIdFor("network:dhcp"));
    await expect(dhcpRow.getByText("DHCP", { exact: true })).toBeVisible();

    // Unattached → muted "Unattached" text.
    await expect(row(page, "reserved-db-vip").getByText("Unattached")).toBeVisible();
  });

  test("unnamed system ports fall back to a short id in the Name column (never blank)", async ({
    page,
  }) => {
    await gotoPortList(page, { ports: makePorts() });
    const dhcpId = PortIdFor("network:dhcp");
    await expect(rowById(page, dhcpId).getByRole("link", { name: shortId(dhcpId) })).toBeVisible();
  });
});

// Small local helper: resolve a port id by its device_owner from the shared fixture,
// so tests never hardcode UUIDs for the unnamed system rows.
function PortIdFor(deviceOwner: string): string {
  const p = makePorts().find((x) => x.device_owner === deviceOwner);
  if (!p) throw new Error(`no fixture port with device_owner ${deviceOwner}`);
  return p.id;
}

/* ========================================================================== *
 * B. ATTACHMENT FACET — the sharp SNAT-vs-router split
 * ========================================================================== */

test.describe("Ports list — Attachment facet (mock)", () => {
  test("Router excludes the SNAT port; System includes it alongside dhcp/floatingip", async ({
    page,
  }) => {
    await gotoPortList(page, { ports: makePorts() });
    await expect(toolbarCount(page)).toHaveText("10");

    await addOptionFilter(page, "Attachment", "Router");
    // router_interface + router_gateway rows only.
    await expect(rowById(page, PortIdFor("network:router_interface"))).toBeVisible();
    await expect(rowById(page, PortIdFor("network:router_gateway"))).toBeVisible();
    await expect(rowById(page, PortIdFor("network:router_centralized_snat"))).toHaveCount(0);
    await expect(toolbarCount(page)).toHaveText("2");

    await page.reload();
    await addOptionFilter(page, "Attachment", "System");
    await expect(rowById(page, PortIdFor("network:router_centralized_snat"))).toBeVisible();
    await expect(rowById(page, PortIdFor("network:dhcp"))).toBeVisible();
    await expect(row(page, "fip-agent-port")).toBeVisible();
    await expect(rowById(page, PortIdFor("network:router_interface"))).toHaveCount(0);
    await expect(toolbarCount(page)).toHaveText("3");
  });

  test("Instance narrows to compute:nova; Unattached narrows to empty-owner ports", async ({
    page,
  }) => {
    await gotoPortList(page, { ports: makePorts() });

    await addOptionFilter(page, "Attachment", "Instance");
    await expect(row(page, "web-01-eth0")).toBeVisible();
    await expect(row(page, "reserved-db-vip")).toHaveCount(0);
    await expect(toolbarCount(page)).toHaveText("1");

    await page.reload();
    await addOptionFilter(page, "Attachment", "Unattached");
    // reserved-db-vip · staging-reserved (BUILD) · broken-port (ERROR) · noaddr-port.
    await expect(row(page, "reserved-db-vip")).toBeVisible();
    await expect(row(page, "noaddr-port")).toBeVisible();
    await expect(row(page, "web-01-eth0")).toHaveCount(0);
    await expect(toolbarCount(page)).toHaveText("4");
  });
});

/* ========================================================================== *
 * C. STATUS FACET + SEARCH
 * ========================================================================== */

test.describe("Ports list — status facet + search (mock)", () => {
  test("Status facet narrows to Down", async ({ page }) => {
    await gotoPortList(page, { ports: makePorts() });
    await addOptionFilter(page, "Status", "Down");
    await expect(row(page, "reserved-db-vip")).toBeVisible();
    await expect(row(page, "noaddr-port")).toBeVisible();
    await expect(row(page, "web-01-eth0")).toHaveCount(0);
    await expect(toolbarCount(page)).toHaveText("2");
  });

  test("free-text Name search narrows, clears, and shows the empty-filtered state", async ({
    page,
  }) => {
    await gotoPortList(page, { ports: makePorts() });
    await addFreeFilter(page, "Name", "reserved-db-vip");
    await expect(row(page, "reserved-db-vip")).toBeVisible();
    await expect(row(page, "web-01-eth0")).toHaveCount(0);
    await expect(toolbarCount(page)).toHaveText("1");

    await page.reload();
    await addFreeFilter(page, "Name", "zzz-no-such-port");
    await expect(page.getByText("No ports match your filters")).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("0");
  });

  test("Network free-text filter narrows by the resolved network name", async ({ page }) => {
    await gotoPortList(page, { ports: makePorts() });
    await addFreeFilter(page, "Network", "shared-services");
    await expect(row(page, "fip-agent-port")).toBeVisible();
    await expect(row(page, "web-01-eth0")).toHaveCount(0);
  });
});

/* ========================================================================== *
 * D. COLUMNS POPOVER — optional toggle; Name + Status locked
 * ========================================================================== */

test.describe("Ports list — columns popover (mock)", () => {
  test("toggling Admin State shows/hides it; locked Name + Status cannot hide", async ({
    page,
  }) => {
    await gotoPortList(page, { ports: makePorts() });
    await expect(page.getByRole("columnheader", { name: /^Admin State/ })).toHaveCount(0);

    await page.getByRole("button", { name: "Columns" }).click();
    await expect(page.getByRole("menuitemcheckbox", { name: "Name" })).toBeDisabled();
    await expect(page.getByRole("menuitemcheckbox", { name: "Status" })).toBeDisabled();

    await page.getByRole("menuitemcheckbox", { name: "Admin State" }).click();
    await expect(page.getByRole("columnheader", { name: /^Admin State/ })).toBeVisible();

    await page.getByRole("menuitemcheckbox", { name: "Admin State" }).click();
    await expect(page.getByRole("columnheader", { name: /^Admin State/ })).toHaveCount(0);
  });
});

/* ========================================================================== *
 * E. ROW NAVIGATION
 * ========================================================================== */

test.describe("Ports list — row navigation (mock)", () => {
  test("the row kebab exposes View details · Edit · Delete", async ({ page }) => {
    await gotoPortList(page, { ports: makePorts() });
    const menu = await openKebab(page, "reserved-db-vip");
    await expect(menu.getByRole("menuitem", { name: "View details" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Edit" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Delete" })).toBeVisible();
  });

  test("Name link href targets /ports/{id} and navigates there", async ({ page }) => {
    await gotoPortList(page, { ports: makePorts() });
    const link = row(page, "reserved-db-vip").getByRole("link", { name: "reserved-db-vip" });
    await expect(link).toHaveAttribute("href", `/ports/${PORT_IDS["reserved-db-vip"]}`);
    await link.click();
    await page.waitForURL(`**/ports/${PORT_IDS["reserved-db-vip"]}`);
  });

  test("kebab Edit navigates to /ports/{id}", async ({ page }) => {
    await gotoPortList(page, { ports: makePorts() });
    const menu = await openKebab(page, "reserved-db-vip");
    await menu.getByRole("menuitem", { name: "Edit" }).click();
    await page.waitForURL(`**/ports/${PORT_IDS["reserved-db-vip"]}`);
  });
});

/* ========================================================================== *
 * F. ROW DELETE GATING — exact hint copy per attachment class
 * ========================================================================== */

test.describe("Ports list — row delete gating (mock)", () => {
  test("an unattached user port's Delete is enabled", async ({ page }) => {
    await gotoPortList(page, { ports: makePorts() });
    const menu = await openKebab(page, "reserved-db-vip");
    await expect(menu.getByRole("menuitem", { name: "Delete" })).toBeEnabled();
  });

  test("a compute:nova port's Delete is disabled — hint 'managed by its instance', no lock glyph", async ({
    page,
  }) => {
    await gotoPortList(page, { ports: makePorts() });
    const menu = await openKebab(page, "web-01-eth0");
    const item = menu.getByRole("menuitem", { name: "Delete" });
    await expect(item).toBeDisabled();
    await expect(item).toContainText("managed by its instance");
    // Gated controls render plain-disabled with a text reason — no padlock glyph.
    // Only the item's own trash icon renders.
    await expect(item.locator("svg")).toHaveCount(1);
  });

  test("a router_interface port's Delete is disabled — hint 'managed by its router', no lock glyph", async ({
    page,
  }) => {
    await gotoPortList(page, { ports: makePorts() });
    const menu = await openKebabById(page, PortIdFor("network:router_interface"));
    const item = menu.getByRole("menuitem", { name: "Delete" });
    await expect(item).toBeDisabled();
    await expect(item).toContainText("managed by its router");
    await expect(item.locator("svg")).toHaveCount(1);
  });

  test("a dhcp system port's Delete is disabled — hint 'system-managed', no lock glyph", async ({
    page,
  }) => {
    await gotoPortList(page, { ports: makePorts() });
    const menu = await openKebabById(page, PortIdFor("network:dhcp"));
    const item = menu.getByRole("menuitem", { name: "Delete" });
    await expect(item).toBeDisabled();
    await expect(item).toContainText("system-managed");
    await expect(item.locator("svg")).toHaveCount(1);
  });
});

/* ========================================================================== *
 * G. SINGLE-ROW DELETE (type-DELETE confirm) + 409 race
 * ========================================================================== */

test.describe("Ports list — single delete (mock)", () => {
  test("delete an eligible port → type DELETE → success toast → row removed", async ({ page }) => {
    const ctx = await gotoPortList(page, { ports: makePorts() });
    const menu = await openKebab(page, "reserved-db-vip");
    await menu.getByRole("menuitem", { name: "Delete" }).click();

    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    // Generated dialog copy: singular title, a lede naming the port, and a
    // confirm label that is just the verb (the count belongs to bulk).
    await expect(dlg.getByRole("heading", { name: "Delete Port" })).toBeVisible();
    await expect(dlg.getByText("Delete port reserved-db-vip?")).toBeVisible();

    const confirm = dlg.getByRole("button", { name: "Delete", exact: true });
    await expect(confirm).toBeDisabled();
    // ONE target, so the gate expects that port's own name.
    await dlg.getByLabel("Type reserved-db-vip to confirm").fill("reserved-db-vip");
    await expect(confirm).toBeEnabled();
    await confirm.click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Deleted Port reserved-db-vip");
    expect(ctx.calls.deletes).toContain(PORT_IDS["reserved-db-vip"]);
    await expect(row(page, "reserved-db-vip")).toHaveCount(0, { timeout: 10_000 });
  });

  test("409 race on an ostensibly-editable port surfaces Neutron's message verbatim", async ({
    page,
  }) => {
    const ctx = await gotoPortList(page, {
      ports: makePorts(),
      fail: { deleteIds: new Set([PORT_IDS["reserved-db-vip"]]) },
    });
    const menu = await openKebab(page, "reserved-db-vip");
    await menu.getByRole("menuitem", { name: "Delete" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Type reserved-db-vip to confirm").fill("reserved-db-vip");
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toast(page, "error")).toBeVisible({ timeout: 10_000 });
    await expect(toast(page, "error").locator("[data-description]")).toContainText(
      "Unable to complete operation on port: the port is in use.",
    );
    expect(ctx.calls.deletes).toContain(PORT_IDS["reserved-db-vip"]);
    await expect(row(page, "reserved-db-vip")).toBeVisible();
  });
});

/* ========================================================================== *
 * H. BULK DELETE — three selection-bar eligibility states
 * ========================================================================== */

test.describe("Ports list — bulk delete selection-bar (mock)", () => {
  async function selectRow(page: Page, name: string) {
    await row(page, name).getByRole("checkbox", { name: "Select row" }).click();
  }
  async function selectRowById(page: Page, id: string) {
    await rowById(page, id).getByRole("checkbox", { name: "Select row" }).click();
  }
  /** The selection bar's own Delete button — scoped so a count-pill badge inside it
   *  (e.g. "Delete 1/3") never collides with a role-name match elsewhere on the page. */
  function selBarDelete(page: Page) {
    return page.locator('[class*="selBar"]').getByRole("button", { name: /Delete/ });
  }

  test("all-eligible selection: plain 'Delete' (no badge), title 'Delete all N'", async ({
    page,
  }) => {
    await gotoPortList(page, { ports: makePorts() });
    await selectRow(page, "reserved-db-vip");
    await selectRow(page, "broken-port");

    await expect(page.getByText("2 selected")).toBeVisible();
    const del = selBarDelete(page);
    await expect(del).toHaveText("Delete");
    await expect(del).toBeEnabled();
    // The reason lives on a ReasonTooltip wrapping the button (not a
    // native title=) — hover reveals it via the accessible Radix tooltip.
    await del.hover();
    await expect(page.getByRole("tooltip")).toHaveText("Delete all 2");
    // No eligibility badge/caption for an all-eligible selection.
    await expect(page.getByText(/means the delete applies to that many/)).toHaveCount(0);
  });

  test("mixed selection shows an elig/m count pill + caption; confirm lists the skip count", async ({
    page,
  }) => {
    await gotoPortList(page, { ports: makePorts() });
    await selectRow(page, "reserved-db-vip"); // eligible
    await selectRow(page, "web-01-eth0"); // instance-managed, ineligible
    await selectRowById(page, PortIdFor("network:dhcp")); // system, ineligible

    const del = selBarDelete(page);
    await expect(del).toContainText("1/3");
    await del.hover();
    await expect(page.getByRole("tooltip")).toHaveText(
      "Deletes 1 of 3. The rest are system-managed or not yours.",
    );
    // The selection bar carries no explanatory caption of its own;
    // the ONE disclosure lives in the confirm dialog's titled box, below.
    await expect(page.getByText(/means the delete applies to that many/)).toHaveCount(0);

    await del.click();
    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    // One titled box NAMES each skipped port and why.
    await expect(dlg.getByText("2 ports will be skipped")).toBeVisible();
    await expect(dlg.getByText("managed by its instance")).toBeVisible();
    await expect(dlg.getByText("system-managed port")).toBeVisible();
  });

  test("all-ineligible selection disables Delete with the flat reason", async ({ page }) => {
    await gotoPortList(page, { ports: makePorts() });
    await selectRowById(page, PortIdFor("network:dhcp"));
    await selectRowById(page, PortIdFor("network:router_interface"));

    const del = selBarDelete(page);
    await expect(del).toBeDisabled();
    await del.hover();
    await expect(page.getByRole("tooltip")).toHaveText(
      "None of your selected ports can be deleted right now",
    );
  });

  test("bulk delete: eligible ports delete, ineligible are skipped, success toast", async ({
    page,
  }) => {
    const ctx = await gotoPortList(page, { ports: makePorts() });
    await selectRow(page, "reserved-db-vip");
    await selectRow(page, "broken-port");
    await selectRow(page, "web-01-eth0"); // ineligible — skipped

    await selBarDelete(page).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dlg.getByRole("button", { name: /Delete 2 ports/ }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Deleted 2 Ports");
    expect(ctx.calls.deletes).toEqual(
      expect.arrayContaining([PORT_IDS["reserved-db-vip"], PORT_IDS["broken-port"]]),
    );
    expect(ctx.calls.deletes).not.toContain(PORT_IDS["web-01-eth0"]);
    await expect(row(page, "reserved-db-vip")).toHaveCount(0, { timeout: 10_000 });
    await expect(row(page, "web-01-eth0")).toBeVisible();
  });

  test("partial outcome — one deletable port 409s mid-delete → 'Deleted 1 of 2 Ports'", async ({
    page,
  }) => {
    const ctx = await gotoPortList(page, {
      ports: makePorts(),
      fail: { deleteIds: new Set([PORT_IDS["broken-port"]]) },
    });
    await selectRow(page, "reserved-db-vip");
    await selectRow(page, "broken-port");
    await selBarDelete(page).click();

    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dlg.getByRole("button", { name: /Delete 2 ports/ }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Deleted 1 of 2 Ports");
    expect(ctx.calls.deletes).toEqual(
      expect.arrayContaining([PORT_IDS["reserved-db-vip"], PORT_IDS["broken-port"]]),
    );
    await expect(row(page, "reserved-db-vip")).toHaveCount(0, { timeout: 10_000 });
    await expect(row(page, "broken-port")).toBeVisible();
  });
});

/* ========================================================================== *
 * I. TRANSITION POLL — a BUILD port settles to ACTIVE
 * ========================================================================== */

test.describe("Ports list — transition poll (mock)", () => {
  test("a BUILD port shows Building, then settles to Active via the always-on poll", async ({
    page,
  }) => {
    await gotoPortList(page, { ports: makePorts(), settleBuildAfterFirstRead: true });

    // First read: staging-reserved is mid-provision.
    await expect(row(page, "staging-reserved").getByText(/Building/)).toBeVisible();
    // The 5s transition poll re-reads → it settles to Active.
    await expect(row(page, "staging-reserved").getByText("Active")).toBeVisible({ timeout: 12_000 });
  });
});

/* ========================================================================== *
 * J. REFRESH — manual refresh re-reads Neutron + confirms
 * ========================================================================== */

test.describe("Ports list — refresh (mock)", () => {
  test("the Refresh button re-reads Neutron and confirms with a toast", async ({ page }) => {
    const ctx = await gotoPortList(page, { ports: makePorts() });
    await expect(row(page, "reserved-db-vip")).toBeVisible();
    const before = ctx.calls.list.length;

    await page.getByRole("button", { name: "Refresh" }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("List refreshed");
    expect(ctx.calls.list.length).toBeGreaterThan(before);
  });
});

/* ========================================================================== *
 * K. DATA STATES — loading · empty · error (+ Retry) · 401
 * ========================================================================== */

test.describe("Ports list — data states (mock)", () => {
  test("loading shows the skeleton before rows resolve", async ({ page }) => {
    await installPortsMock(page, { ports: makePorts(), delayMs: 1200 });
    await page.goto(PORT_LIST);

    await expect(page.getByRole("heading", { name: "Ports" })).toBeVisible();
    await expect(page.locator('[class*="skeletonRow"]').first()).toBeVisible();
    await expect(row(page, "reserved-db-vip")).toHaveCount(0);
    await expect(row(page, "reserved-db-vip")).toBeVisible({ timeout: 5_000 });
  });

  test("empty (zero ports) shows the friendly empty state + Create Port CTA opens the dialog", async ({
    page,
  }) => {
    await gotoPortList(page, { ports: [] });
    await expect(page.getByText("No ports yet")).toBeVisible();
    // The empty-state CTA is a dialog trigger (button), not a route link.
    const cta = page.getByRole("button", { name: "Create Port" }).last();
    await cta.click();
    // FormDialog generates the title from verb + resource → Title Case.
    await expect(page.getByRole("dialog").getByRole("heading", { name: "Create port" })).toBeVisible();
  });

  test("error (failed Neutron read) shows the friendly error card + Retry recovers", async ({
    page,
  }) => {
    const ctx = await gotoPortList(page, { fail: { list: true } });
    await expect(page.getByText("Couldn’t load ports")).toBeVisible();
    // The load-failure card is the friendly retry line — never a raw service
    // name + status code (CONTRIBUTING.md, "Required states").
    await expect(page.getByText("boom")).toHaveCount(0);
    await expect(page.getByText("500")).toHaveCount(0);

    ctx.fail.list = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(row(page, "reserved-db-vip")).toBeVisible();
  });
});

/* ========================================================================== *
 * L. ATTACH (unattached port → Instance / Router)
 *
 * Instance + Router ONLY — NO "Load balancer" target
 * (no attach-existing-port-to-LB operation exists).
 * ========================================================================== */

test.describe("Ports list — attach (mock)", () => {
  test("unattached row exposes Attach; the dialog offers Instance + Router, NEVER Load balancer", async ({
    page,
  }) => {
    await gotoPortList(page, { ports: makePorts() });
    const menu = await openKebab(page, "reserved-db-vip");
    await menu.getByRole("menuitem", { name: "Attach" }).click();

    const dlg = page.getByRole("dialog");
    await expect(dlg.getByRole("heading", { name: "Attach port" })).toBeVisible();

    // "Attach to" type select defaults to Instance and offers exactly two types.
    const typeSel = dlg.getByLabel("Attach to");
    await expect(typeSel).toHaveValue("instance");
    await expect(typeSel.locator("option")).toHaveText(["Instance", "Router"]);
    // A load balancer target must never appear.
    await expect(dlg.getByText("Load balancer")).toHaveCount(0);

    // Verbatim info note.
    await expect(
      dlg.getByText("The port keeps its fixed IP and MAC. The target must be in the same network."),
    ).toBeVisible();
  });

  test("a system-managed (instance) row does NOT offer Attach", async ({ page }) => {
    await gotoPortList(page, { ports: makePorts() });
    const menu = await openKebab(page, "web-01-eth0");
    await expect(menu.getByRole("menuitem", { name: "Attach" })).toHaveCount(0);
  });

  test("pick Instance target → submit → success toast, Nova os-interface called, row now attached", async ({
    page,
  }) => {
    const ctx = await gotoPortList(page, { ports: makePorts() });
    const menu = await openKebab(page, "reserved-db-vip");
    await menu.getByRole("menuitem", { name: "Attach" }).click();

    const dlg = page.getByRole("dialog");
    // Submit is plain-disabled until a target is chosen (reason in the title).
    const submit = dlg.getByRole("button", { name: "Attach" });
    await expect(submit).toBeDisabled();
    await expect(submit).toHaveAttribute("title", "Choose a target to attach to");

    await dlg.getByLabel("Instance").selectOption({ label: "web-01" });
    await expect(submit).toBeEnabled();
    await submit.click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText(
      "Attached Port reserved-db-vip to Instance web-01",
    );
    expect(ctx.calls.attachInterface).toEqual([
      { serverId: "srv-web-01", portId: PORT_IDS["reserved-db-vip"] },
    ]);
    // The list refetched → the port is now instance-managed, so its row menu
    // does not offer Attach.
    const menu2 = await openKebab(page, "reserved-db-vip");
    await expect(menu2.getByRole("menuitem", { name: "Attach" })).toHaveCount(0);
  });

  test("attach failure surfaces the service fault VERBATIM in the toast description", async ({
    page,
  }) => {
    await gotoPortList(page, { ports: makePorts(), fail: { attach: true } });
    const menu = await openKebab(page, "reserved-db-vip");
    await menu.getByRole("menuitem", { name: "Attach" }).click();

    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Instance").selectOption({ label: "web-01" });
    await dlg.getByRole("button", { name: "Attach" }).click();

    await expect(toast(page, "error")).toBeVisible({ timeout: 10_000 });
    await expect(toast(page, "error").locator("[data-description]")).toContainText(
      "Instance web-01 is not ready to accept a network interface.",
    );
    await expect(row(page, "reserved-db-vip").getByText("Unattached")).toBeVisible();
  });
});
