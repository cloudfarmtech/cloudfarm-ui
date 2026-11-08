/**
 * Networks (Neutron) CREATE E2E flows (Playwright).
 *
 * Create Network is a modal. The create experience is the `CreateNetworkDialog` launched from the
 * /networks list:
 *   - the header "Create Network" button, AND
 *   - the empty-state "Create Network" CTA.
 * The suite opens the dialog from /networks, fills it in the modal, submits, and asserts the
 * tracked sonner lifecycle — the user never leaves /networks on success (the launcher's
 * router.push("/networks") is a no-op since the page is already there; the list refetches and the
 * new row appears). The subnet-error partial deep-links to the new network's detail page through
 * the toast action.
 *
 * Flow model, grounded in the built screen + use-create-network.ts + neutron.ts and the
 * OpenStack Neutron API reference.
 *
 *   Flow: "Create Network (+ first subnet)" — single-step Dialog (Medium modal)
 *   Preconditions: an authenticated, project-scoped session on /networks. A
 *     network is a ROOT resource — no other resource must pre-exist. Admin-only
 *     attributes (shared / router:external / provider:*) are role-fenced
 *     (project users 403 on them, so the block is hidden).
 *
 *   | Step | User action                          | System response                                              | Validations                              | Error states |
 *   |------|--------------------------------------|--------------------------------------------------------------|------------------------------------------|--------------|
 *   | 1 | On /networks, click "Create Network"    | the CreateNetworkDialog opens (URL stays /networks)          | —                                        | — |
 *   | 2 | Type a network name                     | Name field accepts it                                        | name non-empty (else inline "Name is required") | — |
 *   | 3 | (subnet on) enter CIDR                   | the Subnet group accepts it                                  | CIDR valid for ip_version                 | empty/invalid CIDR → inline error + submit no-ops |
 *   | 3a| Open "Advanced", set MTU out of [68,9000]| mtu inline error                                             | 68 ≤ mtu ≤ 9000                          | submit no-ops |
 *   | 3b| Leave DNS empty                         | amber DNS warning (advisory)                                 | NON-blocking                             | — (never blocks) |
 *   | 3c| Switch IP version → 6                   | IPv6 address/RA mode selects reveal                          | CIDR validates as IPv6                    | — |
 *   | 4 | (optional) uncheck "Create subnet"      | Subnet group drops; "no subnet" advisory shows               | name only                                | — |
 *   | 5 | Click "Create" (the FormDialog submit)  | modal closes; POST /v2.0/networks FIRST → then POST /v2.0/subnets with the new network_id | all required fields | see outcomes |
 *   | 6 | success                                  | tracked toast "Created Network …" → list refetches → new row | —                                        | — |
 *   | 6a| network POST fails                       | toast "Failed to create Network …" → NO subnet POST → stay on /networks | —                              | Neutron 409/400 |
 *   | 6b| network OK, subnet POST fails            | toast "Failed to create Subnet on …" with an "Open network" action; stays on /networks | —                                        | Neutron 400 |
 *
 *   State machine: Neutron create is SYNCHRONOUS (201 returns ACTIVE) — no
 *     BUILD→ACTIVE poll. The modal closes on submit (onClose) regardless of
 *     outcome; the tracked toast outlives it.
 *
 * Transport mocked (see fixtures/mock-networks.ts → installNetworkCreateMock):
 *   POST /v2.0/networks  → 201 { network } (FIRST)  | 409 on fail.networkPost
 *   POST /v2.0/subnets   → 201 { subnet }  (SECOND) | 400 on fail.subnetPost
 *   GET  /v2.0/networks  → the /networks list read (the new network appears)
 *   GET  /v2.0/networks/{id} (+ /subnets + /extension/ports) → subnet-error detail nav
 *
 * Toast copy is the verb-first grammar (src/lib/notifications/copy.ts):
 *   pending "Creating Network …" · success "Created Network …" · error
 *   "Failed to create Network …" / "Failed to create Subnet".
 */
import { test, expect, type Page, type Locator } from "@playwright/test";

import {
  installNetworkCreateMock,
  stableNetworks,
  type NetworkCreateMockCtx,
  type NetworkCreateMockInit,
  type MockNetworkDetail,
} from "./fixtures/mock-networks";
import { sidebarLink } from "./fixtures/sidebar";

const LIST = "/networks";

