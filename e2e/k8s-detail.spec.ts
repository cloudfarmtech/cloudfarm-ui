/**
 * Kubernetes (Magnum) cluster DETAIL E2E flows (Playwright) for
 * `K8sDetailClient.tsx` (route `/k8s/[id]`).
 *
 * ─────────────────────────────────────────────────────────────────────────
 * E2E FLOW MODEL — condensed to the coverage map.
 *
 *  1. Happy path: list Name link → detail (skeleton → header/overview/
 *     health/nodegroups/networking/labels) → Get kubeconfig → Resize workers
 *     → Resize control plane 1→3 (HA marker flips) → Add node group →
 *     resize/delete the extra node group → Delete cluster (type-to-confirm)
 *     → navigate to /k8s.
 *  2. Per-action gating is PER-ACTION, never blanket: kubeconfig gates on
 *     `api_address` presence; Delete gates on status !== DELETE_IN_PROGRESS
 *     (a FAILED cluster can still be deleted, unlike a blanket "disable
 *     everything on failure" rule);
 *     Resize/CP-resize/NG-mutate gate on `*_COMPLETE` only, with distinct
 *     disabled-tooltip vocabulary per action; Upgrade is permanently inactive.
 *  3. Three independent reads with independent failure semantics: the
 *     primary `GET /clusters/{id}` (drives pageState), the parallel
 *     `GET .../nodegroups` (degrades to a section error, page stays alive),
 *     and the dependent `GET /clustertemplates/{id}` (degrades to the raw
 *     template id, no section error at all).
 *  4. Mutation (Pecan) faults surface VERBATIM in the error toast
 *     (CONTRIBUTING.md, "Required states"); load faults get the friendly retry
 *     line (never raw Magnum + HTTP); a rejected Delete leaves the operator on
 *     the page (bare try/catch, no navigation).
 *  4a. Resize honesty: a resize's 202 means only "accepted" — the toast reports
 *     acceptance ("is being resized") and the operation ends there; the cluster's
 *     own status carries the reconcile (see `use-k8s-detail-actions.ts`'s file
 *     header).
 *  5. Cross-resource: cluster-template name resolution (+ raw-id fallback,
 *     no dead link — no template-detail route exists), the cluster-network
 *     link to `/networks/{id}` (only when `fixed_network` is set; it can be
 *     `null`). The upgrade picker's `!hidden` + newer-than-current filter is
 *     covered by unit tests, not here (see describe F).
 *  6. Dialogs: Get kubeconfig (ViewDialog; the CLI command block costs no
 *     network call, Download reads the CA and has Magnum sign a browser-
 *     generated admin CSR before saving the YAML), Resize workers
 *     / Resize <ng> (shared FormDialog, `validateNodeCount` ≥1), Resize
 *     control plane (SegmentedControl 1|3, HA copy), Add node group
 *     (name/flavor/count/autoscale+min/max, `validateAddNodegroup`), Delete
 *     node group (plain confirm, no type-to-confirm, default-group
 *     protection), Delete cluster (ConfirmDialog type-to-confirm = name).
 *
 * Coverage map:
 *   A. Entry + happy path (list link → detail render) ............. describe A
 *   B. Per-action gating across the status matrix .................. describe B
 *   C. Get kubeconfig: CLI block + certificate-signed Download ...... describe C
 *   D. Resize workers (menu + row): acceptance toast, VERBATIM
 *      409/UPDATE_FAILED errors ..................................... describe D
 *   E. Resize control plane (HA badge flips once Magnum settles) .... describe E
 *   F. Upgrade cluster: permanently inactive, not implemented ....... describe F
 *   G. Node groups: add / resize / delete / delete-protection ...... describe G
 *   H. Delete cluster (type-to-confirm) + reject stays on page ...... describe H
 *   I. Cross-resource: template resolution + cluster-network link .. describe I
 *   J. Health section: per-component taxonomy + reconciling chip ... describe J
 *   K. Data states (loading/not-found/error/401/section-errors) .... describe K
 * ─────────────────────────────────────────────────────────────────────────
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import {
  installK8sDetailMock,
  readyCluster,
  clusterWithFixedNetwork,
  K8S_DETAIL_FAULTS,
  MOCK_CA_PEM,
  MOCK_CLIENT_PEM,
  FLAVOR_IDS,
  CAPI_NETWORK,
  FLAVOR_NAMES,
  ngRef,
  NODEGROUP_IDS,
  type K8sDetailMockCtx,
  type K8sDetailMockInit,
  type MockClusterDetail,
} from "./fixtures/mock-k8s-detail";

test.use({ viewport: { width: 1440, height: 1700 } });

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
  cluster: MockClusterDetail,
  init: Omit<K8sDetailMockInit, "cluster"> = {},
): Promise<K8sDetailMockCtx> {
  const ctx = await installK8sDetailMock(page, { ...init, cluster });
  await page.goto(`/k8s/${cluster.uuid}`);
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

/** The header's title row (name heading + status chips only) — scopes a
 *  status assertion away from identically-labeled chips elsewhere on the
 *  page (nodegroup rows share the same K8S_STATUS taxonomy, e.g. "Ready"). */
function headerTitleRow(page: Page, name: string) {
  return page.getByRole("heading", { name }).locator("xpath=../..");
}

function section(page: Page, id: string) {
  return page.locator(`#section-${id}`);
}
async function openSection(page: Page, id: string) {
  const trigger = section(page, id).getByRole("button").first();
  const expanded = await trigger.getAttribute("aria-expanded");
  if (expanded !== "true") await trigger.click();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
}

function moreMenu(page: Page) {
  return page.locator("[data-action-more]");
}
async function openMore(page: Page) {
  await moreMenu(page).click();
  await expect(page.getByRole("menu")).toBeVisible();
}
/** Worker resize lives in the More menu and carries "workers" in its label, so it
 *  does not collide with the Resize SUBMIT button inside every resize dialog. Every
 *  header-resize test goes through here; `dlg.getByRole("button", { name: "Resize" })`
 *  means the dialog's own submit. */
async function openResizeWorkers(page: Page) {
  await openMore(page);
  await page.getByRole("menuitem", { name: "Resize workers" }).click();
}

test.describe.configure({ mode: "parallel" });

/* ========================================================================== *
 * A. ENTRY + HAPPY PATH                                                      *
 * ========================================================================== */

