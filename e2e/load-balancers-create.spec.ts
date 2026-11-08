/**
 * Load Balancers (Octavia) CREATE E2E flows (Playwright) for the `/load-balancers/new` screen
 * (`LoadBalancersCreateClient.tsx`). The suite is built against `LoadBalancersCreateClient.tsx`,
 * `lb-create-options.ts`, `lb-create-validate.ts`, `lb-create-body.ts`,
 * `use-create-load-balancer.ts`, `use-load-balancer-pickers.ts`, `CreateShell.tsx` and
 * `src/lib/openstack/octavia.ts`.
 *
 * MECHANICS the whole suite is built around:
 *
 *   1. TWO-STAGE CTA, EMPTINESS ONLY. A blank required field reports nothing until `touched` is
 *      set — the CTA is ENABLED on load even though the form is invalid (LB name, Listener
 *      name, Pool name all start blank). The FIRST click on "Create load balancer" sets
 *      `touched` and returns WITHOUT navigating; only THEN do those errors render and the CTA go
 *      `disabled`. A REFUSED VALUE — out of range, fractional, malformed, emoji — never waits
 *      for that click: it marks its field and disables the CTA as soon as it is typed, so a test
 *      for one of those must NOT click the CTA first (it is already disabled and the click would
 *      never land). Every subsequent edit revalidates LIVE either way.
 *   2. `vip_network_id` is NEVER emitted — Network mode carries `vip_subnet_id` only; the
 *      network select is a pure scoping filter for the dependent Subnet select.
 *   3. Provider self-heal only NARROWS, never restores: Amphora HTTP → OVN forces TCP;
 *      OVN → Amphora leaves it at TCP (does not restore HTTP).
 *   4. Submit is a DETACHED background tracked op — a valid submit calls
 *      `router.push("/load-balancers")` SYNCHRONOUSLY; the POST, the readiness poll, and both
 *      toasts happen AFTER navigation, on the list route. Every outcome assertion runs against
 *      the list page's tracked toast, never the (already unmounted) create form.
 *   5. Derived listener/pool names (`<lbname>-listener`/`-pool`) are unreachable through the
 *      UI — Name is validator-required whenever the node is included, so the assembler's
 *      fallback never fires via the form. Covered by `lb-create-body.test.ts` (unit), not here.
 *
 * SELECTOR NOTE: the raw `<Select>`s (VIP Network/Subnet/Port, Listener/Pool protocol,
 * Algorithm, Session persistence, HM type/method/version) carry an explicit `aria-label` (not a
 * `<label for>` association) — reachable via `getByLabel`, scoped to the owning section
 * (`#grp-lb` / `#grp-listener` / `#grp-pool` / `#grp-hm`) since several labels (e.g. "Name")
 * repeat across sections.
 *
 * Coverage map:
 *   Happy path, full tree, Amphora ................................. describe "happy path"
 *   Three independent toggles → 4 body shapes, plus cascading
 *      availability gating ......................................... describe "toggles"
 *   VIP Network ↔ Port ............................................. describe "VIP source"
 *   Provider master-switch reshape + asymmetric self-heal + OVN
 *      body-strip .................................................. describe "provider"
 *   Tags, admin state .............................................. describe "tags/admin"
 *   AZ / Flavor (conditional on the Octavia lists) ................. describe "AZ/flavor"
 *   Two-stage CTA, live validation, two distinct submit-time
 *      faults ...................................................... describe "validation"
 *                                                                    + describe "submit failure"
 *   VIP preconditions — empty Network / Port ....................... describe "preconditions"
 *   Confirmation dialogs — none (create is non-destructive), asserted negatively in "entry".
 */
import { test, expect, type Page, type Locator } from "@playwright/test";

import {
  installLoadBalancersCreateMock,
  CREATE_FAULTS,
  defaultPorts,
  type LbCreateMockCtx,
  type LbCreateMockInit,
} from "./fixtures/mock-load-balancers-create";

// A tall viewport keeps every section + sticky rail + footer CTA in view.
test.use({ viewport: { width: 1440, height: 2000 } });

const CREATE_URL = "/load-balancers/new";

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function gotoCreate(page: Page, init: LbCreateMockInit = {}): Promise<LbCreateMockCtx> {
  const ctx = await installLoadBalancersCreateMock(page, init);
  await page.goto(CREATE_URL);
  await expect(page.getByRole("heading", { name: "Create Load Balancer" })).toBeVisible();
  return ctx;
}

function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
}
function toastDescription(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-description]");
}

function cta(page: Page) {
  return page.getByRole("button", { name: "Create load balancer" });
}

/** Every accordion section renders as `<section id="grp-{id}">` (CreateShell). */
function section(page: Page, id: "lb" | "listener" | "pool" | "member" | "hm" | "summary"): Locator {
  return page.locator(`#grp-${id}`);
}

/** The wire VALUE of every option in a `<select>` (not its display text —
 *  Algorithm/Session-persistence humanize copy while the value stays the raw
 *  Octavia enum). */
async function optionValues(select: Locator): Promise<string[]> {
  return select.locator("option").evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
}

/** The two provider `SelectableCard`s render as ARIA radios (single-select). */
function providerCard(page: Page, title: "Amphora" | "OVN") {
  return page.getByRole("radio", { name: title });
}
async function chooseProvider(page: Page, title: "Amphora" | "OVN") {
  await providerCard(page, title).click();
}