// A taller viewport keeps the whole modal body + sticky footer in view.
test.use({ viewport: { width: 1440, height: 1500 } });

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

/** A couple of ACTIVE seed networks so the list renders populated (header CTA
 *  present) and the freshly-created row is visibly NEW. */
function seedNetworks(): MockNetworkDetail[] {
  return stableNetworks().slice(0, 2) as MockNetworkDetail[];
}

async function gotoList(
  page: Page,
  init: NetworkCreateMockInit = {},
): Promise<NetworkCreateMockCtx> {
  const ctx = await installNetworkCreateMock(page, {
    networks: seedNetworks(),
    ...init,
  });
  await page.goto(LIST);
  await expect(page.getByRole("heading", { name: "Networks" })).toBeVisible();
  return ctx;
}

/** Open the create MODAL from the list header CTA and return the dialog. */
async function openModal(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Create Network" }).first().click();
  const dlg = page.getByRole("dialog");
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole("heading", { name: "Create network" })).toBeVisible();
  return dlg;
}

/** gotoList + openModal in one step (the common entry for most flows). */
async function gotoCreate(
  page: Page,
  init: NetworkCreateMockInit = {},
): Promise<{ ctx: NetworkCreateMockCtx; dlg: Locator }> {
  const ctx = await gotoList(page, init);
  const dlg = await openModal(page);
  return { ctx, dlg };
}

/**
 * The FormDialog submit is the bare verb "Create" — the longer "Create Network"
 * belongs to the list header CTA and the dialog TITLE. Scoped to the dialog and
 * `exact` so it can never resolve to either of those.
 */
const submitBtn = (dlg: Locator) => dlg.getByRole("button", { name: "Create", exact: true });

/**
 * "Advanced" (MTU + availability-zone hints) is a COLLAPSIBLE FormDialog group:
 * its body is unmounted until the disclosure is opened, so any spec touching
 * #cf-net-mtu must expand it first. Same interaction ports-create.spec.ts uses.
 */
async function expandAdvanced(dlg: Locator) {
  // Case-insensitive on purpose: the group title literal is "Advanced" here and
  // "ADVANCED" on Create Port, and `.disclosure` sets text-transform: uppercase
  // on top of that — so the accessible name's case is not something a spec
  // should pin. Matches ports-create.spec.ts.
  await dlg.getByRole("button", { name: /advanced/i }).click();
}

/**
 * Toggle a CheckField (Port security / Create subnet / Enable DHCP) by clicking
 * the checkbox control itself. NOTE: the CheckField wraps the control in a
 * <label onClick> AND the control is a labelable <button>, so clicking the label
 * TEXT double-fires (label handler + native label→button forwarding that re-reads
 * the now-toggled state) and nets ZERO. Clicking the control directly nets one
 * clean toggle (both handlers share the same render snapshot).
 */
async function toggleCheck(dlg: Locator, label: string) {
  await dlg.getByRole("checkbox", { name: label }).click();
}
const nameInput = (dlg: Locator) => dlg.locator("#cf-net-name");
const mtuInput = (dlg: Locator) => dlg.locator("#cf-net-mtu");
const cidrInput = (dlg: Locator) => dlg.locator("#cf-net-cidr");
const gatewayInput = (dlg: Locator) => dlg.locator("#cf-net-gateway");
const dnsInput = (dlg: Locator) => dlg.locator("#cf-net-dns");

function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
}
function toastDesc(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-description]");
}

/* The two mutating POST bodies, in the order Neutron received them. */
function postOrder(ctx: NetworkCreateMockCtx) {
  return ctx.calls.order.filter((c) => c.startsWith("POST:"));
}

/* ========================================================================== *
 * A. ENTRY — overview → list → Create Network opens the MODAL (no /new nav)
 * ========================================================================== */