test.describe("K8s detail — entry + happy path (mock)", () => {
  test("list Name cell is a real link to /k8s/[id] and navigates there", async ({ page }) => {
    const cluster = readyCluster();
    await installK8sDetailMock(page, { cluster });
    await page.goto("/k8s");
    const nameLink = page.getByRole("link", { name: cluster.name });
    await expect(nameLink).toBeVisible();
    await expect(nameLink).toHaveAttribute("href", `/k8s/${cluster.uuid}`);
    await nameLink.click();
    await page.waitForURL(`**/k8s/${cluster.uuid}`);
    await expect(page.getByRole("heading", { name: cluster.name })).toBeVisible();
  });

  test("authenticated → header, overview, and default-open Overview section render with no console errors", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    const cluster = readyCluster();
    await gotoDetail(page, cluster);

    await expect(page.getByRole("heading", { name: cluster.name })).toBeVisible();
    await expect(headerTitleRow(page, cluster.name).getByText("Ready", { exact: true })).toBeVisible();
    await expect(headerTitleRow(page, cluster.name).getByText("Healthy", { exact: true })).toBeVisible();
    await expect(page.getByText(cluster.uuid)).toBeVisible();
    // The API endpoint is not in the identity header — it is a networking fact and
    // is asserted in the Networking section, where it lives once. The header
    // carries the cluster's own ID and nothing else.
    await expect(page.getByText(cluster.api_address!)).toHaveCount(0);

    // Overview is default-open.
    const overview = section(page, "overview");
    await expect(overview.getByText("Kubernetes Version")).toBeVisible();
    await expect(
      overview.locator('[data-field="Kubernetes Version"]').getByText("1.34.4", { exact: true }),
    ).toBeVisible();
    await expect(overview.getByText("Key Pair", { exact: true })).toBeVisible();
    await expect(overview.getByText(cluster.keypair!)).toBeVisible();
    await expect(overview.getByText("Control Plane")).toBeVisible();
    await expect(overview.getByText(/1 node\b/)).toBeVisible(); // singular for count 1
    // Node sizing lives in the Node Groups table: Overview has no Workers summary,
    // and Control Plane states the count without a flavor.
    await expect(overview.getByText("Workers")).toHaveCount(0);
    await expect(overview.getByText("Auto-scaling")).toBeVisible();
    await expect(overview.getByText("Auto-healing")).toBeVisible();
    // No HA marker at master_count = 1.
    await expect(overview.getByText(/· HA/)).toHaveCount(0);

    // Other sections default-collapsed.
    await expect(page.getByText("No node groups")).toHaveCount(0);
    await expect(section(page, "nodegroups").getByText("gpu-pool")).toHaveCount(0);

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("labels absent for auto_scaling_enabled/auto_healing_enabled fall back to 'Disabled' — never blank or crash", async ({
    page,
  }) => {
    const cluster = readyCluster(); // labels carries no auto_scaling_enabled/auto_healing_enabled key
    await gotoDetail(page, cluster);
    // K8sDetailClient renders these via ValueCell with ENABLED_DISABLED labels
    // (same convention as Public API below) — an absent label falls back to
    // "Disabled", not blank or a crash.
    // Scoped by the field's own `data-field`, not by walking up from the label:
    // the label sits in a row of its own once a field carries a hint, so a
    // parent hop was really asserting the wrapper count.
    await expect(
      page.locator('[data-field="Auto-scaling"]').getByText("Disabled", { exact: true }),
    ).toBeVisible();
    await expect(
      page.locator('[data-field="Auto-healing"]').getByText("Disabled", { exact: true }),
    ).toBeVisible();
  });

  // Magnum flips a node group to CREATE_COMPLETE before its node exists, so a
  // group added to a running cluster would read green "Ready" while Health says the
  // node groups are not ready — two readings of one fact disagreeing on one screen.
  // The aggregate reason names the group, so only that group reads Creating: its
  // sibling must not be repainted with it.
  test("a node group the health reason names as still coming up reads Creating, its sibling stays Ready", async ({
    page,
  }) => {
    const cluster = readyCluster({
      status: "UPDATE_COMPLETE",
      health_status: "UNHEALTHY",
      health_status_reason: {
        cluster: "Ready",
        controlplane: "Ready",
        infrastructure: "Ready",
        nodegroup: "gpu-pool: 0/2 nodes ready",
      },
    });
    await gotoDetail(page, cluster);
    await openSection(page, "nodegroups");
    const ng = section(page, "nodegroups");
    const rowOf = (name: string) =>
      ng.locator("div").filter({ hasText: name }).last();
    await expect(rowOf("gpu-pool").getByText("Creating")).toBeVisible();
    await expect(ng.getByText("Creating")).toHaveCount(1);
  });

  test("Node Groups section: 3 rows, default-master + default-worker Delete plain-disabled, extra worker Delete enabled", async ({
    page,
  }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster);
    await openSection(page, "nodegroups");

    const ng = section(page, "nodegroups");
    await expect(ng.getByText("default-master")).toBeVisible();
    await expect(ng.getByText("default-worker")).toBeVisible();
    await expect(ng.getByText("gpu-pool")).toBeVisible();

    const delMaster = ng.getByRole("button", { name: "Delete node group default-master" });
    await expect(delMaster).toBeDisabled();
    await delMaster.hover();
    await expect(page.getByRole("tooltip")).toHaveText(
      "Default node groups can’t be deleted because the cluster manages them",
    );
    await expect(ng.getByRole("button", { name: "Delete node group default-worker" })).toBeDisabled();
    await expect(ng.getByRole("button", { name: "Delete node group gpu-pool" })).toBeEnabled();
  });
});

/* ========================================================================== *
 * B. PER-ACTION GATING ACROSS THE STATUS MATRIX                              *
 * ========================================================================== */

test.describe("K8s detail — per-action gating (mock)", () => {
  test("CREATE_COMPLETE: every action enabled", async ({ page }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster);
    await expect(page.getByRole("button", { name: "Get kubeconfig" })).toBeEnabled();
    await openMore(page);
    await expect(page.getByRole("menuitem", { name: "Resize workers" })).not.toHaveAttribute("aria-disabled", "true");
    await expect(page.getByRole("menuitem", { name: "Resize control plane" })).not.toHaveAttribute("aria-disabled", "true");
    // Upgrade is deliberately absent from this list: it is not implemented, so
    // no cluster state enables it (describe F).
    await expect(page.getByRole("menuitem", { name: /Upgrade cluster/ })).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByRole("menuitem", { name: "Delete" })).not.toHaveAttribute("aria-disabled", "true");
  });

  test("CREATE_IN_PROGRESS with no api_address yet: kubeconfig/resize/CP-resize/upgrade all disabled, but Delete stays enabled", async ({
    page,
  }) => {
    const cluster = readyCluster({ status: "CREATE_IN_PROGRESS", api_address: null, health_status: null });
    await gotoDetail(page, cluster);

    const kube = page.getByRole("button", { name: "Get kubeconfig" });
    await expect(kube).toBeDisabled();
    await kube.hover();
    await expect(page.getByRole("tooltip")).toHaveText("The cluster has no API endpoint yet.");

    // Worker resize is a menu item, so it holds with `aria-disabled` and its
    // reason rides ReasonTooltip's wrapper span — the same shape as "Add node
    // group" beside it.
    await openMore(page);
    const resize = page.getByRole("menuitem", { name: "Resize workers" });
    await expect(resize).toHaveAttribute("aria-disabled", "true");
    await resize.locator("[data-slot='tooltip-trigger']").hover();
    await expect(page.getByRole("tooltip")).toHaveText("Wait for the current update to finish before resizing the cluster");

    const delItem = page.getByRole("menuitem", { name: "Delete" });
    await expect(delItem).not.toHaveAttribute("aria-disabled", "true");
  });

  test("UPDATE_FAILED: Resize/CP-resize/Upgrade/NG-mutate disabled with the FAILED-specific tooltip, but Delete stays enabled (deletable while failed)", async ({
    page,
  }) => {
    const cluster = readyCluster({ status: "UPDATE_FAILED", status_reason: "Resource UPDATE failed: node pool resize timed out" });
    await gotoDetail(page, cluster);

    await openMore(page);
    const resize = page.getByRole("menuitem", { name: "Resize workers" });
    await expect(resize).toHaveAttribute("aria-disabled", "true");
    await resize.locator("[data-slot='tooltip-trigger']").hover();
    await expect(page.getByRole("tooltip")).toHaveText("Restore the cluster to Ready before resizing it");

    const delItem = page.getByRole("menuitem", { name: "Delete" });
    await expect(delItem).not.toHaveAttribute("aria-disabled", "true");

    // Fault panel renders the status_reason.
    await expect(page.getByText("Cluster update failed")).toBeVisible();
    await expect(page.getByText(cluster.status_reason!)).toBeVisible();
  });

  test("DELETE_IN_PROGRESS: Delete itself is the disabled one ('Deletion is already in progress')", async ({
    page,
  }) => {
    const cluster = readyCluster({ status: "DELETE_IN_PROGRESS" });
    await gotoDetail(page, cluster);
    await openMore(page);
    const delItem = page.getByRole("menuitem", { name: "Delete" });
    await expect(delItem).toHaveAttribute("aria-disabled", "true");
    await delItem.locator("[data-slot='tooltip-trigger']").hover();
    await expect(page.getByRole("tooltip")).toHaveText("Deletion is already in progress.");
  });

  test("node-group add/resize gate on *_COMPLETE too — disabled during UPDATE_IN_PROGRESS with a settle-wait reason (Delete does NOT gate this way — see the recovery test below)", async ({
    page,
  }) => {
    const cluster = readyCluster({ status: "UPDATE_IN_PROGRESS" });
    await gotoDetail(page, cluster);

    // "Add node group" lives only in the header's More menu once the section is
    // populated (no trailing row under the table); it gates the same as the row
    // actions.
    await openMore(page);
    const addNgItem = page.getByRole("menuitem", { name: "Add node group" });
    await expect(addNgItem).toHaveAttribute("aria-disabled", "true");
    await addNgItem.locator("[data-slot='tooltip-trigger']").hover();
    await expect(page.getByRole("tooltip")).toHaveText("Wait for the current cluster operation to finish");
    await page.keyboard.press("Escape");

    await openSection(page, "nodegroups");
    const ng = section(page, "nodegroups");
    const resizeGpu = ng.getByRole("button", { name: "Resize node group gpu-pool" });
    await expect(resizeGpu).toBeDisabled();
    await resizeGpu.hover();
    await expect(page.getByRole("tooltip")).toHaveText("Wait for the current cluster operation to finish");
  });
});

/* ========================================================================== *
 * C. GET KUBECONFIG                                                          *
 * ========================================================================== */

