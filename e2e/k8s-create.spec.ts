/**
 * Kubernetes (Magnum) CREATE E2E flows (Playwright) for the `/k8s/new` screen
 * (`K8sCreateClient.tsx` on the shared `CreateShell`).
 *
 * ─────────────────────────────────────────────────────────────────────────
 * E2E FLOW MODEL — grounded in `K8sCreateClient.tsx`, `k8s-create-validate.ts`,
 * `k8s-create-body.ts`, `use-create-k8s.ts`, `use-k8s-pickers.ts`, `magnum.ts` and
 * `errors.ts`.
 *
 * TWO MECHANICS the whole suite is built around:
 *
 *   1. ACCEPTANCE IS TERMINAL. The success toast follows Magnum's 202; nothing polls
 *      afterwards (`use-create-k8s.ts` sets `terminal: "accepted"`). The mock's
 *      `defaultPollQueue` only controls the status later served to the list.
 *   2. VERBATIM MUTATION-FAULT ENVELOPE. `src/lib/openstack/errors.ts`
 *      `parseBody()` recognizes Magnum's wire envelope — a top-level
 *      Pecan/WSME `{ errors: [{ title, detail, status, code }] }` array,
 *      preferring `detail` and falling back to `title` (see `errors.test.ts`
 *      for sample wire bodies). `MAGNUM_FAULTS.flavorTooSmall` uses this shape.
 *
 * TWO-STAGE CTA, EMPTINESS ONLY (mirrors the Load-Balancers create suite
 * exactly): the CTA is ENABLED on load even with an empty name (`touched`
 * starts false), and the FIRST click on a form whose only fault is a blank
 * required field sets `touched` and returns WITHOUT navigating — only THEN do
 * those `error` props render (CTA `disabled` + `title` = the first-errored
 * section's message). A REFUSED VALUE — out of range, fractional, malformed,
 * emoji — never waits for that click: it marks its field and disables the CTA
 * as soon as it is typed, so tests for those cases must NOT click the CTA
 * first (it is already disabled and the click would never land). Every
 * subsequent edit revalidates LIVE either way.
 *
 * DETACHED-OP-THEN-NAVIGATE (mirrors LB): a valid submit calls
 * `router.push("/k8s")` SYNCHRONOUSLY; the POST and the toasts
 * happen AFTER navigation, on the LIST route. Every outcome assertion runs
 * against the list page's tracked toast, never the (already unmounted)
 * create form.
 *
 * NO CONFIRMATION DIALOGS anywhere in this flow (non-destructive create,
 * only the two-stage CTA gate) — asserted negatively in "happy path".
 *
 * Flow → coverage map:
 *   happy path (full zero-delta payload, accepted toast) ........... describe "happy path"
 *   client validation (two-stage CTA, live-fix, per-section errors) ....... describe "validation"
 *   acceptance (a later CREATE_FAILED raises no toast) ..................... describe "the op ends at acceptance"
 *   sync POST 400 (verbatim fault, poll never runs) ........................ describe "submit failure"
 *   preconditions (templates hard-blocker + error/retry, existing-
 *      network hard-blocker, keypairs/volume-types/flavors SOFT-empty) .... describe "preconditions"
 *   payload-shape edge cases (masters, autoscale, existing-network,
 *      API-off/CIDRs, auto-heal, octavia, extra network, etcd, CSI,
 *      non-default keypair/flavor) ........................................ describe "payload edges"
 *   template-driven re-default-on-change .................................. describe "template re-default"
 * ─────────────────────────────────────────────────────────────────────────
 */
import { test, expect, type Page, type Locator } from "@playwright/test";

import {
  installK8sMock,
  defaultClusterTemplates,
  defaultFlavors,
  defaultKeypairs,
  TEMPLATE_IDS,
  FLAVOR_IDS,
  FLAVOR_NAMES,
  KEYPAIR_NAME,
  MAGNUM_FAULTS,
  type K8sMockCtx,
  type K8sMockInit,
  type MockClusterTemplate,
} from "./fixtures/mock-k8s";

test.use({ viewport: { width: 1440, height: 2200 } });

const CREATE_URL = "/k8s/new";
const LIST_URL = "/k8s";

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function gotoCreate(page: Page, init: K8sMockInit = {}): Promise<K8sMockCtx> {
  const ctx = await installK8sMock(page, init);
  await page.goto(CREATE_URL);
  await expect(page.getByRole("heading", { name: "Create Kubernetes cluster" })).toBeVisible();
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
  return page.getByRole("button", { name: "Create cluster" });
}

/** Every accordion section renders as `<section id="grp-{id}">` (CreateShell). */
function section(page: Page, id: "cluster" | "controlplane" | "workers" | "networking" | "storage" | "summary"): Locator {
  return page.locator(`#grp-${id}`);
}

/** SegmentedControl renders as an ARIA tablist; scope to the owning section
 *  since "1 node"/"3 nodes" and the network-mode tabs live in different
 *  sections but the raw `getByRole("tab")` query is global otherwise. */