/** The three opt-in nodes (Listener/Pool/Health-monitor) each render an
 *  independent "Add …" / "Skip for now" SegmentedControl (ARIA tablist). */
async function includeAdd(page: Page, sectionId: "listener" | "pool" | "hm") {
  await section(page, sectionId)
    .getByRole("tab", { name: /^Add /, exact: false })
    .click();
}
async function includeSkip(page: Page, sectionId: "listener" | "pool" | "hm") {
  await section(page, sectionId).getByRole("tab", { name: "Skip for now" }).click();
}

async function setVipMode(page: Page, mode: "Network" | "Port") {
  await section(page, "lb").getByRole("tab", { name: mode }).click();
}

async function addMember(
  page: Page,
  opts: { address: string; port: string; name?: string; weight?: string },
) {
  await section(page, "member").getByRole("button", { name: "Add member" }).click();
  const rows = section(page, "member").getByLabel(/^Member \d+ address$/);
  const n = await rows.count(); // the just-added row is the last one
  const scope = section(page, "member");
  await scope.getByLabel(`Member ${n} address`).fill(opts.address);
  await scope.getByLabel(`Member ${n} port`).fill(opts.port);
  if (opts.name) await scope.getByLabel(`Member ${n} name`).fill(opts.name);
  if (opts.weight) await scope.getByLabel(`Member ${n} weight`).fill(opts.weight);
  return n;
}

/** The tag editor has no "Add" button: it commits on Enter, blur and a comma, and the field is
 *  reached by its own <label htmlFor> rather than by a placeholder. */
async function addTag(page: Page, tag: string) {
  const field = section(page, "lb").getByLabel("Tags");
  await field.fill(tag);
  await field.press("Enter");
}

/* ========================================================================== *
 * ENTRY & STRUCTURE
 * ========================================================================== */

