/**
 * Instance detail (`/servers/[id]`) surfaces — Networks subnet column, attach-interface
 * subnet selector, assign-floating-IP source, attach-volume, header ID copy, volume
 * Resize, Action Log UTC label and dialog hints — against the intercepted OpenStack-proxy
 * + skyline mock (fixtures/mock-server-detail.ts).
 *
 *   Networks Subnet column — header order Port · Fixed IP · Subnet · CIDR · Floating IP ·
 *           Network · MAC · Actions; subnet name+cidr render row-aligned with the Fixed
 *           IP; a dual-stack port stacks two lines.
 *   Attach-interface Subnet selector — appears only for a >1-subnet network (collapses
 *           for ≤1); "Any subnet" → one-call net_id attach (no port create); a specific
 *           subnet → leak hint + the create-port-then-attach 2-call flow (POST /ports
 *           then POST /os-interface {port_id}); the leaked-port error (port OK, attach
 *           500) names the port.
 *   Assign-FIP Source segment — "use a free FIP" (associate existing) vs "allocate from
 *           external network" (POST /floatingips with floating_network_id [+ subnet_id],
 *           port_id); the Neutron 400 ExternalGatewayForFloatingIPNotFound surfaces
 *           verbatim.
 *   Attach-volume — no Device field; attach sends no device.
 *   Header ID copy — checkmark swap, no "Copied" pill.
 *   Volumes Resize — enabled; opens the shared extend dialog.
 *   Action Log — timestamps carry a visible "UTC" label (naive Nova times parsed as UTC,
 *           not shifted to local).
 *   Removed dialog hints are absent.
 *
 * These flows run in full only on the mock. The live smoke
 * (servers-detail-live-smoke.spec.ts) stays read-only; any real attach / allocate /
 * detach against the cloud is an opt-in `test.fixme` there, never run.
 *
 * Selectors prefer accessible roles / labels / text and the stable `dlg-<key>`
 * field ids the app already ships (not test-only hooks).
 */
import { test, expect, type Page, type Locator } from "@playwright/test";

import { seedSession, singleProjectSession } from "./fixtures/mock-overview";
import {
  installServerDetailMock,
  detailDualStackPorts,
  detailFloatingIpsPortFree,
  CREATED_PORT_ID,
  DETAIL_SERVER_ID,
  DETAIL_SERVER_NAME,
  type ServerDetailMockCtx,
  type ServerDetailMockInit,
  type NovaInstanceAction,
} from "./fixtures/mock-server-detail";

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
  init: ServerDetailMockInit = {},
): Promise<ServerDetailMockCtx> {
  await seedSession(page, singleProjectSession);
  const ctx = await installServerDetailMock(page, init);
  await page.goto(`/servers/${DETAIL_SERVER_ID}`);
  return ctx;
}

const heading = (page: Page) =>
  page.getByRole("heading", { level: 1, name: DETAIL_SERVER_NAME });

const dialog = (page: Page): Locator => page.getByRole("dialog");

const dlgBtn = (page: Page, name: string): Locator =>
  dialog(page).getByRole("button", { name, exact: true });

async function openMore(page: Page) {
  await page.getByRole("button", { name: /More/ }).click();
}

async function clickMenuItem(page: Page, name: string) {
  await openMore(page);
  await page.getByRole("menuitem", { name, exact: true }).click();
}

/** Expand a collapsible section by its header button, if not already open. */
async function openSection(page: Page, name: RegExp) {
  const header = page.getByRole("button", { name }).first();
  if ((await header.getAttribute("aria-expanded")) === "false") await header.click();
}

/* ============================= Networks Subnet column ===================== */