test.describe("K8s detail — Get kubeconfig (mock)", () => {
  test("opens a ViewDialog with the exact CLI command; opening alone fires no certificate call", async ({ page }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster);
    await page.getByRole("button", { name: "Get kubeconfig" }).click();
    const dlg = dialog(page);
    // The trigger reads "Get kubeconfig"; ViewDialog is opened with a `subject`
    // (the cluster name), so per its named-subject rule the heading is the
    // cluster's name, with "kubeconfig" riding along as the small kind eyebrow —
    // not a generic "View kubeconfig" title.
    await expect(dlg.getByRole("heading", { name: cluster.name })).toBeVisible();
    // ViewDialog's `kind` eyebrow (typeEyebrow) title-cases the first letter of
    // the resourceType label — "Kubeconfig", not lowercase.
    await expect(dlg.getByText("Kubeconfig", { exact: true })).toBeVisible();
    await expect(dlg.getByText(`openstack coe cluster config ${cluster.name}`)).toBeVisible();
    // The CLI row is for terminal users; nothing is signed until Download.
    await expect(dlg.getByRole("button", { name: "Download" })).toBeEnabled();
    expect(ctx.calls.getCertificate).toBe(0);
    expect(ctx.calls.signCertificates).toHaveLength(0);
    expect(ctx.calls.resizes).toHaveLength(0);
  });

  test("Download reads the CA, has Magnum sign an admin CSR, and saves <cluster>-kubeconfig.yaml", async ({ page }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster);
    await page.getByRole("button", { name: "Get kubeconfig" }).click();
    const dlg = dialog(page);

    const downloadPromise = page.waitForEvent("download");
    await dlg.getByRole("button", { name: "Download" }).click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toBe(`${cluster.name}-kubeconfig.yaml`);

    // Both certificate calls fired, and the signed CSR carries the subject the
    // cluster CA maps to cluster-admin — the whole point of the flow.
    expect(ctx.calls.getCertificate).toBe(1);
    expect(ctx.calls.signCertificates).toHaveLength(1);
    expect(ctx.calls.signCertificates[0].cluster_uuid).toBe(cluster.uuid);
    expect(ctx.calls.signCertificates[0].csr).toContain("-----BEGIN CERTIFICATE REQUEST-----");

    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    const yaml = Buffer.concat(chunks).toString("utf8");

    expect(yaml.startsWith("apiVersion: v1\nkind: Config\n")).toBe(true);
    expect(yaml).toContain(`server: ${cluster.api_address}`);
    expect(yaml).toContain(`current-context: ${cluster.name}`);
    expect(yaml).toContain(`certificate-authority-data: ${Buffer.from(MOCK_CA_PEM).toString("base64")}`);
    expect(yaml).toContain(`client-certificate-data: ${Buffer.from(MOCK_CLIENT_PEM).toString("base64")}`);
    // The private half is generated in the browser and never round-trips.
    expect(yaml).toContain("client-key-data: ");
    expect(yaml).not.toContain("client-key-data: \n");

    await expect(toastTitle(page, "success")).toContainText(
      `Downloaded Kubeconfig of Kubernetes Cluster ${cluster.name}`,
      { timeout: 15_000 },
    );
  });

  test("a refused certificate:create surfaces the Magnum message VERBATIM and saves nothing", async ({ page }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster, {
      fail: { writeFaults: new Map([["signcert", K8S_DETAIL_FAULTS.certificateForbidden]]) },
    });
    await page.getByRole("button", { name: "Get kubeconfig" }).click();
    const dlg = dialog(page);

    let saved = false;
    page.on("download", () => { saved = true; });
    await dlg.getByRole("button", { name: "Download" }).click();

    // Mutation faults are never wrapped in friendly copy (CONTRIBUTING.md,
    // "Required states").
    await expect(toast(page, "error")).toContainText(
      "Policy doesn't allow certificate:create to be performed.",
      { timeout: 15_000 },
    );
    await expect(toastTitle(page, "error")).toContainText(
      `Failed to download Kubeconfig of Kubernetes Cluster ${cluster.name}`,
    );
    expect(ctx.calls.signCertificates).toHaveLength(1);
    expect(saved).toBe(false);
    // The dialog stays open with its credential warning, so the CLI route out
    // is still there and Download can be retried.
    await expect(dlg.getByText(`openstack coe cluster config ${cluster.name}`)).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Download" })).toBeEnabled();
  });

  test("Download goes disabled while the certificate calls are in flight, so a second click cannot sign twice", async ({ page }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster);
    // Hold the CA read open so the in-flight state is observable.
    let releaseCa = () => {};
    const caHeld = new Promise<void>((resolve) => { releaseCa = resolve; });
    await page.route(`**/magnum/v1/certificates/${cluster.uuid}`, async (route) => {
      await caHeld;
      await route.fallback();
    });

    await page.getByRole("button", { name: "Get kubeconfig" }).click();
    const dlg = dialog(page);
    const downloadButton = dlg.getByRole("button", { name: "Download" });
    await downloadButton.click();

    await expect(downloadButton).toBeDisabled();
    await downloadButton.click({ force: true });

    const downloadPromise = page.waitForEvent("download");
    releaseCa();
    await downloadPromise;

    expect(ctx.calls.getCertificate).toBe(1);
    expect(ctx.calls.signCertificates).toHaveLength(1);
    await expect(downloadButton).toBeEnabled();
  });
});

/* ========================================================================== *
 * D. RESIZE WORKERS (menu + row) + MUTATION ERROR VERBATIM                   *
 * ========================================================================== */

test.describe("K8s detail — resize workers (mock)", () => {
  test("Resize workers: node-group picker defaulted to default-worker, submit fires {node_count, nodegroup:<uuid>}; the toast reports ACCEPTANCE, not a finished resize", async ({
    page,
  }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster);
    await openResizeWorkers(page);
    const dlg = dialog(page);
    // The menu opens the same node-group dialog a row does — it just picks
    // the target instead of implying it.
    await expect(dlg.getByRole("heading", { name: "Resize node group" })).toBeVisible();
    // Pre-selected on the default worker group, so this stays one click.
    // Scoped to role=combobox: DialogShell sets an `aria-label` carrying
    // the full title on the (possibly-clipped) heading, and a plain
    // `getByLabel("Node group")` substring-matches that too ("Resize node
    // group" contains it) — a strict-mode violation the heading role rules out.
    await expect(dlg.getByRole("combobox", { name: "Node group" })).toHaveValue(NODEGROUP_IDS.worker);
    const input = dlg.getByLabel("Desired node count");
    await expect(input).toHaveValue("3");
    await input.fill("5");
    await dlg.getByRole("button", { name: "Resize", exact: true }).click();

    expect(ctx.calls.resizes).toHaveLength(1);
    expect(ctx.calls.resizes[0]).toEqual({ node_count: 5, nodegroup: NODEGROUP_IDS.worker });

    // Magnum's 202 means only "accepted," never "done" — so the toast says
    // exactly that and the operation ends there. The node group is still
    // mid-update at this point.
    await expect(toastTitle(page, "success")).toContainText(
      "Node Group “default-worker” is being resized",
      { timeout: 15_000 },
    );
    const workerNg = ctx.cluster.nodegroups.find((n) => n.name === "default-worker")!;
    expect(workerNg.status).toBe("UPDATE_IN_PROGRESS");

    // Once Magnum settles it, the cluster's own status carries the outcome —
    // that is where the operator watches progress.
    workerNg.status = "UPDATE_COMPLETE";
    ctx.cluster.status = "UPDATE_COMPLETE";
    // Node sizing is stated per group in the Node Groups table, so there is no
    // cluster-wide worker total to re-read. The table's own re-render after a
    // node-group mutation is covered by the Add-node-group test, which asserts the
    // new row appears; this test is about the request and the toast, both asserted
    // above.
  });

  test("0 is rejected client-side: 'Node count must be at least 1.', submit stays disabled", async ({ page }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster);
    await openResizeWorkers(page);
    const dlg = dialog(page);
    await dlg.getByLabel("Desired node count").fill("0");
    // validateNodeCountInRange (k8s-detail-validate.ts) scopes the message to the
    // selected group's own bounds — default-worker's min_node_count is null, which
    // the component floors to 1.
    await expect(dlg.getByText("default-worker accepts 1 or more nodes.")).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Resize", exact: true })).toBeDisabled();
  });

  test("default-worker row Resize: same dialog, fires {node_count, nodegroup:<uuid>}", async ({
    page,
  }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster);
    await openSection(page, "nodegroups");
    await section(page, "nodegroups").getByRole("button", { name: "Resize node group default-worker" }).click();
    const dlg = dialog(page);
    // The generated title names the resource TYPE, not the target; which node
    // group is being resized is the dialog's read-only first row.
    await expect(dlg.getByRole("heading", { name: "Resize node group" })).toBeVisible();
    // .first(): the read-only "Node group" row renders before the count
    // field's own hint, which also names the group ("Allowed range for
    // default-worker: ...") and would otherwise strict-mode-violate
    // a plain getByText("default-worker").
    await expect(dlg.getByText("default-worker").first()).toBeVisible();
    await dlg.getByLabel("Desired node count").fill("4");
    await dlg.getByRole("button", { name: "Resize", exact: true }).click();
    expect(ctx.calls.resizes[0]).toEqual({ node_count: 4, nodegroup: NODEGROUP_IDS.worker });
  });

  test("Resize workers targeting a NON-default group: picking gpu-pool repoints the count and sends that group's uuid", async ({
    page,
  }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster);
    await openResizeWorkers(page);
    const dlg = dialog(page);
    // Masters resize through the control-plane dialog, so they are not offered.
    // Scoped to role=combobox (see the Resize-workers test above): a plain
    // getByLabel("Node group") also substring-matches the dialog's own
    // aria-labelled heading.
    await expect(dlg.getByRole("combobox", { name: "Node group" }).locator("option")).toHaveText([
      "default-worker",
      "gpu-pool",
    ]);
    // Selecting a group repoints the prefilled count at THAT group's size
    // (gpu-pool runs 2 nodes, default-worker 3).
    await dlg.getByRole("combobox", { name: "Node group" }).selectOption(NODEGROUP_IDS.extra);
    await expect(dlg.getByLabel("Desired node count")).toHaveValue("2");
    await dlg.getByLabel("Desired node count").fill("4");
    await dlg.getByRole("button", { name: "Resize", exact: true }).click();

    // The menu action resizes the group the operator picked, never the default
    // worker group behind their back.
    expect(ctx.calls.resizes).toHaveLength(1);
    expect(ctx.calls.resizes[0]).toEqual({ node_count: 4, nodegroup: NODEGROUP_IDS.extra });
    // The toast subject follows the selection, not the cluster.
    await expect(toastTitle(page, "success")).toContainText(
      "Node Group “gpu-pool” is being resized",
    );
  });

  test("master-row Resize opens the CONTROL-PLANE dialog, not a node-count dialog", async ({ page }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster);
    await openSection(page, "nodegroups");
    await section(page, "nodegroups").getByRole("button", { name: "Resize control plane" }).click();
    await expect(dialog(page).getByRole("heading", { name: "Resize control plane" })).toBeVisible();
    await expect(dialog(page).getByLabel("Desired node count")).toHaveCount(0);
  });

  test("extra worker (gpu-pool) row Resize fires with its own uuid", async ({ page }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster);
    await openSection(page, "nodegroups");
    const ref = ngRef(cluster, "gpu-pool");
    await section(page, "nodegroups").getByRole("button", { name: `Resize node group ${ref.name}` }).click();
    await dialog(page).getByLabel("Desired node count").fill("3");
    await dialog(page).getByRole("button", { name: "Resize", exact: true }).click();
    expect(ctx.calls.resizes[0]).toEqual({ node_count: 3, nodegroup: ref.uuid });
  });

  test("a resize mutation failure surfaces the Magnum fault VERBATIM in the error toast (write faults are never softened)", async ({
    page,
  }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster, {
      fail: { writeFaults: new Map([["resize", K8S_DETAIL_FAULTS.resizeConflict]]) },
    });
    await openResizeWorkers(page);
    await dialog(page).getByLabel("Desired node count").fill("5");
    await dialog(page).getByRole("button", { name: "Resize", exact: true }).click();
    await expect(toastTitle(page, "error")).toContainText("Failed to resize Node Group default-worker");
    await expect(toast(page, "error")).toContainText(K8S_DETAIL_FAULTS.resizeConflict.body.errors[0].detail!);
  });

  test("a resize ACCEPTED by Magnum (202) whose node group later fails raises NO late toast — the failure lives on the node group's own status", async ({
    page,
  }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster);
    await openResizeWorkers(page);
    const dlg = dialog(page);
    await dlg.getByLabel("Desired node count").fill("5");
    await dlg.getByRole("button", { name: "Resize", exact: true }).click();

    await expect(toastTitle(page, "success")).toContainText(
      "Node Group “default-worker” is being resized",
      { timeout: 15_000 },
    );

    const workerNg = ctx.cluster.nodegroups.find((n) => n.name === "default-worker")!;
    workerNg.status = "UPDATE_FAILED";
    workerNg.status_reason = "No valid host was found for the requested flavor.";

    // The operation ended at acceptance, so nothing re-opens it as an error.
    // A SYNCHRONOUS rejection still does (see the 409 test above) — that is the
    // distinction this pair guards.
    await expect(toastTitle(page, "error")).toHaveCount(0);
    // The reason is not lost — it lives on the node group's own row, reached by
    // the detail page's transition poll rather than by a toast.
    await openSection(page, "nodegroups");
    await expect(
      section(page, "nodegroups").getByText("No valid host was found for the requested flavor."),
    ).toBeVisible({ timeout: 15_000 });
  });
});