test.describe("Load Balancers create — entry (mock)", () => {
  test("renders all 6 sections open, no console errors, no confirmation dialog anywhere — create is non-destructive", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await gotoCreate(page);

    for (const label of ["Load balancer", "Listener", "Pool", "Members", "Health monitor", "Summary"]) {
      await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
    }
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("CTA is ENABLED on load even though required fields are blank (two-stage validation, not a load-time gate)", async ({
    page,
  }) => {
    await gotoCreate(page);
    await expect(cta(page)).toBeEnabled();
    // No error state is shown pre-touch.
    await expect(section(page, "lb")).not.toHaveClass(/sectionCardError/);
  });
});

/* ========================================================================== *
 * HAPPY PATH: full tree, Amphora
 * ========================================================================== */

test.describe("Load Balancers create — happy path, full tree (mock)", () => {
  test("fill LB + listener + pool + 1 member (Amphora defaults) → submit → navigates IMMEDIATELY → nested POST body → accepted toast → new row visible", async ({
    page,
  }) => {
    // The load balancer stays PENDING_CREATE throughout: the create reports
    // acceptance and ends, so nothing here depends on it ever reaching ACTIVE.
    const ctx = await gotoCreate(page, { defaultPollQueue: ["PENDING_CREATE"] });

    await section(page, "lb").getByLabel("Name").fill("lb-prod-web");
    // VIP defaults to Network mode, first network + first subnet (web-net / web-tier).
    await expect(section(page, "lb").getByLabel("Network")).toHaveValue("net-web-01");
    await expect(section(page, "lb").getByLabel("Subnet")).toHaveValue("sub-web-01");
    // Provider defaults to Amphora — leave it.
    await expect(providerCard(page, "Amphora")).toHaveAttribute("aria-checked", "true");

    // Listener — Name required; leave HTTP:80 (the defaults).
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await expect(section(page, "listener").getByLabel("Listener protocol")).toHaveValue("HTTP");
    await expect(section(page, "listener").getByLabel("Port")).toHaveValue("80");

    // Pool — Name required; leave ROUND_ROBIN / HTTP.
    await section(page, "pool").getByLabel("Name").fill("web-pool");
    await expect(section(page, "pool").getByLabel("Algorithm")).toHaveValue("ROUND_ROBIN");

    // Members — one row.
    await addMember(page, { address: "10.0.4.11", port: "8080", name: "web-01", weight: "1" });

    // Health monitor — left "Add" (default), HTTP, defaults.
    await expect(section(page, "hm").getByLabel("Health monitor type")).toHaveValue("HTTP");

    await cta(page).click();

    // Navigates AWAY immediately — no provisioning/stepper screen on create.
    await page.waitForURL("**/load-balancers");
    await expect(page.getByRole("heading", { name: "Create Load Balancer" })).toHaveCount(0);


    await expect.poll(() => ctx.calls.create.length).toBe(1);
    const body = ctx.calls.create[0].loadbalancer;
    expect(body).toMatchObject({
      provider: "amphora",
      name: "lb-prod-web",
      vip_subnet_id: "sub-web-01",
      listeners: [
        {
          name: "web-listener",
          protocol: "HTTP",
          protocol_port: 80,
          default_pool: {
            name: "web-pool",
            protocol: "HTTP",
            lb_algorithm: "ROUND_ROBIN",
            members: [{ address: "10.0.4.11", protocol_port: 8080, name: "web-01", weight: 1 }],
            healthmonitor: {
              type: "HTTP",
              delay: 5,
              timeout: 3,
              max_retries: 3,
              http_method: "GET",
              url_path: "/",
              expected_codes: "200",
            },
          },
        },
      ],
    });
    // vip_network_id is a scoping filter only, NEVER emitted on the wire.
    expect(body).not.toHaveProperty("vip_network_id");
    // Unfilled/blank-optional/default-value nodes are OMITTED (API-honest
    // optional) — no vip_address / description / flavor_id / availability_zone
    // / tags / admin_state_up / session_persistence keys at all.
    expect(body).not.toHaveProperty("vip_address");
    expect(body).not.toHaveProperty("description");
    expect(body).not.toHaveProperty("flavor_id");
    expect(body).not.toHaveProperty("availability_zone");
    expect(body).not.toHaveProperty("tags");
    expect(body).not.toHaveProperty("admin_state_up"); // Up is the default, only Down is emitted
    const pool = (body.listeners as Array<Record<string, unknown>>)[0].default_pool as Record<string, unknown>;
    expect(pool).not.toHaveProperty("session_persistence");

    await expect(toast(page, "success")).toBeVisible({ timeout: 15_000 });
    await expect(toastTitle(page, "success")).toHaveText("Load Balancer “lb-prod-web” is being created");
    await expect(toast(page, "success").getByRole("button", { name: "Open load balancer" })).toBeVisible();

    // The list refetched (query invalidation on success) — the new row shows.
    await expect(page.getByRole("row", { name: /lb-prod-web/ })).toBeVisible();
  });
});

test.describe("Load Balancers create — the list refreshes at accept time", () => {
  test("the new row is on the list while it is still PENDING_CREATE — not only once it turns ACTIVE", async ({
    page,
  }) => {
    // The mock repeats the LAST queue entry forever, so a one-entry queue keeps
    // the load balancer provisioning indefinitely: nothing here can be explained
    // by the terminal-success refresh.
    const ctx = await gotoCreate(page, {
      defaultPollQueue: ["PENDING_CREATE"],
      // Force the real-network ordering: the client navigates and the list
      // reads before Octavia has accepted the POST.
      createDelayMs: 1500,
    });

    await section(page, "lb").getByLabel("Name").fill("lb-slow-build");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");
    await cta(page).click();

    await page.waitForURL("**/load-balancers");

    // The list has already read once and legitimately came back without the row — Octavia has
    // not accepted the POST yet.
    await expect.poll(() => ctx.calls.list).toBe(1);
    await expect(page.getByRole("row", { name: /lb-slow-build/ })).toHaveCount(0);

    // Once the POST is accepted the list reads AGAIN and the row appears —
    // without waiting for ACTIVE, which this poll queue never reaches.
    await expect(page.getByRole("row", { name: /lb-slow-build/ })).toBeVisible({ timeout: 15_000 });
    expect(ctx.calls.list).toBeGreaterThanOrEqual(2);

    // Still provisioning — the row did not wait for readiness to appear, and
    // the toast says so rather than claiming a finished build.
    await expect(toastTitle(page, "success")).toHaveText(
      "Load Balancer “lb-slow-build” is being created",
    );
  });
});

/* ========================================================================== *
 * VIP SOURCE: Network ↔ Port SegmentedControl
 * ========================================================================== */

test.describe("Load Balancers create — VIP source, Network ↔ Port (mock)", () => {
  test("Network mode: changing Network re-seeds Subnet to that network's first subnet", async ({ page }) => {
    await gotoCreate(page);
    const netSel = section(page, "lb").getByLabel("Network");
    const subSel = section(page, "lb").getByLabel("Subnet");
    await expect(subSel).toHaveValue("sub-web-01");

    await netSel.selectOption("net-app-01");
    await expect(subSel).toHaveValue("sub-app-01");
    await expect((await optionValues(subSel))).toEqual(["sub-app-01"]);
  });

  test("Port mode: a single Port select replaces Network/Subnet; body carries vip_port_id, never vip_subnet_id", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await section(page, "lb").getByLabel("Name").fill("lb-port-vip");
    await setVipMode(page, "Port");

    await expect(section(page, "lb").getByLabel("Network")).toHaveCount(0);
    await expect(section(page, "lb").getByLabel("Subnet")).toHaveCount(0);
    const portSel = section(page, "lb").getByLabel("Port");
    await expect(portSel).toBeVisible();
    await expect(portSel.locator("option")).toContainText(["existing-vip-port · 10.0.4.77"]);

    // Fill listener/pool names so the rest of the tree is valid, submit.
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");
    await cta(page).click();
    await page.waitForURL("**/load-balancers");
    await expect.poll(() => ctx.calls.create.length).toBe(1);

    const body = ctx.calls.create[0].loadbalancer;
    expect(body.vip_port_id).toBe("port-vip-01");
    expect(body).not.toHaveProperty("vip_subnet_id");
    expect(body).not.toHaveProperty("vip_network_id");
  });

  test("toggling Network → Port → Network flips the body's VIP key each time, never carrying both", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await section(page, "lb").getByLabel("Name").fill("lb-toggle");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");

    await setVipMode(page, "Port");
    await setVipMode(page, "Network");
    await expect(section(page, "lb").getByLabel("Subnet")).toHaveValue("sub-web-01");

    await cta(page).click();
    await page.waitForURL("**/load-balancers");
    await expect.poll(() => ctx.calls.create.length).toBe(1);
    const body = ctx.calls.create[0].loadbalancer;
    expect(body.vip_subnet_id).toBe("sub-web-01");
    expect(body).not.toHaveProperty("vip_port_id");
  });

  test("VIP address is optional free text — present in the body only when filled", async ({ page }) => {
    const ctx = await gotoCreate(page);
    await section(page, "lb").getByLabel("Name").fill("lb-vip-addr");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");
    await section(page, "lb").getByLabel("VIP address").fill("10.0.4.222");
    await cta(page).click();
    await page.waitForURL("**/load-balancers");
    await expect.poll(() => ctx.calls.create.length).toBe(1);
    expect(ctx.calls.create[0].loadbalancer.vip_address).toBe("10.0.4.222");
  });
});

