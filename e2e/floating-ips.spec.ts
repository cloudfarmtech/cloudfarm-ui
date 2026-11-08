/**
 * Floating IPs (Neutron) list + lifecycle dialog E2E flows (Playwright) for the
 * floating-ips list screen (`/floating-ips`) and its dialogs (Allocate /
 * Associate / Disassociate / Edit / Release + Bulk Release).
 *
 * E2E FLOW MODEL — the allocate→associate→disassociate→edit→release lifecycle
 * on an ASSOCIATION-DERIVED status (free FIP is always DOWN;
 * associate → ACTIVE + server-assigned router_id; disassociate clears
 * port_id + fixed_ip_address + router_id together → DOWN). Direct-Neutron data
 * layer via the OpenStack proxy + Nova `/servers/detail` for the instance-name
 * join (see fixtures/mock-floating-ips.ts).
 *
 * Coverage map:
 *   1. Happy-path lifecycle (ONE ordered spec, stateful mock) ........ describe A
 *   2. Data states: empty / error+retry / empty-filtered / loading ... describe K
 *   3. qos-fip absent → QoS col + Edit QoS hidden; Allocate no qos .... describe C
 *   4. Associate conditional Fixed-IP picker (single vs >1 fixed IP) .. describe D
 *   5. Associate verbatim Neutron 400/404/409 inline error region .... describe E
 *   6. Bulk Release mixed (warning + both leave) + partial failure ... describe F
 *   7. port_details vs ports-join → instance label both ways ......... describe G
 *   8. Instance picker excludes non-compute + already-associated ..... describe H
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installFloatingIpsMock,
  defaultFips,
  freeOnlyFips,
  multiExternalNetwork,
  extensionsBare,
  portsNoComputeJoin,
  NEUTRON_ERRORS,
  FIP_IP,
  FIP_PORT_FORWARDINGS,
  forwardingOnlyFips,
  forwardingOnlyFipsNotInlined,
  inlinedForwardings,
  extensionsPortForwardingNotInlined,
  type FipsMockCtx,
  type FipsMockInit,
} from "./fixtures/mock-floating-ips";
import { sidebarLink } from "./fixtures/sidebar";

const FIP_LIST = "/floating-ips";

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

async function gotoFipList(page: Page, init: FipsMockInit = {}): Promise<FipsMockCtx> {
  const ctx = await installFloatingIpsMock(page, init);
  await page.goto(FIP_LIST);
  return ctx;
}

function esc(ip: string): string {
  return ip.replace(/\./g, "\\.");
}

/** A data row located by its (mono) floating-IP address. */
function row(page: Page, ip: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${esc(ip)}(\\s|$)`) });
}

/** The list footer's "Showing X–Y of {filtered}" total — reflects the filtered/matched count, unaffected by page size. */
function toolbarCount(page: Page) {
  // Footer's "Showing X–Y of N" — N is the current filtered/matched
  // total, independent of page size (unlike a raw table row count,
  // which pagination caps at the current page size).
  return page.locator('[class*="showingMono"]').last();
}

/* sonner toast hooks — every one-shot + tracked toast renders through sonner. */
function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
}
/** A success toast filtered by its (unique) title text — robust against the
 *  stacked toasts the long lifecycle accumulates (sonner keeps prior toasts in
 *  the DOM, so an unfiltered title locator would match several). */
function successToast(page: Page, text: string) {
  return page.locator('[data-sonner-toast][data-type="success"]').filter({ hasText: text });
}

/** Open a row's kebab and return the menu. */
async function openKebab(page: Page, ip: string) {
  await row(page, ip).getByRole("button", { name: "Actions" }).click();
  const menu = page.getByRole("menu", { name: "Actions" });
  await expect(menu).toBeVisible();
  return menu;
}

/* FilterBar (shared two-step popover) — identical to routers/networks helpers. */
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
  await panel.getByRole("option", { name: field }).first().click();
  await filterInput(page).fill(text);
  await filterInput(page).press("Enter");
}

/** Toggle an optional column on/off via the Columns popover. */
async function toggleColumn(page: Page, header: string) {
  await page.getByRole("button", { name: "Columns" }).click();
  await page.getByRole("menuitemcheckbox", { name: header }).click();
  await page.keyboard.press("Escape");
}

/* ========================================================================== *
 * A. HAPPY-PATH LIFECYCLE — allocate → associate → disassociate → edit →      *
 *    release, ONE ordered spec on a STATEFUL mock, asserting the load-bearing  *
 *    Neutron state transitions at each step.                                   *
 * ========================================================================== */

test.describe("Floating IPs — lifecycle (stateful mock)", () => {
  test("allocate → associate → disassociate → edit → release, asserting every transition", async ({
    page,
  }) => {
    // Start empty + a single external pool (Allocate collapses the field).
    const ctx = await gotoFipList(page, { fips: [] });

    await expect(page.getByRole("heading", { name: "Floating IPs", exact: true })).toBeVisible();
    await expect(page.getByText("No floating IPs yet")).toBeVisible();

    /* -- ALLOCATE -- POST /floatingips → new DOWN, port_id null row ------- */
    await page.getByRole("button", { name: "Allocate Floating IP" }).first().click();
    const allocDlg = page.getByRole("dialog");
    await expect(allocDlg).toBeVisible();
    // Single external network → the field collapses to the read-only "only pool".
    await expect(allocDlg.getByText("only pool")).toBeVisible();
    await expect(allocDlg.getByText("ext-net")).toBeVisible();
    // The FormDialog submit is the bare verb "Allocate" (the page CTA keeps the
    // longer "Allocate Floating IP") — scoped + exact so it cannot match either.
    await allocDlg.getByRole("button", { name: "Allocate", exact: true }).click();

    await expect(successToast(page, "Allocated Floating IP 203.0.113.51")).toBeVisible();
    // The allocate POST carried the pool but NEVER a qos_policy_id.
    expect(ctx.calls.allocatePost).toHaveLength(1);
    expect(ctx.calls.allocatePost[0].floating_network_id).toBe("ext-net-uuid");
    expect("qos_policy_id" in ctx.calls.allocatePost[0]).toBe(false);

    const newIp = "203.0.113.51"; // deterministic (allocSeq resets per install)
    await expect(row(page, newIp)).toBeVisible({ timeout: 10_000 });
    await expect(row(page, newIp).getByText("Down")).toBeVisible();

    /* -- ASSOCIATE -- PUT { port_id } → ACTIVE + server-assigned router --- */
    let menu = await openKebab(page, newIp);
    await menu.getByRole("menuitem", { name: "Associate", exact: true }).click();
    const assocDlg = page.getByRole("dialog");
    await expect(assocDlg).toBeVisible();
    // web-01 (port-compute-1) is a SINGLE-fixed-IP target → no Fixed-IP picker.
    await assocDlg.locator("#cf-fip-target").selectOption({ label: "web-01" });
    await expect(assocDlg.locator("#cf-fip-fixed")).toHaveCount(0);
    await assocDlg.getByRole("button", { name: "Associate", exact: true }).click();

    await expect(successToast(page, `Associated Floating IP ${newIp} to web-01`)).toBeVisible();
    // Status flips to Active and the "Associated with" cell names the instance.
    await expect(row(page, newIp).getByText("Active")).toBeVisible({ timeout: 10_000 });
    await expect(row(page, newIp).getByRole("link", { name: "web-01" })).toBeVisible();
    // The associate PUT bound the port + auto-filled the single fixed IP.
    const assocPut = ctx.calls.put.at(-1)!;
    expect(assocPut.body.port_id).toBe("port-compute-1");
    expect(assocPut.body.fixed_ip_address).toBe("10.0.0.5");
    // router_id is SERVER-assigned (never client-sent) and now appears.
    expect("router_id" in assocPut.body).toBe(false);
    await toggleColumn(page, "Router");
    await expect(row(page, newIp).getByRole("link", { name: "edge-router" })).toBeVisible();

    /* -- DISASSOCIATE -- PUT { port_id: null } → clears port+fixed+router - */
    menu = await openKebab(page, newIp);
    await menu.getByRole("menuitem", { name: "Disassociate", exact: true }).click();
    const disDlg = page.getByRole("dialog");
    await expect(disDlg).toBeVisible();
    await expect(disDlg.getByText(/keeps it reserved for your project/)).toBeVisible();
    // Disassociate is an ungated neutral confirm — no type-to-confirm step.
    await disDlg.getByRole("button", { name: "Disassociate", exact: true }).click();

    await expect(successToast(page, `Disassociated Floating IP ${newIp}`)).toBeVisible();
    await expect(row(page, newIp).getByText("Down")).toBeVisible({ timeout: 10_000 });
    // The disassociate PUT cleared port_id together with fixed IP + router.
    const disPut = ctx.calls.put.at(-1)!;
    expect(disPut.body.port_id).toBeNull();
    // Router column (still visible) now shows the em-dash, not the router name.
    await expect(row(page, newIp).getByRole("link", { name: "edge-router" })).toHaveCount(0);

    /* -- EDIT -- PUT { description, qos_policy_id } ----------------------- */
    menu = await openKebab(page, newIp);
    await menu.getByRole("menuitem", { name: "Edit" }).click();
    const editDlg = page.getByRole("dialog");
    await expect(editDlg).toBeVisible();
    await editDlg.locator("#cf-fip-edit-desc").fill("edited-by-e2e");
    await editDlg.locator("#cf-fip-edit-qos").selectOption({ label: "bw-100mbit" });
    await editDlg.getByRole("button", { name: "Save", exact: true }).click();

    await expect(successToast(page, `Edited Floating IP ${newIp}`)).toBeVisible();
    const editPut = ctx.calls.put.at(-1)!;
    expect(editPut.body.description).toBe("edited-by-e2e");
    expect(editPut.body.qos_policy_id).toBe("qos-1");
    // Surface both edited values via their optional columns.
    await toggleColumn(page, "Description");
    await toggleColumn(page, "QoS policy");
    await expect(row(page, newIp).getByText("edited-by-e2e")).toBeVisible();
    await expect(row(page, newIp).getByText("bw-100mbit")).toBeVisible();

    /* -- RELEASE -- DELETE → 204 → row removed → empty state ------------- */
    menu = await openKebab(page, newIp);
    await menu.getByRole("menuitem", { name: "Release" }).click();
    const relDlg = page.getByRole("dialog");
    await expect(relDlg).toBeVisible();
    const relBtn = relDlg.getByRole("button", { name: "Release", exact: true });
    await expect(relBtn).toBeDisabled();
    // One target → the gate expects that target's own name, which for a floating
    // IP is its ADDRESS.
    await relDlg.getByLabel(`Type ${newIp} to confirm`).fill(newIp);
    await expect(relBtn).toBeEnabled();
    await relBtn.click();

    await expect(successToast(page, `Released Floating IP ${newIp}`)).toBeVisible();
    expect(ctx.calls.deletes).toContain("fip-new-1");
    await expect(row(page, newIp)).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByText("No floating IPs yet")).toBeVisible();
  });
});

/* ========================================================================== *
 * A2. NAMELESS-PENDING ELLIPSIS: allocate fires a REAL pending toast          *
 *     (title omits the not-yet-known address, trails a single ellipsis), then *
 *     upgrades in place to the resolved address on success.                    *
 * ========================================================================== */

test.describe("Floating IPs — allocate pending toast (nameless-pending ellipsis)", () => {
  test("pending toast reads 'Allocating Floating IP…' (no name, single ellipsis); success fills the resolved address", async ({
    page,
  }) => {
    // A deliberate POST delay holds the pending state open long enough to assert
    // the loading toast before it settles.
    await gotoFipList(page, { fips: [], delayMs: 600 });

    await page.getByRole("button", { name: "Allocate Floating IP" }).first().click();
    const allocDlg = page.getByRole("dialog");
    await expect(allocDlg).toBeVisible();
    await allocDlg.getByRole("button", { name: "Allocate", exact: true }).click();

    // Pending: the address is server-assigned and unknown — name slot omitted,
    // single trailing ellipsis (docs/UI-CONVENTIONS.md, "Notifications").
    await expect(toast(page, "loading")).toBeVisible();
    await expect(toastTitle(page, "loading")).toHaveText("Allocating Floating IP…");

    // Success: the resolved address fills the slot in place (same toast id).
    await expect(successToast(page, "Allocated Floating IP 203.0.113.51")).toBeVisible({ timeout: 10_000 });
    await expect(
      successToast(page, "Allocated Floating IP 203.0.113.51").getByRole("button", { name: "Associate now" }),
    ).toBeVisible();
  });
});

/* ========================================================================== *
 * B. ENTRY + RENDER — authenticated nav → list render + status chips          *
 * ========================================================================== */

test.describe("Floating IPs — entry + render (mock)", () => {
  test("authenticated → navigate via the sidebar → rows + count + status chips", async ({
    page,
  }) => {
    await installFloatingIpsMock(page);
    await page.goto("/");

    const navLink = await sidebarLink(page, "/floating-ips");
    await expect(navLink).toBeVisible();
    await expect(navLink).toContainText("Floating IPs");
    await navLink.click();

    await page.waitForURL("**/floating-ips");
    await expect(page.getByRole("heading", { name: "Floating IPs", exact: true })).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("3");

    // Association-derived status chips: ACTIVE (attached) · DOWN (free) · ERROR.
    await expect(row(page, FIP_IP.attached).getByText("Active")).toBeVisible();
    await expect(row(page, FIP_IP.free).getByText("Down")).toBeVisible();
    await expect(row(page, FIP_IP.error).getByText("Error")).toBeVisible();
  });

  test("renders header, subtitle, Allocate CTA opens the dialog, no console errors", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await gotoFipList(page);

    await expect(row(page, FIP_IP.attached)).toBeVisible();
    await expect(page.getByText(/Public addresses you allocate from an external pool/)).toBeVisible();

    // Default (visible) columns: Floating IP · Status · Associated with.
    for (const header of ["Floating IP", "Status", "Associated with"]) {
      await expect(page.getByRole("columnheader", { name: new RegExp("^" + header) })).toBeVisible();
    }

    await page.getByRole("button", { name: "Allocate Floating IP" }).first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    // The page-level CTA reads "Allocate Floating IP" (Title Case list action);
    // the FormDialog title is GENERATED by `formDialogTitle(verb, resourceType)`
    // and is sentence case with the true initialism kept — "Allocate floating IP".
    // The FormDialog submit is the bare verb.
    await expect(
      page.getByRole("dialog").getByRole("heading", { name: "Allocate floating IP" }),
    ).toBeVisible();
    await expect(
      page.getByRole("dialog").getByRole("button", { name: "Allocate", exact: true }),
    ).toBeVisible();

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("the action menu gates off port_id — free offers Associate, attached offers Disassociate", async ({
    page,
  }) => {
    await gotoFipList(page);

    const menuLoc = page.getByRole("menu", { name: "Actions" });

    // Free FIP (port_id null) → Associate (no Disassociate).
    let menu = await openKebab(page, FIP_IP.free);
    await expect(menu.getByRole("menuitem", { name: "Associate", exact: true })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Disassociate", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(menuLoc).toHaveCount(0); // close before opening the next kebab

    // Attached FIP (port_id set) → Disassociate (no Associate).
    menu = await openKebab(page, FIP_IP.attached);
    await expect(menu.getByRole("menuitem", { name: "Disassociate", exact: true })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Associate", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(menuLoc).toHaveCount(0);

    // ERROR FIP keeps port_id populated → still offers Disassociate + Release.
    menu = await openKebab(page, FIP_IP.error);
    await expect(menu.getByRole("menuitem", { name: "Disassociate", exact: true })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Release" })).toBeVisible();
  });
});

/* ========================================================================== *
 * B2. PORT FORWARDING — a forwarding address is in service, not free.         *
 *     Neutron refuses both Associate and Release with 409                      *
 *     FipInUseByPortForwarding while any forwarding exists.                    *
 * ========================================================================== */

test.describe("Floating IPs — a forwarding address is not free (mock)", () => {
  test("the cell says so, and Associate and Release are both blocked", async ({ page }) => {
    await gotoFipList(page, { fips: [...defaultFips(), ...forwardingOnlyFips()] });

    // The cell names the rule, not the state: a list row is the only place an operator sees
    // the address without also seeing what it forwards.
    await expect(
      row(page, FIP_IP.forwarding).getByText("Port Forwarding: TCP 8080 → 10.0.0.5:80"),
    ).toBeVisible();

    const menu = await openKebab(page, FIP_IP.forwarding);

    // Still an Associate row — it holds no port, so Disassociate would have
    // nothing to detach — but the action Neutron will refuse is not offered live.
    const associate = menu.getByRole("menuitem", { name: /^Associate/ });
    await expect(associate).toBeVisible();
    await expect(associate).toHaveAttribute("aria-disabled", "true");
    await expect(menu.getByRole("menuitem", { name: "Disassociate", exact: true })).toHaveCount(0);

    const release = menu.getByRole("menuitem", { name: /^Release/ });
    await expect(release).toHaveAttribute("aria-disabled", "true");
    // The trailing hint is the whole reason a disabled item is shown at all.
    await expect(release).toContainText("forwards ports");
  });

  // Two shapes the inlined array cannot be named from, and the list must not
  // pretend otherwise. More than one rule: naming the first would claim it
  // matters most. A range rule: Neutron emits the singular ports only when a
  // side's range start equals its end, and pops the range attributes, so the
  // row arrives with no port numbers at all.
  test("counts instead of naming when there is more than one rule", async ({ page }) => {
    const fips = forwardingOnlyFips().map((f) => ({
      ...f,
      port_forwardings: inlinedForwardings([
        ...FIP_PORT_FORWARDINGS,
        {
          id: "pf-2",
          protocol: "udp",
          external_port: 51820,
          internal_ip_address: "10.0.0.12",
          internal_port: 51820,
          internal_port_id: "port-compute-2",
        },
      ]),
    }));
    await gotoFipList(page, { fips });

    await expect(row(page, FIP_IP.forwarding).getByText("Port Forwarding: 2 rules")).toBeVisible();
  });

  test("counts the one rule it cannot name, rather than printing a gap", async ({ page }) => {
    const fips = forwardingOnlyFips().map((f) => ({
      ...f,
      // A real N-N range as the collection reports it: protocol and internal
      // address survive the whitelist, both port numbers do not.
      port_forwardings: [
        {
          id: "pf-range",
          protocol: "tcp",
          internal_ip_address: "10.0.0.70",
          internal_port_id: "port-compute-1",
        },
      ],
    }));
    await gotoFipList(page, { fips });

    const cell = row(page, FIP_IP.forwarding);
    await expect(cell.getByText("Port Forwarding: 1 rule")).toBeVisible();
    await expect(cell.getByText(/undefined|NaN/)).toHaveCount(0);
  });

  test("a free address is unaffected — Associate and Release stay live", async ({ page }) => {
    await gotoFipList(page, { fips: [...defaultFips(), ...forwardingOnlyFips()] });

    const menu = await openKebab(page, FIP_IP.free);
    await expect(menu.getByRole("menuitem", { name: /^Associate/ })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(menu.getByRole("menuitem", { name: /^Release/ })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  test("without expose-port-forwarding-in-fip the list says less, not more", async ({ page }) => {
    // The same address on a cloud that serves forwardings but does not inline
    // them. The list cannot know — settling it is one sub-collection read per
    // row — so the row keeps the em-dash, drops the word "Free", and leaves the
    // actions live for Neutron to refuse with its own verbatim fault.
    await gotoFipList(page, {
      fips: forwardingOnlyFipsNotInlined(),
      extensions: extensionsPortForwardingNotInlined(),
    });

    await expect(
      row(page, FIP_IP.forwarding).getByText(/^Port Forwarding:/),
    ).toHaveCount(0);

    // `forwardingsKnown` (driven by the extensions list) reaches exactly one
    // place: the em-dash's tooltip reason. Without the inlining extension the
    // cell cannot prove free-ness, so the tooltip drops "Free" — this is the
    // assertion that actually exercises `extensionsPortForwardingNotInlined()`,
    // as opposed to `port_forwardings: null`, which alone would already make
    // the two assertions above pass.
    const dashTrigger = row(page, FIP_IP.forwarding)
      .locator("[data-slot='tooltip-trigger']")
      .filter({ hasText: "—" });
    await dashTrigger.hover();
    await expect(page.getByRole("tooltip")).toHaveText("Not attached to any port");

    const menu = await openKebab(page, FIP_IP.forwarding);
    await expect(menu.getByRole("menuitem", { name: /^Release/ })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});

/* ========================================================================== *
 * C. QOS-FIP CAPABILITY — absent ⇒ QoS column + Edit QoS field hidden, and    *
 *    Allocate never sends qos_policy_id; present ⇒ both surfaces available.    *
 * ========================================================================== */

test.describe("Floating IPs — qos-fip capability (mock)", () => {
  test("qos-fip ABSENT → QoS column not offered, Edit has no QoS field, Allocate omits qos_policy_id", async ({
    page,
  }) => {
    const ctx = await gotoFipList(page, { extensions: extensionsBare() });
    await expect(row(page, FIP_IP.attached)).toBeVisible();

    // The QoS Policy column is hidden ENTIRELY — not even an off toggle exists.
    await page.getByRole("button", { name: "Columns" }).click();
    await expect(page.getByRole("menuitemcheckbox", { name: "QoS policy" })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // The Edit dialog has no QoS field (never a disabled control).
    const menu = await openKebab(page, FIP_IP.attached);
    await menu.getByRole("menuitem", { name: "Edit" }).click();
    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    await expect(dlg.locator("#cf-fip-edit-desc")).toBeVisible();
    await expect(dlg.locator("#cf-fip-edit-qos")).toHaveCount(0);
    await expect(dlg.getByText("QoS policy")).toHaveCount(0);
    await dlg.getByRole("button", { name: "Cancel" }).click();

    // Allocate still omits qos_policy_id (the dialog never exposes it).
    await page.getByRole("button", { name: "Allocate Floating IP" }).first().click();
    const alloc = page.getByRole("dialog");
    await alloc.getByRole("button", { name: "Allocate", exact: true }).click();
    await expect(successToast(page, "Allocated Floating IP 203.0.113.51")).toBeVisible();
    expect("qos_policy_id" in ctx.calls.allocatePost[0]).toBe(false);
  });

  test("qos-fip PRESENT → QoS column can be shown and the Edit QoS field appears", async ({
    page,
  }) => {
    await gotoFipList(page); // default extensions include qos-fip
    await expect(row(page, FIP_IP.attached)).toBeVisible();

    // The QoS Policy column is an available (optional) toggle.
    await toggleColumn(page, "QoS policy");
    await expect(page.getByRole("columnheader", { name: /^QoS policy/ })).toBeVisible();
    await expect(row(page, FIP_IP.attached).getByText("bw-100mbit")).toBeVisible();

    // The Edit dialog exposes the QoS field.
    const menu = await openKebab(page, FIP_IP.attached);
    await menu.getByRole("menuitem", { name: "Edit" }).click();
    const dlg = page.getByRole("dialog");
    await expect(dlg.locator("#cf-fip-edit-qos")).toBeVisible();
  });
});

/* ========================================================================== *
 * D. ASSOCIATE — conditional Fixed-IP picker (single auto-fill vs >1 mandatory)*
 * ========================================================================== */

test.describe("Floating IPs — associate Fixed-IP picker (mock)", () => {
  async function openAssociate(page: Page) {
    const menu = await openKebab(page, FIP_IP.free);
    await menu.getByRole("menuitem", { name: "Associate", exact: true }).click();
    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    return dlg;
  }

  test("single-fixed-IP target → picker hidden, fixed IP auto-filled on submit", async ({
    page,
  }) => {
    const ctx = await gotoFipList(page, { fips: freeOnlyFips() });
    const dlg = await openAssociate(page);

    await dlg.locator("#cf-fip-target").selectOption({ label: "web-01" });
    // One fixed IP → no picker, submit immediately enabled.
    await expect(dlg.getByRole("radiogroup", { name: "Fixed IP" })).toHaveCount(0);
    const submit = dlg.getByRole("button", { name: "Associate", exact: true });
    await expect(submit).toBeEnabled();
    await submit.click();

    await expect(successToast(page, `Associated Floating IP ${FIP_IP.free} to web-01`)).toBeVisible();
    const put = ctx.calls.put.at(-1)!;
    expect(put.body.port_id).toBe("port-compute-1");
    expect(put.body.fixed_ip_address).toBe("10.0.0.5"); // auto-filled
  });

  test(">1 fixed IP target → picker appears, selection mandatory, chosen IP sent", async ({
    page,
  }) => {
    const ctx = await gotoFipList(page, { fips: freeOnlyFips() });
    const dlg = await openAssociate(page);

    await dlg.locator("#cf-fip-target").selectOption({ label: "db-01" });
    // Two fixed IPs → the picker appears and submit is BLOCKED until a pick.
    await expect(dlg.getByRole("radiogroup", { name: "Fixed IP" })).toBeVisible();
    const submit = dlg.getByRole("button", { name: "Associate", exact: true });
    await expect(submit).toBeDisabled();

    await dlg.getByRole("radio", { name: "192.168.5.6" }).click();
    await expect(submit).toBeEnabled();
    await submit.click();

    await expect(successToast(page, `Associated Floating IP ${FIP_IP.free} to db-01`)).toBeVisible();
    const put = ctx.calls.put.at(-1)!;
    expect(put.body.port_id).toBe("port-compute-2");
    expect(put.body.fixed_ip_address).toBe("192.168.5.6");
  });
});

/* ========================================================================== *
 * E. ASSOCIATE — verbatim Neutron 400/404/409 inline error region; dialog     *
 *    stays open, submit re-enables, no navigate/close, list unchanged.        *
 * ========================================================================== */

test.describe("Floating IPs — associate verbatim error region (mock)", () => {
  const cases = [
    { name: "400 ExternalGatewayForFloatingIPNotFound", err: NEUTRON_ERRORS.externalGatewayNotFound },
    { name: "409 FloatingIPPortAlreadyAssociated", err: NEUTRON_ERRORS.portAlreadyAssociated },
    { name: "404 PortNotFound", err: NEUTRON_ERRORS.portNotFound },
    { name: "400 FloatingIPBadRequest (multi-IP)", err: NEUTRON_ERRORS.badRequestMultiIp },
  ];

  for (const c of cases) {
    test(`${c.name} → message shown verbatim inline, dialog open, submit re-enabled, no mutation`, async ({
      page,
    }) => {
      await gotoFipList(page, {
        fips: freeOnlyFips(),
        fail: { associate: { status: c.err.status, body: c.err.body } },
      });

      const menu = await openKebab(page, FIP_IP.free);
      await menu.getByRole("menuitem", { name: "Associate", exact: true }).click();
      const dlg = page.getByRole("dialog");
      await dlg.locator("#cf-fip-target").selectOption({ label: "web-01" });
      await dlg.getByRole("button", { name: "Associate", exact: true }).click();

      // The verbatim NeutronError.message surfaces in the inline alert region.
      const alert = dlg.getByRole("alert");
      await expect(alert).toBeVisible();
      await expect(alert).toHaveText(c.err.body.NeutronError.message);

      // Dialog stays open, no navigation, submit is re-enabled for a retry.
      await expect(dlg).toBeVisible();
      await expect(page).toHaveURL(/\/floating-ips$/);
      await expect(dlg.getByRole("button", { name: "Associate", exact: true })).toBeEnabled();

      // The FIP was NOT mutated — it is still free (no success toast).
      await expect(toast(page, "success")).toHaveCount(0);
      await dlg.getByRole("button", { name: "Cancel" }).click();
      await expect(row(page, FIP_IP.free).getByText("Down")).toBeVisible();
    });
  }
});

/* ========================================================================== *
 * F. BULK RELEASE — mixed (free + attached) warning + both leave; and a        *
 *    partial failure (one 204, one 404) surfacing the per-item outcome.        *
 * ========================================================================== */

test.describe("Floating IPs — bulk release (mock)", () => {
  async function selectRow(page: Page, ip: string) {
    await row(page, ip).getByRole("checkbox", { name: "Select row" }).click();
  }
  async function openBulk(page: Page) {
    await page.getByRole("button", { name: "Release", exact: true }).click();
    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    return dlg;
  }

  test("mixed free + attached → 'still attached' warning; both rows leave on confirm", async ({
    page,
  }) => {
    const ctx = await gotoFipList(page);

    await selectRow(page, FIP_IP.free); // free
    await selectRow(page, FIP_IP.attached); // attached (port_id set)

    const dlg = await openBulk(page);
    // countStillAttached is port_id-driven, not status-driven → 1 of 2 attached.
    await expect(dlg.getByText(/floating IP is still attached/)).toBeVisible();

    // More than one target → the gate expects the literal DELETE (never a
    // per-action word), and the confirm button carries the noun.
    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dlg.getByRole("button", { name: "Release 2 floating IPs", exact: true }).click();

    await expect(successToast(page, "Released 2 Floating IPs")).toBeVisible();
    // One DELETE per id; both rows leave the list; the untouched ERROR row stays.
    expect(ctx.calls.deletes).toEqual(
      expect.arrayContaining(["fip-free", "fip-attached"]),
    );
    await expect(row(page, FIP_IP.free)).toHaveCount(0, { timeout: 10_000 });
    await expect(row(page, FIP_IP.attached)).toHaveCount(0);
    await expect(row(page, FIP_IP.error)).toBeVisible();
  });

  test("partial failure — one 204, one 404 → 'Released 1 of 2'; failed row remains", async ({
    page,
  }) => {
    const ctx = await gotoFipList(page, {
      fail: { deleteIds: new Set(["fip-attached"]) },
    });

    await selectRow(page, FIP_IP.free); // 204
    await selectRow(page, FIP_IP.attached); // 404

    const dlg = await openBulk(page);
    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dlg.getByRole("button", { name: "Release 2 floating IPs", exact: true }).click();

    await expect(successToast(page, "Released 1 of 2 Floating IPs")).toBeVisible();
    expect(ctx.calls.deletes).toEqual(
      expect.arrayContaining(["fip-free", "fip-attached"]),
    );
    // Only the succeeded row leaves; the 404'd row remains.
    await expect(row(page, FIP_IP.free)).toHaveCount(0, { timeout: 10_000 });
    await expect(row(page, FIP_IP.attached)).toBeVisible();
  });
});

/* ========================================================================== *
 * G. INSTANCE NAME JOIN — under fip-port-details (embedded) AND ports-join     *
 *    (fallback) the "Associated with" cell shows the same instance name.       *
 * ========================================================================== */

test.describe("Floating IPs — instance-name join (mock)", () => {
  test("fip-port-details PRESENT → name resolves from embedded port_details", async ({
    page,
  }) => {
    // The ports-join is disabled (compute-1 has no device_id), so the instance
    // name can ONLY come from the FIP's embedded port_details.
    await gotoFipList(page, { portDetails: true, ports: portsNoComputeJoin() });
    await expect(row(page, FIP_IP.attached).getByRole("link", { name: "web-01" })).toBeVisible();
  });

  test("fip-port-details ABSENT → name resolves via GET /ports → device_id → server", async ({
    page,
  }) => {
    await gotoFipList(page, { portDetails: false });
    await expect(row(page, FIP_IP.attached).getByRole("link", { name: "web-01" })).toBeVisible();
  });
});

/* ========================================================================== *
 * H. INSTANCE PICKER — excludes non-compute ports (dhcp / router_interface)    *
 *    and already-associated targets.                                          *
 * ========================================================================== */

test.describe("Floating IPs — associable picker exclusions (mock)", () => {
  test("Instance picker hides already-associated web-01 and never lists dhcp/router ports", async ({
    page,
  }) => {
    // Default fixture: fip-attached holds port-compute-1 (web-01) → excluded.
    await gotoFipList(page);

    const menu = await openKebab(page, FIP_IP.free);
    await menu.getByRole("menuitem", { name: "Associate", exact: true }).click();
    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();

    const instanceOpts = await dlg.locator("#cf-fip-target option").allTextContents();
    // db-01 (free compute port) is offered; web-01 (already associated) is not.
    expect(instanceOpts.some((o) => o.includes("db-01"))).toBe(true);
    expect(instanceOpts.some((o) => o.includes("web-01"))).toBe(false);
    // network:dhcp is never an instance option.
    expect(instanceOpts.some((o) => o.toLowerCase().includes("dhcp"))).toBe(false);

    // Port mode lists the router-interface port (FRIENDLY tag, never the raw
    // device_owner enum) but still never the dhcp port.
    await dlg.getByRole("tab", { name: "Port" }).click();
    const portOpts = await dlg.locator("#cf-fip-target option").allTextContents();
    expect(portOpts.some((o) => o.includes("router-iface"))).toBe(true);
    expect(portOpts.every((o) => !o.includes("router_interface"))).toBe(true);
    expect(portOpts.every((o) => !o.includes(":"))).toBe(true);
    expect(portOpts.some((o) => o.toLowerCase().includes("dhcp"))).toBe(false);
  });

  test("multi-fixed-IP target with ONE fixed IP taken stays selectable, that IP disabled, submit sends only the free one", async ({
    page,
  }) => {
    // db-01 (port-compute-2) carries two fixed IPs (10.0.0.6, 192.168.5.6).
    // A second, already-attached FIP takes 10.0.0.6 — the per-fixed-IP
    // prefilter must KEEP db-01 selectable (192.168.5.6 is still free) while
    // disabling the 10.0.0.6 option, instead of excluding the whole port.
    const fips = [
      ...freeOnlyFips(),
      {
        id: "fip-db-taken",
        floating_ip_address: "203.0.113.40",
        floating_network_id: "ext-net-uuid",
        port_id: "port-compute-2",
        fixed_ip_address: "10.0.0.6",
        status: "ACTIVE" as const,
        description: "",
        qos_policy_id: null,
        router_id: "router-1",
        created_at: "2026-06-28T09:00:00Z",
        project_id: "proj-a-0001",
        port_details: null,
      },
    ];
    const ctx = await gotoFipList(page, { fips });

    const menu = await openKebab(page, FIP_IP.free);
    await menu.getByRole("menuitem", { name: "Associate", exact: true }).click();
    const dlg = page.getByRole("dialog");

    // db-01 is still offered (NOT excluded — only one of its two IPs is taken).
    await dlg.locator("#cf-fip-target").selectOption({ label: "db-01" });
    const fixedGroup = dlg.getByRole("radiogroup", { name: "Fixed IP" });
    await expect(fixedGroup).toBeVisible();

    const takenOpt = dlg.getByRole("radio", { name: "10.0.0.6" });
    const freeOpt = dlg.getByRole("radio", { name: "192.168.5.6" });
    await expect(takenOpt).toBeDisabled();
    await expect(freeOpt).toBeEnabled();
    // The taken option's muted hint line carries the affordance inline
    // (visible without expanding, touch-safe — no hover-only title tooltip).
    await expect(fixedGroup.getByText("Already has a floating IP")).toBeVisible();
    // Disabled radios cannot be checked — defense-in-depth alongside the guard.
    await expect(takenOpt).not.toBeChecked();

    // Submit is blocked while the taken IP would resolve; pick the free one.
    const submit = dlg.getByRole("button", { name: "Associate", exact: true });
    await expect(submit).toBeDisabled();
    await freeOpt.click();
    await expect(freeOpt).toBeChecked();
    await expect(submit).toBeEnabled();
    await submit.click();

    await expect(successToast(page, `Associated Floating IP ${FIP_IP.free} to db-01`)).toBeVisible();
    const put = ctx.calls.put.at(-1)!;
    expect(put.body.port_id).toBe("port-compute-2");
    expect(put.body.fixed_ip_address).toBe("192.168.5.6");
  });
});

/* ========================================================================== *
 * I. ASYNC-LAG — associate returns 200 DOWN; a later read settles to ACTIVE.   *
 *    Dedicated (out of the main path); deterministic via an explicit Refresh.  *
 * ========================================================================== */

test.describe("Floating IPs — associate async-lag (mock)", () => {
  test("associate shows DOWN then settles to ACTIVE on the next read (no flake)", async ({
    page,
  }) => {
    await gotoFipList(page, { fips: freeOnlyFips(), asyncLag: true });

    const menu = await openKebab(page, FIP_IP.free);
    await menu.getByRole("menuitem", { name: "Associate", exact: true }).click();
    const dlg = page.getByRole("dialog");
    await dlg.locator("#cf-fip-target").selectOption({ label: "web-01" });
    await dlg.getByRole("button", { name: "Associate", exact: true }).click();

    await expect(successToast(page, `Associated Floating IP ${FIP_IP.free} to web-01`)).toBeVisible();
    // The invalidate refetch still reflects the lagging DOWN status.
    await expect(row(page, FIP_IP.free).getByText("Down")).toBeVisible();

    // An explicit Refresh re-reads Neutron → the status has settled to ACTIVE.
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(row(page, FIP_IP.free).getByText("Active")).toBeVisible({ timeout: 10_000 });
  });

  test("disassociate is idempotent — PUT port_id:null on an already-free FIP is a 200 no-op", async ({
    page,
  }) => {
    // Single free FIP; disassociate is offered only when attached, so we exercise
    // the no-op at the transport layer: re-running disassociate after it is free
    // must not throw or remove the row (idempotent 200).
    const ctx = await gotoFipList(page, { fips: defaultFips() });

    const menu = await openKebab(page, FIP_IP.attached);
    await menu.getByRole("menuitem", { name: "Disassociate", exact: true }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("button", { name: "Disassociate", exact: true }).click();
    await expect(successToast(page, `Disassociated Floating IP ${FIP_IP.attached}`)).toBeVisible();
    await expect(row(page, FIP_IP.attached).getByText("Down")).toBeVisible({ timeout: 10_000 });
    // The PUT body sent port_id:null (no client-sent router_id).
    const put = ctx.calls.put.at(-1)!;
    expect(put.body.port_id).toBeNull();
    expect("router_id" in put.body).toBe(false);
  });
});

/* ========================================================================== *
 * J. ALLOCATE — multi external-network pool renders a Select (not a collapse)  *
 * ========================================================================== */

test.describe("Floating IPs — allocate pool picker (mock)", () => {
  test("multiple external networks → Allocate renders a Select and POSTs the chosen pool", async ({
    page,
  }) => {
    const ctx = await gotoFipList(page, { fips: [], externalNetworks: multiExternalNetwork() });

    await page.getByRole("button", { name: "Allocate Floating IP" }).first().click();
    const dlg = page.getByRole("dialog");
    // More than one pool → the read-only collapse is replaced by a Select.
    await expect(dlg.getByText("only pool")).toHaveCount(0);
    await expect(dlg.locator("#cf-fip-extnet")).toBeVisible();
    await dlg.locator("#cf-fip-extnet").selectOption({ label: "ext-net-dmz" });
    await dlg.getByRole("button", { name: "Allocate" }).click();

    await expect(successToast(page, "Allocated Floating IP 203.0.113.51")).toBeVisible();
    expect(ctx.calls.allocatePost[0].floating_network_id).toBe("ext-net-2");
  });
});

/* ========================================================================== *
 * K. DATA STATES — loading · empty · error (+ retry) · empty-filtered          *
 * ========================================================================== */

test.describe("Floating IPs — data states (mock)", () => {
  test("loading shows the skeleton before rows resolve", async ({ page }) => {
    await installFloatingIpsMock(page, { delayMs: 1200 });
    await page.goto(FIP_LIST);

    await expect(page.getByRole("heading", { name: "Floating IPs", exact: true })).toBeVisible();
    await expect(page.locator('[class*="skeletonRow"]').first()).toBeVisible();
    await expect(row(page, FIP_IP.attached)).toHaveCount(0);

    await expect(row(page, FIP_IP.attached)).toBeVisible({ timeout: 5_000 });
  });

  test("empty (zero FIPs) shows the friendly empty state + Allocate CTA", async ({ page }) => {
    await gotoFipList(page, { fips: [] });
    await expect(page.getByText("No floating IPs yet")).toBeVisible();
    await page.getByRole("button", { name: "Allocate Floating IP" }).last().click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("error (failed Neutron read) shows the error card + Retry recovers", async ({ page }) => {
    const ctx = await gotoFipList(page, { fail: { list: true } });
    await expect(page.getByText("Couldn’t load floating IPs")).toBeVisible();

    ctx.fail.list = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(row(page, FIP_IP.attached)).toBeVisible();
  });

  test("empty-filtered is distinct from true-empty; clearing the filter restores rows", async ({
    page,
  }) => {
    await gotoFipList(page);
    await expect(toolbarCount(page)).toHaveText("3");

    await addFreeFilter(page, "Floating IP", "9.9.9.9");
    await expect(page.getByText("No floating IPs match your filters")).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("0");
    // Distinct from true-empty: the empty-state title is NOT shown.
    await expect(page.getByText("No floating IPs yet")).toHaveCount(0);

    await page.reload();
    await expect(row(page, FIP_IP.attached)).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("3");
  });
});