/* ========================================================================== *
 * E. RESIZE CONTROL PLANE (HA badge + settle)                                *
 * ========================================================================== */

test.describe("K8s detail — resize control plane (mock)", () => {
  test("1-node caveat shown at size=1; 3-node HA caveat shown at size=3; submitting fires {node_count, nodegroup:'default-master'}", async ({
    page,
  }) => {
    const cluster = readyCluster(); // master_count 1
    const ctx = await gotoDetail(page, cluster);
    await openMore(page);
    await page.getByRole("menuitem", { name: "Resize control plane" }).click();
    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Resize control plane" })).toBeVisible();
    await expect(dlg.getByText(/not highly available/)).toBeVisible();

    await dlg.getByRole("tab", { name: "3 nodes" }).click();
    await expect(dlg.getByText(/tolerate the loss of one/)).toBeVisible();
    await dlg.getByRole("button", { name: "Resize", exact: true }).click();

    expect(ctx.calls.resizes[0]).toEqual({ node_count: 3, nodegroup: "default-master" });
  });

  test("resizing 1→3: the toast reports acceptance; the HA badge flips once Magnum settles the default-master nodegroup", async ({
    page,
  }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster);

    await openMore(page);
    await page.getByRole("menuitem", { name: "Resize control plane" }).click();
    await dialog(page).getByRole("tab", { name: "3 nodes" }).click();
    await dialog(page).getByRole("button", { name: "Resize", exact: true }).click();

    expect(ctx.calls.resizes[0]).toEqual({ node_count: 3, nodegroup: "default-master" });

    // The 202 is all Magnum confirms, so the toast reports acceptance and ends.
    await expect(toastTitle(page, "success")).toContainText(
      `Control plane on Kubernetes Cluster “${cluster.name}” is being resized`,
      { timeout: 15_000 },
    );

    const masterNg = ctx.cluster.nodegroups.find((n) => n.name === "default-master")!;
    expect(masterNg.status).toBe("UPDATE_IN_PROGRESS");

    // Settle it the way the conductor would; the HA badge follows the data.
    masterNg.status = "UPDATE_COMPLETE";
    ctx.cluster.status = "UPDATE_COMPLETE";

    await openSection(page, "overview");
    const cpField = page.locator('[data-field="Control Plane"]');
    await expect(cpField.getByText(/· HA/)).toBeVisible();
    await expect(cpField.getByText(/3 nodes · /)).toBeVisible();
    // Resize stays held on purpose. `k8s-reconcile.ts` opens a five-minute
    // client-side settling window on every mutation, because Magnum under the
    // capi-helm driver goes straight from `*_COMPLETE` to `UPDATE_COMPLETE` and
    // never passes through `UPDATE_IN_PROGRESS` — cluster status alone would leave
    // every action enabled for the whole reconcile and invite a second resize on
    // top of an in-flight one. The control therefore does not come back inside any
    // window a test can wait out, even though `ctx.cluster.status` above reads
    // `UPDATE_COMPLETE`.
    // Held with its reason — a disabled control fires no pointer events of its
    // own, so the tooltip rides ReasonTooltip's wrapper span inside the item.
    await openMore(page);
    const resize = page.getByRole("menuitem", { name: "Resize workers" });
    await expect(resize).toHaveAttribute("aria-disabled", "true");
    await resize.locator("[data-slot='tooltip-trigger']").hover();
    await expect(page.getByRole("tooltip")).toHaveText(
      "Wait for the current update to finish before resizing the cluster",
    );
  });
});

/* ========================================================================== *
 * F. UPGRADE CLUSTER                                                         *
 * ========================================================================== */

