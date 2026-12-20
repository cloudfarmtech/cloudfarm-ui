/**
 * Networks (Neutron) DETAIL E2E flows (Playwright) for the NetworksDetailClient screen (route
 * /networks/[id]). Proves the full operator flow on the OpenAPI mock.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * E2E FLOW MODEL
 *
 * Each step is grounded in the Neutron API (networks/subnets/ports/dhcp-agents) and the built
 * implementation (use-network-detail.ts, use-network-detail-actions.ts,
 * NetworksDetailClient.tsx).
 *
 * Flow: "Inspect & manage one network"
 *  Preconditions: an authenticated, project-scoped session; a network id that
 *    resolves in the current project/region. DHCP-agents read requires admin.
 *
 *  | # | User action                        | System response                                   |
 *  |---|------------------------------------|---------------------------------------------------|
 *  | 1 | Click a network Name on the list   | → /networks/[id]: identity header (name, status   |
 *  |   |                                    |   chip, copyable ID), action bar, overview grid,  |
 *  |   |                                    |   accordion (Overview/Subnets/Ports[/DHCP admin]) |
 *  | 2 | (page mounts)                      | PRIMARY GET /networks/{id} drives loading→ready;  |
 *  |   |                                    | sub-reads (subnets/ports/dhcp) settle independ-   |
 *  |   |                                    | ently — one failing shows only THAT section's     |
 *  |   |                                    | error slot + Retry; 0 subnets → empty state       |
 *  | 3 | Expand Ports                       | read-only table: friendly device_owner (Instance/ |
 *  |   |                                    | Router interface/DHCP/Floating IP) + attached     |
 *  |   |                                    | device (server_name link) + security groups       |
 *  | 4 | Edit network → change fields → Save| PUT /networks/{id} → detail refetches → success   |
 *  | 5 | Add subnet (CIDR validation)       | invalid CIDR blocks submit; valid → POST /subnets |
 *  |   | Edit subnet                        | PUT /subnets/{id} (NO cidr/ip_version in body)    |
 *  |   | Delete subnet (incl. 409)          | DELETE /subnets/{id}; 409 → honest "ports holding |
 *  |   |                                    | IPs" message, not a bare error                    |
 *  | 6 | Edit tags                          | PUT /networks/{id}/tags                           |
 *  | 7 | Delete network (pre-flight)        | in-use (compute/router_interface) → BLOCKER       |
 *  |   |                                    | dialog, NO DELETE; not-in-use → type-to-confirm   |
 *  |   |                                    | → DELETE /networks/{id} → navigates to /networks  |
 *  | 8 | Admin gating                       | project-user hides Shared/External toggles,       |
 *  |   |                                    | Network type, Project, DHCP-agents section (and   |
 *  |   |                                    | the dhcp-agents read never fires); admin reveals  |
 *  |   |                                    | them and the read fires                           |
 *  | 9 | Open a deleted/unknown id          | page-level "Network not found", not a crash       |
 *
 *  State machine: status drives the action gate — BUILD disables Edit/Add subnet
 *  (wait), ERROR shows a fault panel + disables Edit/Add subnet, ACTIVE/DOWN
 *  allow all; Delete is allowed in every state (subject to the ports pre-flight).
 *
 *  API calls in flow order:
 *   1. GET  /v2.0/networks/{id}                  (primary)
 *   2. GET  /v2.0/subnets?network_id={id}        (subnets section, settled)
 *   3. GET  /extension/ports?network_id={id}     (ports table + delete pre-flight)
 *   4. GET  /v2.0/networks/{id}/dhcp-agents       (admin only)
 *   5. PUT  /v2.0/networks/{id}                   (edit)  → refetch 1
 *   6. PUT  /v2.0/networks/{id}/tags              (tags)
 *   7. POST /v2.0/subnets                         (add)   → refetch 2
 *   8. PUT  /v2.0/subnets/{id}                    (edit subnet)
 *   9. DELETE /v2.0/subnets/{id}                  (delete subnet; 409 honest)
 *  10. DELETE /v2.0/networks/{id}                 (delete network) → /networks
 *
 *  NOTE on the type-to-confirm wording: the confirm dialog requires typing the
 *  network NAME (not the literal "DELETE").
 *
 * Transport mocked (fixtures/mock-networks.ts → installNetworkDetailMock):
 *   reads + every write the screen issues, plus the same list read so the row
 *   Name click flows straight through to the detail page.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installNetworkDetailMock,
  detailPorts,
  NET_IDS,
  type NetworkDetailMockCtx,
  type NetworkDetailMockInit,
} from "./fixtures/mock-networks";

// Tall viewport so the action bar + dialogs + accordion stay in view.
test.use({ viewport: { width: 1440, height: 1400 } });

const PROD = NET_IDS["prod-internal"];
const STAGING = NET_IDS["staging-net"];
const EDGE = NET_IDS["edge-uplink"];
const LEGACY = NET_IDS["legacy-flat"];
const NOT_FOUND_ID = "00000000-0000-0000-0000-000000000000";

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
  id: string,
  init: NetworkDetailMockInit = {},
): Promise<NetworkDetailMockCtx> {
  const ctx = await installNetworkDetailMock(page, init);
  await page.goto(`/networks/${id}`);
  return ctx;
}

function heading(page: Page, name: string) {
  return page.getByRole("heading", { name, exact: true });
}

/** Click an accordion section trigger by its label (name includes the meta). */
async function expandSection(page: Page, label: RegExp) {
  await page.getByRole("button", { name: label }).click();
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

/* ============================ 1 · render + nav ============================ */

test.describe("Networks detail — entry & identity", () => {
  test("clicking a network Name on the list lands on the populated detail page", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    const ctx = await installNetworkDetailMock(page);
    await page.goto("/networks");

    await expect(page.getByRole("heading", { name: "Networks" })).toBeVisible();
    // The list Name cell is a Link to /networks/[id].
    await page.getByRole("link", { name: "prod-internal" }).first().click();

    await expect(page).toHaveURL(new RegExp(`/networks/${PROD}$`));

    // Identity header: name heading + status chip + copyable ID.
    await expect(heading(page, "prod-internal")).toBeVisible();
    await expect(page.getByText("Active", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(PROD, { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy network ID" })).toBeVisible();

    // Action bar.
    await expect(page.getByRole("button", { name: "Edit network" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add subnet" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Delete", exact: true })).toBeVisible();

    // Accordion sections present.
    await expect(page.getByRole("button", { name: /Overview/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Subnets/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Ports/ })).toBeVisible();

    // Overview grid (open by default) shows real values.
    await expect(page.getByText("Admin State", { exact: true })).toBeVisible();
    await expect(page.getByText("MTU", { exact: true })).toBeVisible();

    // The primary read fired against direct Neutron for THIS id.
    expect(ctx.calls.networkGet.some((u) => u.includes(`/networks/${PROD}`))).toBeTruthy();
    // The batched routers read fired (id→name join for router-interface ports).
    // The endpoint is mocked, so no console 404 fires — the page is genuinely
    // error-free. This is a real-endpoint mock, NOT error masking.
    expect(ctx.calls.routersGet.length).toBeGreaterThan(0);
    expect(errors, errors.join("\n")).toEqual([]);
  });
});

/* ====================== 2 · per-section data states ====================== */

test.describe("Networks detail — per-section data states", () => {
  test("the page shows a loading skeleton, then settles to ready", async ({ page }) => {
    await gotoDetail(page, PROD, { delayMs: 500 });
    // Skeleton chrome is on screen while the PRIMARY read is in flight.
    await expect(page.locator('[class*="skel"]').first()).toBeVisible();
    // …then the real heading renders.
    await expect(heading(page, "prod-internal")).toBeVisible({ timeout: 10_000 });
  });

  test("a slow subnets sub-read shows its OWN skeleton while the rest of the page is already painted", async ({
    page,
  }) => {
    // Delay ONLY the subnets endpoint (registered after installNetworkDetailMock,
    // so Playwright's LIFO route order tries this first, then falls back to the
    // mock's real handler) — the primary network read stays instant, proving the
    // section's loading state is reachable independently of the page-wide one.
    const ctx = await installNetworkDetailMock(page, { admin: true });
    await page.route("**/v2.0/subnets**", async (route) => {
      await new Promise((r) => setTimeout(r, 700));
      await route.fallback();
    });
    await page.goto(`/networks/${PROD}`);

    // The primary read settles fast: heading + Overview paint immediately.
    await expect(heading(page, "prod-internal")).toBeVisible();
    await expect(page.getByText("Admin State", { exact: true })).toBeVisible();

    await expandSection(page, /Subnets/);
    // Subnets is STILL mid-flight: its own table-shaped skeleton is on screen,
    // not the whole-page DetailSkeleton (heading above proves that already settled).
    await expect(page.getByTestId("section-loading")).toBeVisible();
    // The skeleton is table-shaped: one bar per Subnets column (Name/CIDR/IP/
    // Gateway/DHCP/DNS = 6) plus the fixed 2-icon action track = 7 bars per
    // row — never a fixed/guessed count.
    const firstSkelRow = page.getByTestId("section-loading").locator("> div").first();
    await expect(firstSkelRow.locator("> span")).toHaveCount(7);

    // …then it resolves to real rows, same as any other section.
    await expect(page.getByText("10.20.0.0/24")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("section-loading")).toHaveCount(0);
    expect(ctx.calls.subnetsGet.length).toBe(1);
  });

  test("a subnets sub-read failure shows ONLY the subnets error slot + Retry; Retry recovers", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, PROD, { fail: { subnets: true } });
    await expect(heading(page, "prod-internal")).toBeVisible();

    await expandSection(page, /Subnets/);
    await expect(page.getByText(/Couldn.t load subnets/)).toBeVisible();

    // Ports is a SEPARATE call and stays healthy (no global blanking).
    await expandSection(page, /Ports/);
    await expect(page.getByText("Instance", { exact: true }).first()).toBeVisible();

    // The section's Retry refetches exactly the read that failed, never
    // the whole detail query: ports/dhcp/routers must NOT re-fire.
    const before = {
      ports: ctx.calls.portsGet.length,
      dhcp: ctx.calls.dhcpGet.length,
      routers: ctx.calls.routersGet.length,
      network: ctx.calls.networkGet.length,
      subnets: ctx.calls.subnetsGet.length,
    };

    // Flip the failure off, then Retry the section → subnets load.
    ctx.fail.subnets = false;
    await page.getByRole("button", { name: "Retry" }).first().click();
    await expect(page.getByText("10.20.0.0/24")).toBeVisible();

    expect(ctx.calls.subnetsGet.length).toBe(before.subnets + 1);
    expect(ctx.calls.portsGet.length).toBe(before.ports);
    expect(ctx.calls.dhcpGet.length).toBe(before.dhcp);
    expect(ctx.calls.routersGet.length).toBe(before.routers);
    expect(ctx.calls.networkGet.length).toBe(before.network);
  });

  test("a network with 0 subnets shows the friendly empty state", async ({ page }) => {
    await gotoDetail(page, EDGE);
    await expect(heading(page, "edge-uplink")).toBeVisible();
    await expandSection(page, /Subnets/);
    await expect(page.getByText(/No subnets yet/)).toBeVisible();
  });
});

/* ============================== 3 · ports table ========================== */

test.describe("Networks detail — read-only Ports table", () => {
  test("renders friendly device_owner, attached-device links, and per-group security links", async ({
    page,
  }) => {
    await gotoDetail(page, PROD);
    await expect(heading(page, "prod-internal")).toBeVisible();
    await expandSection(page, /Ports/);

    // Friendly device-owner labels (not raw compute:nova / network:*).
    await expect(page.getByText("Instance", { exact: true })).toBeVisible();
    await expect(page.getByText("Router interface", { exact: true })).toBeVisible();
    await expect(page.getByText("DHCP", { exact: true })).toBeVisible();
    await expect(page.getByText("Floating IP", { exact: true })).toBeVisible();

    // The Floating-IP device-owner glyph is a SHIELD.
    // The shield's first outline path is unique to this owner icon in the table.
    await expect(
      page.locator('svg path[d^="M12 22s8-4 8-10V5"]').first(),
    ).toBeVisible();

    // Attached compute device renders as a link to its instance detail.
    await expect(page.getByRole("link", { name: "web-prod-01" })).toBeVisible();

    // A router_interface port's Attached device is a LINK to
    // /routers/<routerId>, and the text is the router NAME joined from the
    // batched routers read (falls back to the id only when unresolved).
    const routerLink = page.getByRole("link", { name: "prod-router", exact: true });
    await expect(routerLink).toBeVisible();
    await expect(routerLink).toHaveAttribute("href", "/routers/router-prod-01");

    // Security groups render as SEPARATE links (one per group), each
    // deep-linked to its own per-id detail route (a per-id security-groups
    // detail route exists, same as ports-detail's SG chip) — not a joined
    // plain-text "default, web", and not a flat "/security-groups" collection
    // href.
    const sgDefault = page.getByRole("link", { name: "default", exact: true });
    const sgWeb = page.getByRole("link", { name: "web", exact: true });
    await expect(sgDefault).toBeVisible();
    await expect(sgWeb).toBeVisible();
    await expect(sgDefault).toHaveAttribute("href", "/security-groups/default");
    await expect(sgWeb).toHaveAttribute("href", "/security-groups/web");
    // No joined "default, web" plain-text format.
    await expect(page.getByText("default, web")).toHaveCount(0);

    // No raw device_owner string leaks into the UI.
    await expect(page.getByText("compute:nova")).toHaveCount(0);
  });
});

/* ============================= 4 · edit network ========================== */

test.describe("Networks detail — edit network", () => {
  test("changing name/admin-state fires a PUT carrying ONLY those, refetches, toasts", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, PROD);
    await expect(heading(page, "prod-internal")).toBeVisible();

    await page.getByRole("button", { name: "Edit network" }).click();
    const d = dialog(page);
    await expect(d.getByText("Edit network")).toBeVisible();

    await d.getByLabel("Name").or(d.getByRole("textbox").first()).fill("prod-internal-renamed");
    // Admin state is a role="switch". prod-internal is
    // admin_state_up:true → the switch starts checked ("Up"); toggle it Down.
    const adminSwitch = d.getByRole("switch");
    await expect(adminSwitch).toHaveAttribute("aria-checked", "true");
    await adminSwitch.click();
    await expect(adminSwitch).toHaveAttribute("aria-checked", "false");
    await d.getByRole("button", { name: "Save" }).click();

    // PUT fired with the edited body.
    await expect.poll(() => ctx.calls.networkPut.length).toBeGreaterThan(0);
    const put = ctx.calls.networkPut.at(-1)!;
    expect(put.id).toBe(PROD);
    expect(put.body.name).toBe("prod-internal-renamed");
    expect(put.body).toHaveProperty("admin_state_up");
    // The flipped switch is carried through: Up → Down.
    expect(put.body.admin_state_up).toBe(false);
    // The untouched fields are ABSENT. Carrying all five on every PUT would make
    // a rename re-assert the MTU and port security the dialog read when it
    // opened, reverting anything changed in between.
    expect(put.body).not.toHaveProperty("mtu");
    expect(put.body).not.toHaveProperty("port_security_enabled");
    // Project-user must NOT send admin-only keys.
    expect(put.body).not.toHaveProperty("shared");
    expect(put.body).not.toHaveProperty("router:external");

    // Success toast + detail refetched to the new name.
    await expect(toast(page, "success")).toBeVisible();
    await expect(heading(page, "prod-internal-renamed")).toBeVisible();
  });
});

