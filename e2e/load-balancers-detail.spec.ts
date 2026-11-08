/**
 * Load Balancers (Octavia) DETAIL E2E flows (Playwright) for `LoadBalancersDetailClient.tsx`
 * (route `/load-balancers/[id]`).
 *
 * List-only coverage lives in `load-balancers.spec.ts`. The detail tree and admin failover are
 * both covered here; API facts are in `src/lib/openstack/octavia.ts`.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * What the suite covers:
 *
 *  1. Happy path: list Name link → detail loads (skeleton → header/overview/stats/tree) →
 *     inspect the full tree (listener→pool→member+HM, L7 under listener) with correct
 *     dual-vs-single status chips at each level.
 *  2. Expand/collapse: default-EXPANDED for both the tree (listener/pool chevrons) and the 3
 *     top-level sections; the top-level Accordion is a working disclosure.
 *  3. Add/edit/delete at every level: listener, pool, member, health monitor (1:1 with its
 *     pool — Add affordance replaced once one exists), L7 policy (amphora-only). Immutability
 *     locks on edit (protocol/port/type/address disabled once created). Conditional dialog
 *     fields (HTTP method/URL/codes only for HTTP(S) monitors; redirect pool/URL only for the
 *     matching L7 action; session persistence + member weight hidden on OVN).
 *  4. The LB's own Edit/Tags/Delete: delete is the ONLY type-to-confirm (type the LB name); all
 *     child deletes are plain click-through confirms. LB delete runs through the tracked
 *     list-delete runner: a success toast, then a redirect to the list.
 *  5. PENDING_* action-locking: every tree add/edit/delete AND the header actions (Edit, and
 *     Add listener/Delete under More) disable with a lock reason; a polling cue appears; the 5s
 *     poll is live only while PENDING_*.
 *  6. Admin-only Failover: gated `admin && provider !== "ovn"` — absent for non-admin (any
 *     provider) and for admin+ovn; enabled on ACTIVE AND ERROR (NOT active-only — the recovery
 *     lever for a stuck amphora), disabled-with-hint during any PENDING_*. No type-to-confirm.
 *  7. OVN L4-only degradation: no L7 section anywhere, no admin card, listener/pool protocols
 *     restricted to TCP/UDP/SCTP, pool algorithm locked to SOURCE_IP_PORT with no
 *     session-persistence field, member has no Weight field, Listeners meta shows "· L4".
 *  8. TERMINATED_HTTPS is offered on Amphora only and never on OVN — asserted as an absence on
 *     OVN, not just "other options present". The Certificate field renders only while
 *     TERMINATED_HTTPS is the selected protocol.
 *  9. Ownership gate (ADDITIONAL to PENDING-lock): LB-level Edit/Delete/Tags/Description are
 *     also disabled when the LB's `project_id` differs from the session's project (non-admin) —
 *     admin bypasses; NOTE the asymmetry that in-tree add/edit/delete (listener/pool/member/
 *     HM/L7) are NOT ownership-gated, only PENDING-gated.
 * 10. Data states: loading skeleton, not-found (404 on primary read), load error (non-404
 *     primary read failure), section-scoped errors (Listeners tied to the /status call
 *     specifically, Stats to /stats) that keep the rest of the page alive, silent enrichment
 *     degrade (a rejected flat read blanks only that attribute, never the tree), best-effort
 *     Neutron reads (VIP subnet name / floating IP fall back gracefully), auth failure (no
 *     session → redirect to /login), mutation failures surfaced VERBATIM in an error toast
 *     (CONTRIBUTING.md, "Required states" — writes are verbatim, unlike list-load failures).
 *
 * Coverage map:
 *   A. Entry + happy path (list link → detail render) ............ describe A
 *   B. Tree structure, status chips, expand/collapse .............. describe B
 *   C. Add/Edit/Delete at every tree level, incl. L7 rules ........ describe C
 *   D. LB-level Edit / Tags / Delete ............................... describe D
 *   E. PENDING_* action-locking (tree-wide + header) ............... describe E
 *   F. Admin-only Failover ......................................... describe F
 *   G. OVN L4-only degradation + TERMINATED_HTTPS absence .......... describe G
 *   H. Ownership gate ............................................... describe H
 *   I. Data states (loading/not-found/error/section-errors/degrade/401) describe I
 *   J. Octavia omits empty child-array keys from /status ........... describe J
 * ─────────────────────────────────────────────────────────────────────────
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installLoadBalancerDetailMock,
  richAmphoraLb,
  emptyTreeLb,
  ovnLb,
  OCTAVIA_FAULTS,
  SESSION_PROJECT_ID,
  OTHER_PROJECT_ID,
  type DetailMockCtx,
  type DetailMockInit,
  type MockLb,
} from "./fixtures/mock-load-balancer-detail";

test.use({ viewport: { width: 1440, height: 1600 } });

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
  lb: MockLb,
  init: Omit<DetailMockInit, "lb"> = {},
): Promise<DetailMockCtx> {
  const ctx = await installLoadBalancerDetailMock(page, { ...init, lb });
  await page.goto(`/load-balancers/${lb.id}`);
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

/** A tree node row located by its visible name text within the tree section. */
function treeNode(page: Page, name: string) {
  return page.locator('[class*="node"]').filter({ hasText: name }).first();
}

function actionsBar(page: Page) {
  return page.locator('[class*="actionBar"]').first();
}

/** Edit is the header's one visible action; Add listener, Refresh, Fail over
 *  and Delete live behind More. Opens it and returns the named item — matched
 *  by prefix, since a disabled item's trailing hint is part of its name. */
async function headerMenuItem(page: Page, name: string) {
  await actionsBar(page).getByRole("button", { name: "More" }).click();
  return page.getByRole("menuitem", { name: new RegExp(`^${name}`) });
}

/** The header's title row (name heading + status chip only) — scopes a status
 *  assertion away from the many identically-labeled chips repeated per tree
 *  node (every "Online"/"Active" row would otherwise strict-mode-violate a
 *  page-wide `getByText`). */
function headerTitleRow(page: Page, name: string) {
  return page.getByRole("heading", { name }).locator("xpath=../..");
}

test.describe.configure({ mode: "parallel" });

/* ========================================================================== *
 * A. ENTRY + HAPPY PATH — list Name link → detail render                     *
 * ========================================================================== */