test.describe("Networks create — entry (mock)", () => {
  test("overview → Networks list → Create Network opens the modal (URL stays /networks, NOT /networks/new), renders the form, no console errors", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await installNetworkCreateMock(page, { networks: seedNetworks() });

    // Enter the shell, hop to the Networks list via the sidebar, then click the
    // list's header Create CTA — the real path to the create modal.
    await page.goto("/");
    const navLink = await sidebarLink(page, "/networks");
    await expect(navLink).toBeVisible();
    await navLink.click();
    await expect(page).toHaveURL(/\/networks$/);

    const dlg = await openModal(page);

    // We did NOT navigate to a /networks/new page — the modal is layered over the list.
    await expect(page).toHaveURL(/\/networks$/);

    // Core fields present: Name, the Create-subnet toggle (ON by default), CIDR,
    // the Admin-state switch, and the submit button.
    await expect(nameInput(dlg)).toBeVisible();
    await expect(dlg.getByRole("checkbox", { name: "Create subnet" })).toBeChecked();
    await expect(cidrInput(dlg)).toBeVisible();
    await expect(dlg.getByRole("switch", { name: "Admin state" })).toBeVisible();
    await expect(submitBtn(dlg)).toBeVisible();

    expect(errors, `console errors:\n${errors.join("\n")}`).toEqual([]);
  });

  test("the empty-state CTA also opens the modal", async ({ page }) => {
    await installNetworkCreateMock(page, { networks: [] });
    await page.goto(LIST);
    await expect(page.getByText("No networks yet")).toBeVisible();

    // The empty-state CTA opens the same create dialog.
    await page.getByRole("button", { name: "Create Network" }).last().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(
      page.getByRole("dialog").getByRole("heading", { name: "Create network" }),
    ).toBeVisible();
  });
});

/* ========================================================================== *
 * B. VALIDATION — one idiom for a refused input: the field is marked, the rule
 *    is stated under it, and the CTA is disabled carrying the same reason.
 *    DNS-empty stays advisory only.
 * ========================================================================== */