/* ============================ 5 · subnet CRUD ============================ */

test.describe("Networks detail — subnet add/edit/delete", () => {
  test("Add subnet: invalid CIDR blocks submit, valid enables it → POST fires", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, PROD);
    await expect(heading(page, "prod-internal")).toBeVisible();

    await page.getByRole("button", { name: "Add subnet" }).click();
    const d = dialog(page);
    await expect(d.getByRole("heading", { name: "Add subnet" })).toBeVisible();

    // Submit is the bare verb, never "Add subnet".
    const create = d.getByRole("button", { name: "Add", exact: true });
    // Fields order: Name(0), [IP-version segmented = tabs], CIDR(1), Gateway(2), DNS(3).
    const cidr = d.locator("input").nth(1);

    // Empty + invalid CIDR → submit disabled.
    await expect(create).toBeDisabled();
    await cidr.fill("not-a-cidr");
    await expect(create).toBeDisabled();
    await expect(d.getByText(/valid IPv4 CIDR/)).toBeVisible();

    // Valid CIDR → submit enabled → POST.
    await cidr.fill("10.40.0.0/24");
    await expect(create).toBeEnabled();
    await create.click();

    await expect.poll(() => ctx.calls.subnetPost.length).toBeGreaterThan(0);
    const body = ctx.calls.subnetPost.at(-1)!;
    expect(body.cidr).toBe("10.40.0.0/24");
    expect(body.network_id).toBe(PROD);
    // An untouched dialog (no pools/routes added) OMITS both keys.
    expect(body).not.toHaveProperty("allocation_pools");
    expect(body).not.toHaveProperty("host_routes");

    // Verb-identity: in-section creation is "Add", and that one verb survives
    // trigger → dialog → toast — never VERBS.create's "Creating/Created".
    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Added Subnet 10.40.0.0/24");
  });

  test("Add subnet WITH an allocation pool + a host route sends both in the POST body", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, PROD);
    await expect(heading(page, "prod-internal")).toBeVisible();

    await page.getByRole("button", { name: "Add subnet" }).click();
    const d = dialog(page);
    await expect(d.getByRole("heading", { name: "Add subnet" })).toBeVisible();

    // Valid CIDR (DHCP is on by default → Host routes section is shown).
    await d.locator("input").nth(1).fill("10.40.0.0/24");

    // Add one allocation pool (start → end).
    await d.getByRole("button", { name: "Add pool" }).click();
    await d.getByLabel("Allocation pools start 1").fill("10.40.0.10");
    await d.getByLabel("Allocation pools end 1").fill("10.40.0.250");

    // Add one host route (destination → nexthop). The two boxes are named for
    // what they hold, not for the pools' start/end, so a screen-reader user
    // hears the right thing about a routing field.
    await d.getByRole("button", { name: "Add route" }).click();
    await d.getByLabel("Host routes destination 1").fill("10.50.0.0/24");
    await d.getByLabel("Host routes next hop 1").fill("10.40.0.1");

    // Submit is the bare verb, never "Add subnet".
    await d.getByRole("button", { name: "Add", exact: true }).click();

    await expect.poll(() => ctx.calls.subnetPost.length).toBeGreaterThan(0);
    const body = ctx.calls.subnetPost.at(-1)!;
    expect(body.cidr).toBe("10.40.0.0/24");
    expect(body.allocation_pools).toEqual([{ start: "10.40.0.10", end: "10.40.0.250" }]);
    expect(body.host_routes).toEqual([{ destination: "10.50.0.0/24", nexthop: "10.40.0.1" }]);
  });

  test("Edit subnet: dialog prefills the subnet, then PUT fires WITHOUT cidr/ip_version", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, PROD);
    await expect(heading(page, "prod-internal")).toBeVisible();
    await expandSection(page, /Subnets/);

    await page.getByRole("button", { name: "Edit subnet prod-internal-v4" }).click();
    const d = dialog(page);
    await expect(d.getByRole("heading", { name: "Edit subnet" })).toBeVisible();

    // Opening Edit loads the selected subnet's current values so the operator
    // edits them in place (and Save is enabled).
    const cidr = d.locator("input").nth(1);
    await expect(cidr).toHaveValue("10.20.0.0/24");

    const save = d.getByRole("button", { name: "Save" });
    await expect(save).toBeEnabled();
    await save.click();

    await expect.poll(() => ctx.calls.subnetPut.length).toBeGreaterThan(0);
    const put = ctx.calls.subnetPut.at(-1)!;
    expect(put.id).toBe("sn-prod-v4");
    // cidr / ip_version are immutable in Neutron — never part of the patch.
    expect(put.body).not.toHaveProperty("cidr");
    expect(put.body).not.toHaveProperty("ip_version");
    expect(put.body).toHaveProperty("enable_dhcp");
    // The subnet's existing pool and route ride along untouched; omitting the
    // keys would let an edit wipe them.
    expect(put.body.allocation_pools).toEqual([{ start: "10.20.0.10", end: "10.20.0.20" }]);
    expect(put.body.host_routes).toEqual([{ destination: "10.99.0.0/16", nexthop: "10.20.0.1" }]);
  });

  test("Edit subnet WITH an allocation pool + a host route sends both in the PUT body", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, PROD);
    await expect(heading(page, "prod-internal")).toBeVisible();
    await expandSection(page, /Subnets/);

    await page.getByRole("button", { name: "Edit subnet prod-internal-v4" }).click();
    const d = dialog(page);
    await expect(d.getByRole("heading", { name: "Edit subnet" })).toBeVisible();
    // sn-prod-v4 has DHCP on → the Host routes section is available to edit.

    // The subnet's own pool and route are ALREADY on screen; a second pool is
    // row 2, not row 1.
    await d.getByRole("button", { name: "Add pool" }).click();
    await d.getByLabel("Allocation pools start 2").fill("10.20.0.50");
    await d.getByLabel("Allocation pools end 2").fill("10.20.0.200");

    await d.getByRole("button", { name: "Add route" }).click();
    await d.getByLabel("Host routes destination 2").fill("10.60.0.0/24");
    await d.getByLabel("Host routes next hop 2").fill("10.20.0.1");

    await d.getByRole("button", { name: "Save" }).click();

    await expect.poll(() => ctx.calls.subnetPut.length).toBeGreaterThan(0);
    const put = ctx.calls.subnetPut.at(-1)!;
    expect(put.id).toBe("sn-prod-v4");
    expect(put.body).not.toHaveProperty("cidr");
    // Both the existing entry and the new one — adding never replaces.
    expect(put.body.allocation_pools).toEqual([
      { start: "10.20.0.10", end: "10.20.0.20" },
      { start: "10.20.0.50", end: "10.20.0.200" },
    ]);
    expect(put.body.host_routes).toEqual([
      { destination: "10.99.0.0/16", nexthop: "10.20.0.1" },
      { destination: "10.60.0.0/24", nexthop: "10.20.0.1" },
    ]);
  });

  test("Edit subnet prefills pools/routes, and renaming preserves them", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, PROD);
    await expect(heading(page, "prod-internal")).toBeVisible();
    await expandSection(page, /Subnets/);

    await page.getByRole("button", { name: "Edit subnet prod-internal-v4" }).click();
    const d = dialog(page);
    await expect(d.getByRole("heading", { name: "Edit subnet" })).toBeVisible();

    // The subnet's real pool and route are on screen, not an empty form, so the
    // operator can see the subnet has them and a save that touches the subnet
    // does not replace them.
    await expect(d.getByLabel("Allocation pools start 1")).toHaveValue("10.20.0.10");
    await expect(d.getByLabel("Allocation pools end 1")).toHaveValue("10.20.0.20");
    await expect(d.getByLabel("Host routes destination 1")).toHaveValue("10.99.0.0/16");
    await expect(d.getByLabel("Host routes next hop 1")).toHaveValue("10.20.0.1");

    // Change something else entirely.
    await d.locator("#cf-sub-name").fill("prod-internal-v4-renamed");
    await d.getByRole("button", { name: "Save" }).click();

    await expect.poll(() => ctx.calls.subnetPut.length).toBeGreaterThan(0);
    const put = ctx.calls.subnetPut.at(-1)!;
    expect(put.body.name).toBe("prod-internal-v4-renamed");
    expect(put.body.allocation_pools).toEqual([{ start: "10.20.0.10", end: "10.20.0.20" }]);
    expect(put.body.host_routes).toEqual([{ destination: "10.99.0.0/16", nexthop: "10.20.0.1" }]);
  });

  test("Delete subnet: DELETE fires", async ({ page }) => {
    const ctx = await gotoDetail(page, PROD);
    await expect(heading(page, "prod-internal")).toBeVisible();
    await expandSection(page, /Subnets/);

    await page.getByRole("button", { name: "Delete subnet prod-internal-v4" }).click();
    const d = dialog(page);
    await expect(d.getByRole("heading", { name: "Delete subnet" })).toBeVisible();
    // Gated like the network and port deletes. The expected string
    // is the CIDR, not the name: a subnet's name is optional and the row falls
    // back to its UUID when absent, which nobody would retype.
    const del = d.getByRole("button", { name: "Delete", exact: true });
    await expect(del).toBeDisabled();
    await d.getByRole("textbox").last().fill("10.20.0.0/24");
    // Submit is the bare verb, never "Delete subnet".
    await expect(del).toBeEnabled();
    await del.click();

    await expect.poll(() => ctx.calls.subnetDelete).toContain("sn-prod-v4");
    await expect(toast(page, "success")).toBeVisible();
  });

  test("Delete subnet 409 surfaces an honest 'ports holding IPs' message", async ({
    page,
  }) => {
    await gotoDetail(page, PROD, {
      fail: { subnetDelete409: new Set(["sn-prod-v4"]) },
    });
    await expect(heading(page, "prod-internal")).toBeVisible();
    await expandSection(page, /Subnets/);

    await page.getByRole("button", { name: "Delete subnet prod-internal-v4" }).click();
    const d = dialog(page);
    await d.getByRole("textbox").last().fill("10.20.0.0/24");
    // Submit is the bare verb, never "Delete subnet".
    await d.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toast(page, "error")).toBeVisible();
    await expect(page.getByText(/ports holding IP addresses/)).toBeVisible();
  });
});