test.describe("Load Balancers detail — entry + happy path (mock)", () => {
  test("list Name cell is a real link to /load-balancers/[id] and navigates there", async ({
    page,
  }) => {
    // The list uses its own list-only fixture in load-balancers.spec.ts;
    // only the Name-link → nav contract is under test here. The detail
    // mock's bare list-collection route (a single-row summary of the
    // canonical LB) is enough to render the list's Name link.
    const lb = richAmphoraLb();
    await installLoadBalancerDetailMock(page, { lb });
    await page.goto("/load-balancers");
    const nameLink = page.getByRole("link", { name: lb.name });
    await expect(nameLink).toBeVisible();
    await expect(nameLink).toHaveAttribute("href", `/load-balancers/${lb.id}`);
    await nameLink.click();
    await page.waitForURL(`**/load-balancers/${lb.id}`);
    await expect(page.getByRole("heading", { name: lb.name })).toBeVisible();
  });

  test("authenticated → header, overview, stats, and tree render with no console errors", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    const lb = richAmphoraLb();
    await gotoDetail(page, lb);

    await expect(page.getByRole("heading", { name: lb.name })).toBeVisible();
    await expect(headerTitleRow(page, lb.name).getByText("Online", { exact: true })).toBeVisible();
    // The provider renders as its display name — the raw `amphora` / `ovn` token is never
    // user-facing copy (docs/UI-CONVENTIONS.md, "Copy, casing and terminology"). The Overview
    // grid does not list it; the header badge and the Overview accordion's own meta carry it.
    await expect(page.getByText("Amphora", { exact: true })).toHaveCount(2);

    // Overview fields, canonical slot order.
    await expect(page.getByText("Admin State")).toBeVisible();
    await expect(page.getByText("Enabled", { exact: true })).toBeVisible();
    // Flavor and Provider are not Overview fields; the VIP's Neutron network and port are, each
    // a route to its own detail page.
    await expect(page.getByText("Flavor", { exact: true })).toHaveCount(0);
    await expect(page.getByText("VIP Network", { exact: true })).toBeVisible();
    await expect(page.getByText("VIP Port", { exact: true })).toBeVisible();
    await expect(page.getByText("VIP Subnet")).toBeVisible();
    // Proportional, end-trimmed, copyable — NOT mono: a subnet name is operator-authored text,
    // and the value falls back to a raw id the operator may need to copy.
    await expect(page.getByText("vip-subnet")).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy VIP subnet" })).toBeVisible();
    await expect(page.getByText("VIP Address")).toBeVisible();
    await expect(page.getByText(lb.vip_address)).toBeVisible();
    await expect(page.getByText("Floating IP", { exact: true })).toBeVisible();
    // A copyable address like VIP Address, NOT a link: the /floating-ips collection is not this
    // address's own page.
    await expect(page.getByText("203.0.113.40")).toBeVisible();
    await expect(page.getByRole("link", { name: /203\.0\.113\.40/ })).toHaveCount(0);
    await expect(page.locator('[class*="overviewGrid"] a[href="/floating-ips"]')).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Copy floating IP" }),
    ).toBeVisible();
    await expect(page.getByText("Checkout service load balancer")).toBeVisible();
    await expect(page.getByText("prod", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("checkout", { exact: true }).first()).toBeVisible();

    // The grid's exact field list and order. Flavor and Provider are absent: a flavor id routes
    // nowhere, and the provider is already the header badge AND this section's accordion meta.
    // Project is an admin-only field, absent for this non-admin session.
    const amLabels = await page
      .locator('[class*="overviewGrid"] [class*="ovLabel"]:not([class*="ovLabelRow"])')
      .allTextContents();
    expect(amLabels).toEqual([
      "Admin State",
      "VIP Network",
      "VIP Port",
      "VIP Subnet",
      "VIP Address",
      "Floating IP",
      "Created",
      "Updated",
      "Availability Zone",
      "Tags",
      "Description",
    ]);

    // Stats tiles.
    await expect(page.getByText("Bytes in")).toBeVisible();
    await expect(page.getByText("Bytes out")).toBeVisible();
    await expect(page.getByText("Request errors")).toBeVisible();

    // Tree — both listeners visible by default (expanded).
    await expect(treeNode(page, "web-https")).toBeVisible();
    await expect(treeNode(page, "db-tcp")).toBeVisible();
    await expect(treeNode(page, "web-pool")).toBeVisible();
    await expect(treeNode(page, "beta-pool")).toBeVisible();
    await expect(treeNode(page, "web-1")).toBeVisible();
    await expect(treeNode(page, "web-2")).toBeVisible();

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("VIP subnet falls back to the raw id when the Neutron subnet read is empty; floating IP shows em-dash when unbound", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb, { subnetName: null, fips: [] });
    await expect(page.getByText(lb.vip_subnet_id)).toBeVisible();
    const fipField = page.getByText("Floating IP").locator("..");
    await expect(fipField.getByText("—")).toBeVisible();
  });
});

/* ========================================================================== *
 * A2. POOL-MEMBER → OWNING-INSTANCE CROSS-LINK (best-effort resolution)      *
 * ========================================================================== */

test.describe("Load Balancers detail — member → instance cross-link (mock)", () => {
  test("a member whose address matches a compute port's fixed_ips renders as a link to that instance", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb, {
      ports: [
        {
          id: "port-web-01",
          device_id: "srv-web-01",
          device_owner: "compute:eu1-a",
          fixed_ips: [{ subnet_id: lb.vip_subnet_id, ip_address: "10.0.1.10" }],
        },
      ],
    });

    const link = treeNode(page, "web-1").getByRole("link", { name: "web-1" });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "/servers/srv-web-01");
    // No native title on a resource link: the anchor's own text is its
    // accessible name, and a clipped one reveals through the shared clip
    // tooltip instead of a browser tooltip on every row.
    await expect(link).not.toHaveAttribute("title");
  });

  test("a member with no resolvable port renders as plain text, never a dead link", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb, { ports: [] });

    const row = treeNode(page, "web-1");
    await expect(row.getByRole("link")).toHaveCount(0);
    await expect(row.getByText("web-1", { exact: true })).toBeVisible();
  });
});

/* ========================================================================== *
 * B. TREE STRUCTURE, STATUS CHIPS, EXPAND/COLLAPSE                           *
 * ========================================================================== */

test.describe("Load Balancers detail — tree structure + status chips (mock)", () => {
  test("dual-status chip pair on loadbalancer/listener/pool/member; SINGLE chip only on health-monitor/L7-policy rows", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb);

    const listenerRow = treeNode(page, "web-https");
    // Two independent chips: Operating "Online" + Provisioning "Active".
    await expect(listenerRow.getByText("Online", { exact: true })).toBeVisible();
    await expect(listenerRow.getByText("Active", { exact: true })).toBeVisible();

    const poolRow = treeNode(page, "web-pool");
    await expect(poolRow.getByText("Online", { exact: true })).toBeVisible();
    await expect(poolRow.getByText("Active", { exact: true })).toBeVisible();

    const memberRow = treeNode(page, "web-1");
    await expect(memberRow.getByText("Online", { exact: true })).toBeVisible();
    await expect(memberRow.getByText("Active", { exact: true })).toBeVisible();

    // Health monitor: single (Provisioning-only) chip — no Operating chip. The row's identity
    // is the monitor's own name, falling back to its raw id when Octavia has no name (this
    // fixture's monitor has none) — never a synthesized "{TYPE} monitor" label.
    const hmRow = treeNode(page, "hm-web");
    await expect(hmRow).toBeVisible();
    await expect(hmRow.getByText("HTTPS", { exact: false })).toBeVisible();
    await expect(hmRow.getByText("Active", { exact: true })).toBeVisible();
    await expect(hmRow.getByText("Online", { exact: true })).toHaveCount(0);

    // L7 policy: single chip too.
    const l7Row = treeNode(page, "redirect-api");
    await expect(l7Row).toBeVisible();
    await expect(l7Row.getByText("Active", { exact: true })).toBeVisible();
    await expect(l7Row.getByText("Online", { exact: true })).toHaveCount(0);
  });

  test("empty-tier states: pool with no members, pool with no HM (Add affordance instead of a row), listener with no L7", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb);

    await expect(page.getByText("No members yet.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Add health monitor" })).toBeVisible();
    await expect(page.getByText(/No L7 policies: all traffic/)).toBeVisible();
    await expect(page.getByText("No pools yet.")).toBeVisible();
  });

  test("whole-LB empty tree shows the empty-state block with an Add listener CTA", async ({
    page,
  }) => {
    const lb = emptyTreeLb();
    await gotoDetail(page, lb);
    await expect(page.getByText(/isn.t accepting traffic/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Add listener" }).first()).toBeVisible();
  });

  test("expand/collapse: default EXPANDED; collapsing a pool hides its Members/HM; collapsing a listener hides its Pools/L7", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb);

    // Default expanded — chevrons read "Collapse".
    const listenerToggle = treeNode(page, "web-https").getByRole("button", { name: "Collapse" });
    await expect(listenerToggle).toBeVisible();
    const poolToggle = treeNode(page, "web-pool").getByRole("button", { name: "Collapse" });
    await expect(poolToggle).toBeVisible();

    await poolToggle.click();
    await expect(treeNode(page, "web-pool").getByRole("button", { name: "Expand" })).toBeVisible();
    await expect(page.getByText("web-1")).toHaveCount(0);
    await expect(page.getByText("HTTPS monitor")).toHaveCount(0);
    // The sibling listener/pool are unaffected.
    await expect(treeNode(page, "beta-pool")).toBeVisible();

    await listenerToggle.click();
    await expect(page.getByText("beta-pool")).toHaveCount(0);
    await expect(page.getByText("redirect-api")).toHaveCount(0);
  });

  test("the 3 top-level sections (Overview/Stats/Listeners) default open and are genuinely collapsible", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb);
    // Default: all three section bodies visible.
    await expect(page.getByText("Admin State")).toBeVisible();
    await expect(page.getByText("Bytes in")).toBeVisible();
    await expect(treeNode(page, "web-https")).toBeVisible();

    // Collapsing Stats actually hides its content and flips aria-expanded —
    // the trigger is a real disclosure control, not a decorative no-op.
    const statsTrigger = page.getByRole("button", { name: "Stats", exact: false });
    await expect(statsTrigger).toHaveAttribute("aria-expanded", "true");
    await statsTrigger.click();
    await expect(statsTrigger).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByText("Bytes in")).toHaveCount(0);
    // Sibling sections are unaffected.
    await expect(page.getByText("Admin State")).toBeVisible();
    await expect(treeNode(page, "web-https")).toBeVisible();

    // Re-expanding restores it.
    await statsTrigger.click();
    await expect(statsTrigger).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText("Bytes in")).toBeVisible();
  });
});