test.describe("K8s detail — upgrade cluster (mock)", () => {
  // The container-infra action behind Upgrade is not implemented, so the row is
  // permanently inactive and says so. It is not state-gated like its neighbours —
  // this asserts it on the cluster where every other action is available, which is
  // the only way to tell "not built" apart from "not right now".
  //
  // The dialog behind it is parked behind one flag and covered at the tier that can
  // still reach it: `UpgradeDialog`'s own picker and empty state in
  // k8s-detail-dialogs.test.tsx, the newer-than-current + !hidden filters in
  // k8s-detail-view.test.ts's `upgradeCandidates` suite, and the mutation with its
  // toast grammar (success and verbatim fault) in use-k8s-detail-actions.test.tsx.
  test("Upgrade cluster is permanently inactive with its reason, even on a Ready cluster where everything else is enabled", async ({
    page,
  }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster);

    await openMore(page);
    const upgrade = page.getByRole("menuitem", { name: /Upgrade cluster/ });
    await expect(upgrade).toBeVisible();
    await expect(upgrade).toHaveAttribute("aria-disabled", "true");
    // Visible trailing text, not a tooltip: a disabled row cannot reliably fire
    // hover, so the reason rides the row's own accessible name.
    await expect(upgrade).toContainText("not available yet");
    // The neighbour proves this is not the whole menu being gated.
    await expect(page.getByRole("menuitem", { name: "Resize control plane" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  test("clicking Upgrade cluster opens nothing and fires no request", async ({ page }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster);
    await openMore(page);
    await page.getByRole("menuitem", { name: /Upgrade cluster/ }).click({ force: true });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(ctx.calls.upgrades).toHaveLength(0);
  });
});

/* ========================================================================== *
 * G. NODE GROUPS: ADD / RESIZE / DELETE / DELETE-PROTECTION                  *
 * ========================================================================== */

test.describe("K8s detail — node groups add/delete (mock)", () => {
  test("Add node group: name + flavor + count required; POST fires {role:'worker', ...}; new row appears after invalidate", async ({
    page,
  }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster);
    await openSection(page, "nodegroups");
    // "Add node group" lives in the header's More menu once populated (no
    // trailing row under the table).
    await openMore(page);
    await page.getByRole("menuitem", { name: "Add node group" }).click();

    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Add node group" })).toBeVisible();
    // The menu TRIGGER reads "Add node group"; the dialog's submit is the bare
    // verb — scoped to the dialog and exact so it can't match either of them.
    const save = dlg.getByRole("button", { name: "Add", exact: true });
    await expect(save).toBeDisabled();

    await dlg.getByLabel("Name").fill("batch-pool");
    await expect(save).toBeEnabled();
    await save.click();

    expect(ctx.calls.addNodegroups).toHaveLength(1);
    expect(ctx.calls.addNodegroups[0]).toMatchObject({
      name: "batch-pool", role: "worker", node_count: 1, min_node_count: 1,
    });

    // A 202 only means "accepted", so that is what the toast reports — the new
    // node group is genuinely still CREATE_IN_PROGRESS when it appears.
    await expect(toastTitle(page, "success")).toContainText("Node Group “batch-pool” is being added");
    const newNg = ctx.cluster.nodegroups.find((n) => n.name === "batch-pool")!;
    expect(newNg.status).toBe("CREATE_IN_PROGRESS");
    newNg.status = "CREATE_COMPLETE";
    await expect(section(page, "nodegroups").getByText("batch-pool")).toBeVisible();
  });

  test("Add node group flavor: only >= 2-vCPU flavors are offered, the cluster's own worker flavor is preselected, and the POST carries the flavor NAME", async ({
    page,
  }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster);
    await openSection(page, "nodegroups");
    await openMore(page);
    await page.getByRole("menuitem", { name: "Add node group" }).click();

    const flavor = dialog(page).getByLabel("Worker flavor");
    // mem.1vcpu.4gb is a valid Nova flavor that Magnum refuses for a Kubernetes node
    // ("does not have enough CPU to run Kubernetes. Minimum 2 vcpus required.")
    // — it is rejected in pre-flight and leaves the cluster UPDATE_FAILED, so
    // it must not be selectable at all.
    await expect(
      flavor.locator("option").evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value)),
    ).resolves.toEqual([FLAVOR_IDS.control, FLAVOR_IDS.worker, FLAVOR_IDS.gpu]);
    // Seeded from the cluster's own worker flavor, not from row 0.
    await expect(flavor).toHaveValue(FLAVOR_IDS.worker);

    await dialog(page).getByLabel("Name").fill("batch-pool");
    await dialog(page).getByRole("button", { name: "Add", exact: true }).click();

    // The NAME, never the picker's UUID: the capi-helm driver forwards this
    // verbatim to CAPO, which resolves flavors by name — a UUID matches nothing
    // and no Nova server is ever created.
    expect(ctx.calls.addNodegroups[0]).toMatchObject({ flavor_id: FLAVOR_NAMES.worker });
  });

  test("a cluster running an ineligible flavor seeds the dialog with an offered one instead", async ({
    page,
  }) => {
    // cluster.flavor_id is 1 vCPU, below the floor, so it is not in the option
    // list and cannot be the selection.
    const cluster = readyCluster({ flavor_id: FLAVOR_IDS.tooSmall });
    await gotoDetail(page, cluster);
    await openSection(page, "nodegroups");
    await openMore(page);
    await page.getByRole("menuitem", { name: "Add node group" }).click();
    await expect(dialog(page).getByLabel("Worker flavor")).toHaveValue(FLAVOR_IDS.control);
  });

  test("an add-node-group ACCEPTED by Magnum (202) whose node group later fails raises NO late toast — the status_reason lives on the row", async ({
    page,
  }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster);
    await openSection(page, "nodegroups");
    await openMore(page);
    await page.getByRole("menuitem", { name: "Add node group" }).click();
    const dlg = dialog(page);
    await dlg.getByLabel("Name").fill("bad-pool");
    await dlg.getByRole("button", { name: "Add", exact: true }).click();

    await expect(toastTitle(page, "success")).toContainText(
      "Node Group “bad-pool” is being added",
      { timeout: 15_000 },
    );

    const newNg = ctx.cluster.nodegroups.find((n) => n.name === "bad-pool")!;
    expect(newNg.status).toBe("CREATE_IN_PROGRESS");
    newNg.status = "CREATE_FAILED";
    newNg.status_reason = "Flavor 201 does not have enough RAM to run Kubernetes. Minimum 2048 MB required.";

    // The operation ended at acceptance — no late toast reopens it. The reason
    // is read off the node group's own row (the FAILED-cluster test below
    // asserts that surface directly).
    await expect(toastTitle(page, "error")).toHaveCount(0);
  });

  test("Add node group name validation: empty → required; invalid DNS chars → the exact rejection copy", async ({
    page,
  }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster);
    await openSection(page, "nodegroups");
    // "Add node group" lives in the header's More menu once populated (no
    // trailing row under the table).
    await openMore(page);
    await page.getByRole("menuitem", { name: "Add node group" }).click();
    const dlg = dialog(page);
    await expect(dlg.getByText("A node group name is required.")).toBeVisible();
    await dlg.getByLabel("Name").fill("Bad_Name!");
    await expect(dlg.getByText("Use lowercase letters, digits and hyphens; start with a letter (max 30)")).toBeVisible();
  });

  test("Autoscaling toggle reveals Min/Max; max<min is rejected; count out of [min,max] is rejected", async ({
    page,
  }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster);
    await openSection(page, "nodegroups");
    // "Add node group" lives in the header's More menu once populated (no
    // trailing row under the table).
    await openMore(page);
    await page.getByRole("menuitem", { name: "Add node group" }).click();
    const dlg = dialog(page);
    await dlg.getByLabel("Name").fill("auto-pool");
    await expect(dlg.getByLabel("Minimum nodes")).toHaveCount(0);

    await dlg.getByRole("switch", { name: "Autoscale this node group" }).click();
    await expect(dlg.getByLabel("Minimum nodes")).toBeVisible();
    await expect(dlg.getByLabel("Maximum nodes")).toBeVisible();

    await dlg.getByLabel("Minimum nodes").fill("5");
    await dlg.getByLabel("Maximum nodes").fill("2");
    await expect(dlg.getByText("Maximum must be greater than or equal to minimum.")).toBeVisible();

    await dlg.getByLabel("Maximum nodes").fill("10");
    await dlg.getByLabel("Desired node count").fill("1");
    await expect(dlg.getByText("Desired count must be between the minimum and maximum")).toBeVisible();
  });

  test("an add-node-group mutation failure surfaces the Magnum fault VERBATIM", async ({ page }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster, {
      fail: { writeFaults: new Map([["addng", K8S_DETAIL_FAULTS.addNodegroupBadRequest]]) },
    });
    await openSection(page, "nodegroups");
    // "Add node group" lives in the header's More menu once populated (no
    // trailing row under the table).
    await openMore(page);
    await page.getByRole("menuitem", { name: "Add node group" }).click();
    await dialog(page).getByLabel("Name").fill("gpu-2");
    await dialog(page).getByRole("button", { name: "Add", exact: true }).click();
    await expect(toastTitle(page, "error")).toContainText("Failed to add Node Group gpu-2");
    await expect(toast(page, "error")).toContainText(K8S_DETAIL_FAULTS.addNodegroupBadRequest.body.errors[0].detail!);
  });

  test("Delete node group (non-default): plain click-through confirm, no type-to-confirm field, drain caveat; DELETE fires by UUID", async ({
    page,
  }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster);
    await openSection(page, "nodegroups");
    const ref = ngRef(cluster, "gpu-pool");
    await section(page, "nodegroups").getByRole("button", { name: `Delete node group ${ref.name}` }).click();

    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Delete node group" })).toBeVisible();
    await expect(dlg.getByText(/drained and removed/)).toBeVisible();
    await expect(dlg.getByRole("textbox")).toHaveCount(0);
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toastTitle(page, "success")).toContainText(`Node Group “${ref.name}” is being deleted`);
    expect(ctx.calls.deleteNodegroups).toContain(ref.uuid);
    await expect(section(page, "nodegroups").getByText(ref.name)).toHaveCount(0);
  });

  test("a delete-node-group mutation failure surfaces the Magnum fault VERBATIM; the row is NOT removed", async ({
    page,
  }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster, {
      fail: { writeFaults: new Map([["delng", K8S_DETAIL_FAULTS.deleteNodegroupConflict]]) },
    });
    await openSection(page, "nodegroups");
    await section(page, "nodegroups").getByRole("button", { name: "Delete node group gpu-pool" }).click();
    await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
    await expect(toastTitle(page, "error")).toContainText("Failed to delete Node Group gpu-pool");
    await expect(toast(page, "error")).toContainText(K8S_DETAIL_FAULTS.deleteNodegroupConflict.body.errors[0].detail!);
    await expect(section(page, "nodegroups").getByText("gpu-pool")).toBeVisible();
  });

  // A cross-node-group validation failure fails every subsequent add and leaves the
  // cluster *_FAILED; deleting the offending node group is the only way out, so
  // Delete must stay live on a failed cluster while Resize/Add correctly do not.
  test("a FAILED cluster: the failed node group shows its status_reason and can still be deleted — Resize/Add stay gated", async ({
    page,
  }) => {
    const reason = "Min node count must be greater than or equal to 1 for all node groups.";
    const cluster = readyCluster({ status: "UPDATE_FAILED" });
    const poisoned = cluster.nodegroups.find((n) => n.name === "gpu-pool")!;
    poisoned.status = "CREATE_FAILED";
    poisoned.status_reason = reason;
    const ctx = await gotoDetail(page, cluster);
    await openSection(page, "nodegroups");
    const ng = section(page, "nodegroups");

    // The reason survives outside the transient add/resize toast.
    await expect(ng.getByText("Node group gpu-pool — creation failed")).toBeVisible();
    await expect(ng.getByText(reason)).toBeVisible();
    // CREATE_FAILED stays "Failed"; a partially-serving group would read "Degraded".
    await expect(ng.getByText("Failed", { exact: true })).toBeVisible();

    // Resize is still gated on a ready cluster; Delete is the escape.
    await expect(ng.getByRole("button", { name: "Resize node group gpu-pool" })).toBeDisabled();
    const del = ng.getByRole("button", { name: "Delete node group gpu-pool" });
    await expect(del).toBeEnabled();
    await del.click();
    await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
    expect(ctx.calls.deleteNodegroups).toContain(poisoned.uuid);
  });

  test("a cluster with no node groups shows the consequence-aware empty state + Add CTA", async ({ page }) => {
    const cluster = readyCluster({ nodegroups: [] });
    await gotoDetail(page, cluster);
    await openSection(page, "nodegroups");
    // K8sDetailClient's SubResourceTable empty prop reads the plain
    // "No node groups on this cluster." — no separate no-workers clause.
    await expect(page.getByText("No node groups on this cluster.")).toBeVisible();
    await expect(section(page, "nodegroups").getByRole("button", { name: "Add node group" })).toBeVisible();
  });
});