/* =============================== 6 · edit tags =========================== */

test.describe("Networks detail — edit tags", () => {
  test("adding a tag fires PUT /tags with the full set", async ({ page }) => {
    const ctx = await gotoDetail(page, PROD);
    await expect(heading(page, "prod-internal")).toBeVisible();

    await page.getByRole("button", { name: "Edit tags" }).click();
    const d = dialog(page);
    // Generated title (Title Case, type-shaped) and generated submit label.
    await expect(d.getByRole("heading", { name: "Edit tags" })).toBeVisible();

    const draft = d.getByPlaceholder("Add a tag…");
    await draft.fill("qa");
    await draft.press("Enter");
    await d.getByRole("button", { name: "Save", exact: true }).click();

    await expect.poll(() => ctx.calls.tagsPut.length).toBeGreaterThan(0);
    const put = ctx.calls.tagsPut.at(-1)!;
    expect(put.id).toBe(PROD);
    expect(put.tags).toContain("qa");
    expect(put.tags).toContain("prod"); // original tag retained
  });
});

/* ========================= 7 · delete network ============================ */

test.describe("Networks detail — delete network (pre-flight)", () => {
  test("in-use ports (compute/router) open the BLOCKER dialog and fire NO delete", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, PROD);
    await expect(heading(page, "prod-internal")).toBeVisible();

    await page.getByRole("button", { name: "Delete", exact: true }).click();
    const d = dialog(page);
    await expect(d.getByText(/can.t be deleted yet/)).toBeVisible();
    // Explanatory: lists the offending instance + remedy text.
    await expect(d.getByText("web-prod-01")).toBeVisible();
    await expect(d.getByText(/router interface/i).first()).toBeVisible();

    // Both blocking rows get a working "Open" button — no empty action slot.
    await expect(d.getByRole("button", { name: "Open" })).toHaveCount(2);

    // No type-to-confirm here, and crucially NO delete call fired.
    await d.getByRole("button", { name: "Close" }).last().click();
    expect(ctx.calls.networkDelete).toEqual([]);
  });

  test("a router blocking row's Open button navigates to its real /routers/{id} detail page", async ({
    page,
  }) => {
    await gotoDetail(page, PROD);
    await expect(heading(page, "prod-internal")).toBeVisible();

    await page.getByRole("button", { name: "Delete", exact: true }).click();
    const d = dialog(page);
    await expect(d.getByText(/can.t be deleted yet/)).toBeVisible();

    // Instances renders first, Routers second (one section per resource class) —
    // the SECOND Open button is the router row's.
    await d.getByRole("button", { name: "Open" }).nth(1).click();
    await expect(page).toHaveURL(/\/routers\/router-prod-01$/);
  });

  test("a router blocking row with no route target shows the muted 'no detail page' fallback, not an empty slot", async ({
    page,
  }) => {
    const ports = detailPorts();
    // Strip the router interface port's device_id — no router id resolves, so no
    // real /routers/{id} target exists for this blocking row.
    ports[PROD] = ports[PROD].map((p) =>
      p.device_owner === "network:router_interface" ? { ...p, device_id: null } : p,
    );
    const ctx = await gotoDetail(page, PROD, { ports });
    await expect(heading(page, "prod-internal")).toBeVisible();

    await page.getByRole("button", { name: "Delete", exact: true }).click();
    const d = dialog(page);
    await expect(d.getByText(/can.t be deleted yet/)).toBeVisible();
    // The targetless router row AND the floating-IP port (which is not
    // auto-deleted, so it blocks too) both fall back, so this text appears more
    // than once.
    await expect(d.getByText("no detail page").first()).toBeVisible();
    // The instance row still gets its Open button — the rows with no route
    // target fall back instead.
    await expect(d.getByRole("button", { name: "Open" })).toHaveCount(1);

    await d.getByRole("button", { name: "Close" }).last().click();
    expect(ctx.calls.networkDelete).toEqual([]);
  });

  test("not-in-use → type-to-confirm → DELETE fires → navigates back to /networks", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, STAGING);
    await expect(heading(page, "staging-net")).toBeVisible();

    await page.getByRole("button", { name: "Delete", exact: true }).click();
    const d = dialog(page);
    await expect(d.getByRole("heading", { name: "Delete network" })).toBeVisible();

    const confirm = d.getByRole("button", { name: "Delete", exact: true });
    await expect(confirm).toBeDisabled();
    // The built control requires typing the network NAME to confirm.
    await d.getByRole("textbox").last().fill("staging-net");
    await expect(confirm).toBeEnabled();
    await confirm.click();

    await expect.poll(() => ctx.calls.networkDelete).toContain(STAGING);
    await expect(page).toHaveURL(/\/networks$/);
  });
});