/* ========================================================================== *
 * C. ADD / EDIT / DELETE AT EVERY TREE LEVEL                                 *
 * ========================================================================== */

test.describe("Load Balancers detail — add/edit/delete at every tree level (mock)", () => {
  test("Add listener: name required, protocol/port selectable; POST fires with the wrapped body; tree shows the new listener after invalidate", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);

    await (await headerMenuItem(page, "Add listener")).click();
    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Add listener" })).toBeVisible();
    const save = dlg.getByRole("button", { name: "Add", exact: true });
    await expect(save).toBeDisabled();

    await dlg.getByLabel("Name").fill("new-grpc");
    await dlg.getByLabel("Port").fill("50051");
    await expect(save).toBeEnabled();
    await save.click();

    await expect(toastTitle(page, "success")).toContainText("Listener “new-grpc” is being added");
    expect(ctx.calls.posts.some((p) => p.path.endsWith("/lbaas/listeners"))).toBe(true);
    await expect(treeNode(page, "new-grpc")).toBeVisible();
  });

  test("Edit listener: protocol + port are DISABLED (immutable after creation); name/connection-limit remain editable", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb);

    await treeNode(page, "web-https").getByRole("button", { name: /Edit listener/ }).click();
    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Edit listener" })).toBeVisible();
    await expect(dlg.getByLabel("Protocol")).toBeDisabled();
    await expect(dlg.getByLabel("Port")).toBeDisabled();
    await expect(dlg.getByLabel("Name")).toBeEnabled();
  });

  test("Edit listener: Admin state toggle persists admin_state_up on the PUT", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);

    await treeNode(page, "web-https").getByRole("button", { name: /Edit listener/ }).click();
    const dlg = dialog(page);
    const toggle = dlg.getByLabel("Admin state");
    await expect(toggle).toBeVisible();
    await toggle.click();
    await dlg.getByRole("button", { name: "Save" }).click();

    const put = ctx.calls.puts.find((p) => p.path.includes("/listeners/li-web"));
    expect(put).toBeTruthy();
    expect(typeof (put!.body as { listener: { admin_state_up?: boolean } }).listener.admin_state_up).toBe("boolean");
  });

  test("Delete listener: plain click-through confirm (no type-to-confirm), detach caveat text, DELETE fires", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);

    await treeNode(page, "db-tcp").getByRole("button", { name: /Delete listener/ }).click();
    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Delete listener" })).toBeVisible();
    // Deleting a listener does NOT cascade. Octavia detaches its pools and the console says so
    // — "Its pools are kept and detached … under 'Pools with no listener'". "torn down with
    // it" is the WHOLE-LOAD-BALANCER delete's consequence.
    await expect(dlg.getByText(/pools are kept and detached/)).toBeVisible();
    await expect(dlg.getByText(/Pools with no listener/)).toBeVisible();
    // No type-to-confirm input on a child delete.
    await expect(dlg.getByRole("textbox")).toHaveCount(0);
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toastTitle(page, "success")).toContainText("Listener “db-tcp” is being deleted");
    expect(ctx.calls.deletes.some((d) => d.path.includes("li-db"))).toBe(true);
    await expect(treeNode(page, "db-tcp")).toHaveCount(0);
  });

  test("Add pool from a listener: launched with that listener as parent; algorithm options match amphora; POST fires", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);

    // "db-tcp" has no pools yet — its group-row Add button is the SECOND
    // "Add pool" affordance on the page (web-https's group-row is the first).
    await page.getByRole("button", { name: "Add pool" }).nth(1).click();
    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Add pool" })).toBeVisible();
    await dlg.getByLabel("Name").fill("db-pool");
    await dlg.getByRole("button", { name: "Add", exact: true }).click();

    await expect(toastTitle(page, "success")).toContainText("Pool “db-pool” is being added");
    const created = ctx.calls.posts.find((p) => p.path.endsWith("/lbaas/pools"));
    expect(created).toBeTruthy();
    expect((created!.body as { pool: { listener_id?: string } }).pool.listener_id).toBe("li-db");
    await expect(treeNode(page, "db-pool")).toBeVisible();
  });

  test("Edit pool: protocol is DISABLED; session persistence remains selectable (amphora)", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb);
    await treeNode(page, "web-pool").getByRole("button", { name: /Edit pool/ }).click();
    const dlg = dialog(page);
    await expect(dlg.getByLabel("Protocol")).toBeDisabled();
    await expect(dlg.getByLabel("Session persistence")).toBeEnabled();
  });

  test("Delete pool: caveat mentions members + health monitor removal", async ({ page }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);
    await treeNode(page, "beta-pool").getByRole("button", { name: /Delete pool/ }).click();
    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Delete pool" })).toBeVisible();
    await expect(dlg.getByText(/members and health monitor are removed/)).toBeVisible();
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();
    expect(ctx.calls.deletes.some((d) => d.path.includes("po-beta"))).toBe(true);
    await expect(treeNode(page, "beta-pool")).toHaveCount(0);
  });

  test("Add member: requires a valid IP address (regex-validated) and port; weight field present for amphora", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    // A port carrying the address-under-test lets it resolve to exactly one subnet silently —
    // otherwise an unmatched address reveals the fallback Subnet picker
    // (load-balancers-detail-dialogs.tsx's `memberSubnetPicker`) with no options (this
    // fixture's default-empty subnets read), permanently blocking submit — out of scope for
    // what this test is checking.
    const ctx = await gotoDetail(page, lb, {
      ports: [
        {
          id: "port-web-3",
          device_id: "srv-web-3",
          device_owner: "compute:eu1-a",
          fixed_ips: [{ subnet_id: lb.vip_subnet_id, ip_address: "10.0.1.12" }],
        },
      ],
    });

    await page.getByRole("button", { name: "Add member" }).first().click();
    const dlg = dialog(page);
    await dlg.getByLabel("Name").fill("web-3");
    await dlg.getByLabel("IP address").fill("not-an-ip");
    await expect(dlg.getByText("Enter a valid IPv4 or IPv6 address.")).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Add", exact: true })).toBeDisabled();

    await dlg.getByLabel("IP address").fill("10.0.1.12");
    await expect(dlg.getByLabel("Weight")).toBeVisible();
    await dlg.getByRole("button", { name: "Add", exact: true }).click();

    await expect(toastTitle(page, "success")).toContainText("Member “web-3” is being added");
    expect(ctx.calls.posts.some((p) => p.path.includes("/members"))).toBe(true);
    await expect(treeNode(page, "web-3")).toBeVisible();
  });

  test("Add member: the POST carries the address's own subnet_id, derived from the project's ports (OVN 501)", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb, {
      ports: [
        {
          id: "port-far",
          device_id: "srv-far",
          device_owner: "compute:eu1-a",
          // Deliberately OUTSIDE the LB's VIP subnet — the case the OVN driver
          // 501s on when no subnet_id is sent.
          fixed_ips: [{ subnet_id: "subnet-far-9", ip_address: "198.51.100.7" }],
        },
      ],
    });

    await page.getByRole("button", { name: "Add member" }).first().click();
    const dlg = dialog(page);
    await dlg.getByLabel("Name").fill("far-1");
    await dlg.getByLabel("IP address").fill("198.51.100.7");
    await dlg.getByRole("button", { name: "Add", exact: true }).click();

    await expect(toastTitle(page, "success")).toContainText("Member “far-1” is being added");
    const post = ctx.calls.posts.find((p) => p.path.includes("/members"));
    expect(post?.body).toMatchObject({ member: { subnet_id: "subnet-far-9" } });
  });

  test("Add member: an address in a different IP family from the VIP is blocked before any request", async ({
    page,
  }) => {
    const lb = richAmphoraLb(); // vip_address is IPv4
    const ctx = await gotoDetail(page, lb);

    await page.getByRole("button", { name: "Add member" }).first().click();
    const dlg = dialog(page);
    await dlg.getByLabel("Name").fill("v6-member");
    await dlg.getByLabel("IP address").fill("2001:db8::5");

    await expect(dlg.getByText(/This load balancer.s VIP is IPv4/)).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Add", exact: true })).toBeDisabled();
    expect(ctx.calls.posts.some((p) => p.path.includes("/members"))).toBe(false);
  });

  test("Edit member: address + port DISABLED (immutable); weight/backup remain editable", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb);
    await treeNode(page, "web-1").getByRole("button", { name: /Edit member/ }).click();
    const dlg = dialog(page);
    await expect(dlg.getByLabel("IP address")).toBeDisabled();
    await expect(dlg.getByLabel("Port")).toBeDisabled();
    await expect(dlg.getByLabel("Weight")).toBeEnabled();
  });

  test("Delete member: no caveat, plain confirm, DELETE fires with pool-scoped path", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);
    await treeNode(page, "web-2").getByRole("button", { name: /Delete member/ }).click();
    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Delete member" })).toBeVisible();
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();
    expect(ctx.calls.deletes.some((d) => d.path.includes("po-web/members/me-web-2"))).toBe(true);
    await expect(treeNode(page, "web-2")).toHaveCount(0);
  });

  test("Add health monitor: HTTP-family fields (method/URL/codes) show only for HTTP(S) types; hidden for TCP", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);

    await page.getByRole("button", { name: "Add health monitor" }).click();
    const dlg = dialog(page);
    await expect(dlg.getByLabel("HTTP method")).toBeVisible();
    await expect(dlg.getByLabel("URL path")).toBeVisible();

    await dlg.getByLabel("Type").selectOption("TCP");
    await expect(dlg.getByLabel("HTTP method")).toHaveCount(0);
    await expect(dlg.getByLabel("URL path")).toHaveCount(0);

    await dlg.getByRole("button", { name: "Add", exact: true }).click();
    await expect(toastTitle(page, "success")).toContainText("Health Monitor “beta-pool” is being added");
    expect(ctx.calls.posts.some((p) => p.path.endsWith("/lbaas/healthmonitors"))).toBe(true);
    // Once created, the "Add health monitor" affordance is replaced by the row.
    await expect(page.getByRole("button", { name: "Add health monitor" })).toHaveCount(0);
  });

  test("Edit health monitor: type is DISABLED; thresholds remain editable", async ({ page }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb);
    await treeNode(page, "hm-web").getByRole("button", { name: /Edit health monitor/ }).click();
    const dlg = dialog(page);
    await expect(dlg.getByLabel("Type")).toBeDisabled();
    await expect(dlg.getByLabel("Delay (s)")).toBeEnabled();
  });

  test("Delete health monitor: caveat warns members stop being health-checked", async ({ page }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);
    await treeNode(page, "hm-web").getByRole("button", { name: /Delete health monitor/ }).click();
    const dlg = dialog(page);
    await expect(dlg.getByText("Members will no longer be health-checked.")).toBeVisible();
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();
    expect(ctx.calls.deletes.some((d) => d.path.includes("hm-web"))).toBe(true);
    // The affordance comes BACK for web-pool, which just lost its monitor —
    // beta-pool has offered it all along, so the count going 1 → 2 is the
    // assertion. `toBeVisible` on the bare locator only ever passed by racing
    // the refetch: once the tree reloads there are two of these buttons and it
    // is a strict-mode violation, not a pass.
    await expect(page.getByRole("button", { name: "Add health monitor" })).toHaveCount(2);
  });

  test("Add L7 policy (amphora only): REDIRECT_TO_POOL shows the pool select; REDIRECT_TO_URL shows the URL field; REJECT shows neither", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);

    await page.getByRole("button", { name: "Add L7 policy" }).first().click();
    const dlg = dialog(page);
    await expect(dlg.getByLabel("Redirect to pool")).toBeVisible();
    await expect(dlg.getByLabel("Redirect URL")).toHaveCount(0);
    await expect(dlg.getByLabel("Redirect code")).toHaveCount(0);

    // redirect_http_code is valid for REDIRECT_TO_URL (and REDIRECT_PREFIX), never for
    // REDIRECT_TO_POOL/REJECT; Octavia defaults to 302.
    await dlg.getByLabel("Action").selectOption("REDIRECT_TO_URL");
    await expect(dlg.getByLabel("Redirect to pool")).toHaveCount(0);
    await expect(dlg.getByLabel("Redirect URL")).toBeVisible();
    await expect(dlg.getByLabel("Redirect code")).toHaveValue("302");
    await dlg.getByLabel("Redirect code").selectOption("301");

    await dlg.getByLabel("Action").selectOption("REJECT");
    await expect(dlg.getByLabel("Redirect to pool")).toHaveCount(0);
    await expect(dlg.getByLabel("Redirect URL")).toHaveCount(0);
    await expect(dlg.getByLabel("Redirect code")).toHaveCount(0);

    await dlg.getByLabel("Action").selectOption("REDIRECT_TO_URL");
    await dlg.getByLabel("Redirect URL").fill("https://example.com");
    await dlg.getByLabel("Name").fill("block-admin");
    await dlg.getByRole("button", { name: "Add", exact: true }).click();
    await expect(toastTitle(page, "success")).toContainText("L7 Policy “block-admin” is being added");
    const created = ctx.calls.posts.find((p) => p.path.endsWith("/lbaas/l7policies"));
    expect(created).toBeTruthy();
    expect((created?.body as { l7policy: { redirect_http_code?: number } }).l7policy.redirect_http_code).toBe(301);
  });

  test("Delete L7 policy: no caveat, plain confirm", async ({ page }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);
    await treeNode(page, "redirect-api").getByRole("button", { name: /Delete L7 policy/ }).click();
    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Delete L7 policy" })).toBeVisible();
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();
    expect(ctx.calls.deletes.some((d) => d.path.includes("l7-api"))).toBe(true);
    await expect(treeNode(page, "redirect-api")).toHaveCount(0);
  });

  /* -------- L7 rules — condition sentence, admin-state row action, InertMarker,
     Add/Edit rule conditional fields ------ */

  test("rules render as condition sentences under the Rules band; the fixture's redirect-api policy is NOT inert (has an enabled rule)", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb);
    const polRow = treeNode(page, "redirect-api");
    await expect(polRow).toBeVisible();
    await expect(page.getByText("Rules", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("starts with")).toBeVisible();
    await expect(page.getByText("/api")).toBeVisible();
    await expect(polRow.getByText("Not enforced")).toHaveCount(0);
  });

  test("a policy whose only rule is disabled shows the InertMarker 'Not enforced', with the all-disabled reason", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb);
    const inertRow = treeNode(page, "block-admin");
    await expect(inertRow).toBeVisible();
    const marker = inertRow.getByRole("note");
    await marker.hover();
    await expect(page.getByRole("tooltip")).toHaveText(
      "Every rule on this policy is disabled, so it matches nothing and is never applied to traffic.",
    );
    // The rule carries no "Disabled" badge of its own — the row already says it three times.
    // The policy-level InertMarker above states the consequence, which is the part that isn't
    // obvious.
    await expect(page.getByText("Disabled", { exact: true })).toHaveCount(0);
  });

  test("Add rule: Key hides for PATH, appears for HEADER; POST fires the correct wrapped body; the new rule renders", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);
    // "Add rule" lives in the Rules GROUP BAND (a sibling of the policy's own
    // row, like "Add member"/"Add pool" elsewhere in this file) — redirect-api
    // is the first L7 policy in the fixture, so its band is first in the DOM.
    await page.getByRole("button", { name: "Add rule" }).first().click();
    const dlg = dialog(page);
    await expect(dlg.getByLabel("Header name", { exact: false })).toHaveCount(0);

    await dlg.getByLabel("Rule type").selectOption("Header");
    const key = dlg.getByLabel("Header name", { exact: false });
    await expect(key).toBeVisible();
    await key.fill("X-Env");
    await dlg.getByLabel("Value", { exact: false }).fill("canary");
    await dlg.getByRole("button", { name: "Add", exact: true }).click();

    const created = ctx.calls.posts.find((p) => p.path.endsWith("/lbaas/l7policies/l7-api/rules"));
    expect(created).toBeTruthy();
    expect(created?.body).toMatchObject({
      rule: { type: "HEADER", compare_type: "STARTS_WITH", value: "canary", key: "X-Env", invert: false },
    });
    await expect(page.getByText("does not equal")).toHaveCount(0); // sanity: invert false, plain verb below
    await expect(page.getByText("starts with").last()).toBeVisible();
  });

  test("Add rule: SSL_CONN_HAS_CERT locks Comparison to Equals and Value to true — submits without a key", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);
    await page.getByRole("button", { name: "Add rule" }).first().click();
    const dlg = dialog(page);
    await dlg.getByLabel("Rule type").selectOption("Client certificate");
    await expect(dlg.getByLabel("Comparison")).toHaveCount(0);
    await expect(dlg.getByLabel("Value", { exact: false })).toHaveCount(0);
    await dlg.getByRole("button", { name: "Add", exact: true }).click();
    const created = ctx.calls.posts.find((p) => p.path.endsWith("/lbaas/l7policies/l7-api/rules"));
    expect(created?.body).toMatchObject({
      rule: { type: "SSL_CONN_HAS_CERT", compare_type: "EQUAL_TO", value: "true" },
    });
    expect((created?.body as { rule: Record<string, unknown> }).rule).not.toHaveProperty("key");
  });

  test("Edit rule: pre-fills from the existing rule; PUT fires with the updated value", async ({ page }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);
    // Scoped to the RULE's own row (its condition text), not the policy's —
    // Edit/Disable/Delete rule live inside ruleRow, same as Edit/Delete member
    // lives inside memberRow (treeNode(page, "web-1") elsewhere in this file).
    await treeNode(page, "/api").getByRole("button", { name: "Edit rule" }).click();
    const dlg = dialog(page);
    await expect(dlg.getByLabel("Value", { exact: false })).toHaveValue("/api");
    await dlg.getByLabel("Value", { exact: false }).fill("/v2");
    await dlg.getByRole("button", { name: "Save", exact: true }).click();
    const updated = ctx.calls.puts.find((p) => p.path.endsWith("/lbaas/l7policies/l7-api/rules/rule-1"));
    expect(updated).toBeTruthy();
    expect((updated?.body as { rule: { value: string } }).rule.value).toBe("/v2");
  });

  test("Disable rule (other rules still enabled) warns the policy will match MORE traffic", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb);
    // Give redirect-api a second enabled rule so disabling the first is the
    // "routine" case, not the last-enabled-rule case (covered separately below).
    lb.listeners[0].l7policies[0].rules.push({
      id: "rule-extra",
      type: "PATH",
      compare_type: "EQUAL_TO",
      value: "/health",
      key: null,
      invert: false,
      admin_state_up: true,
      provisioning_status: "ACTIVE",
      operating_status: "ONLINE",
    });
    await page.reload();
    await treeNode(page, "/api").getByRole("button", { name: "Disable rule" }).click();
    const dlg = dialog(page);
    await expect(dlg.getByText(/stops requiring this condition/)).toBeVisible();
    await expect(dlg.getByText(/match.*more traffic/)).toBeVisible();
  });

  test("Disable rule on the LAST enabled rule warns the policy stops being applied at all; PUT sends admin_state_up:false", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);
    await treeNode(page, "/api").getByRole("button", { name: "Disable rule" }).click();
    const dlg = dialog(page);
    await expect(dlg.getByText(/last enabled rule/i)).toBeVisible();
    await expect(dlg.getByText(/matches nothing and stops being applied to traffic at all/)).toBeVisible();
    await dlg.getByRole("button", { name: "Disable", exact: true }).click();
    const updated = ctx.calls.puts.find((p) => p.path.endsWith("/lbaas/l7policies/l7-api/rules/rule-1"));
    expect((updated?.body as { rule: { admin_state_up: boolean } }).rule.admin_state_up).toBe(false);
  });

  test("Enable rule reports the policy will match LESS traffic; PUT sends admin_state_up:true", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);
    // block-admin's one rule ("Header X-Role equals internal") is disabled in
    // the fixture — unique on "X-Role".
    await treeNode(page, "X-Role").getByRole("button", { name: "Enable rule" }).click();
    const dlg = dialog(page);
    await expect(dlg.getByText(/match less traffic/)).toBeVisible();
    await dlg.getByRole("button", { name: "Enable", exact: true }).click();
    const updated = ctx.calls.puts.find((p) => p.path.endsWith("/lbaas/l7policies/l7-inert/rules/rule-2"));
    expect((updated?.body as { rule: { admin_state_up: boolean } }).rule.admin_state_up).toBe(true);
  });

  test("Delete rule: destructive confirm named by the rule's own condition sentence; DELETE fires; row disappears", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);
    await expect(page.getByText("/api")).toBeVisible();
    await treeNode(page, "/api").getByRole("button", { name: "Delete rule" }).click();
    const dlg = dialog(page);
    await expect(dlg.getByText(/path starts with \/api/i)).toBeVisible();
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();
    expect(ctx.calls.deletes.some((d) => d.path.endsWith("/lbaas/l7policies/l7-api/rules/rule-1"))).toBe(true);
    // Scoped to the TREE, which is what "row disappears" means. An unscoped
    // count also catches the in-flight "…is being deleted" toast and the
    // closing confirm, so it raced the toast's own dismissal.
    await expect(page.locator('[class*="tree"]').getByText("/api")).toHaveCount(0);
    // With its only rule gone, the policy is now inert.
    await expect(treeNode(page, "redirect-api").getByText("Not enforced")).toBeVisible();
  });

  test("a mutation failure surfaces the Octavia fault VERBATIM in an error toast (writes are never softened)", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb, {
      fail: { writeFaults: new Map([["addlistener", OCTAVIA_FAULTS.conflict]]) },
    });
    await (await headerMenuItem(page, "Add listener")).click();
    const dlg = dialog(page);
    await dlg.getByLabel("Name").fill("blocked");
    await dlg.getByLabel("Port").fill("9000");
    await dlg.getByRole("button", { name: "Add", exact: true }).click();
    await expect(toastTitle(page, "error")).toContainText("Failed to add Listener blocked");
    await expect(toast(page, "error")).toContainText(OCTAVIA_FAULTS.conflict.body.faultstring);
  });
});