/* ========================================================================== *
 * INDEPENDENT Add/Skip TOGGLES: cascading gating + partial trees
 * ========================================================================== */

test.describe("Load Balancers create — independent Add/Skip toggles (mock)", () => {
  test("cascading availability: Listener Skip blocks Pool; Pool Skip blocks Members + Health monitor", async ({
    page,
  }) => {
    await gotoCreate(page);

    await includeSkip(page, "listener");
    await expect(section(page, "listener").getByRole("tab")).toHaveCount(2); // toggle itself stays
    await expect(section(page, "pool").getByText("Add a listener first. A pool attaches to a listener.")).toBeVisible();
    await expect(section(page, "pool").getByRole("tab")).toHaveCount(0); // no toggle rendered — unavailable
    await expect(section(page, "member").getByText("Add a pool first. Members belong to a pool.")).toBeVisible();
    await expect(section(page, "hm").getByText(/Add a pool first\. A health monitor checks a pool.s members\./)).toBeVisible();

    // Re-enable the listener — Pool becomes available again (defaults to "Add").
    await includeAdd(page, "listener");
    await expect(section(page, "pool").getByRole("tab", { name: "Skip for now" })).toBeVisible();

    // Skip the pool specifically — Members/HM stay gated, but Pool now shows
    // its OWN skip note (not the listener-missing note).
    await includeSkip(page, "pool");
    await expect(section(page, "pool").getByText(/Skipped: the listener will have no backend pool\./)).toBeVisible();
    await expect(section(page, "member").getByText("Add a pool first. Members belong to a pool.")).toBeVisible();
    await expect(section(page, "hm").getByText(/Add a pool first/)).toBeVisible();
  });

  test("Listener skipped entirely → the POST body has no listeners key at all", async ({ page }) => {
    const ctx = await gotoCreate(page);
    await section(page, "lb").getByLabel("Name").fill("lb-bare");
    await includeSkip(page, "listener");
    await cta(page).click();
    await page.waitForURL("**/load-balancers");
    await expect.poll(() => ctx.calls.create.length).toBe(1);
    expect(ctx.calls.create[0].loadbalancer).not.toHaveProperty("listeners");
  });

  test("Listener added, Pool skipped → listener present with NO default_pool", async ({ page }) => {
    const ctx = await gotoCreate(page);
    await section(page, "lb").getByLabel("Name").fill("lb-listener-only");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await includeSkip(page, "pool");
    await cta(page).click();
    await page.waitForURL("**/load-balancers");
    await expect.poll(() => ctx.calls.create.length).toBe(1);
    const listeners = ctx.calls.create[0].loadbalancer.listeners as Array<Record<string, unknown>>;
    expect(listeners).toHaveLength(1);
    expect(listeners[0]).not.toHaveProperty("default_pool");
  });

  test("Listener + Pool added, Health monitor skipped, 1 member → pool has members but NO healthmonitor", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await section(page, "lb").getByLabel("Name").fill("lb-no-hm");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");
    await addMember(page, { address: "10.0.4.5", port: "8080" });
    await includeSkip(page, "hm");
    await cta(page).click();
    await page.waitForURL("**/load-balancers");
    await expect.poll(() => ctx.calls.create.length).toBe(1);
    const listener = (ctx.calls.create[0].loadbalancer.listeners as Array<Record<string, unknown>>)[0];
    const pool = listener.default_pool as Record<string, unknown>;
    expect(pool.members).toHaveLength(1);
    expect(pool).not.toHaveProperty("healthmonitor");
  });

  test("a blank member row (never filled in) is OMITTED, never errored or sent", async ({ page }) => {
    const ctx = await gotoCreate(page);
    await section(page, "lb").getByLabel("Name").fill("lb-blank-member");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");
    await section(page, "member").getByRole("button", { name: "Add member" }).click(); // leave it blank
    await cta(page).click(); // should NOT block — blank rows are not "filled"
    await page.waitForURL("**/load-balancers");
    await expect.poll(() => ctx.calls.create.length).toBe(1);
    const listener = (ctx.calls.create[0].loadbalancer.listeners as Array<Record<string, unknown>>)[0];
    expect(listener.default_pool).not.toHaveProperty("members");
  });
});

/* ========================================================================== *
 * PROVIDER MASTER SWITCH: Amphora ↔ OVN reshape matrix
 * ========================================================================== */