/* ============================== 8 · admin gating ========================= */

test.describe("Networks detail — admin gating", () => {
  test("project-user HIDES admin-only surfaces and never reads dhcp-agents", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, PROD, { admin: false });
    await expect(heading(page, "prod-internal")).toBeVisible();

    // No DHCP-agents section, no Network type / Project overview fields.
    await expect(page.getByRole("button", { name: /DHCP Agents/ })).toHaveCount(0);
    await expect(page.getByText("Network type", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Project", { exact: true })).toHaveCount(0);

    // Edit dialog hides the admin-only Shared / External toggles.
    await page.getByRole("button", { name: "Edit network" }).click();
    const d = dialog(page);
    await expect(d.getByText("Edit network")).toBeVisible();
    await expect(d.getByText("Shared")).toHaveCount(0);
    await expect(d.getByText("External")).toHaveCount(0);

    // The admin-only read never fired for a project user.
    expect(ctx.calls.dhcpGet).toEqual([]);
  });

  test("admin REVEALS admin-only surfaces and the dhcp-agents read fires", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, PROD, { admin: true });
    await expect(heading(page, "prod-internal")).toBeVisible();

    // DHCP-agents section + Project appear. Network type is not an Overview
    // field — it renders as an identity-header chip beside Shared/External,
    // carrying the full provider segment value.
    await expect(page.getByRole("button", { name: /DHCP Agents/ })).toBeVisible();
    await expect(page.getByText("Network type", { exact: true })).toHaveCount(0);
    await expect(page.getByText("vxlan · seg 1042", { exact: true })).toBeVisible();
    await expect(page.getByText("Project", { exact: true })).toBeVisible();

    // The admin-only read fired.
    await expect.poll(() => ctx.calls.dhcpGet.length).toBeGreaterThan(0);

    // Expand the section → real agent host renders.
    await expandSection(page, /DHCP Agents/);
    await expect(page.getByText("net-agent-eu1-01")).toBeVisible();

    // Edit dialog now exposes the admin-only Shared / External toggles.
    await page.getByRole("button", { name: "Edit network" }).click();
    const d = dialog(page);
    await expect(d.getByText("Shared")).toBeVisible();
    await expect(d.getByText("External")).toBeVisible();
  });
});