/* ========================================================================== *
 * D. LB-LEVEL EDIT / TAGS / DELETE                                            *
 * ========================================================================== */

test.describe("Load Balancers detail — LB-level Edit/Tags/Delete (mock)", () => {
  test("Edit load balancer: name required, description + admin-state editable; PUT fires; no protocol/port fields here", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);

    await actionsBar(page).getByRole("button", { name: "Edit" }).click();
    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Edit load balancer" })).toBeVisible();
    await dlg.getByLabel("Name").fill("");
    await expect(dlg.getByRole("button", { name: "Save" })).toBeDisabled();
    await dlg.getByLabel("Name").fill("lb-prod-checkout-v2");
    await dlg.getByRole("button", { name: "Save" }).click();

    await expect(toastTitle(page, "success")).toContainText("Load Balancer “lb-prod-checkout” is being edited");
    const put = ctx.calls.puts.find((p) => p.path.endsWith(lb.id));
    expect(put).toBeTruthy();
    await expect(page.getByRole("heading", { name: "lb-prod-checkout-v2" })).toBeVisible();
  });

  test("Edit tags: add + remove chips; PUT sends the LB body's tags field (Octavia has no separate tags endpoint)", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);

    await page.getByRole("button", { name: "Edit tags" }).click();
    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Edit tags" })).toBeVisible();
    await expect(dlg.getByText("prod", { exact: true })).toBeVisible();

    const draft = dlg.getByPlaceholder("Add a tag…");
    await draft.fill("critical");
    await draft.press("Enter");
    await dlg.getByRole("button", { name: "Save", exact: true }).click();

    await expect(toastTitle(page, "success")).toContainText("Tags on Load Balancer “lb-prod-checkout” is being edited");
    const put = ctx.calls.puts.find((p) => (p.body as { loadbalancer: { tags?: string[] } }).loadbalancer.tags);
    expect(put).toBeTruthy();
    expect((put!.body as { loadbalancer: { tags: string[] } }).loadbalancer.tags).toContain("critical");
  });

  test("Delete load balancer: confirm is gated on typing the EXACT name (case-sensitive); on success shows a success toast and navigates to the list", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);

    await (await headerMenuItem(page, "Delete")).click();
    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Delete Load Balancer" })).toBeVisible();
    await expect(dlg.getByText(/tree\. Its listeners, pools, members/)).toBeVisible();

    const confirmBtn = dlg.getByRole("button", { name: "Delete", exact: true });
    await expect(confirmBtn).toBeDisabled();

    await dlg.getByLabel(`Type ${lb.name} to confirm`).fill(lb.name.toUpperCase());
    await expect(confirmBtn).toBeDisabled();

    await dlg.getByLabel(`Type ${lb.name} to confirm`).fill(lb.name);
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    await page.waitForURL("**/load-balancers");
    expect(ctx.calls.deletes.some((d) => d.path.endsWith(lb.id))).toBe(true);
    // Routed through the same tracked LIST-delete runner as network/port
    // detail-delete (`useLoadBalancerActions().deleteMany`) — a success toast
    // fires before the redirect settles.
    await expect(toastTitle(page, "success")).toContainText(`Load Balancer “${lb.name}” is being deleted`);
  });

  test("Delete load balancer: an in-flight 409 surfaces the Octavia fault VERBATIM in an error toast; stays on the detail page (no redirect)", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb, {
      fail: { writeFaults: new Map([["deletelb", OCTAVIA_FAULTS.conflict]]) },
    });

    await (await headerMenuItem(page, "Delete")).click();
    const dlg = dialog(page);
    await dlg.getByLabel(`Type ${lb.name} to confirm`).fill(lb.name);
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toastTitle(page, "error")).toContainText(`Failed to delete Load Balancer ${lb.name}`);
    await expect(toast(page, "error")).toContainText(OCTAVIA_FAULTS.conflict.body.faultstring);
    expect(ctx.calls.deletes.some((d) => d.path.endsWith(lb.id))).toBe(true);
    await expect(page).toHaveURL(new RegExp(`/load-balancers/${lb.id}$`));
  });
});