async function selectTab(page: Page, sectionId: Parameters<typeof section>[1], tabName: string) {
  await section(page, sectionId).getByRole("tab", { name: tabName }).click();
}

async function optionValues(select: Locator): Promise<string[]> {
  return select.locator("option").evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
}

async function addCidr(page: Page, cidr: string) {
  await page.getByLabel("Add an allowed source range").fill(cidr);
  await page.getByRole("button", { name: "Add" }).click();
}

async function openAdvancedStorage(page: Page) {
  await section(page, "storage").getByRole("button", { name: "Advanced storage" }).click();
}

/** Minimal happy-path fill: a valid name, leave everything else at its
 *  template-seeded default. Returns the name used. */
async function fillMinimalValid(page: Page, name = "k8s-prod-eu"): Promise<string> {
  await page.getByLabel("Cluster name").fill(name);
  return name;
}

/* ========================================================================== *
 * HAPPY PATH — entry → zero-delta payload → redirect → accepted toast         *
 * ========================================================================== */

test.describe("Kubernetes create — happy path (mock)", () => {
  test("renders 6 sections, newest version preselected, no console errors, no dialogs", async ({ page }) => {
    const errors = trackConsoleErrors(page);
    await gotoCreate(page);

    for (const label of ["Cluster", "Control plane", "Workers", "Networking", "Storage", "Summary"]) {
      await expect(page.getByRole("button", { name: label, exact: true }).or(page.getByText(label, { exact: true })).first()).toBeVisible();
    }
    await expect(page.getByLabel("Kubernetes version")).toHaveValue(TEMPLATE_IDS.v1362);
    // The selected option's text isn't independently queryable while the native
    // select is closed — the section header's subtitle mirrors the same version.
    await expect(page.getByText("v1.36.2").first()).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("fill name + masters 1→3 + worker count, submit → EXACT zero-delta POST body (no flavor/keypair keys; boot_volume_type is the one always-on label), redirect, accepted toast, new row appears", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, { defaultPollQueue: ["CREATE_IN_PROGRESS", "CREATE_COMPLETE"] });
    const name = await fillMinimalValid(page);

    await selectTab(page, "controlplane", "3 nodes");
    await page.getByLabel("Worker count").fill("5");

    await expect(page.getByRole("dialog")).toHaveCount(0);
    await cta(page).click();

    await page.waitForURL(new RegExp(`${LIST_URL}$`));

    expect(ctx.calls.create).toHaveLength(1);
    // No "General" type in the default fixture (ceph-rbd/ceph-rbd-fast, no
    // is_default) — Boot volume type falls back to the first listed type, so
    // an otherwise zero-delta submit still carries that one explicit label.
    expect(ctx.calls.create[0]).toEqual({
      name,
      cluster_template_id: TEMPLATE_IDS.v1362,
      master_count: 3,
      node_count: 5,
      labels: { boot_volume_type: "ceph-rbd" },
      merge_labels: true,
    });

    await expect(toastTitle(page, "success")).toHaveText(`Kubernetes Cluster “${name}” is being created`, { timeout: 15_000 });
    await expect(page.getByRole("row", { name: new RegExp(name) })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});

/* ========================================================================== *
 * VALIDATION — two-stage CTA, per-field errors, live-fix, summary banner     *
 * ========================================================================== */

test.describe("Kubernetes create — validation (mock)", () => {
  test("two-stage CTA: enabled on load with an empty name; first click blocks (no POST, stays on /k8s/new) and reveals the error; live-fix clears it without a re-click", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await expect(cta(page)).toBeEnabled();

    await cta(page).click();
    await expect(page).toHaveURL(new RegExp(`${CREATE_URL}$`));
    expect(ctx.calls.create).toHaveLength(0);
    await expect(cta(page)).toBeDisabled();
    await expect(cta(page)).toHaveAttribute("title", "Cluster name is required");

    // Live-fix — no second click needed.
    await page.getByLabel("Cluster name").fill("k8s-fixed");
    await expect(cta(page)).toBeEnabled();
    await expect(cta(page)).not.toHaveAttribute("title", "Cluster name is required");
  });

  test("bad name (uppercase / leading hyphen) → verbatim RFC1123-ish error", async ({ page }) => {
    await gotoCreate(page);
    await page.getByLabel("Cluster name").fill("K8s_Bad");
    await expect(cta(page)).toHaveAttribute(
      "title",
      "Use lowercase letters, digits and hyphens; start with a letter (max 30)",
    );
  });

  test("worker count < 1 → 'Worker count must be between 1 and 5000'", async ({ page }) => {
    await gotoCreate(page);
    await fillMinimalValid(page);
    await page.getByLabel("Worker count").fill("0");
    await expect(cta(page)).toHaveAttribute("title", "Worker count must be between 1 and 5000");
  });

  // The upper bound: without it, 999999999 would be accepted and Magnum would
  // return 202 for a real cluster.
  test("worker count above the ceiling blocks submit", async ({ page }) => {
    const ctx = await gotoCreate(page);
    await fillMinimalValid(page);
    await page.getByLabel("Worker count").fill("999999999");
    await expect(cta(page)).toBeDisabled();
    await expect(cta(page)).toHaveAttribute("title", "Worker count must be between 1 and 5000");
    expect(ctx.calls.create).toHaveLength(0);
  });

  // The client must not round a fractional count before the rules run.
  test("fractional worker count blocks submit instead of rounding", async ({ page }) => {
    const ctx = await gotoCreate(page);
    await fillMinimalValid(page);
    await page.getByLabel("Worker count").fill("1.5");
    await expect(cta(page)).toBeDisabled();
    await expect(cta(page)).toHaveAttribute("title", "Worker count must be a whole number");
    expect(ctx.calls.create).toHaveLength(0);
  });

  test("autoscale: min<1, max<min, desired out of [min,max] → each verbatim error", async ({ page }) => {
    await gotoCreate(page);
    await fillMinimalValid(page);
    await section(page, "workers").getByRole("switch", { name: "Autoscaling" }).click();

    await page.getByLabel("Minimum nodes").fill("0");
    await expect(cta(page)).toHaveAttribute("title", "Minimum nodes must be between 1 and 5000");

    await page.getByLabel("Minimum nodes").fill("5");
    await page.getByLabel("Maximum nodes").fill("3");
    await expect(cta(page)).toHaveAttribute(
      "title",
      "Maximum nodes must be greater than or equal to minimum",
    );

    await page.getByLabel("Minimum nodes").fill("3");
    await page.getByLabel("Maximum nodes").fill("6");
    await page.getByLabel("Desired count").fill("10");
    await expect(cta(page)).toHaveAttribute("title", "Desired count must be between the minimum and maximum");
  });

  test("invalid allowed-API CIDR blocks submit with the curly-quoted verbatim message", async ({ page }) => {
    await gotoCreate(page);
    await fillMinimalValid(page);
    await addCidr(page, "999.0.0.0/8");
    await expect(cta(page)).toHaveAttribute("title", "“999.0.0.0/8” is not a valid CIDR");
  });

  // The OVN Octavia driver rejects `allowed_cidrs` outright (UnsupportedOptionError),
  // so the combination is blocked client-side rather than left to fail Magnum.
  test("OVN + an allowed API source range blocks submit naming the provider; clearing the range or switching back to Amphora unblocks it", async ({
    page,
  }) => {
    await gotoCreate(page);
    await fillMinimalValid(page);
    await page.getByLabel("Load balancer provider").selectOption("ovn");
    await addCidr(page, "10.0.0.0/8");
    await expect(cta(page)).toHaveAttribute(
      "title",
      "OVN doesn't support restricting the API by source range",
    );

    await page.getByRole("button", { name: "Remove 10.0.0.0/8" }).click();
    await expect(cta(page)).not.toHaveAttribute("title", /OVN/);

    await addCidr(page, "10.0.0.0/8");
    await page.getByLabel("Load balancer provider").selectOption("amphora");
    await expect(cta(page)).not.toHaveAttribute("title", /OVN/);
  });

  test("auto-mode node subnet CIDR: garbled value blocks with the shared CIDR message", async ({ page }) => {
    await gotoCreate(page);
    await fillMinimalValid(page);
    await page.getByLabel("Node subnet CIDR").fill("not-a-cidr");
    await expect(cta(page)).toHaveAttribute("title", "Node subnet CIDR must be a valid IPv4 CIDR");
  });

  test("existing-network mode auto-selects the first network-with-subnets (never leaves the select blank when one exists, so it adds no validation error on its own)", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await fillMinimalValid(page, "k8s-existing-ok");
    await selectTab(page, "networking", "Use an existing network");
    // The default fixture has exactly one eligible network ("tenant-net", with
    // "apps-net" deliberately subnet-less) — it auto-selects. The true "nothing
    // to select" hard-blocker (zero eligible networks) is covered separately in
    // "preconditions" below.
    await expect(page.getByLabel("Network", { exact: true })).toHaveValue(/.+/);
    await cta(page).click();
    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    expect(ctx.calls.create).toHaveLength(1);
  });

  test("boot volume size 0 → 'Boot volume size (GB) must be at least 1'", async ({ page }) => {
    await gotoCreate(page);
    await fillMinimalValid(page);
    await page.getByLabel("Boot volume size (GB)").fill("0");
    await expect(cta(page)).toHaveAttribute("title", "Boot volume size (GB) must be at least 1");
  });

  test("dedicated etcd volume with size 0 → 'etcd volume size (GB) must be at least 1'", async ({ page }) => {
    await gotoCreate(page);
    await fillMinimalValid(page);
    await openAdvancedStorage(page);
    await section(page, "storage").getByRole("switch", { name: "Dedicated etcd volume" }).click();
    await page.getByLabel("etcd volume size (GB)").fill("0");
    await expect(cta(page)).toHaveAttribute("title", "etcd volume size (GB) must be at least 1");
  });

  test("each offending section's error appears inline at its own field; the Summary section carries no separate aggregate banner", async ({ page }) => {
    await gotoCreate(page);
    // Two EMPTINESS errors, so both wait for the same blocked click: name blank
    // (cluster) and worker count cleared (workers). A refused VALUE would have
    // disabled the CTA before the click could land.
    await page.getByLabel("Worker count").fill("");
    await cta(page).click();

    // Each error shows once, inline, on the section that owns the field — there is
    // no aggregate banner, so it is not duplicated into the Summary section.
    await expect(section(page, "cluster").getByText("Cluster name is required")).toBeVisible();
    await expect(section(page, "workers").getByText("Worker count is required")).toBeVisible();
    await expect(section(page, "summary").getByText("Cluster name is required")).toHaveCount(0);
    await expect(section(page, "summary").getByText("Worker count is required")).toHaveCount(0);
  });
});

/* ========================================================================== *
 * ACCEPTED — Magnum takes the request and the operation ends there           *
 * ========================================================================== */

test.describe("Kubernetes create — the op ends at acceptance (mock)", () => {
  test("a cluster that later lands CREATE_FAILED raises no toast — the op ended when Magnum accepted it", async ({
    page,
  }) => {
    const reason = "Stack CREATE failed: ResourceInError: resources.master: quota exceeded";
    const ctx = await gotoCreate(page, {
      defaultPollQueue: ["CREATE_IN_PROGRESS", "CREATE_FAILED"],
      createFailStatusReason: reason,
    });
    const name = await fillMinimalValid(page, "k8s-will-fail");
    await cta(page).click();

    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    // Acceptance is the terminal outcome: the create reports that Magnum took the
    // request and stops watching. A build that fails afterwards shows as the ROW's
    // own status, not as a late toast.
    await expect(toastTitle(page, "success")).toHaveText(
      `Kubernetes Cluster “${name}” is being created`,
      { timeout: 15_000 },
    );
    await expect(toastTitle(page, "error")).toHaveCount(0);
    expect(ctx.calls.create).toHaveLength(1);
  });
});

/* ========================================================================== *
 * SUBMIT FAILURE — synchronous POST 400, verbatim fault, poll never runs     *
 * ========================================================================== */

test.describe("Kubernetes create — submit failure (mock, sync POST 400)", () => {
  test("POST 400 (flavor too small) → error toast carries the fault detail VERBATIM; the readiness poll never runs", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, { fail: { create: MAGNUM_FAULTS.flavorTooSmall } });
    const name = await fillMinimalValid(page, "k8s-post-400");
    await cta(page).click();

    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    await expect(toastTitle(page, "error")).toHaveText(`Failed to create Kubernetes Cluster ${name}`);
    // Create-error toast body: the calm first-person-plural framing wraps the
    // verbatim Magnum fault, with no "(HTTP N)" suffix (a create-specific carve-out
    // from the general mutation-error convention).
    await expect(toastDescription(page, "error")).toContainText("We couldn’t create the Kubernetes cluster.");
    await expect(toastDescription(page, "error")).toContainText(MAGNUM_FAULTS.flavorTooSmall.body.errors[0].detail);
    await expect(toastDescription(page, "error")).not.toContainText("(HTTP 400)");
    expect(ctx.calls.poll.size).toBe(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});

/* ========================================================================== *
 * PRECONDITIONS — hard blockers vs SOFT-empty pickers                        *
 * ========================================================================== */

test.describe("Kubernetes create — preconditions (mock)", () => {
  test("empty cluster templates → hard blocker: version PickerSurface empty, submit blocked with 'Select a Kubernetes version'", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, { templates: [] });
    await expect(section(page, "cluster").getByText("Nothing to choose from yet.")).toBeVisible();
    await fillMinimalValid(page, "k8s-no-templates");
    await cta(page).click();
    await expect(page).toHaveURL(new RegExp(`${CREATE_URL}$`));
    expect(ctx.calls.create).toHaveLength(0);
    await expect(cta(page)).toHaveAttribute("title", "Select a Kubernetes version");
  });

  test("cluster templates GET errors → version PickerSurface error state + Retry recovers it", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, { fail: { templates: true } });
    const cluster = section(page, "cluster");
    await expect(cluster.getByText("Couldn’t load these options")).toBeVisible();
    const before = ctx.calls.templates;
    ctx.fail.templates = false;
    await cluster.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByLabel("Kubernetes version")).toHaveValue(TEMPLATE_IDS.v1362);
    expect(ctx.calls.templates).toBeGreaterThan(before);
  });

  test("existing-network mode with ZERO tenant networks → hard blocker: PickerSurface empty-state note + 'Select a network'", async ({
    page,
  }) => {
    // NOTE: `useK8sNetworkPicker`'s `state` is derived from all non-external tenant
    // networks (`networks.length`), not from `netsWithSubnets.length` — so a network
    // that exists but carries no subnet does not trip the PickerSurface empty
    // branch; the Network select simply renders with zero <option>s (still a
    // real validation blocker via `networkId=""`, just without the friendly
    // empty-state copy). This fixture uses a genuinely empty network list to
    // exercise the actual PickerSurface `state:"empty"` branch.
    const ctx = await gotoCreate(page, { networks: [], subnets: [] });
    await fillMinimalValid(page, "k8s-no-networks");
    await selectTab(page, "networking", "Use an existing network");
    await expect(
      page.getByText("No networks are available. Create a network and subnet first, or create a new network above."),
    ).toBeVisible();
    await cta(page).click();
    await expect(page).toHaveURL(new RegExp(`${CREATE_URL}$`));
    expect(ctx.calls.create).toHaveLength(0);
    await expect(cta(page)).toHaveAttribute("title", "Select a network");
  });

  test("existing-network mode with a network that carries NO subnet → the Network select renders empty (no friendly copy) but validation still blocks on 'Select a network'", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, {
      networks: [{ id: "net-orphan", name: "orphan-net" }],
      subnets: [],
    });
    await fillMinimalValid(page, "k8s-orphan-net");
    await selectTab(page, "networking", "Use an existing network");
    const values = await optionValues(page.getByLabel("Network", { exact: true }));
    expect(values).toEqual([]);
    await cta(page).click();
    await expect(page).toHaveURL(new RegExp(`${CREATE_URL}$`));
    expect(ctx.calls.create).toHaveLength(0);
    await expect(cta(page)).toHaveAttribute("title", "Select a network");
  });

  test("existing-network mode offers ONLY subnets routed to an external gateway — isolated ones are not selectable", async ({
    page,
  }) => {
    // "routed-net" holds one routed subnet and one isolated subnet, so a
    // network-level filter alone would still let the bad one be picked.
    // "isolated-net" is on a router with NO external gateway — it routes between
    // tenant subnets but has no way out, which fails exactly the same way.
    await gotoCreate(page, {
      networks: [
        { id: "net-routed", name: "routed-net" },
        { id: "net-isolated", name: "isolated-net" },
      ],
      subnets: [
        { id: "sub-routed", name: "routed-subnet", cidr: "10.30.0.0/24", network_id: "net-routed" },
        { id: "sub-orphan", name: "orphan-subnet", cidr: "10.31.0.0/24", network_id: "net-routed" },
        { id: "sub-isolated", name: "isolated-subnet", cidr: "10.40.0.0/24", network_id: "net-isolated" },
      ],
      routers: [
        { id: "rtr-gw", name: "edge", gatewayNetworkId: "net-ext-01" },
        { id: "rtr-nogw", name: "internal-only", gatewayNetworkId: null },
      ],
      routerPorts: [
        { id: "p-1", routerId: "rtr-gw", subnetIds: ["sub-routed"] },
        { id: "p-2", routerId: "rtr-nogw", subnetIds: ["sub-isolated"] },
      ],
    });
    await selectTab(page, "networking", "Use an existing network");

    expect(await optionValues(page.getByLabel("Network", { exact: true }))).toEqual(["net-routed"]);
    expect(await optionValues(page.getByLabel("Subnet", { exact: true }))).toEqual(["sub-routed"]);
  });

  test("no network reaches an external gateway → blocked state naming the remedy, and submit stays blocked", async ({
    page,
  }) => {
    // Networks and subnets exist, but the project has no router at all, so nothing
    // has a path out.
    const ctx = await gotoCreate(page, { routers: [], routerPorts: [] });
    await fillMinimalValid(page, "k8s-no-routed-net");
    await selectTab(page, "networking", "Use an existing network");

    await expect(
      page.getByText(
        "No network reaches the internet. A cluster’s network must be attached to a router with an external gateway.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Go to Routers" })).toBeVisible();

    await cta(page).click();
    await expect(page).toHaveURL(new RegExp(`${CREATE_URL}$`));
    expect(ctx.calls.create).toHaveLength(0);
    await expect(cta(page)).toHaveAttribute("title", "Select a network");
  });

  test("a failed routers read is an ERROR with Retry, never the 'no routed network' blocked state", async ({
    page,
  }) => {
    // Telling the operator to go wire a router because a read failed would be a
    // lie — the reachability signal is simply unknown.
    // Registered AFTER the mock: Playwright matches the most recently added
    // route first, so installing this before installK8sMock would never fire.
    await installK8sMock(page);
    await page.route("**/neutron/v2.0/routers", (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: "{}" }),
    );
    await page.goto(CREATE_URL);
    await expect(page.getByRole("heading", { name: "Create Kubernetes cluster" })).toBeVisible();
    await selectTab(page, "networking", "Use an existing network");

    await expect(section(page, "networking").getByText("Couldn’t load these options")).toBeVisible();
    await expect(page.getByRole("link", { name: "Go to Routers" })).toHaveCount(0);
  });

  test("SOFT precondition — empty keypairs: picker shows empty state but submit still succeeds; keypair key is simply omitted", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, { keypairs: [] });
    await expect(section(page, "cluster").getByText("Nothing to choose from yet.")).toBeVisible();
    const name = await fillMinimalValid(page, "k8s-no-keypairs");
    await cta(page).click();
    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    await expect(toastTitle(page, "success")).toHaveText(`Kubernetes Cluster “${name}” is being created`);
    expect(ctx.calls.create[0]).not.toHaveProperty("keypair");
  });

  test("SOFT precondition — empty Cinder volume types: Boot volume type select only offers 'Default'", async ({
    page,
  }) => {
    await gotoCreate(page, { volumeTypes: [] });
    const values = await optionValues(page.getByLabel("Boot volume type"));
    expect(values).toEqual([""]);
  });

  test("Boot volume type defaults to 'General' once volume types load, still changeable, and submits it", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, {
      volumeTypes: [
        { id: "vt-ceph-rbd", name: "ceph-rbd" },
        { id: "vt-general", name: "General" },
      ],
    });
    const select = page.getByLabel("Boot volume type");
    await expect(select).toHaveValue("General");

    // Still a real, changeable select — pick a different listed type.
    await select.selectOption("ceph-rbd");
    await expect(select).toHaveValue("ceph-rbd");
    // …and back, to prove the auto-default doesn't fight a deliberate pick.
    await select.selectOption("General");

    const name = await fillMinimalValid(page, "k8s-boot-type-default");
    await cta(page).click();
    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    await expect(toastTitle(page, "success")).toHaveText(`Kubernetes Cluster “${name}” is being created`);
    expect(ctx.calls.create[0].labels).toMatchObject({ boot_volume_type: "General" });
  });

  test("Boot volume type falls back to the first listed type when no 'General' type exists", async ({
    page,
  }) => {
    await gotoCreate(page, { volumeTypes: [{ id: "vt-ceph-rbd", name: "ceph-rbd" }] });
    await expect(page.getByLabel("Boot volume type")).toHaveValue("ceph-rbd");
  });

  test("vanilla Cinder (no 'General' type; __DEFAULT__ carries is_default) never seeds the raw __DEFAULT__ token — falls through to a real listed type", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, {
      volumeTypes: [
        { id: "vt-default", name: "__DEFAULT__", isDefault: true },
        { id: "vt-ceph-rbd", name: "ceph-rbd" },
      ],
    });
    const select = page.getByLabel("Boot volume type");
    // __DEFAULT__ is filtered out of the option list (same list the seed must
    // draw from) — the seed can only ever land on a real, selectable option.
    //
    // `expect.poll`, not `expect(promise).resolves`: the latter reads the
    // options ONCE, and `gotoCreate` only waits for the heading, so the
    // assertion landed before `/cinder/v3/types` had answered and saw the bare
    // "Default" option on its own. The sibling test below survived the same
    // race only because `toHaveValue` is a locator assertion and retries.
    await expect.poll(() => optionValues(select)).toEqual(["", "ceph-rbd"]);
    await expect(select).toHaveValue("ceph-rbd");

    await fillMinimalValid(page, "k8s-vanilla-cinder");
    await cta(page).click();
    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    expect(ctx.calls.create[0].labels).toMatchObject({ boot_volume_type: "ceph-rbd" });
  });

  test("both flavor pickers offer only flavors with at least 2 vCPUs — Magnum's Kubernetes floor", async ({
    page,
  }) => {
    await gotoCreate(page);
    // mem.1vcpu.4gb is a perfectly valid Nova flavor that Magnum rejects for a
    // Kubernetes node ("does not have enough CPU to run Kubernetes. Minimum 2
    // vcpus required."), so it must not be selectable at all.
    const eligible = [FLAVOR_IDS.control, FLAVOR_IDS.worker, FLAVOR_IDS.extra];
    // `expect.poll` for the same reason as the boot-volume-type test above: a
    // one-shot read of a picker's options races the read that fills it.
    await expect.poll(() => optionValues(page.getByLabel("Control plane flavor"))).toEqual(eligible);
    await expect.poll(() => optionValues(page.getByLabel("Worker flavor"))).toEqual(eligible);
  });

  test("SOFT precondition — empty Nova flavors: both flavor pickers empty, submit still succeeds, no flavor keys sent", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page, { flavors: [] });
    await expect(section(page, "controlplane").getByText("Nothing to choose from yet.")).toBeVisible();
    await expect(section(page, "workers").getByText("Nothing to choose from yet.")).toBeVisible();
    const name = await fillMinimalValid(page, "k8s-no-flavors");
    await cta(page).click();
    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    await expect(toastTitle(page, "success")).toHaveText(`Kubernetes Cluster “${name}” is being created`);
    expect(ctx.calls.create[0]).not.toHaveProperty("flavor_id");
    expect(ctx.calls.create[0]).not.toHaveProperty("master_flavor_id");
  });
});