test.describe("Networks create — validation (mock)", () => {
  test("an empty name states its rule, holds Create closed, and fires NO POST", async ({
    page,
  }) => {
    const { ctx, dlg } = await gotoCreate(page);

    // Pristine: nothing is stated yet — a form that opens red is noise — but the
    // CTA is already held closed, so there is no click to swallow.
    await expect(dlg.getByText("Name is required")).toHaveCount(0);
    await expect(submitBtn(dlg)).toBeDisabled();

    // The first keystroke anywhere reveals the rules; Name is still empty, so
    // its rule is stated under it.
    await cidrInput(dlg).fill("10.10.0.0/24");
    await expect(dlg.locator("#cf-net-name-error")).toHaveText(/Name is required/);
    await expect(submitBtn(dlg)).toBeDisabled();
    await expect(dlg).toBeVisible();
    expect(ctx.calls.networkPost).toHaveLength(0);
  });

  test("an invalid MTU shows the mtu error and blocks the create until fixed", async ({
    page,
  }) => {
    const { ctx, dlg } = await gotoCreate(page);
    await nameInput(dlg).fill("prod-vpc");
    await cidrInput(dlg).fill("10.10.0.0/24"); // keep the subnet valid so MTU is the only blocker

    // MTU lives behind the "Advanced" disclosure — collapsed (and unmounted) on open.
    await expect(mtuInput(dlg)).toHaveCount(0);
    await expandAdvanced(dlg);

    await mtuInput(dlg).fill("50");
    // Scoped to the FIELD's own error node (`<id>-error`), not to the dialog at
    // large: a blocked CTA also states its reason in the footer's live
    // region, so the dialog legitimately carries the string twice.
    // The check is a FLOOR, with no invented ceiling. The maximum depends on
    // the network's encapsulation; Neutron states it, verbatim, in the 400
    // this flow surfaces.
    await expect(dlg.locator("#cf-net-mtu-error")).toHaveText(/MTU must be at least 68/);

    // MTU bad → the CTA is held closed, so no POST can fire.
    await expect(submitBtn(dlg)).toBeDisabled();
    expect(ctx.calls.networkPost).toHaveLength(0);
    await expect(dlg).toBeVisible();

    // Fix it → submit now fires.
    await mtuInput(dlg).fill("1500");
    await submitBtn(dlg).click();
    await expect(toastTitle(page, "success")).toHaveText("Created Network prod-vpc");
    expect(ctx.calls.networkPost[0].mtu).toBe(1500);
  });

  test("with a subnet, an empty CIDR says so and holds Create closed; a valid CIDR creates; DNS shows a static hint", async ({
    page,
  }) => {
    const { ctx, dlg } = await gotoCreate(page);

    // A blocked CTA never swallows the click silently: the field is marked and
    // the rule is stated.
    await nameInput(dlg).fill("prod-vpc");
    // Scoped to the FIELD's own error node (`<id>-error`), not to the dialog at
    // large: a blocked CTA also states its reason in the footer's live
    // region, so the dialog legitimately carries the string twice.
    await expect(dlg.locator("#cf-net-cidr-error")).toHaveText(/CIDR is required/);
    await expect(submitBtn(dlg)).toBeDisabled();
    expect(ctx.calls.networkPost).toHaveLength(0);

    // Invalid CIDR → the shape rule replaces the required one, one at a time.
    await cidrInput(dlg).fill("999.1/24");
    await expect(dlg.locator("#cf-net-cidr-error")).toHaveText(/CIDR must be a valid IPv4 CIDR/);
    await expect(dlg.getByText("CIDR is required")).toHaveCount(0);
    await expect(submitBtn(dlg)).toBeDisabled();
    expect(ctx.calls.networkPost).toHaveLength(0);

    // Valid CIDR → the DNS hint is a permanent, neutral line (not a conditional
    // warning) and the create fires.
    await cidrInput(dlg).fill("10.10.0.0/24");
    await expect(
      dlg.getByText(/Without DNS, instances boot but can.t resolve names/),
    ).toBeVisible();
    await submitBtn(dlg).click();
    await expect(toastTitle(page, "success")).toHaveText("Created Network prod-vpc");
  });

  // A malformed nameserver is caught by the client; otherwise the network would be
  // created and Neutron's `400 Invalid input for dns_nameservers` would come back
  // after the fact.
  test("a malformed DNS nameserver is refused here, naming the offending entry, and never reaches Neutron", async ({
    page,
  }) => {
    const { ctx, dlg } = await gotoCreate(page);
    await nameInput(dlg).fill("vt-net");
    await cidrInput(dlg).fill("10.10.0.0/24");
    await dnsInput(dlg).fill("1.1.1.1, not-an-ip");

    // Scoped to the FIELD's own error node (`<id>-error`), not to the dialog at
    // large: a blocked CTA also states its reason in the footer's live
    // region, so the dialog legitimately carries the string twice.
    await expect(dlg.locator("#cf-net-dns-error")).toHaveText(
      /DNS nameserver not-an-ip must be a valid IPv4 address/,
    );
    await expect(submitBtn(dlg)).toBeDisabled();
    expect(ctx.calls.networkPost).toHaveLength(0);

    await dnsInput(dlg).fill("1.1.1.1, 9.9.9.9");
    await expect(submitBtn(dlg)).toBeEnabled();
  });

  // The field's own message promises containment, so containment is checked, not
  // only the address shape. Neutron accepts an unreachable gateway, so this
  // client is the only guard.
  test("a gateway outside the CIDR is refused, and a gateway inside it is not", async ({
    page,
  }) => {
    const { dlg } = await gotoCreate(page);
    await nameInput(dlg).fill("vt-net");
    await cidrInput(dlg).fill("10.77.0.0/24");
    await gatewayInput(dlg).fill("10.99.99.99");

    // Scoped to the FIELD's own error node (`<id>-error`), not to the dialog at
    // large: a blocked CTA also states its reason in the footer's live
    // region, so the dialog legitimately carries the string twice.
    await expect(dlg.locator("#cf-net-gateway-error")).toHaveText(
      /Gateway IP must be inside the CIDR, or blank for no gateway/,
    );
    await expect(submitBtn(dlg)).toBeDisabled();

    await gatewayInput(dlg).fill("10.77.0.1");
    await expect(submitBtn(dlg)).toBeEnabled();
  });
});

/* ========================================================================== *
 * C. IPv6 REVEAL — modes appear, CIDR validates as IPv6, "(none)" is not sent
 * ========================================================================== */