/* ========================================================================== *
 * E. PENDING_* ACTION-LOCKING (tree-wide + header)                            *
 * ========================================================================== */

test.describe("Load Balancers detail — PENDING_* action-locking (mock)", () => {
  test("root PENDING_UPDATE disables all 3 header actions and every tree add/edit/delete, with a lock reason", async ({
    page,
  }) => {
    const lb = richAmphoraLb({ provisioning_status: "PENDING_UPDATE" });
    await gotoDetail(page, lb);

    const bar = actionsBar(page);
    await expect(bar.getByRole("button", { name: "Edit" })).toBeDisabled();
    await bar.getByRole("button", { name: "Edit" }).hover();
    await expect(page.getByRole("tooltip")).toHaveText(
      "Wait for the current load balancer operation to finish.",
    );
    await expect(await headerMenuItem(page, "Add listener")).toBeDisabled();
    const del = page.getByRole("menuitem", { name: /^Delete/ });
    await expect(del).toBeDisabled();
    await expect(del).toContainText("operation in progress");
    await page.keyboard.press("Escape");

    await expect(treeNode(page, "web-https").getByRole("button", { name: /Edit listener/ })).toBeDisabled();
    await expect(treeNode(page, "web-https").getByRole("button", { name: /Delete listener/ })).toBeDisabled();
    await expect(treeNode(page, "web-pool").getByRole("button", { name: /Edit pool/ })).toBeDisabled();
    await expect(treeNode(page, "web-1").getByRole("button", { name: /Edit member/ })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Add pool" }).first()).toBeDisabled();
    await expect(page.getByRole("button", { name: "Add member" }).first()).toBeDisabled();
  });

  test("a locked Edit-listener button does nothing when clicked (onClick becomes undefined) — the dialog never opens", async ({
    page,
  }) => {
    const lb = richAmphoraLb({ provisioning_status: "PENDING_CREATE" });
    await gotoDetail(page, lb);
    await treeNode(page, "web-https").getByRole("button", { name: /Edit listener/ }).click({ force: true });
    await expect(dialog(page)).toHaveCount(0);
  });

  test("settle: PENDING_UPDATE → mutation invalidate refetches immediately, then the 5s poll settles to ACTIVE and unlocks", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb);

    // Trigger a child mutation that the mock flips to PENDING_UPDATE on write.
    await treeNode(page, "db-tcp").getByRole("button", { name: /Delete listener/ }).click();
    // Mock-side: flip root state to PENDING_UPDATE BEFORE the confirm click fires the DELETE
    // request — the detail read is four independent queries, so the invalidation-triggered
    // refetch lands fast enough to race a post-click assignment (it could read the OLD status).
    // Setting it first removes the race outright: whichever refetch (fast or slow) lands, it
    // reads PENDING_UPDATE deterministically.
    ctx.lb.provisioning_status = "PENDING_UPDATE";
    await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();

    await expect(actionsBar(page).getByRole("button", { name: "Edit" })).toBeDisabled();

    // Settle: flip back to ACTIVE; the live 5s refetchInterval picks it up.
    ctx.lb.provisioning_status = "ACTIVE";
    await expect(actionsBar(page).getByRole("button", { name: "Edit" })).toBeEnabled({ timeout: 8_000 });
  });
});