test.describe("Load Balancers create — provider master switch (mock)", () => {
  test("only one provider driver deployed → a single card renders, no radio group ambiguity", async ({
    page,
  }) => {
    await gotoCreate(page, { providers: ["amphora"] });
    await expect(providerCard(page, "Amphora")).toBeVisible();
    await expect(providerCard(page, "OVN")).toHaveCount(0);
  });

  test("Amphora → OVN reshapes every downstream field set in one cascade", async ({ page }) => {
    await gotoCreate(page);

    await expect(section(page, "listener").getByLabel("Listener protocol")).toHaveValue("HTTP");
    await addMember(page, { address: "10.0.0.9", port: "80" });
    await expect(section(page, "member").getByLabel("Member 1 weight")).toBeVisible();
    await expect(section(page, "hm").getByLabel("Health monitor type")).toHaveValue("HTTP");
    await expect(section(page, "hm").getByText("HTTP method", { exact: true })).toBeVisible();
    await expect(section(page, "pool").getByText("Session persistence", { exact: true })).toBeVisible();
    // Listener Advanced (amphora-only tuning) is reachable.
    await section(page, "listener").getByRole("button", { name: "Advanced" }).click();
    await expect(section(page, "listener").getByLabel("Connection limit")).toBeVisible();

    // Flip to OVN.
    await chooseProvider(page, "OVN");
    await expect(providerCard(page, "OVN")).toHaveAttribute("aria-checked", "true");

    // Listener protocol self-heals HTTP → TCP (HTTP not in the OVN set).
    const protoSel = section(page, "listener").getByLabel("Listener protocol");
    await expect(protoSel).toHaveValue("TCP");
    expect(await optionValues(protoSel)).toEqual(["TCP", "UDP"]);
    // Listener Advanced disclosure is gone entirely on OVN.
    await expect(section(page, "listener").getByRole("button", { name: "Advanced" })).toHaveCount(0);
    await expect(section(page, "listener").getByLabel("Connection limit")).toHaveCount(0);

    // Algorithm self-heals to the OVN-only SOURCE_IP_PORT.
    const algoSel = section(page, "pool").getByLabel("Algorithm");
    await expect(algoSel).toHaveValue("SOURCE_IP_PORT");
    expect(await optionValues(algoSel)).toEqual(["SOURCE_IP_PORT"]);

    // Session persistence sub-form vanishes on OVN.
    await expect(section(page, "pool").getByText("Session persistence", { exact: true })).toHaveCount(0);

    // Member weight column vanishes on OVN (address/port remain).
    await expect(section(page, "member").getByLabel("Member 1 address")).toHaveValue("10.0.0.9");
    await expect(section(page, "member").getByLabel("Member 1 weight")).toHaveCount(0);

    // Health monitor type collapses to TCP-only; HTTP sub-fields vanish.
    const hmTypeSel = section(page, "hm").getByLabel("Health monitor type");
    await expect(hmTypeSel).toHaveValue("TCP");
    expect(await optionValues(hmTypeSel)).toEqual(["TCP"]);
    await expect(section(page, "hm").getByText("HTTP method", { exact: true })).toHaveCount(0);

    // The OVN info note appears as a page-level banner ABOVE the accordion
    // (CreateShell's `banner` slot — a sibling of the section cards, not
    // nested inside `#grp-lb`).
    await expect(page.getByText("OVN provider: Layer 4 only.")).toBeVisible();
  });

  test("OVN → Amphora self-heal is ASYMMETRIC: a narrowed protocol does NOT restore, only revalidates", async ({
    page,
  }) => {
    await gotoCreate(page);
    const protoSel = section(page, "listener").getByLabel("Listener protocol");
    await expect(protoSel).toHaveValue("HTTP");

    // Flip to OVN — protocol narrows HTTP → TCP.
    await chooseProvider(page, "OVN");
    await expect(protoSel).toHaveValue("TCP");

    // Flip BACK to Amphora.
    await chooseProvider(page, "Amphora");
    await expect(providerCard(page, "Amphora")).toHaveAttribute("aria-checked", "true");

    // Protocol STAYS TCP — TCP is valid under amphora too, so the reset effect
    // never fires (it only resets a value that falls OUTSIDE the new set).
    await expect(protoSel).toHaveValue("TCP");
    // TERMINATED_HTTPS (TLS termination) is a selectable amphora option, so the full amphora
    // set includes it.
    expect(await optionValues(protoSel)).toEqual([
      "HTTP",
      "HTTPS",
      "TERMINATED_HTTPS",
      "TCP",
      "UDP",
      "SCTP",
    ]);

    // Amphora-only controls reappear regardless (independent of the protocol
    // asymmetry above — they're gated on provider, not on the healed value).
    await expect(section(page, "pool").getByText("Session persistence", { exact: true })).toBeVisible();
  });

  test("Flavor is hidden on OVN even when the Octavia flavor list is non-empty", async ({ page }) => {
    await gotoCreate(page, { flavors: [{ id: "flv-1", name: "standard" }] });
    await expect(section(page, "lb").getByLabel("Flavor")).toBeVisible();
    await chooseProvider(page, "OVN");
    await expect(section(page, "lb").getByLabel("Flavor")).toHaveCount(0);
  });

  test("OVN full-tree body strips every amphora-only field", async ({ page }) => {
    const ctx = await gotoCreate(page);
    await section(page, "lb").getByLabel("Name").fill("lb-ovn");
    await chooseProvider(page, "OVN");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");
    await addMember(page, { address: "10.0.0.9", port: "80" });

    await cta(page).click();
    await page.waitForURL("**/load-balancers");
    await expect.poll(() => ctx.calls.create.length).toBe(1);

    const body = ctx.calls.create[0].loadbalancer;
    expect(body.provider).toBe("ovn");
    const listener = (body.listeners as Array<Record<string, unknown>>)[0];
    expect(listener).not.toHaveProperty("connection_limit");
    expect(listener.protocol).toBe("TCP");
    const pool = listener.default_pool as Record<string, unknown>;
    expect(pool).not.toHaveProperty("session_persistence");
    expect(pool.lb_algorithm).toBe("SOURCE_IP_PORT");
    const member = (pool.members as Array<Record<string, unknown>>)[0];
    expect(member).not.toHaveProperty("weight");
    const hm = pool.healthmonitor as Record<string, unknown>;
    expect(hm.type).toBe("TCP");
    expect(hm).not.toHaveProperty("http_method");
  });
});