/* ============ Edit-network admin-state Switch ============================= */

test.describe("Networks detail — Edit-network admin-state Switch", () => {
  test("the Admin state field is role='switch'; flipping it carries admin_state_up flipped in the PUT", async ({
    page,
  }) => {
    // staging-net is admin_state_up:true → the Edit dialog switch starts Enabled.
    const ctx = await gotoDetail(page, STAGING);
    await expect(heading(page, "staging-net")).toBeVisible();

    await page.getByRole("button", { name: "Edit network" }).click();
    const d = dialog(page);
    await expect(d.getByText("Edit network")).toBeVisible();

    // The Admin state control is a real switch (not a button), starting checked.
    const adminSwitch = d.getByRole("switch");
    await expect(adminSwitch).toHaveCount(1);
    await expect(adminSwitch).toHaveAttribute("aria-checked", "true");

    // Toggle Enabled → Disabled (the sibling label tracks the state; plain
    // Enabled/Disabled text, never an Up/Down chip).
    await adminSwitch.click();
    await expect(adminSwitch).toHaveAttribute("aria-checked", "false");
    await expect(d.getByText("Disabled", { exact: true })).toBeVisible();

    await d.getByRole("button", { name: "Save" }).click();

    // The mock intercepts the Neutron PUT — assert the payload flipped the flag.
    await expect.poll(() => ctx.calls.networkPut.length).toBeGreaterThan(0);
    const put = ctx.calls.networkPut.at(-1)!;
    expect(put.id).toBe(STAGING);
    expect(put.body.admin_state_up).toBe(false);
  });
});