test.describe("Networks create — IPv6 reveal + (none) omission (mock)", () => {
  test("IP version 6 reveals the IPv6 mode selects, validates an IPv6 CIDR, and omits the '(none)' address mode in the subnet POST", async ({
    page,
  }) => {
    const { ctx, dlg } = await gotoCreate(page);
    await nameInput(dlg).fill("dual-stack");

    // IPv4 → no IPv6 selects yet.
    await expect(dlg.getByLabel("IPv6 address mode")).toHaveCount(0);

    // Switch to IPv6 (the IP-version SegmentedControl renders tab roles).
    await dlg.getByRole("tab", { name: "IPv6" }).click();
    await expect(dlg.getByLabel("IPv6 address mode")).toBeVisible();
    await expect(dlg.getByLabel("IPv6 RA mode")).toBeVisible();

    // A real IPv6 CIDR validates.
    await cidrInput(dlg).fill("fd00:10:10::/64");

    // Set the address mode to the "(none)" sentinel; keep RA as slaac.
    await dlg.getByLabel("IPv6 address mode").selectOption("(none)");

    await submitBtn(dlg).click();
    await expect(toastTitle(page, "success")).toHaveText("Created Network dual-stack");

    // Subnet POST carried ip_version 6, the RA mode, and DROPPED "(none)".
    expect(ctx.calls.subnetPost).toHaveLength(1);
    const sub = ctx.calls.subnetPost[0];
    expect(sub.ip_version).toBe(6);
    expect(sub.cidr).toBe("fd00:10:10::/64");
    expect(sub.ipv6_ra_mode).toBe("slaac");
    expect(sub).not.toHaveProperty("ipv6_address_mode");
  });
});

/* ========================================================================== *
 * D. CREATE-SUBNET OFF — the subnet group drops, no CIDR needed, network-only
 *    POST, and the "no subnet yet" success copy.
 * ========================================================================== */

test.describe("Networks create — create-subnet OFF path (mock)", () => {
  test("unchecking 'Create subnet' drops the subnet group, shows the advisory, needs no CIDR, and submits ONLY the network", async ({
    page,
  }) => {
    const { ctx, dlg } = await gotoCreate(page);
    await nameInput(dlg).fill("backend-only");

    // Uncheck "Create subnet" by clicking the control (see toggleCheck note).
    await toggleCheck(dlg, "Create subnet");
    await expect(dlg.getByRole("checkbox", { name: "Create subnet" })).not.toBeChecked();

    // The Subnet group is gone (no CIDR field) and the operator-trap advisory shows.
    await expect(cidrInput(dlg)).toHaveCount(0);
    await expect(
      dlg.getByText(/No subnet: instances on this network won.t receive IP addresses/),
    ).toBeVisible();

    await submitBtn(dlg).click();

    // Success toast with the "no subnet yet" copy.
    await expect(toastTitle(page, "success")).toHaveText("Created Network backend-only");
    await expect(toastDesc(page, "success")).toContainText("no subnet yet");

    // ONLY the network was POSTed — no subnet call at all.
    expect(postOrder(ctx)).toEqual(["POST:network"]);
    expect(ctx.calls.subnetPost).toHaveLength(0);

    // The modal closed and the new network appears on the (refetched) list.
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page).toHaveURL(/\/networks$/);
    await expect(page.getByRole("row", { name: /backend-only/ })).toBeVisible();
  });
});

/* ========================================================================== *
 * E. HAPPY PATH — sequential network FIRST, then subnet with the new network_id
 * ========================================================================== */

test.describe("Networks create — happy path network + subnet (mock)", () => {
  test("Create posts the network FIRST, then the subnet with the returned network_id, toasts success, and the new row appears (we never leave /networks)", async ({
    page,
  }) => {
    const { ctx, dlg } = await gotoCreate(page);

    await nameInput(dlg).fill("prod-vpc");
    await cidrInput(dlg).fill("10.20.0.0/24");
    await gatewayInput(dlg).fill("10.20.0.1");
    await dnsInput(dlg).fill("1.1.1.1, 9.9.9.9");

    await submitBtn(dlg).click();

    // Tracked lifecycle: success "Created Network …" with the +subnet description.
    await expect(toastTitle(page, "success")).toHaveText("Created Network prod-vpc");
    await expect(toastDesc(page, "success")).toContainText("subnet are ready");

    // POST ORDER: network BEFORE subnet.
    expect(postOrder(ctx)).toEqual(["POST:network", "POST:subnet"]);

    // The subnet body carries the new network's id + the entered values.
    expect(ctx.lastCreatedId).toBeTruthy();
    const sub = ctx.calls.subnetPost[0];
    expect(sub.network_id).toBe(ctx.lastCreatedId);
    expect(sub.ip_version).toBe(4);
    expect(sub.cidr).toBe("10.20.0.0/24");
    expect(sub.gateway_ip).toBe("10.20.0.1");
    expect(sub.dns_nameservers).toEqual(["1.1.1.1", "9.9.9.9"]);

    // The network body carried the trimmed name.
    expect(ctx.calls.networkPost[0].name).toBe("prod-vpc");

    // We never left /networks; the modal closed and the new row appears.
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page).toHaveURL(/\/networks$/);
    await expect(page.getByRole("row", { name: /prod-vpc/ })).toBeVisible();
  });
});