/* ========================================================================== *
 * TAGS & ADMIN STATE
 * ========================================================================== */

test.describe("Load Balancers create — tags & admin state (mock)", () => {
  test("add two tags, remove one → body carries only the remaining tag; empty tags never sent", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await section(page, "lb").getByLabel("Name").fill("lb-tagged");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");

    // A comma commits both in one draft — the chip editor's own key.
    await addTag(page, "prod,web");
    const lb = section(page, "lb");
    await expect(lb.getByRole("button", { name: "Remove prod" })).toBeVisible();
    await expect(lb.getByRole("button", { name: "Remove web" })).toBeVisible();
    await lb.getByRole("button", { name: "Remove web" }).click();
    await expect(lb.getByRole("button", { name: "Remove web" })).toHaveCount(0);

    await cta(page).click();
    await page.waitForURL("**/load-balancers");
    await expect.poll(() => ctx.calls.create.length).toBe(1);
    expect(ctx.calls.create[0].loadbalancer.tags).toEqual(["prod"]);
  });

  test("admin state defaults Up (admin_state_up omitted); toggled Down emits admin_state_up:false", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await section(page, "lb").getByLabel("Name").fill("lb-admin-down");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");

    const sw = section(page, "lb").getByRole("switch");
    await expect(sw).toHaveAttribute("aria-checked", "true");
    await sw.click();
    await expect(sw).toHaveAttribute("aria-checked", "false");

    await cta(page).click();
    await page.waitForURL("**/load-balancers");
    await expect.poll(() => ctx.calls.create.length).toBe(1);
    expect(ctx.calls.create[0].loadbalancer.admin_state_up).toBe(false);
  });
});

/* ========================================================================== *
 * Availability zone / Flavor (shown whatever the Octavia lists hold)
 * ========================================================================== */

test.describe("Load Balancers create — Availability zone / Flavor (always shown)", () => {
  test("Flavor (amphora-only) + Availability zone (both providers) always render even with empty Octavia lists; defaults omit from the body", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, { flavors: [], azs: [] });
    const lbSec = section(page, "lb");
    // Amphora: both present, each with only its sentinel option.
    await expect(lbSec.getByLabel("Flavor")).toBeVisible();
    await expect(lbSec.getByLabel("Flavor").locator("option")).toContainText(["Default"]);
    await expect(lbSec.getByLabel("Availability zone")).toBeVisible();
    await expect(lbSec.getByLabel("Availability zone").locator("option")).toContainText(["Automatic"]);
    // OVN: Flavor drops (LB flavors are amphora-only), AZ stays.
    await chooseProvider(page, "OVN");
    await expect(lbSec.getByLabel("Flavor")).toHaveCount(0);
    await expect(lbSec.getByLabel("Availability zone")).toBeVisible();
    await chooseProvider(page, "Amphora");
    // Submitting on the defaults sends neither key.
    await lbSec.getByLabel("Name").fill("lb-defaults");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");
    await cta(page).click();
    await page.waitForURL("**/load-balancers");
    await expect.poll(() => ctx.calls.create.length).toBe(1);
    const emptyBody = ctx.calls.create[0].loadbalancer;
    expect(emptyBody).not.toHaveProperty("flavor_id");
    expect(emptyBody).not.toHaveProperty("availability_zone");
  });

  test("live Octavia flavors/AZs append as options; a chosen value is sent", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, {
      flavors: [{ id: "flv-1", name: "standard" }],
      azs: [{ name: "eu1-a" }],
    });
    const flavorSel = section(page, "lb").getByLabel("Flavor");
    const azSel = section(page, "lb").getByLabel("Availability zone");
    await expect(flavorSel).toBeVisible();
    await expect(flavorSel.locator("option")).toContainText(["standard"]);
    await expect(azSel).toBeVisible();
    await expect(azSel.locator("option")).toContainText(["eu1-a"]);

    await section(page, "lb").getByLabel("Name").fill("lb-az-flavor");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");
    await flavorSel.selectOption("standard");
    await azSel.selectOption("eu1-a");
    await cta(page).click();
    await page.waitForURL("**/load-balancers");
    await expect.poll(() => ctx.calls.create.length).toBe(1);
    const body = ctx.calls.create[0].loadbalancer;
    expect(body.flavor_id).toBe("flv-1");
    expect(body.availability_zone).toBe("eu1-a");
  });
});

/* ========================================================================== *
 * VALIDATION GATES: the two-stage ("touched") model
 * ========================================================================== */