/* ========================================================================== *
 * PAYLOAD EDGES — deltas-only label/field shape, per control                 *
 * ========================================================================== */

test.describe("Kubernetes create — payload edge cases (mock)", () => {
  test("autoscale ON → labels.auto_scaling_enabled/min/max + merge_labels:true; worker field relabels to 'Desired count'", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    const name = await fillMinimalValid(page, "k8s-autoscale");
    await section(page, "workers").getByRole("switch", { name: "Autoscaling" }).click();
    await expect(page.getByLabel("Desired count")).toBeVisible();
    await page.getByLabel("Minimum nodes").fill("2");
    await page.getByLabel("Maximum nodes").fill("8");
    await page.getByLabel("Desired count").fill("4");

    await cta(page).click();
    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    const body = ctx.calls.create[0];
    expect(body.name).toBe(name);
    expect(body.node_count).toBe(4);
    expect(body.labels).toEqual({
      auto_scaling_enabled: "true",
      min_node_count: "2",
      max_node_count: "8",
      boot_volume_type: "ceph-rbd",
    });
    expect(body.merge_labels).toBe(true);
  });

  test("existing-network mode → fixed_network/fixed_subnet in body, NO fixed_subnet_cidr label", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await fillMinimalValid(page, "k8s-existing-net");
    await selectTab(page, "networking", "Use an existing network");
    const networkId = await page.getByLabel("Network", { exact: true }).inputValue();
    const subnetId = await page.getByLabel("Subnet").inputValue();
    expect(networkId).toBeTruthy();
    expect(subnetId).toBeTruthy();

    await cta(page).click();
    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    const body = ctx.calls.create[0];
    expect(body.fixed_network).toBe(networkId);
    expect(body.fixed_subnet).toBe(subnetId);
    expect(body.labels).toEqual({ boot_volume_type: "ceph-rbd" });
  });

  // The API floating IP is not an option: on this network model the management
  // CAPI cluster reaches a workload API only over it, so there is no switch to
  // turn off and the label that would disable it is never sent.
  test("no Public API switch; the source-range field is unconditional and no master_lb_floating_ip_enabled label is sent", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await fillMinimalValid(page, "k8s-api-always");
    await expect(section(page, "networking").getByRole("switch", { name: "Public API endpoint" })).toHaveCount(0);
    await expect(page.getByLabel("Add an allowed source range")).toBeVisible();

    await cta(page).click();
    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    const body = ctx.calls.create[0];
    expect(body.labels).toEqual({ boot_volume_type: "ceph-rbd" });
    expect(body.merge_labels).toBe(true);
  });

  test("empty CIDRs → 'Unrestricted.' warning, no CIDR label; add two chips → comma-joined label; remove one → single value", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await fillMinimalValid(page, "k8s-cidrs");
    await expect(page.getByText("Unrestricted.")).toBeVisible();

    await addCidr(page, "10.0.0.0/8");
    await addCidr(page, "192.168.0.0/16");
    await expect(page.getByText("Unrestricted.")).toHaveCount(0);

    await cta(page).click();
    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    expect((ctx.calls.create[0].labels as Record<string, string>).api_master_lb_allowed_cidrs).toBe(
      "10.0.0.0/8,192.168.0.0/16",
    );
  });

  test("removing a CIDR chip narrows the label to the remaining single value", async ({ page }) => {
    const ctx = await gotoCreate(page);
    await fillMinimalValid(page, "k8s-cidr-remove");
    await addCidr(page, "10.0.0.0/8");
    await addCidr(page, "192.168.0.0/16");
    await page.getByRole("button", { name: "Remove 10.0.0.0/8" }).click();

    await cta(page).click();
    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    expect((ctx.calls.create[0].labels as Record<string, string>).api_master_lb_allowed_cidrs).toBe(
      "192.168.0.0/16",
    );
  });

  test("Auto-healing OFF → labels.auto_healing_enabled:'false' (default ON emits nothing, proven by the happy-path zero-delta test)", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await fillMinimalValid(page, "k8s-autoheal-off");
    await section(page, "workers").getByRole("switch", { name: "Auto-healing" }).click();

    await cta(page).click();
    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    expect(ctx.calls.create[0].labels).toEqual({ auto_healing_enabled: "false", boot_volume_type: "ceph-rbd" });
  });

  test("Load balancer provider OVN → labels.octavia_provider:'ovn' (amphora default emits nothing)", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await fillMinimalValid(page, "k8s-ovn");
    await page.getByLabel("Load balancer provider").selectOption("ovn");

    await cta(page).click();
    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    expect(ctx.calls.create[0].labels).toEqual({ octavia_provider: "ovn", boot_volume_type: "ceph-rbd" });
  });

  test("Extra network selected → labels.extra_network_name is the network NAME (not id)", async ({ page }) => {
    const ctx = await gotoCreate(page);
    await fillMinimalValid(page, "k8s-extranet");
    await page.getByLabel("Extra network").selectOption({ label: "apps-net" });

    await cta(page).click();
    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    expect(ctx.calls.create[0].labels).toEqual({ extra_network_name: "apps-net", boot_volume_type: "ceph-rbd" });
  });

  test("Dedicated etcd volume ON → labels.etcd_blockdevice_size(+ volume_type when chosen)", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await fillMinimalValid(page, "k8s-etcd");
    await openAdvancedStorage(page);
    await section(page, "storage").getByRole("switch", { name: "Dedicated etcd volume" }).click();
    await page.getByLabel("etcd volume size (GB)").fill("40");
    await page.getByLabel("etcd volume type").selectOption({ label: "ceph-rbd-fast" });

    await cta(page).click();
    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    expect(ctx.calls.create[0].labels).toEqual({
      etcd_blockdevice_size: "40",
      etcd_blockdevice_volume_type: "ceph-rbd-fast",
      boot_volume_type: "ceph-rbd",
    });
  });

  test("CSI reclaim policy Retain + filesystem xfs → both labels (Delete/ext4 defaults emit nothing)", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await fillMinimalValid(page, "k8s-csi");
    await openAdvancedStorage(page);
    await page.getByLabel("Reclaim policy").selectOption("Retain");
    await page.getByLabel("Filesystem").selectOption("xfs");

    await cta(page).click();
    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    expect(ctx.calls.create[0].labels).toEqual({
      csi_cinder_reclaim_policy: "Retain",
      csi_cinder_fstype: "xfs",
      boot_volume_type: "ceph-rbd",
    });
  });

  test("non-default keypair/flavors → keypair/flavor_id/master_flavor_id present ONLY when they differ from the template's", async ({
    page,
  }) => {
    const ctx = await gotoCreate(page);
    await fillMinimalValid(page, "k8s-nondefault");
    await page.getByLabel("SSH key pair").selectOption(defaultKeypairs()[1].name);
    await page.getByLabel("Control plane flavor").selectOption(FLAVOR_IDS.extra);
    await page.getByLabel("Worker flavor").selectOption(FLAVOR_IDS.extra);

    await cta(page).click();
    await page.waitForURL(new RegExp(`${LIST_URL}$`));
    const body = ctx.calls.create[0];
    expect(body.keypair).toBe(defaultKeypairs()[1].name);
    // The body carries the flavor NAME, not the picker's UUID (CAPO resolves
    // flavors by name — a UUID never matches and the control plane never boots).
    expect(body.master_flavor_id).toBe(FLAVOR_NAMES.extra);
    expect(body.flavor_id).toBe(FLAVOR_NAMES.extra);
  });
});