/* ========================================================================== *
 * F. OUTCOME — network POST fails: nothing created, no subnet POST, stay on list
 * ========================================================================== */

test.describe("Networks create — network POST failure (mock)", () => {
  test("a failed network POST shows 'Failed to create Network', fires NO subnet POST, and stays on /networks", async ({
    page,
  }) => {
    const { ctx, dlg } = await gotoCreate(page, { fail: { networkPost: true } });

    await nameInput(dlg).fill("doomed-net");
    await cidrInput(dlg).fill("10.30.0.0/24");
    await submitBtn(dlg).click();

    await expect(toastTitle(page, "error")).toHaveText("Failed to create Network doomed-net");
    await expect(toastDesc(page, "error")).toContainText("We couldn’t create the network.");

    // No subnet POST, and we did NOT navigate away (network-error never pushes).
    expect(postOrder(ctx)).toEqual(["POST:network"]);
    expect(ctx.calls.subnetPost).toHaveLength(0);
    await expect(page).toHaveURL(/\/networks$/);
  });
});

/* ========================================================================== *
 * G. OUTCOME — network OK, subnet POST fails: STAY on the form + toast deep-link
 * ========================================================================== */

test.describe("Networks create — subnet POST failure (mock)", () => {
  test("a network-created-but-subnet-failed outcome shows 'Failed to create Subnet on {name}' and offers an Open network deep-link without navigating", async ({
    page,
  }) => {
    const { ctx, dlg } = await gotoCreate(page, { fail: { subnetPost: true } });

    await nameInput(dlg).fill("half-built");
    await cidrInput(dlg).fill("10.40.0.0/24");
    await submitBtn(dlg).click();

    await expect(toastTitle(page, "error")).toHaveText("Failed to create Subnet on half-built");
    await expect(toastDesc(page, "error")).toContainText("add one from its detail page");

    // BOTH POSTs were attempted, in order; the network genuinely exists.
    expect(postOrder(ctx)).toEqual(["POST:network", "POST:subnet"]);
    expect(ctx.lastCreatedId).toBeTruthy();

    // No auto-navigate to the new network's detail — the user is left on the
    // networks surface; the toast carries an "Open network" deep-link instead.
    await expect(page.getByRole("button", { name: "Open network" })).toBeVisible();
    expect(page.url()).toMatch(/\/networks$/);
    expect(page.url()).not.toContain(ctx.lastCreatedId as string);
  });
});

/* ========================================================================== *
 * H. ADMIN GATING — the admin-only block is role-fenced; its keys post only then
 * ========================================================================== */

test.describe("Networks create — admin gating (mock)", () => {
  test("a project user does NOT see the admin-only block, and its keys are absent from the network POST", async ({
    page,
  }) => {
    const { ctx, dlg } = await gotoCreate(page, { admin: false });

    // No admin-only block / its controls for a project user.
    await expect(dlg.getByText("Admin only")).toHaveCount(0);
    await expect(dlg.getByRole("tablist", { name: "Shared" })).toHaveCount(0);
    await expect(dlg.getByRole("tablist", { name: "External" })).toHaveCount(0);

    await nameInput(dlg).fill("user-net");
    await toggleCheck(dlg, "Create subnet"); // skip subnet
    await submitBtn(dlg).click();
    await expect(toastTitle(page, "success")).toHaveText("Created Network user-net");

    const body = ctx.calls.networkPost[0];
    expect(body).not.toHaveProperty("shared");
    expect(body).not.toHaveProperty("router:external");
    expect(body).not.toHaveProperty("provider:network_type");
  });

  test("an admin sees the admin-only block, and the chosen values are included in the network POST", async ({
    page,
  }) => {
    const { ctx, dlg } = await gotoCreate(page, { admin: true });

    // The admin-only block is present.
    await expect(dlg.getByText("Admin only")).toBeVisible();
    const sharedGroup = dlg.getByRole("tablist", { name: "Shared" });
    await expect(sharedGroup).toBeVisible();

    await nameInput(dlg).fill("shared-net");
    // Flip Shared → Yes; leave External No, provider default vxlan.
    await sharedGroup.getByRole("tab", { name: "Yes" }).click();

    await toggleCheck(dlg, "Create subnet"); // skip subnet
    await submitBtn(dlg).click();
    await expect(toastTitle(page, "success")).toHaveText("Created Network shared-net");

    const body = ctx.calls.networkPost[0];
    expect(body.shared).toBe(true);
    expect(body["router:external"]).toBe(false);
    expect(body["provider:network_type"]).toBe("vxlan");
  });
});