test.describe("Load Balancers create — validation gates (mock)", () => {
  test("blocked submit before touch: CTA enabled pre-click, first click blocks + reddens every section with a blank required Name, footer carries the FIRST one", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await expect(cta(page)).toBeEnabled();
    await cta(page).click();

    // Blocked — stays on the create page, no request fired.
    await expect(page).toHaveURL(new RegExp(`${CREATE_URL}$`));
    expect(ctx.calls.create).toHaveLength(0);

    // All three Name fields (LB/Listener/Pool) start blank, so all three
    // sections redden simultaneously — the footer's ctaReason surfaces only
    // the FIRST one in section order (loadBalancer).
    await expect(section(page, "lb")).toHaveClass(/sectionCardError/);
    await expect(section(page, "listener")).toHaveClass(/sectionCardError/);
    await expect(section(page, "pool")).toHaveClass(/sectionCardError/);
    // "Name is required" renders under EACH blank Name field as well as in the footer's
    // ctaReason, so the locator is not unique — `.first()` keeps this strict-mode-safe.
    await expect(page.getByText("Name is required").first()).toBeVisible();
    await expect(cta(page)).toBeDisabled();
  });

  test("fixing the first error reveals the next in section order — live, no re-click — until the CTA re-enables", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await cta(page).click(); // touch
    await expect(section(page, "lb")).toHaveClass(/sectionCardError/);

    await section(page, "lb").getByLabel("Name").fill("lb-progressive");
    await expect(section(page, "lb")).not.toHaveClass(/sectionCardError/);
    await expect(section(page, "listener")).toHaveClass(/sectionCardError/); // listener Name still blank
    await expect(cta(page)).toBeDisabled();

    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await expect(section(page, "listener")).not.toHaveClass(/sectionCardError/);
    await expect(section(page, "pool")).toHaveClass(/sectionCardError/); // pool Name still blank
    await expect(cta(page)).toBeDisabled();

    await section(page, "pool").getByLabel("Name").fill("web-pool");
    await expect(section(page, "pool")).not.toHaveClass(/sectionCardError/);
    await expect(cta(page)).toBeEnabled();

    await cta(page).click();
    await page.waitForURL("**/load-balancers");
    await expect.poll(() => ctx.calls.create.length).toBe(1);
  });

  test("listener port out of range blocks submit with the specific reason; live-fixing it clears the error without re-clicking", async ({
    page,
  }) => {
    await gotoCreate(page);
    await section(page, "lb").getByLabel("Name").fill("lb-port-range");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");
    // No CTA click first: a REFUSED VALUE marks its field and disables the CTA
    // as soon as it is typed (only a blank required field waits for a submit),
    // so clicking here would never land.
    await section(page, "listener").getByLabel("Port").fill("70000");

    await expect(page.getByText("Port must be between 1 and 65535").first()).toBeVisible();
    await expect(cta(page)).toBeDisabled();

    await section(page, "listener").getByLabel("Port").fill("443");
    await expect(page.getByText("Port must be between 1 and 65535")).toHaveCount(0);
    await expect(cta(page)).toBeEnabled();
  });

  test("APP_COOKIE session persistence with a blank cookie name blocks submit", async ({ page }) => {
    await gotoCreate(page);
    await section(page, "lb").getByLabel("Name").fill("lb-cookie");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");
    await section(page, "pool").getByLabel("Session persistence").selectOption("APP_COOKIE");
    await cta(page).click();
    await expect(page.getByText("App cookie name is required").first()).toBeVisible();

    await section(page, "pool").getByLabel("App cookie name").fill("SESSIONID");
    await expect(page.getByText("App cookie name is required")).toHaveCount(0);
    await expect(cta(page)).toBeEnabled();
  });

  test("member validation: invalid IP, then missing port, then out-of-range weight — one specific reason at a time", async ({
    page,
  }) => {
    await gotoCreate(page);
    await section(page, "lb").getByLabel("Name").fill("lb-member-validation");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");
    await addMember(page, { address: "not-an-ip", port: "80" });
    await expect(page.getByText("Enter a valid IPv4 or IPv6 address for every member")).toBeVisible();

    await section(page, "member").getByLabel("Member 1 address").fill("10.0.0.4");
    await section(page, "member").getByLabel("Member 1 port").fill("0");
    await expect(page.getByText("Enter a port between 1 and 65535 for every member")).toBeVisible();

    await section(page, "member").getByLabel("Member 1 port").fill("80");
    await section(page, "member").getByLabel("Member 1 weight").fill("999");
    await expect(page.getByText("Member weight must be between 0 and 256")).toBeVisible();

    await section(page, "member").getByLabel("Member 1 weight").fill("64");
    await expect(page.getByText("Member weight must be between 0 and 256")).toHaveCount(0);
    await expect(cta(page)).toBeEnabled();
  });

  test("a blank member row never blocks submit even when a LATER filled row is invalid — only the filled row's error shows", async ({
    page,
  }) => {
    await gotoCreate(page);
    await section(page, "lb").getByLabel("Name").fill("lb-mixed-members");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");
    await section(page, "member").getByRole("button", { name: "Add member" }).click(); // row 1, left blank
    await addMember(page, { address: "bad-address", port: "80" }); // row 2, invalid
    await expect(page.getByText("Enter a valid IPv4 or IPv6 address for every member")).toBeVisible();
  });

  test("health monitor: timeout >= delay blocks submit; max retries out of range blocks submit; fixing clears live", async ({
    page,
  }) => {
    await gotoCreate(page);
    await section(page, "lb").getByLabel("Name").fill("lb-hm-validation");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");

    await section(page, "hm").getByLabel("Delay (s)").fill("3");
    await section(page, "hm").getByLabel("Timeout (s)").fill("5"); // timeout >= delay
    await expect(page.getByText("Timeout must be less than delay").first()).toBeVisible();

    await section(page, "hm").getByLabel("Timeout (s)").fill("2");
    await expect(page.getByText("Timeout must be less than delay")).toHaveCount(0);

    // A refused value never waits for a click; the CTA disables itself the
    // moment the value is typed.
    await section(page, "hm").getByLabel(/^Max retries\*?$/).fill("11");
    await expect(page.getByText("Max retries must be between 1 and 10").first()).toBeVisible();
    await expect(cta(page)).toBeDisabled();

    await section(page, "hm").getByLabel(/^Max retries\*?$/).fill("5");
    await expect(page.getByText("Max retries must be between 1 and 10")).toHaveCount(0);
    await expect(cta(page)).toBeEnabled();
  });
});