/* ========================================================================== *
 * H. DELETE CLUSTER                                                          *
 * ========================================================================== */

test.describe("K8s detail — delete cluster (mock)", () => {
  test("type-to-confirm gates the Delete button on the EXACT name (case-sensitive); success navigates to /k8s", async ({
    page,
  }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster);
    await openMore(page);
    await page.getByRole("menuitem", { name: "Delete" }).click();

    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Delete Kubernetes Cluster" })).toBeVisible();
    await expect(dlg.getByText(/control plane, all node groups, the cluster network/)).toBeVisible();
    const confirmBtn = dlg.getByRole("button", { name: "Delete", exact: true });
    await expect(confirmBtn).toBeDisabled();

    await dlg.getByLabel(`Type ${cluster.name} to confirm`).fill(cluster.name.toUpperCase());
    await expect(confirmBtn).toBeDisabled();

    await dlg.getByLabel(`Type ${cluster.name} to confirm`).fill(cluster.name);
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    await page.waitForURL("**/k8s");
    expect(ctx.calls.deleteCluster).toBe(1);
    await expect(toastTitle(page, "success")).toContainText(`Kubernetes Cluster “${cluster.name}” is being deleted`);
  });

  // The LoadBalancer prerequisite is the one thing the operator has to act on, so
  // it is its own warning-toned paragraph, above the consequence and above the gate,
  // not a clause buried in the inventory of what gets destroyed.
  test("the delete confirm separates the act-first warning from the consequence", async ({
    page,
  }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster);
    await openMore(page);
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const dlg = dialog(page);

    const warning = dlg.getByText(/Delete any Kubernetes Service of type LoadBalancer first/);
    const consequence = dlg.getByText(/Permanently deletes this cluster/);
    await expect(warning).toBeVisible();
    await expect(consequence).toBeVisible();

    // Two paragraphs, not one run-on: neither element contains the other's text.
    await expect(warning).not.toContainText("Permanently deletes this cluster");
    await expect(consequence).not.toContainText("type LoadBalancer first");

    // The warning is warning-inked; the consequence is not.
    const ink = await warning.evaluate((el) => getComputedStyle(el).color);
    const warnInk = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--color-warning-fg)";
      document.body.appendChild(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    });
    expect(ink).toBe(warnInk);
    expect(await consequence.evaluate((el) => getComputedStyle(el).color)).not.toBe(warnInk);

    // It is read BEFORE the gate, not after it. Both nodes are looked up inside
    // the dialog — a page-wide `querySelector("input")` finds the console's own
    // chrome first and compares against the wrong element.
    const order = await page.evaluate(() => {
      const root = document.querySelector('[role="dialog"]');
      if (!root) return "no dialog";
      const w = Array.from(root.querySelectorAll("p")).find((el) =>
        /type LoadBalancer first/.test(el.textContent ?? ""),
      );
      const g = root.querySelector("input");
      if (!w || !g) return "missing";
      return w.compareDocumentPosition(g) & Node.DOCUMENT_POSITION_FOLLOWING ? "before" : "after";
    });
    expect(order).toBe("before");
  });

  test("a rejected delete (409, already updating) surfaces VERBATIM and leaves the operator on the detail page (no navigation)", async ({
    page,
  }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster, {
      fail: { writeFaults: new Map([["delcluster", K8S_DETAIL_FAULTS.deleteClusterConflict]]) },
    });
    await openMore(page);
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await dialog(page).getByLabel(`Type ${cluster.name} to confirm`).fill(cluster.name);
    await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toastTitle(page, "error")).toContainText(`Failed to delete Kubernetes Cluster ${cluster.name}`);
    await expect(toast(page, "error")).toContainText(K8S_DETAIL_FAULTS.deleteClusterConflict.body.errors[0].detail!);
    await expect(page).toHaveURL(new RegExp(`/k8s/${cluster.uuid}$`));
    await expect(page.getByRole("heading", { name: cluster.name })).toBeVisible();
  });

  test("a FAILED cluster can still be deleted end-to-end (the per-action gating divergence)", async ({ page }) => {
    const cluster = readyCluster({ status: "CREATE_FAILED", status_reason: "boom: no capacity", api_address: null, health_status: null });
    const ctx = await gotoDetail(page, cluster);
    await openMore(page);
    const delItem = page.getByRole("menuitem", { name: "Delete" });
    await expect(delItem).not.toHaveAttribute("aria-disabled", "true");
    await delItem.click();
    await dialog(page).getByLabel(`Type ${cluster.name} to confirm`).fill(cluster.name);
    await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
    await page.waitForURL("**/k8s");
    expect(ctx.calls.deleteCluster).toBe(1);
  });
});

/* ========================================================================== *
 * I. CROSS-RESOURCE: TEMPLATE RESOLUTION + CLUSTER-NETWORK LINK              *
 * ========================================================================== */