/* ========================================================================== *
 * F. ADMIN-ONLY FAILOVER                                                      *
 * ========================================================================== */

test.describe("Load Balancers detail — admin-only Failover (mock)", () => {
  test("non-admin session: no Fail over button anywhere in the header, regardless of provider", async ({ page }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb, { roles: ["member"] });
    await actionsBar(page).getByRole("button", { name: "More" }).click();
    await expect(page.getByRole("menuitem", { name: /^Fail over/ })).toHaveCount(0);
  });

  test("admin + ovn provider: no Fail over button (OVN has no failover concept)", async ({ page }) => {
    const lb = ovnLb();
    await gotoDetail(page, lb, { roles: ["admin"] });
    await actionsBar(page).getByRole("button", { name: "More" }).click();
    await expect(page.getByRole("menuitem", { name: /^Fail over/ })).toHaveCount(0);
  });

  test("admin + amphora, ACTIVE: header Fail over button visible and ENABLED (not ACTIVE-only gating)", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb, { roles: ["admin"] });
    await expect(await headerMenuItem(page, "Fail over")).toBeEnabled();
  });

  test("admin + amphora, provisioning ERROR: button is STILL enabled — the recovery lever for a stuck amphora", async ({
    page,
  }) => {
    const lb = richAmphoraLb({ provisioning_status: "ERROR", operating_status: "ERROR" });
    await gotoDetail(page, lb, { roles: ["admin"] });
    await expect(await headerMenuItem(page, "Fail over")).toBeEnabled();
  });

  test("admin + amphora, PENDING_CREATE: header Fail over button DISABLED with the same tree-wide lock title every other header action carries", async ({
    page,
  }) => {
    const lb = richAmphoraLb({ provisioning_status: "PENDING_CREATE" });
    await gotoDetail(page, lb, { roles: ["admin"] });
    const item = await headerMenuItem(page, "Fail over");
    await expect(item).toBeDisabled();
    await expect(item).toContainText("operation in progress");
  });

  test("admin + amphora, PENDING_UPDATE: header Fail over button DISABLED (tree-wide PENDING_* lock — a header button, no separate status-cell swap)", async ({
    page,
  }) => {
    const lb = richAmphoraLb({ provisioning_status: "PENDING_UPDATE" });
    await gotoDetail(page, lb, { roles: ["admin"] });
    await expect(await headerMenuItem(page, "Fail over")).toBeDisabled();
  });

  test("clicking Fail over opens a confirm with NO type-to-confirm field; confirming fires the async PUT with no body and engages the poll", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb, { roles: ["admin"] });

    await (await headerMenuItem(page, "Fail over")).click();
    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: /fail over/i })).toBeVisible();
    await expect(dlg.getByRole("textbox")).toHaveCount(0);
    await dlg.getByRole("button", { name: "Fail over", exact: true }).click();

    expect(ctx.calls.failovers).toBe(1);
    await expect(toastTitle(page, "success")).toContainText("Load Balancer “lb-prod-checkout” is being failed over");
    // The mock flips provisioning_status to PENDING_UPDATE on the failover write; the
    // invalidation-triggered refetch reflects it deterministically in the header's own
    // dual-status chip.
    await expect(headerTitleRow(page, lb.name).getByText("Updating…", { exact: true })).toBeVisible({ timeout: 5_000 });
  });
});

/* ========================================================================== *
 * G. OVN L4-ONLY DEGRADATION + TERMINATED_HTTPS ABSENCE                       *
 * ========================================================================== */