/* ========================================================================== *
 * TEMPLATE RE-DEFAULT-ON-CHANGE — a Magnum-specific flow                     *
 * ========================================================================== */

function twoTemplatesFixture(): MockClusterTemplate[] {
  const base = defaultClusterTemplates();
  const newest = base.find((t) => t.uuid === TEMPLATE_IDS.v1362)!;
  const older: MockClusterTemplate = {
    uuid: TEMPLATE_IDS.v1358,
    name: "Kubernetes v1.33.8",
    hidden: false,
    flavor_id: FLAVOR_NAMES.extra,
    master_flavor_id: FLAVOR_NAMES.extra,
    keypair_id: defaultKeypairs()[1].name,
    labels: { boot_volume_size: "50", octavia_provider: "amphora", kube_tag: "v1.33.8" },
  };
  return [older, newest];
}

test.describe("Kubernetes create — template-driven re-default-on-change (mock)", () => {
  test("switching version re-defaults untouched fields (flavors/boot size/keypair) to the new template's values", async ({
    page,
  }) => {
    await gotoCreate(page, { templates: twoTemplatesFixture(), flavors: [...defaultFlavors()] });

    // Newest preselected on load.
    await expect(page.getByLabel("Kubernetes version")).toHaveValue(TEMPLATE_IDS.v1362);
    await expect(page.getByLabel("Control plane flavor")).toHaveValue(FLAVOR_IDS.control);
    await expect(page.getByLabel("Worker flavor")).toHaveValue(FLAVOR_IDS.worker);
    await expect(page.getByLabel("Boot volume size (GB)")).toHaveValue("30");
    await expect(page.getByLabel("SSH key pair")).toHaveValue(KEYPAIR_NAME);

    // Switch to the older template — untouched fields re-default.
    await page.getByLabel("Kubernetes version").selectOption(TEMPLATE_IDS.v1358);
    await expect(page.getByLabel("Control plane flavor")).toHaveValue(FLAVOR_IDS.extra);
    await expect(page.getByLabel("Worker flavor")).toHaveValue(FLAVOR_IDS.extra);
    await expect(page.getByLabel("Boot volume size (GB)")).toHaveValue("50");
    await expect(page.getByLabel("SSH key pair")).toHaveValue(defaultKeypairs()[1].name);
  });

  test("a manually-touched field STICKS across a subsequent version change; untouched fields keep re-defaulting", async ({
    page,
  }) => {
    await gotoCreate(page, { templates: twoTemplatesFixture(), flavors: [...defaultFlavors()] });

    // Touch the worker flavor only.
    await page.getByLabel("Worker flavor").selectOption(FLAVOR_IDS.worker);
    await page.getByLabel("Kubernetes version").selectOption(TEMPLATE_IDS.v1358);

    // Worker flavor stays at the user's choice...
    await expect(page.getByLabel("Worker flavor")).toHaveValue(FLAVOR_IDS.worker);
    // ...while the untouched master flavor still re-defaults to the older template's.
    await expect(page.getByLabel("Control plane flavor")).toHaveValue(FLAVOR_IDS.extra);
  });
});