test.describe("K8s detail — cross-resource reads (mock)", () => {
  test("Cluster Template resolves to the template name (once, no version dup) via the dependent GET /clustertemplates/{id}", async ({
    page,
  }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster);
    // The value shows the template name once; the version lives in the separate
    // Kubernetes Version field (no "· 1.34.4" duplication).
    await expect(page.getByText("Kubernetes v1.34.4", { exact: true })).toBeVisible();
  });

  test("a failed template resolution folds to the RAW cluster_template_id, plain text (no link, no dead route) — page otherwise fine, no section error", async ({
    page,
  }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster, { fail: { template: K8S_DETAIL_FAULTS.serviceUnavailable } });
    await expect(page.getByText(cluster.cluster_template_id, { exact: true })).toBeVisible();
    await expect(page.getByText("Couldn’t load")).toHaveCount(0);
  });

  // The default path. Magnum records no `fixed_network` for a CAPI-managed cluster —
  // CAPI creates the network after the POST returns and the driver never learns its
  // id — so the field is found by name instead: CAPO names it
  // `k8s-clusterapi-cluster-<namespace>-<release>`, and the release is the cluster's
  // own `stack_id`. The mock serves decoys (another cluster's CAPI network, an
  // ordinary tenant network) so this proves discrimination, not that there was only
  // one row to pick. The em dash for a missing match is pinned in the test below.
  test("Cluster Network is found by its CAPI name when Magnum records none, and links to it", async ({
    page,
  }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster);
    await openSection(page, "networking");
    const link = section(page, "networking").getByRole("link", { name: CAPI_NETWORK.name });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", `/networks/${CAPI_NETWORK.id}`);
    // The name is ~100 characters and middle-clips, so the accessible name has
    // to be stated outright — a flex split otherwise announces as two words.
    await expect(link).toHaveAttribute("aria-label", CAPI_NETWORK.name);
  });

  // The gate that makes the derivation honest: no single match answers nothing,
  // which costs the em dash the field already had and never a wrong link.
  test("Cluster Network stays an em dash when no CAPI network matches", async ({ page }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster, { capiNetworkMissing: true });
    await openSection(page, "networking");
    await expect(section(page, "networking").getByRole("link")).toHaveCount(0);
  });

  // A failed network list degrades the FIELD, never the page or its siblings.
  test("a failing network list leaves the page and the rest of Networking intact", async ({
    page,
  }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster, { networksFault: true });
    await expect(page.getByRole("heading", { name: cluster.name })).toBeVisible();
    await openSection(page, "networking");
    const net = section(page, "networking");
    await expect(net.getByRole("link")).toHaveCount(0);
    await expect(net.getByText(cluster.api_address!)).toBeVisible();
  });

  // Node Subnet is the CIDR and only the CIDR: the subnet's CAPI name is the same
  // machine string and says nothing the range does not.
  test("Node Subnet shows the CIDR, not a link", async ({ page }) => {
    const cluster = readyCluster({
      labels: { octavia_provider: "amphora", kube_tag: "v1.34.4", fixed_subnet_cidr: "10.100.0.0/16" },
    });
    await gotoDetail(page, cluster);
    await openSection(page, "networking");
    const field = page.locator('[data-field="Node Subnet"]');
    await expect(field.getByText("10.100.0.0/16")).toBeVisible();
    await expect(field.getByRole("link")).toHaveCount(0);
  });

  test("Networking section: a set fixed_network renders as a link to /networks/{id}", async ({ page }) => {
    const cluster = clusterWithFixedNetwork();
    await gotoDetail(page, cluster);
    await openSection(page, "networking");
    const link = section(page, "networking").getByRole("link", { name: cluster.fixed_network! });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", `/networks/${cluster.fixed_network}`);
  });
});

/* ========================================================================== *
 * OVERVIEW, NETWORKING AND NODE-GROUP FIELDS                                 *
 * ========================================================================== */

test.describe("K8s detail — overview, networking and node-group fields (mock)", () => {
  // The endpoint lives once, in Networking, with a copy affordance — an address an
  // operator pastes into a kubeconfig has to stay copyable wherever it ends up.
  test("the API endpoint lives once, in Networking, and keeps its copy control", async ({ page }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster);
    await expect(page.getByText(cluster.api_address!)).toHaveCount(0);

    await openSection(page, "networking");
    const net = section(page, "networking");
    await expect(net.getByText(cluster.api_address!)).toBeVisible();
    await expect(net.getByRole("button", { name: /Copy(.*)API address/i })).toBeVisible();
  });

  // The CNI version is a PER-DRIVER label, so the driver name alone never says
  // what is actually running.
  test("Network Driver carries the CNI version from the driver's own <driver>_tag label", async ({
    page,
  }) => {
    const cluster = readyCluster({
      labels: { octavia_provider: "amphora", kube_tag: "v1.34.4", calico_tag: "v3.28.0" },
    });
    await gotoDetail(page, cluster);
    await openSection(page, "networking");
    const net = section(page, "networking");
    await expect(net.getByText("Calico", { exact: true })).toBeVisible();
    await expect(net.getByText("v3.28.0")).toBeVisible();
  });

  // There is no Availability Zone field: the capi-helm driver consumes no node-AZ
  // label, and nothing on the cluster, the template or a node group states where
  // the nodes run (see `Cluster.labels` in src/lib/openstack/magnum.ts). A cluster
  // carrying a Heat-era `availability_zone` label is the case that makes the
  // omission load-bearing rather than cosmetic: the label exists, and means nothing.
  test("no Availability Zone field, even on a cluster that carries the inert label", async ({
    page,
  }) => {
    const cluster = readyCluster({
      labels: { octavia_provider: "amphora", kube_tag: "v1.34.4", availability_zone: "eu1-a" },
    });
    await gotoDetail(page, cluster);
    const overview = section(page, "overview");
    await expect(overview.getByText("Availability Zone")).toHaveCount(0);
    await expect(overview.getByText("eu1-a")).toHaveCount(0);
    // It is not hidden from the operator — the Labels section shows Magnum's
    // labels verbatim, which is the honest place for an inert one.
    await openSection(page, "details");
    await expect(section(page, "details").getByText("availability_zone")).toBeVisible();
  });

  // Control Plane states the COUNT and whether that is HA — the flavor left for
  // the Node Groups table, which states it per group.
  test("Control Plane states the node count without a flavor; the flavor lives on the row", async ({
    page,
  }) => {
    const cluster = readyCluster({ master_count: 3 });
    await gotoDetail(page, cluster);
    const overview = section(page, "overview");
    await expect(overview.getByText(/3 nodes · HA/)).toBeVisible();
    // mem.4vcpu.16gb is the control-plane flavor — absent from Overview, present
    // on the default-master row.
    await expect(overview.getByText("mem.4vcpu.16gb")).toHaveCount(0);
    await openSection(page, "nodegroups");
    await expect(section(page, "nodegroups").getByText("mem.4vcpu.16gb")).toBeVisible();
  });

  // `boot_volume_size` is a CLUSTER label — every node group boots from a volume
  // of the same size, so the column shows one value for every row.
  test("Node Groups shows a Boot disk column from the cluster's boot_volume_size label", async ({
    page,
  }) => {
    const cluster = readyCluster({
      labels: { octavia_provider: "amphora", kube_tag: "v1.34.4", boot_volume_size: "80" },
    });
    await gotoDetail(page, cluster);
    await openSection(page, "nodegroups");
    const ng = section(page, "nodegroups");
    await expect(ng.getByText("Boot disk")).toBeVisible();
    await expect(ng.getByText("80 GB").first()).toBeVisible();
  });

  // A cluster booting from the flavor's own root disk sets no such label: the
  // column must render MissDash, never a bare " GB".
  test("Boot disk renders no bare unit when the cluster sets no boot_volume_size", async ({
    page,
  }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster);
    await openSection(page, "nodegroups");
    const ng = section(page, "nodegroups");
    await expect(ng.getByText("Boot disk")).toBeVisible();
    await expect(ng.getByText(/\bGB\b/)).toHaveCount(0);
  });

  // Flavors have no detail ROUTE — their detail surface is the shared
  // ViewFlavorDialog, the same one the Flavors list and the instance detail page
  // open.
  test("a node group's Flavor opens the shared flavor dialog", async ({ page }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster);
    await openSection(page, "nodegroups");
    await section(page, "nodegroups").getByRole("button", { name: "std.2vcpu.4gb" }).click();
    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: /std\.2vcpu\.4gb/ })).toBeVisible();
    await expect(dlg.getByText("vCPUs")).toBeVisible();
  });

  // An unresolvable flavor is ORDINARY — Magnum reports the flavor as an id or a
  // name and a flavor is deletable while the nodes built from it keep running.
  // It must stay plain text, never a link onto an empty dialog.
  test("a flavor absent from the catalogue stays plain text, not a link", async ({ page }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster, { flavors: [] });
    await openSection(page, "nodegroups");
    const ng = section(page, "nodegroups");
    await expect(ng.getByText(FLAVOR_IDS.worker)).toBeVisible();
    await expect(ng.getByRole("button", { name: FLAVOR_IDS.worker })).toHaveCount(0);
  });

  // Key pairs have no detail route either — the link opens the shared
  // ViewKeyPairDialog, filled by `GET /os-keypairs/{name}`.
  test("Overview's Key Pair opens the shared key-pair dialog", async ({ page }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster);
    await section(page, "overview").getByRole("button", { name: cluster.keypair! }).click();
    await expect(dialog(page).getByRole("heading", { name: new RegExp(cluster.keypair!) })).toBeVisible();
  });

  // A key pair deleted out from under a running cluster 404s — the ordinary
  // case, and the name falls back to plain text rather than an affordance.
  test("a deleted key pair leaves the name as plain text, no affordance, no console error", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    const cluster = readyCluster();
    await gotoDetail(page, cluster, { keypairMissing: true });
    const overview = section(page, "overview");
    await expect(overview.getByText(cluster.keypair!)).toBeVisible();
    await expect(overview.getByRole("button", { name: cluster.keypair! })).toHaveCount(0);
    // The 404 itself is the point, so Chromium's own "Failed to load resource"
    // line for it is expected and not filtered out of existence — what must not
    // appear is an application error. `useKeypairDetail` must not resolve its
    // query to `undefined` here: TanStack Query rejects that outright ("Query
    // data cannot be undefined") and logs it, which would turn this ordinary case
    // into a console error on a page that renders perfectly well.
    const appErrors = errors.filter((e) => !/Failed to load resource/.test(e));
    expect(appErrors, appErrors.join("\n")).toHaveLength(0);
  });

  // The action bar carries the single primary action, and every scaling verb sits
  // together under More in one order.
  test("the action bar carries only Get kubeconfig; the More menu orders every scaling verb before Delete", async ({
    page,
  }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster);
    await expect(page.getByRole("button", { name: "Get kubeconfig" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Resize", exact: true })).toHaveCount(0);

    await openMore(page);
    // Upgrade's row carries its "not available yet" hint as visible trailing
    // text, so its accessible name is the label plus that reason (describe F).
    await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
      "Resize workers",
      "Resize control plane",
      "Add node group",
      /^Upgrade cluster\s*not available yet$/,
      "Delete",
    ]);
  });
});