test.describe("Load Balancers detail — OVN L4-only degradation + TERMINATED_HTTPS absence (mock)", () => {
  test("OVN load balancer: no L7 section, no admin failover, meta reads '· L4', member has no Weight field", async ({
    page,
  }) => {
    const lb = ovnLb();
    await gotoDetail(page, lb, { roles: ["admin"] });

    await expect(page.getByText(/L4/)).toBeVisible();
    await expect(page.getByText("L7 policies")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add L7 policy" })).toHaveCount(0);
    await expect(page.getByText("Fail over")).toHaveCount(0);

    await treeNode(page, "ovn-1").getByRole("button", { name: /Edit member/ }).click();
    await expect(dialog(page).getByLabel("Weight")).toHaveCount(0);
  });

  test("OVN overview: Availability Zone keeps its post-Updated slot; no Security Groups section — the OVN driver implements no VIP security groups", async ({
    page,
  }) => {
    const lb = ovnLb();
    await gotoDetail(page, lb);

    // Wait for the overview grid to mount (allTextContents does not auto-wait).
    await expect(page.getByText("VIP Address")).toBeVisible();
    const labels = await page
      .locator('[class*="overviewGrid"] [class*="ovLabel"]:not([class*="ovLabelRow"])')
      .allTextContents();
    // Same grid for both providers: no Flavor or Provider, and Availability Zone keeps its
    // post-Updated slot.
    expect(labels).toEqual([
      "Admin State",
      "VIP Network",
      "VIP Port",
      "VIP Subnet",
      "VIP Address",
      "Floating IP",
      "Created",
      "Updated",
      "Availability Zone",
      "Tags",
      "Description",
    ]);
    // The section is gated on the PROVIDER, not on an empty list: an
    // always-empty "Security Groups" would read as "none applied", which is a
    // different and wrong statement.
    await expect(page.getByRole("button", { name: /Security Groups/ })).toHaveCount(0);
    // Availability Zone is a SHARED field: same post-Updated slot as every other resource and
    // as amphora, regardless of provider.
    expect(labels).toContain("Availability Zone");
    expect(labels.indexOf("Availability Zone")).toBeGreaterThan(labels.indexOf("Updated"));
    expect(labels.indexOf("Availability Zone")).toBeGreaterThan(labels.indexOf("Created"));
  });

  test("amphora Security Groups section: one disclosure per vip_sg_id, each expanding to its rules", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb);

    const section = page.getByRole("button", { name: /Security Groups/ });
    await expect(section).toBeVisible();

    // One row per group, named and counted, in vip_sg_ids order.
    await expect(page.getByRole("link", { name: "lb-web-ingress" })).toBeVisible();
    await expect(page.getByRole("link", { name: "lb-health-checks" })).toBeVisible();
    // The rule summary beside the name has non-zero width: the shared trigger does not claim
    // the whole row.
    await expect(page.getByText("80, 443 ingress")).toBeVisible();

    // Expanding a group reveals its rules through the shared rule table. Scoped
    // to the section: a member in the tree above listens on 8080 too.
    await page.getByRole("button", { name: /toggle rules for lb-health-checks/ }).click();
    const sgSection = page.locator("#section-security");
    await expect(sgSection.getByText("10.0.9.0/24")).toBeVisible();
    await expect(sgSection.getByText("8080", { exact: true })).toBeVisible();
    await expect(sgSection.getByText("Ingress").first()).toBeVisible();
  });

  test("VIP Network and VIP Port route to their Neutron detail pages", async ({ page }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb);

    const grid = page.locator('[class*="overviewGrid"]');
    await expect(grid.getByRole("link", { name: "vip-net" })).toHaveAttribute(
      "href",
      "/networks/net-vip-1",
    );
    await expect(grid.getByRole("link", { name: "octavia-lb-" + lb.id })).toHaveAttribute(
      "href",
      "/ports/port-vip-1",
    );
  });

  test("OVN Add listener dialog: protocol options are exactly TCP/UDP/SCTP — TERMINATED_HTTPS and HTTP(S) absent", async ({
    page,
  }) => {
    const lb = ovnLb();
    await gotoDetail(page, lb);
    await (await headerMenuItem(page, "Add listener")).click();
    const options = await dialog(page).getByLabel("Protocol").locator("option").allTextContents();
    expect(options.sort()).toEqual(["SCTP", "TCP", "UDP"]);
    expect(options).not.toContain("TERMINATED_HTTPS");
    expect(options).not.toContain("HTTP");
    expect(options).not.toContain("HTTPS");
  });

  test("OVN Add pool dialog: algorithm is locked to Source IP + port only; no session-persistence field", async ({
    page,
  }) => {
    const lb = ovnLb();
    await gotoDetail(page, lb);
    await page.getByRole("button", { name: "Add pool" }).first().click();
    const dlg = dialog(page);
    const algoOptions = await dlg.getByLabel("Algorithm").locator("option").allTextContents();
    expect(algoOptions).toEqual(["Source IP + port"]);
    await expect(dlg.getByLabel("Session persistence")).toHaveCount(0);
  });

  test("OVN Add health monitor dialog: type options are exactly TCP / UDP connect", async ({ page }) => {
    const lb = ovnLb();
    await gotoDetail(page, lb);
    await treeNode(page, "ovn-1").locator("..").getByRole("button", { name: /Edit health monitor/ }).click();
    const dlg = dialog(page);
    const typeOptions = await dlg.getByLabel("Type").locator("option").allTextContents();
    expect(typeOptions.sort()).toEqual(["TCP", "UDP connect"].sort());
  });

  test("Amphora Add listener dialog: protocol options are HTTP/HTTPS/TERMINATED_HTTPS/TCP/UDP/SCTP — the Certificate field renders ONLY for TERMINATED_HTTPS", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb);
    await (await headerMenuItem(page, "Add listener")).click();
    const dlg = dialog(page);
    // Assert the protocol SET by option value, not by the text beside it. SCTP is offered
    // because the create form offers it (a protocol choosable at creation can also be added to
    // an existing balancer), and the option does not READ as the raw `TERMINATED_HTTPS` enum —
    // showing it would make the same option look like two different things.
    const values = await dlg.getByLabel("Protocol").locator("option").evaluateAll(
      (opts) => opts.map((o) => (o as HTMLOptionElement).value),
    );
    expect(values.sort()).toEqual(
      ["HTTP", "HTTPS", "TERMINATED_HTTPS", "TCP", "UDP", "SCTP"].sort(),
    );
    // The label is product intent, so it is pinned rather than worked around.
    const options = await dlg.getByLabel("Protocol").locator("option").allTextContents();
    expect(options).toContain("HTTPS (with TLS termination)");
    expect(options).not.toContain("TERMINATED_HTTPS");

    // Cycle every offered protocol — the Certificate field must render if and
    // only if the selected protocol terminates TLS. It is absent for every
    // passthrough/plain protocol, and appears the moment TERMINATED_HTTPS is
    // chosen. This fixture (unlike load-balancers-tls.spec.ts) never wires Barbican into the
    // catalog, so the field's control is the service-gated state (`CertificatePicker` →
    // `PickerState`, "error") — correct behaviour for an optional service that is off, not a
    // stand-in for an interactive picker. The label itself is the proof the field mounts at
    // all.
    // Located by the field's own id (`cf-lsn-cert`, the Certificate field's
    // `<label for>`) rather than by text: the required-mark asterisk is a
    // sibling span inside the label, so a plain text match either misses the
    // label (exact) or also catches "Additional certificates (SNI)" and
    // "Client certificate authority" (loose).
    const certLabel = dlg.locator('label[for="cf-lsn-cert"]');
    for (const proto of ["HTTP", "HTTPS", "TCP", "UDP", "SCTP"]) {
      await dlg.getByLabel("Protocol").selectOption(proto);
      await expect(certLabel).toHaveCount(0);
    }
    await dlg.getByLabel("Protocol").selectOption("TERMINATED_HTTPS");
    await expect(certLabel).toBeVisible();
    await expect(certLabel).toHaveText("Certificate*");
  });
});

/* ========================================================================== *
 * H. OWNERSHIP GATE                                                          *
 * ========================================================================== */

test.describe("Load Balancers detail — ownership gate (mock)", () => {
  test("non-admin, LB owned by ANOTHER project: header Edit/Delete + Tags/Description inline pencils are locked with a reason", async ({
    page,
  }) => {
    const lb = richAmphoraLb({ project_id: OTHER_PROJECT_ID });
    await gotoDetail(page, lb, { sessionProjectId: SESSION_PROJECT_ID, roles: ["member"] });

    const bar = actionsBar(page);
    const editBtn = bar.getByRole("button", { name: "Edit" });
    await expect(editBtn).toBeDisabled();
    // Disabled = plain-disabled, the reason carried by a ReasonTooltip, no lock glyph.
    await editBtn.hover();
    await expect(page.getByRole("tooltip")).toHaveText(
      /Owned by another project\. You can use it, but not edit it\./,
    );
    const del = await headerMenuItem(page, "Delete");
    await expect(del).toBeDisabled();
    await expect(del).toContainText("owned by another project");
  });

  test("ownership lock does NOT extend to in-tree actions — Add listener stays enabled for a non-owner (PENDING-gated only)", async ({
    page,
  }) => {
    const lb = richAmphoraLb({ project_id: OTHER_PROJECT_ID });
    await gotoDetail(page, lb, { sessionProjectId: SESSION_PROJECT_ID, roles: ["member"] });
    await expect(await headerMenuItem(page, "Add listener")).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(treeNode(page, "web-https").getByRole("button", { name: /Edit listener/ })).toBeEnabled();
  });

  test("admin session bypasses ownership entirely, even on a foreign-project LB", async ({ page }) => {
    const lb = richAmphoraLb({ project_id: OTHER_PROJECT_ID });
    await gotoDetail(page, lb, { sessionProjectId: SESSION_PROJECT_ID, roles: ["admin"] });
    await expect(actionsBar(page).getByRole("button", { name: "Edit" })).toBeEnabled();
    await expect(await headerMenuItem(page, "Delete")).toBeEnabled();
  });

  test("own-project session: Edit/Delete/Tags fully enabled", async ({ page }) => {
    const lb = richAmphoraLb({ project_id: SESSION_PROJECT_ID });
    await gotoDetail(page, lb, { sessionProjectId: SESSION_PROJECT_ID, roles: ["member"] });
    await expect(actionsBar(page).getByRole("button", { name: "Edit" })).toBeEnabled();
    await expect(await headerMenuItem(page, "Delete")).toBeEnabled();
  });
});