test.describe("Instance detail — Networks Subnet column (mock)", () => {
  test("header order is Port · Fixed IP · Subnet · CIDR · Floating IP · Network · MAC · Actions, and subnet name+cidr render", async ({
    page,
  }) => {
    const consoleErrors = trackConsoleErrors(page);
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();
    await openSection(page, /Networks/);

    // Subnet and its discrete CIDR column sit between Fixed IP and Floating IP.
    const headerCells = page.locator('#section-networks [class*="colHead"]');
    await expect(headerCells).toHaveText([
      "Port",
      "Fixed IP",
      "Subnet",
      "CIDR",
      "Floating IP",
      "Network",
      "MAC",
      "Actions",
    ]);

    // The subnet name + CIDR are resolved from the Neutron subnets fetch and
    // render paired with the fixed IP (sub-1 → web-subnet / 10.0.4.0/24).
    const net = page.locator("#section-networks");
    await expect(net.getByText("web-subnet", { exact: true })).toBeVisible();
    await expect(net.getByText("10.0.4.0/24", { exact: true })).toBeVisible();
    await expect(net.getByText("10.0.4.21", { exact: true })).toBeVisible();

    // The Subnet column needs one extra subnets fetch alongside ports/fips/networks.
    expect(ctx.calls.subnets.length).toBeGreaterThan(0);
    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });

  test("a dual-stack port stacks two Subnet lines, row-aligned with the two Fixed IPs", async ({
    page,
  }) => {
    await gotoDetail(page, { ports: detailDualStackPorts });
    await expect(heading(page)).toBeVisible();
    await openSection(page, /Networks/);

    const net = page.locator("#section-networks");
    // Both fixed IPs …
    await expect(net.getByText("10.0.4.21", { exact: true })).toBeVisible();
    await expect(net.getByText("2001:db8:4::21", { exact: true })).toBeVisible();
    // … each paired with its own subnet name + CIDR (stacked).
    await expect(net.getByText("web-subnet", { exact: true })).toBeVisible();
    await expect(net.getByText("10.0.4.0/24", { exact: true })).toBeVisible();
    await expect(net.getByText("web-subnet6", { exact: true })).toBeVisible();
    await expect(net.getByText("2001:db8:4::/64", { exact: true })).toBeVisible();
  });
});

/* ===================== attach-interface subnet =================== */

test.describe("Instance detail — attach-interface subnet (mock)", () => {
  async function openAttach(page: Page) {
    await clickMenuItem(page, "Attach interface");
    await expect(page.getByRole("heading", { name: "Attach interface" })).toBeVisible();
  }

  test('multi-subnet network shows the Subnet select; "Any subnet" → one-call net_id attach (no port create)', async ({
    page,
  }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();
    await openAttach(page);

    // net-eu-1 carries 2 subnets → the Subnet select is shown (auto-collapse off).
    await page.locator("#dlg-net").selectOption({ value: "net-eu-1" });
    const subnet = page.locator("#dlg-subnet");
    await expect(subnet).toBeVisible({ timeout: 6_000 });
    // It offers the "Any subnet" sentinel first, then the network's subnets.
    await expect(subnet.locator("option")).toHaveCount(3); // Any subnet + 2 subnets
    await expect(subnet).toContainText("Any subnet");

    // The picker fetched THIS network's subnets.
    expect(ctx.calls.subnets.some((u) => u.includes("network_id=net-eu-1"))).toBe(true);

    // Leaving "Any subnet" → a plain one-call attach (no leak hint, no port create).
    await expect(page.getByText(/A port is created on this subnet first/)).toHaveCount(0);
    await dlgBtn(page, "Attach").click();

    await expect(page.getByText(/Attached Interface to Instance/)).toBeVisible();
    expect(ctx.calls.portCreate).toHaveLength(0);
    expect(ctx.calls.interfaceAttach).toEqual([{ net_id: "net-eu-1" }]);
  });

  test("single-subnet network auto-collapses the Subnet select", async ({ page }) => {
    await gotoDetail(page);
    await expect(heading(page)).toBeVisible();
    await openAttach(page);

    // net-eu-1 (2 subnets, chosen explicitly — the picker has no silent default) →
    // Subnet field shown …
    await page.locator("#dlg-net").selectOption({ value: "net-eu-1" });
    await expect(page.locator("#dlg-subnet")).toBeVisible({ timeout: 6_000 });
    // … switching to net-mgmt (1 subnet) collapses it.
    await page.locator("#dlg-net").selectOption({ value: "net-mgmt" });
    await expect(page.locator("#dlg-subnet")).toHaveCount(0, { timeout: 6_000 });
  });

  test("a specific subnet shows the leak hint and drives the create-port-then-attach 2-call flow", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();
    await openAttach(page);

    await page.locator("#dlg-net").selectOption({ value: "net-eu-1" });
    const subnet = page.locator("#dlg-subnet");
    await expect(subnet).toBeVisible({ timeout: 6_000 });
    await subnet.selectOption({ value: "sub-1b" });

    // The leak warning hint appears for a specific (non-"Any subnet") subnet.
    await expect(
      page.getByText(/A port is created on this subnet first, then attached/),
    ).toBeVisible();

    await dlgBtn(page, "Attach").click();
    await expect(page.getByText(/Attached Interface to Instance/)).toBeVisible({ timeout: 8_000 });

    // 2-call flow: Neutron POST /ports {network_id, fixed_ips:[{subnet_id}]} …
    expect(ctx.calls.portCreate).toEqual([
      { network_id: "net-eu-1", fixed_ips: [{ subnet_id: "sub-1b" }] },
    ]);
    // … then Nova POST /os-interface {port_id: <the created port>}.
    expect(ctx.calls.interfaceAttach).toEqual([{ port_id: CREATED_PORT_ID }]);
  });

  test("leaked-port error (port create OK, attach 500) surfaces a toast naming the port", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, { failInterfaceAttach: true });
    await expect(heading(page)).toBeVisible();
    await openAttach(page);

    await page.locator("#dlg-net").selectOption({ value: "net-eu-1" });
    const subnet = page.locator("#dlg-subnet");
    await expect(subnet).toBeVisible({ timeout: 6_000 });
    await subnet.selectOption({ value: "sub-1" });
    await dlgBtn(page, "Attach").click();

    // The port WAS created, then the Nova attach failed → the error names the
    // leaked port so the operator can remove it (never swallowed).
    await expect(page.getByText(new RegExp(CREATED_PORT_ID))).toBeVisible({ timeout: 8_000 });
    await expect(page.getByText(/left unattached/)).toBeVisible();

    expect(ctx.calls.portCreate).toHaveLength(1);
    // The attach was attempted against the created port (then 500'd).
    expect(ctx.calls.interfaceAttach).toEqual([{ port_id: CREATED_PORT_ID }]);
  });
});