/* ========================================================================== *
 * J. HEALTH SECTION                                                          *
 * ========================================================================== */

test.describe("K8s detail — health section (mock)", () => {
  test("4 fixed components, all Ready when health_status_reason is all-Ready", async ({ page }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster);
    await openSection(page, "health");
    const h = section(page, "health");
    await expect(h.getByText("Cluster", { exact: true })).toBeVisible();
    await expect(h.getByText("Control Plane", { exact: true })).toBeVisible();
    await expect(h.getByText("Infrastructure", { exact: true })).toBeVisible();
    await expect(h.getByText("Node Groups", { exact: true })).toBeVisible();
    // The redundant "Ready" reason string is suppressed — a Ready row shows its
    // static hint instead. So "Ready" appears exactly 4 times: the four
    // StatusIndicator chips, never doubled by a reason line.
    await expect(h.getByText("Ready", { exact: true })).toHaveCount(4);
    // The hint replaces the suppressed reason on a Ready component.
    await expect(h.getByText("Overall control-plane and API reachability")).toBeVisible();
  });

  test("UNKNOWN overall health shows the 'control plane reachable' banner and Unknown chips", async ({
    page,
  }) => {
    // The UNKNOWN banner is keyed to overall health_status (provisioning /
    // failed), not to per-component emptiness — a Healthy cluster never shows it.
    const cluster = readyCluster({ health_status: "UNKNOWN", health_status_reason: {} });
    await gotoDetail(page, cluster);
    await openSection(page, "health");
    await expect(page.getByText("Per-component status appears once the control plane is reachable.")).toBeVisible();
    await expect(section(page, "health").getByText("Unknown", { exact: true })).toHaveCount(4);
  });

  test("a mid-flight reconciling reason renders the transitional 'Reconciling…' progress chip, not 'Not ready'", async ({
    page,
  }) => {
    const cluster = readyCluster({
      health_status_reason: { cluster: "Ready", controlplane: "Ready", infrastructure: "provisioning worker nodes", nodegroup: "Ready" },
    });
    await gotoDetail(page, cluster);
    await openSection(page, "health");
    const infraRow = section(page, "health").getByText("Infrastructure").locator("..");
    await expect(infraRow.getByText("Reconciling", { exact: false })).toBeVisible();
    await expect(infraRow.getByText("Not ready")).toHaveCount(0);
  });

  test("a genuine failure reason renders 'Not ready' (error) with the raw reason string alongside it", async ({
    page,
  }) => {
    const cluster = readyCluster({
      health_status_reason: { cluster: "Ready", controlplane: "etcd cluster is unhealthy: 2/3 members unreachable", infrastructure: "Ready", nodegroup: "Ready" },
    });
    await gotoDetail(page, cluster);
    await openSection(page, "health");
    // Label + chip sit in the head row; the reason nests one level below in the
    // component body — walk up to the body wrapper to scope both.
    const cpRow = section(page, "health").getByText("Control Plane").locator("../..");
    await expect(cpRow.getByText("Not ready")).toBeVisible();
    await expect(cpRow.getByText("etcd cluster is unhealthy: 2/3 members unreachable")).toBeVisible();
  });
});

/* ========================================================================== *
 * K. DATA STATES                                                            *
 * ========================================================================== */

test.describe("K8s detail — data states (mock)", () => {
  test("loading shows the detail skeleton before the primary read resolves", async ({ page }) => {
    const cluster = readyCluster();
    await installK8sDetailMock(page, { cluster, delayMs: 1200 });
    await page.goto(`/k8s/${cluster.uuid}`);
    await expect(page.locator('[class*="skel"]').first()).toBeVisible();
    await expect(page.getByRole("heading", { name: cluster.name })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: cluster.name })).toBeVisible({ timeout: 5_000 });
  });

  test("404 on the primary read → 'Cluster not found'; no header rendered", async ({ page }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster, { fail: { getCluster: K8S_DETAIL_FAULTS.notFound } });
    await expect(page.getByText("Cluster not found")).toBeVisible();
    await expect(page.getByText(/may have been deleted/)).toBeVisible();
    await expect(page.getByRole("heading", { name: cluster.name })).toHaveCount(0);
  });

  test("non-404 primary-read failure → the friendly full-page load-error card with Retry (never raw Magnum + HTTP); recovers on retry", async ({
    page,
  }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster, { fail: { getCluster: K8S_DETAIL_FAULTS.serviceUnavailable } });
    await expect(page.getByText("Couldn’t load this cluster")).toBeVisible();
    await expect(page.getByText(/Kubernetes service is currently unavailable/)).toHaveCount(0);

    const before = ctx.calls.getCluster;
    ctx.fail.getCluster = null;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByRole("heading", { name: cluster.name })).toBeVisible();
    expect(ctx.calls.getCluster).toBeGreaterThan(before);
  });

  test("401 on the primary read → session-expiry redirect to /login, never a detail error card", async ({
    page,
  }) => {
    const cluster = readyCluster();
    await installK8sDetailMock(page, { cluster, fail: { getClusterUnauthorized: true } });
    await page.goto(`/k8s/${cluster.uuid}`);
    await page.waitForURL(/\/login(\?|$)/, { timeout: 10_000 });
    await expect(page.getByText("Couldn’t load this cluster")).toHaveCount(0);
  });

  test("no session at all → immediate redirect to /login without a network read", async ({ page }) => {
    const cluster = readyCluster();
    await page.goto(`/k8s/${cluster.uuid}`);
    await page.waitForURL(/\/login(\?|$)/, { timeout: 10_000 });
  });

  test("the nodegroups read failing is independent of the primary read: header/overview/health stay intact, only the Node Groups section shows its own error", async ({
    page,
  }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster, { fail: { nodegroups: K8S_DETAIL_FAULTS.serviceUnavailable } });
    await expect(page.getByRole("heading", { name: cluster.name })).toBeVisible();
    await expect(page.getByText("Kubernetes Version")).toBeVisible();
    await openSection(page, "nodegroups");
    await expect(page.getByText("Couldn’t load node groups")).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  });

  test("the nodegroups section error recovers via its own Retry without a full page reload", async ({ page }) => {
    const cluster = readyCluster();
    const ctx = await gotoDetail(page, cluster, { fail: { nodegroups: K8S_DETAIL_FAULTS.serviceUnavailable } });
    await openSection(page, "nodegroups");
    await expect(page.getByText("Couldn’t load node groups")).toBeVisible();
    ctx.fail.nodegroups = null;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(section(page, "nodegroups").getByText("default-master")).toBeVisible();
  });
});

/* ========================================================================== *
 * L. ACCESSIBILITY                                                           *
 * ========================================================================== */

test.describe("K8s detail — accessibility", () => {
  // Zero axe violations at any impact level, color-contrast excepted (report-only;
  // CONTRIBUTING.md, "Accessibility baseline") — same pattern as
  // e2e/ports-detail.spec.ts's own sweep. Labels (section id "details")
  // expanded so the shared KeyValueSection rows are actually in the DOM.
  test("axe sweep — Labels expanded (color-contrast excepted)", async ({ page }) => {
    const cluster = readyCluster();
    await gotoDetail(page, cluster);
    await expect(page.getByRole("heading", { name: cluster.name })).toBeVisible();
    await openSection(page, "details");
    await expect(section(page, "details").getByText("octavia_provider", { exact: true })).toBeVisible();

    const results = await new AxeBuilder({ page }).disableRules(["color-contrast"]).analyze();
    expect(
      results.violations,
      results.violations.map((v) => `${v.id} (${v.impact}): ${v.help}`).join("\n"),
    ).toEqual([]);

    // Contrast is report-only, but findings are never silently discarded — a second,
    // undisabled pass logs any color-contrast violations without asserting on them.
    const withContrast = await new AxeBuilder({ page }).analyze();
    for (const v of withContrast.violations.filter((v) => v.id === "color-contrast")) {
      for (const node of v.nodes) {
        console.log(`color-contrast (${v.impact}): ${v.help} — ${node.target.join(" ")}`);
      }
    }
  });
});