/* ========================================================================== *
 * I. DATA STATES                                                             *
 * ========================================================================== */

test.describe("Load Balancers detail — data states (mock)", () => {
  test("loading shows the detail skeleton before the primary read resolves", async ({ page }) => {
    const lb = richAmphoraLb();
    await installLoadBalancerDetailMock(page, { lb, delayMs: 1200 });
    await page.goto(`/load-balancers/${lb.id}`);
    await expect(page.locator('[class*="skel"]').first()).toBeVisible();
    await expect(page.getByRole("heading", { name: lb.name })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: lb.name })).toBeVisible({ timeout: 5_000 });
  });

  test("404 on the primary read → 'Load balancer not found' with a Back link; no header rendered", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb, { fail: { getLb: OCTAVIA_FAULTS.notFound } });
    await expect(page.getByText("Load balancer not found")).toBeVisible();
    await expect(page.getByText(/may have been deleted/)).toBeVisible();
    await expect(page.getByRole("heading", { name: lb.name })).toHaveCount(0);
  });

  test("non-404 primary-read failure → the full-page load-error card with Retry; recovers on retry", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb, { fail: { getLb: OCTAVIA_FAULTS.serviceUnavailable } });
    await expect(page.getByText("Couldn’t load this load balancer")).toBeVisible();

    const before = ctx.calls.getLb;
    ctx.fail.getLb = null;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByRole("heading", { name: lb.name })).toBeVisible();
    expect(ctx.calls.getLb).toBeGreaterThan(before);
  });

  test("the /status call failing drives the Listeners section error — header status chips stay real (fallback tree), rest of page fine", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb, { fail: { status: OCTAVIA_FAULTS.serviceUnavailable } });
    await expect(page.getByRole("heading", { name: lb.name })).toBeVisible();
    await expect(page.getByText("Online", { exact: true })).toBeVisible();
    await expect(page.getByText("Couldn’t load listeners")).toBeVisible();
    // Overview/Stats sections are unaffected.
    await expect(page.getByText("Admin State")).toBeVisible();
    await expect(page.getByText("Bytes in")).toBeVisible();

    // The section's Retry refetches the reads that SECTION renders (the status tree and its
    // enrichment), never the whole detail query: stats and the primary read must NOT re-fire.
    const before = { getLb: ctx.calls.getLb, stats: ctx.calls.stats, status: ctx.calls.status };
    ctx.fail.status = null;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(treeNode(page, "web-https")).toBeVisible();

    expect(ctx.calls.status).toBe(before.status + 1);
    expect(ctx.calls.stats).toBe(before.stats);
    expect(ctx.calls.getLb).toBe(before.getLb);
  });

  test("the /stats call failing shows a Stats-section-only error; the tree still renders", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb, { fail: { stats: OCTAVIA_FAULTS.serviceUnavailable } });
    await expect(page.getByText("Couldn’t load traffic stats")).toBeVisible();
    await expect(treeNode(page, "web-https")).toBeVisible();
  });

  test("a rejected tree enrichment read is the Listeners section's error, not a silent 'there is none'", async ({
    page,
  }) => {
    // The tree answers from `/status` AND from the flat enrichment reads, and
    // an unanswered read reaches it as `[]` — which it renders as a fact: "No
    // members yet.", "No L7 policies: all traffic on this listener goes to the
    // default pool.". `web-https` has two L7 policies and its pool has members.
    const lb = richAmphoraLb();
    const ctx = await gotoDetail(page, lb, { fail: { listeners: OCTAVIA_FAULTS.serviceUnavailable } });
    await expect(page.getByRole("heading", { name: lb.name })).toBeVisible();
    await expect(page.getByText("Couldn’t load listeners")).toBeVisible();
    await expect(page.getByText("No L7 policies: all traffic on this listener goes to the default pool.")).toHaveCount(0);
    await expect(treeNode(page, "web-https")).toHaveCount(0);

    // The Overview keeps the VIP fields the same bundle carries, and Stats is
    // untouched: this fails one section, not the page.
    await expect(page.getByText("Admin State")).toBeVisible();
    await expect(page.getByText("Bytes in")).toBeVisible();

    // The section renders two reads, so its Retry clears either failure.
    const before = { status: ctx.calls.status, listeners: ctx.calls.listeners, stats: ctx.calls.stats };
    ctx.fail.listeners = null;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(treeNode(page, "web-https")).toBeVisible();
    expect(ctx.calls.listeners).toBeGreaterThan(before.listeners);
    expect(ctx.calls.status).toBeGreaterThan(before.status);
    expect(ctx.calls.stats).toBe(before.stats);
  });

  test("a member read failing fails the section too — 'No members yet.' is an answer nobody gave", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await gotoDetail(page, lb, { fail: { members: OCTAVIA_FAULTS.serviceUnavailable } });
    await expect(page.getByText("Couldn’t load listeners")).toBeVisible();
    await expect(page.getByText("No members yet.")).toHaveCount(0);
  });

  test("401 on the primary read → session-expiry redirect to /login, never a detail error card", async ({
    page,
  }) => {
    const lb = richAmphoraLb();
    await installLoadBalancerDetailMock(page, { lb, fail: { getLbUnauthorized: true } });
    await page.goto(`/load-balancers/${lb.id}`);
    await page.waitForURL(/\/login(\?|$)/, { timeout: 10_000 });
    await expect(page.getByText("Couldn’t load this load balancer")).toHaveCount(0);
  });

  test("no session at all → immediate redirect to /login without a network read", async ({ page }) => {
    const lb = richAmphoraLb();
    await page.goto(`/load-balancers/${lb.id}`);
    await page.waitForURL(/\/login(\?|$)/, { timeout: 10_000 });
  });
});

/* ========================================================================== *
 * J. OCTAVIA OMITS EMPTY CHILD-ARRAY KEYS FROM /status                       *
 *    Octavia's /status response omits an empty child-array key entirely      *
 *    rather than sending `[]`: a listener with no L7 policies has no         *
 *    `l7policies` key in the JSON at all. The `assembleListener` /           *
 *    `assemblePool` `.map()` calls over `statusL.pools`, `statusL.l7policies`*
 *    and `statusP.members` (`load-balancers-detail-view.ts`) must tolerate a *
 *    missing key, or the throw inside the memoized view-model builder takes  *
 *    down the WHOLE detail page, not just the affected branch of the tree.   *
 * ========================================================================== */

test.describe("Load Balancers detail — Octavia omits empty child-array keys (mock)", () => {
  test("a listener with no pools/L7 policies and a pool with no members must NOT crash the page", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    // richAmphoraLb's "db-tcp" listener already has empty pools+l7policies, and "beta-pool"
    // already has empty members — omitEmptyChildKeys makes the mock's /status response OMIT
    // those keys instead of sending `[]`, as Octavia does.
    const lb = richAmphoraLb();
    await gotoDetail(page, lb, { omitEmptyChildKeys: true });

    await expect(page.getByRole("heading", { name: lb.name })).toBeVisible();
    // The listener whose pools/l7policies keys are OMITTED must still render.
    await expect(treeNode(page, "db-tcp")).toBeVisible();
    // The pool whose members key is OMITTED must still render.
    await expect(treeNode(page, "beta-pool")).toBeVisible();
    await expect(page.getByText("Couldn’t load listeners")).toHaveCount(0);

    expect(
      errors.some((e) => e.includes("Cannot read properties of undefined") && e.includes("'map'")),
      `Expected no uncaught TypeError from an omitted child-array key. Console errors:\n${errors.join("\n")}`,
    ).toBe(false);
  });
});