/* ===================== 9 · accessibly-disabled actions ==================== */

test.describe("Networks detail — accessibly-disabled actions", () => {
  test("an ERROR network's Edit network is a Tab stop, announces its reason and does not activate", async ({
    page,
  }) => {
    await gotoDetail(page, LEGACY);
    const edit = page.getByRole("button", { name: "Edit network" });
    const addSubnet = page.getByRole("button", { name: "Add subnet" });
    await expect(edit).toBeVisible();

    await expect(edit).toHaveAttribute("aria-disabled", "true");
    await expect(edit).not.toHaveAttribute("disabled");

    // The blocked action is a real Tab stop, in order with its neighbour.
    await edit.focus();
    await page.keyboard.press("Tab");
    await expect(addSubnet).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(edit).toBeFocused();

    await expect(edit).toHaveAccessibleDescription("Editing is unavailable while the network is in error");
    await expect(page.getByRole("tooltip")).toBeVisible();

    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await expect(dialog(page)).toHaveCount(0);

    // Delete stays allowed in ERROR.
    await expect(page.getByRole("button", { name: "Delete", exact: true })).not.toHaveAttribute("aria-disabled");
  });
});

/* =============================== 10 · not found =========================== */

test.describe("Networks detail — not found", () => {
  test("an unknown network id renders a page-level not-found, not a crash", async ({
    page,
  }) => {
    await gotoDetail(page, NOT_FOUND_ID);
    await expect(heading(page, "Network not found")).toBeVisible();
    // Two back affordances render (the page back-link + the not-found CTA).
    await expect(page.getByRole("button", { name: "Back to Networks" }).first()).toBeVisible();
  });
});