/* ===================== assign-FIP source segment ================ */

test.describe("Instance detail — assign-FIP source (mock)", () => {
  async function openAssign(page: Page) {
    await clickMenuItem(page, "Assign floating IP");
    await expect(page.getByRole("heading", { name: "Assign floating IP" })).toBeVisible();
  }

  test('"use a free FIP" branch associates an existing FIP (PUT) — no allocate', async ({
    page,
  }) => {
    // The default fixture's port already carries a floating IP on its only fixed IP, so
    // the target-port picker excludes it — this variant leaves the port free to associate
    // a new floating IP onto, which is what this test exercises.
    const ctx = await gotoDetail(page, { floatingIps: detailFloatingIpsPortFree });
    await expect(heading(page)).toBeVisible();
    await openAssign(page);

    // The Source segment defaults to associating a free FIP.
    await expect(page.getByRole("tab", { name: "Use a free floating IP" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await dlgBtn(page, "Assign").click();

    await expect(page.getByText(/Assigned Floating IP to Instance/)).toBeVisible();
    // Associate-only: PUT floatingips/{id} with the instance's port; no POST.
    expect(ctx.calls.fipAssociate).toEqual([
      { id: "fip-free-2", port_id: "port-eth0-1111" },
    ]);
    expect(ctx.calls.fipCreate).toHaveLength(0);
  });

  test('"allocate from external network" branch POSTs /floatingips {floating_network_id, port_id}', async ({
    page,
  }) => {
    // The port must still be a valid allocate target, so it carries no floating IP.
    const ctx = await gotoDetail(page, { floatingIps: detailFloatingIpsPortFree });
    await expect(heading(page)).toBeVisible();
    await openAssign(page);

    await page.getByRole("tab", { name: "Allocate from external network" }).click();

    // External-network select offers the only router:external net (public)
    // but is not preselected (no silent first-option default for an allocating
    // action); Assign stays disabled until it is chosen.
    const extNet = page.locator("#dlg-extNet");
    await expect(extNet).toBeVisible();
    await expect(extNet).toContainText("public");
    await expect(dlgBtn(page, "Assign")).toBeDisabled();
    await extNet.selectOption({ value: "net-ext" });
    // External subnet is optional and defaults to "Any subnet".
    await expect(page.locator("#dlg-extSubnet")).toBeVisible();

    await expect(dlgBtn(page, "Assign")).toBeEnabled();
    await dlgBtn(page, "Assign").click();
    await expect(page.getByText(/Assigned Floating IP to Instance/)).toBeVisible();

    // Allocate hits POST /floatingips with the external net + the target port;
    // "Any subnet" → no subnet_id; single-fixed-IP port → no fixed_ip_address.
    expect(ctx.calls.fipCreate).toEqual([
      { floating_network_id: "net-ext", port_id: "port-eth0-1111" },
    ]);
    expect(ctx.calls.fipAssociate).toHaveLength(0);
  });

  test("allocate with a specific external subnet threads subnet_id into the POST", async ({
    page,
  }) => {
    // The port carries no floating IP, so it is a valid allocate target.
    const ctx = await gotoDetail(page, { floatingIps: detailFloatingIpsPortFree });
    await expect(heading(page)).toBeVisible();
    await openAssign(page);

    await page.getByRole("tab", { name: "Allocate from external network" }).click();
    await page.locator("#dlg-extNet").selectOption({ value: "net-ext" });
    const extSubnet = page.locator("#dlg-extSubnet");
    await expect(extSubnet).toBeVisible();
    await extSubnet.selectOption({ value: "ext-sub" });

    await dlgBtn(page, "Assign").click();
    await expect(page.getByText(/Assigned Floating IP to Instance/)).toBeVisible();

    expect(ctx.calls.fipCreate).toEqual([
      { floating_network_id: "net-ext", port_id: "port-eth0-1111", subnet_id: "ext-sub" },
    ]);
  });

  test("Neutron 400 ExternalGatewayForFloatingIPNotFound surfaces verbatim", async ({
    page,
  }) => {
    const VERBATIM =
      "External network net-ext is not reachable from subnet sub-1. Therefore, cannot associate Port port-eth0-1111 with a Floating IP.";
    // The port carries no floating IP, so it is a valid allocate target.
    const ctx = await gotoDetail(page, {
      fipAllocateError: VERBATIM,
      floatingIps: detailFloatingIpsPortFree,
    });
    await expect(heading(page)).toBeVisible();
    await openAssign(page);

    await page.getByRole("tab", { name: "Allocate from external network" }).click();
    await page.locator("#dlg-extNet").selectOption({ value: "net-ext" });
    await dlgBtn(page, "Assign").click();

    // The raw Neutron message is passed through (NOT masked by a generic copy).
    await expect(page.getByText(VERBATIM)).toBeVisible({ timeout: 8_000 });
    expect(ctx.calls.fipCreate).toHaveLength(1);
  });
});

/* ===================== attach-volume has no device ================== */

test.describe("Instance detail — attach volume has no Device field (mock)", () => {
  test("the Device field is gone; attach sends only the volume id", async ({ page }) => {
    const ctx = await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Attach volume");
    await expect(page.getByRole("heading", { name: "Attach volume" })).toBeVisible();

    await expect(page.locator("#dlg-device")).toHaveCount(0);
    await expect(dialog(page).getByText(/Device/)).toHaveCount(0);

    await page.locator("#dlg-vol").selectOption({ value: "vol-scratch" });
    await dlgBtn(page, "Attach").click();

    await expect(page.getByText(/Attached Volume to Instance/)).toBeVisible();
    expect(ctx.calls.volumeAttachBodies[0]).toEqual({ volumeId: "vol-scratch" });
    expect(ctx.calls.volumeAttachBodies[0]).not.toHaveProperty("device");
  });
});

/* ===================== header ID copy checkmark ================== */

test.describe("Instance detail — header ID copy (mock)", () => {
  test("copying swaps to a checkmark with NO 'Copied' pill", async ({ page }) => {
    // The checkmark follows a write that landed, so the clipboard must accept it.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    const copyBtn = page.getByRole("button", { name: "Copy instance ID" });
    await expect(copyBtn).toBeVisible();
    await copyBtn.click();

    // The control's accessible name flips to "Copied" (checkmark swap) …
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
    // … but there is no visible "Copied" text pill (only the checkmark + an accessible
    // label).
    await expect(page.getByText("Copied", { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("status").filter({ hasText: "Copied" }),
    ).toHaveCount(0);
  });
});

/* ======================= Volumes Resize is enabled ======================== */

// The row reaches Cinder's grow-only `os-extend` through the same shared dialog the
// Volumes screens open.
test.describe("Instance detail — Volumes Resize is enabled (mock)", () => {
  test("Resize action is enabled and opens the shared extend dialog", async ({ page }) => {
    await gotoDetail(page);
    await expect(heading(page)).toBeVisible();
    await openSection(page, /Volumes/);

    const resize = page.getByRole("button", { name: /Resize volume root-disk/ });
    await expect(resize).toBeVisible();
    await expect(resize).toBeEnabled();

    await resize.click();
    // The shared volume Extend form, not a local copy — its grow-only note is
    // the tell (the full os-extend flow is covered in servers-detail-day2).
    await expect(page.getByRole("dialog").getByText(/Grow only/i)).toBeVisible();
  });
});

/* ===================== Action Log UTC label ==================== */

test.describe("Instance detail — Action Log UTC label (mock)", () => {
  test("timestamps render with a visible 'UTC' label", async ({ page }) => {
    await gotoDetail(page);
    await expect(heading(page)).toBeVisible();
    await openSection(page, /Action Log/);

    const log = page.locator("#section-actionlog");
    // Every displayed time is labelled UTC (no bare timestamp).
    await expect(log.getByText(/\bUTC\b/).first()).toBeVisible();
  });

  test("a naive Nova timestamp is parsed as UTC (hour not shifted to local) and labelled", async ({
    page,
  }) => {
    // Nova os-instance-actions start_time is naive ISO-8601 (no Z). It is read as UTC,
    // not local — so 08:30 stays 08:30 UTC, never re-offset.
    const naive: NovaInstanceAction[] = [
      {
        action: "reboot",
        request_id: "req-utc",
        user_id: "deploy@example.test",
        project_id: "proj-a-0001",
        start_time: "2026-06-20T08:30:00", // naive — no offset
        message: null,
      },
    ];
    await gotoDetail(page, { instanceActions: naive });
    await expect(heading(page)).toBeVisible();
    await openSection(page, /Action Log/);

    await expect(
      page.locator("#section-actionlog").getByText("20 Jun 2026, 08:30 UTC"),
    ).toBeVisible();
  });
});

/* ========================= removed dialog hints =========================== */

test.describe("Instance detail — removed dialog hints (mock)", () => {
  test("the Edit-description dialog shows no PUT hint", async ({
    page,
  }) => {
    await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await page.getByRole("button", { name: "Edit description" }).click();
    await expect(page.getByRole("heading", { name: "Edit description" })).toBeVisible();

    const dlg = dialog(page);
    await expect(dlg.getByText(/PUT \/servers/)).toHaveCount(0);
    await expect(dlg.getByText(/Free-text/)).toHaveCount(0);
  });

  test("Manage-security-groups shows no transfer helper line", async ({
    page,
  }) => {
    await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Manage security groups");
    // The title is generated from the verb the toast uses
    // (VERBS.update, "Updated Security Groups on Instance …"), not hand-written.
    await expect(
      page.getByRole("heading", { name: "Update security groups" }),
    ).toBeVisible();

    await expect(
      page.getByText(/move it between columns/),
    ).toHaveCount(0);
    await expect(page.getByText(/Changes apply on Apply/)).toHaveCount(0);
  });

  test("Edit-tags shows no chips helper hint", async ({ page }) => {
    await gotoDetail(page);
    await expect(heading(page)).toBeVisible();

    await clickMenuItem(page, "Edit tags");
    await expect(page.getByRole("heading", { name: "Edit tags" })).toBeVisible();

    // The chips input is present (placeholder); the helper hint line is not.
    await expect(dialog(page).getByPlaceholder("Add a tag…")).toBeVisible();
    await expect(page.getByText(/press Enter or .* to add/)).toHaveCount(0);
    await expect(page.getByText(/Click .* to remove/)).toHaveCount(0);
  });
});