/* ========================================================================== *
 * TWO DISTINCT SUBMIT-TIME FAULTS, both surfaced on the LIST route
 * ========================================================================== */

test.describe("Load Balancers create — submit failure surfaces on the LIST toast (mock)", () => {
  test("Octavia 400 on the nested POST → verbatim fault on the error toast (never a client-synthesized message)", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, { fail: { create: CREATE_FAULTS.quotaExceeded } });
    await section(page, "lb").getByLabel("Name").fill("lb-over-quota");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");
    await cta(page).click();

    await page.waitForURL("**/load-balancers");
    // No in-page failure callout — the create form is already unmounted; the
    // fault is surfaced ONLY on the toast, never elsewhere on the page.
    await expect(page.getByRole("heading", { name: "Create Load Balancer" })).toHaveCount(0);

    await expect(toast(page, "error")).toBeVisible({ timeout: 15_000 });
    await expect(toastTitle(page, "error")).toHaveText("Failed to create Load Balancer lb-over-quota");
    await expect(toastDescription(page, "error")).toContainText(CREATE_FAULTS.quotaExceeded.body.faultstring);

    expect(ctx.calls.poll.size).toBe(0); // POST failed — the create never reached the readiness poll
  });

  test("POST succeeds but the build later lands ERROR → no late toast; the op ended when Octavia accepted it", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, { defaultPollQueue: ["ERROR"] });
    await section(page, "lb").getByLabel("Name").fill("lb-doomed");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");
    await cta(page).click();

    await page.waitForURL("**/load-balancers");
    // Acceptance is the terminal outcome — a build that fails afterwards is the ROW's ERROR
    // status, not a late error toast.
    await expect(toastTitle(page, "success")).toHaveText(
      "Load Balancer “lb-doomed” is being created",
      { timeout: 15_000 },
    );
    await expect(toastTitle(page, "error")).toHaveCount(0);
    // Nothing re-read the load balancer to decide that — the create never polls.
    expect(ctx.calls.poll.size).toBe(0);
  });
});

/* ========================================================================== *
 * PRECONDITIONS: VIP Network mode (blocked) vs Port mode (informational)
 * ========================================================================== */

test.describe("Load Balancers create — VIP precondition-missing states (mock)", () => {
  test("Network mode, no networks with a subnet → BLOCKED state with a 'Go to Networks' link, submit stays blocked", async ({
    page,
  }) => {
    await gotoCreate(page, { subnets: [] });

    await expect(
      page.getByText("No networks with a subnet are available for a virtual IP. Create a network and subnet first."),
    ).toBeVisible();
    const link = page.getByRole("link", { name: "Go to Networks" });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "/networks");
    // The selects themselves are gone — replaced by the empty-state block.
    await expect(section(page, "lb").getByLabel("Network")).toHaveCount(0);
    await expect(section(page, "lb").getByLabel("Subnet")).toHaveCount(0);

    await section(page, "lb").getByLabel("Name").fill("lb-blocked");
    await cta(page).click();
    await expect(page).toHaveURL(new RegExp(`${CREATE_URL}$`));
    await expect(section(page, "lb")).toHaveClass(/sectionCardError/);
  });

  test("Port mode, no ports → an informational note (no link), submit blocked with 'Select a VIP port'", async ({
    page,
  }) => {
    await gotoCreate(page, { ports: [] });
    await setVipMode(page, "Port");

    await expect(page.getByText("No ports are available for a virtual IP.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Go to Networks" })).toHaveCount(0);
    await expect(section(page, "lb").getByLabel("Port")).toHaveCount(0);

    await section(page, "lb").getByLabel("Name").fill("lb-no-ports");
    await section(page, "listener").getByLabel("Name").fill("web-listener");
    await section(page, "pool").getByLabel("Name").fill("web-pool");
    await cta(page).click();
    await expect(page.getByText("Select a VIP port")).toBeVisible();
    await expect(cta(page)).toBeDisabled();
  });

  test("ports fixture sanity — defaultPorts() carries the fixed IP the label formats from", async () => {
    expect(defaultPorts()[0]).toMatchObject({ id: "port-vip-01", fixed_ips: [{ ip_address: "10.0.4.77" }] });
  });
});