/* ========================================================================== *
 * I. ADMIN STATE — the bottom-of-form switch defaults Up and rides the POST
 * ========================================================================== */

test.describe("Networks create — admin-state switch (mock)", () => {
  test("Admin state defaults Up (checked); toggling to Down rides the network POST (admin_state_up:false)", async ({
    page,
  }) => {
    const { ctx, dlg } = await gotoCreate(page);

    const adminSwitch = dlg.getByRole("switch", { name: "Admin state" });
    await expect(adminSwitch).toHaveAttribute("aria-checked", "true");

    await nameInput(dlg).fill("down-net");
    await adminSwitch.click(); // Up → Down
    await expect(adminSwitch).toHaveAttribute("aria-checked", "false");

    await toggleCheck(dlg, "Create subnet"); // skip subnet
    await submitBtn(dlg).click();
    await expect(toastTitle(page, "success")).toHaveText("Created Network down-net");

    expect(ctx.calls.networkPost[0].admin_state_up).toBe(false);
  });
});

/* ========================================================================== *
 * J. DISMISS — Cancel and the X close the modal without creating, on /networks
 * ========================================================================== */

test.describe("Networks create — dismiss (mock)", () => {
  test("Cancel closes the modal without creating, staying on /networks", async ({
    page,
  }) => {
    const { ctx, dlg } = await gotoCreate(page);
    await nameInput(dlg).fill("scratch-net");
    await dlg.getByRole("button", { name: "Cancel" }).click();
    await expect(dlg).toBeHidden();
    await expect(page).toHaveURL(/\/networks$/);
    expect(ctx.calls.networkPost).toHaveLength(0);
  });

  test("the X (close) button closes the modal without creating", async ({ page }) => {
    const { ctx, dlg } = await gotoCreate(page);
    await nameInput(dlg).fill("scratch-net-2");
    await dlg.getByRole("button", { name: "Close" }).click();
    await expect(dlg).toBeHidden();
    await expect(page).toHaveURL(/\/networks$/);
    expect(ctx.calls.networkPost).toHaveLength(0);
  });
});

/* ========================================================================== *
 * K. SUPPORTED-DESKTOP REACHABILITY — at a realistic 1365×768 desktop size
 *    the modal is TALL (Network + admin-only + Subnet groups): the footer's
 *    "Create" submit button must be scrolled-reachable and clickable, not
 *    stranded off the bottom of the viewport. The shared dialog primitive
 *    (ui/dialog DialogContent + patterns/DialogShell) scrolls the body and
 *    keeps the header/footer pinned in view.
 * ========================================================================== */

test.describe("Networks create — reachable footer at 1365×768 (mock)", () => {
  test.use({ viewport: { width: 1365, height: 768 } });

  test("the 'Create' footer button is in the viewport and clickable at 1365×768", async ({
    page,
  }) => {
    const { ctx, dlg } = await gotoCreate(page, { admin: true });

    // Force the tallest realistic form: admin-only block visible (admin: true)
    // plus the Advanced (MTU/AZ) section open, so the body genuinely exceeds
    // a 768px-tall viewport and the scrolling is actually exercised.
    await expandAdvanced(dlg);

    await nameInput(dlg).fill("reachable-net");
    await cidrInput(dlg).fill("10.50.0.0/24");

    const submit = submitBtn(dlg);
    // The button must be scrolled into the viewport (not stranded below y=768)
    // — the footer stays pinned in view while the body scrolls.
    await expect(submit).toBeInViewport();
    await submit.click();

    await expect(toastTitle(page, "success")).toHaveText("Created Network reachable-net");
    expect(ctx.calls.networkPost).toHaveLength(1);
  });
});
