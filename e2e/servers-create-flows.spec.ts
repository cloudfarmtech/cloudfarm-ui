/**
 * Instance create (`/servers/new`) E2E flows (Playwright) for flavor grouping, the
 * network/port attach modes, the security-group TransferList, floating-IP gating,
 * the summary and the provisioning flow. The broad picker/state coverage lives in
 * servers-create.spec.ts.
 *
 * Behaviors under test:
 *   1. Flavor grouping — flavor_families + matching extra_specs → category
 *      option-groups in the Combobox; empty families → flat "Flavors" group.
 *   2. Network attach list — one flat list, each card tagged "Project network" /
 *      "Shared network" (no group-header split); pure-external nets are absent
 *      from attach (FIP step only).
 *   3. Port attach-mode — only unbound ports offered; rows show
 *      `subnet (cidr) · fixed-IP` incl. the 0-IP and multi-IP cases; the SG
 *      section explains "from the selected port" and hides the TransferList.
 *   4. Security-group TransferList (non-port mode) — move Available↔Attached,
 *      controlled value + count badges update.
 *   5. FIP gating — disabled with no network/port and in attach-mode None;
 *      enabled after a network is selected; label is exactly "Assign a floating IP".
 *   6. Summary correctness — auth row is always Key pair (there is no Root
 *      password mode); Source row is the simplified "name · size GB".
 *   7. Provisioning flow — Creating → Active → Assigning floating IP → Done;
 *      FIP partial-failure kept-instance (Retry / Skip); batch (max>1) X-of-Y.
 *
 * All flows run against the intercepted mock (installCreateMock). The live skyline
 * smoke is read-only and lives in a separate file; no live create runs here.
 *
 * Selectors prefer accessible roles / labels / visible copy.
 */

import { test, expect, type Page } from "@playwright/test";

import { seedSession, singleProjectSession } from "./fixtures/mock-overview";
import {
  installCreateMock,
  MOCK_FIP_ADDRESS,
  MOCK_RESERVATION_ID,
  CREATE_FLAVOR_FAMILIES,
  CATEGORIZED_FLAVORS,
  CREATE_NETWORKS,
  CREATE_PORTS,
  type CreateMockCtx,
  type CreateMockInit,
} from "./fixtures/mock-create";

/* ─────────────────────────────── helpers ───────────────────────────────── */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

/* Tracked operation-notification (sonner) toast hooks. Submit navigates away and a
 * background toast (single → ACTIVE; chained FIP; batch info) reports readiness.
 * Full lifecycle: operation-notifications.spec.ts. */
function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}

async function gotoCreate(
  page: Page,
  init: CreateMockInit = {},
): Promise<CreateMockCtx> {
  await seedSession(page, singleProjectSession);
  const ctx = await installCreateMock(page, init);
  await page.goto("/servers/new");
  await expect(
    page.getByRole("heading", { level: 1, name: "Create Instance" }),
  ).toBeVisible();
  return ctx;
}

/**
 * The Flavor combobox — its value is the selected flavor's name and specs.
 *
 * The combobox's own closed value reads `<name> — N vCPU · N GB · N GB` and there is
 * no spec line under the picker, so the field's value is what names the selection.
 */
function flavorField(page: Page) {
  return page.getByRole("combobox", { name: "Flavor" });
}

/** Wait for the flavor + network pickers to resolve to real data. */
async function waitForPickersReady(page: Page, firstFlavor = "m1.large") {
  await expect(flavorField(page)).toHaveValue(
    new RegExp(firstFlavor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    { timeout: 8000 },
  );
  await expect(
    page.getByRole("checkbox", { name: "private" }).first(),
  ).toBeVisible({ timeout: 8000 });
}

/** Select the "private" project network (outer SelectableCard div). */
async function selectPrivateNetwork(page: Page) {
  await page.getByRole("checkbox", { name: "private" }).first().click();
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 1 — Flavor grouping (flavor_families)
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("flavor grouping", () => {
  test("categories present → Combobox renders category option-groups + Other", async ({
    page,
  }) => {
    await gotoCreate(page, {
      flavors: CATEGORIZED_FLAVORS,
      flavorFamilies: CREATE_FLAVOR_FAMILIES,
    });
    // Flavor loads — the field's value carries the first categorized flavor.
    await expect(flavorField(page)).toHaveValue(/m1\.large/, { timeout: 8000 });

    // Open the flavor Combobox.
    await page.getByPlaceholder("Search flavors by name…").click();
    const listbox = page.getByRole("listbox");
    await expect(listbox).toBeVisible();

    // Category group headers derived from each flavor's :category extra_spec.
    await expect(listbox.getByText("General purpose", { exact: true })).toBeVisible();
    await expect(listbox.getByText("Compute optimized", { exact: true })).toBeVisible();
    await expect(listbox.getByText("Memory optimized", { exact: true })).toBeVisible();
    // The uncategorized flavor (c1.bfv, no :category spec) lands in "Other".
    await expect(listbox.getByText("Other", { exact: true })).toBeVisible();

    // The flat fallback label must NOT appear when categories are active.
    await expect(listbox.getByText("Flavors", { exact: true })).toHaveCount(0);

    // Each categorized flavor is selectable in its group.
    await expect(listbox.getByText(/c2\.xlarge/)).toBeVisible();
    await expect(listbox.getByText(/r2\.xlarge/)).toBeVisible();
  });

  test("empty families → degrades to a single flat 'Flavors' group", async ({ page }) => {
    // Default flavorFamilies is [] → flat fallback even though flavors carry specs.
    await gotoCreate(page, { flavors: CATEGORIZED_FLAVORS, flavorFamilies: [] });
    await expect(flavorField(page)).toHaveValue(/m1\.large/, { timeout: 8000 });

    await page.getByPlaceholder("Search flavors by name…").click();
    const listbox = page.getByRole("listbox");
    await expect(listbox).toBeVisible();

    // ONE flat group labelled "Flavors"; no category headers.
    await expect(listbox.getByText("Flavors", { exact: true })).toBeVisible();
    await expect(listbox.getByText("Compute optimized", { exact: true })).toHaveCount(0);
    await expect(listbox.getByText("Memory optimized", { exact: true })).toHaveCount(0);
    // All flavors still listed in the single group.
    await expect(listbox.getByText(/c2\.xlarge/)).toBeVisible();
    await expect(listbox.getByText(/c1\.bfv/)).toBeVisible();
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * 2 — Network attach list
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("network attach list", () => {
  test("project + shared networks attachable, each tagged by category; pure-external absent from attach", async ({
    page,
  }) => {
    await gotoCreate(page, { networks: CREATE_NETWORKS });
    await waitForPickersReady(page);

    // Networks render as one flat list (no group-header split); each card
    // carries its own category as its description.
    await expect(page.getByText("Project network", { exact: true })).toBeVisible();
    await expect(page.getByText("Shared network", { exact: true })).toBeVisible();

    // Project net + shared net are attachable cards.
    await expect(page.getByRole("checkbox", { name: "private" }).first()).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "shared-pool" }).first()).toBeVisible();

    // The pure-external net (router:external && !shared) is NOT an attach card.
    await expect(page.getByRole("checkbox", { name: "public-ext" })).toHaveCount(0);

    // …but it IS offered as the FIP external network once FIP is enabled.
    // FIP is opt-in (defaults OFF) — the external-network picker only reveals
    // once it's checked.
    await selectPrivateNetwork(page);
    await page.getByRole("checkbox", { name: "Assign a floating IP" }).click();
    await expect(
      page.locator("option").filter({ hasText: "public-ext" }),
    ).toHaveCount(1, { timeout: 5000 });
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * 3 — Port attach-mode
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("port attach-mode", () => {
  test("only unbound ports; rows show subnet (cidr) · fixed-IP for 1/0/N-IP cases", async ({
    page,
  }) => {
    await gotoCreate(page, { ports: CREATE_PORTS });
    await waitForPickersReady(page);

    await page.getByRole("tab", { name: "Port", exact: true }).click();

    const group = page.getByRole("radiogroup", { name: "Port" });
    await expect(group).toBeVisible();

    // Unbound ports are offered as single-select radios…
    await expect(group.getByRole("radio", { name: "port-single" })).toBeVisible();
    await expect(group.getByRole("radio", { name: "port-multi" })).toBeVisible();
    await expect(group.getByRole("radio", { name: "port-noip" })).toBeVisible();
    // …the BOUND port (device_id set) is filtered out.
    await expect(group.getByRole("radio", { name: "port-bound" })).toHaveCount(0);

    // Row descriptions: subnet (cidr) · fixed-IP, with the 1/0/N-IP variants.
    await expect(
      group.getByText("private-subnet (10.0.0.0/24) · 10.0.0.42", { exact: false }),
    ).toBeVisible();
    await expect(
      group.getByText("10.0.0.7 +1 more", { exact: false }),
    ).toBeVisible();
    await expect(group.getByText("no fixed IP", { exact: false })).toBeVisible();

    // Ethernet glyph renders inside each port row.
    expect(await group.locator("svg").count()).toBeGreaterThan(0);
  });

  test("port mode: SG section explains 'from the selected port' and hides the TransferList", async ({
    page,
  }) => {
    await gotoCreate(page, { ports: CREATE_PORTS });
    await waitForPickersReady(page);

    // Network mode: the TransferList helper is present.
    await expect(
      page.getByText("Click a group to move it between columns", { exact: false }),
    ).toBeVisible({ timeout: 8000 });

    await page.getByRole("tab", { name: "Port", exact: true }).click();

    // Port mode: the SG explanation note appears…
    await expect(
      page.getByText("Security groups come from the selected port", { exact: false }),
    ).toBeVisible();
    // …and the TransferList is gone.
    await expect(
      page.getByText("Click a group to move it between columns", { exact: false }),
    ).toHaveCount(0);
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * 4 — Security-group TransferList (non-port mode)
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("security-group TransferList", () => {
  test("move Available↔Attached updates the controlled value + count badges", async ({
    page,
  }) => {
    await gotoCreate(page);
    await waitForPickersReady(page);

    const sg = page.locator("#grp-security");
    const summary = page.locator("#grp-summary");

    // TransferList rows are real <button>s carrying aria-pressed; this excludes
    // the accordion trigger (aria-expanded, no aria-pressed) whose
    // subtitle starts echoing the SG name once it is attached.
    const webRules = sg.locator("button[aria-pressed]").filter({ hasText: "web-rules" });

    // Available column starts with default + web-rules; Attached empty.
    await expect(webRules).toBeVisible({ timeout: 8000 });
    await expect(webRules).toHaveAttribute("aria-pressed", "false");
    // Count badges: Available 2 / Attached 0.
    await expect(sg.getByText("2", { exact: true })).toHaveCount(1);
    await expect(sg.getByText("0", { exact: true })).toHaveCount(1);
    // Summary shows the default fallback when nothing is attached.
    await expect(summary.getByText("default", { exact: true })).toBeVisible();

    // Move web-rules → Attached.
    await webRules.click();
    await expect(webRules).toHaveAttribute("aria-pressed", "true");
    // Count badges flip to 1 / 1.
    await expect(sg.getByText("1", { exact: true })).toHaveCount(2);
    await expect(sg.getByText("0", { exact: true })).toHaveCount(0);
    // Controlled value flows to the Summary SG review row.
    await expect(summary.getByText("web-rules", { exact: true })).toBeVisible();

    // Move it back → Available; Summary reverts to default.
    await webRules.click();
    await expect(webRules).toHaveAttribute("aria-pressed", "false");
    await expect(summary.getByText("default", { exact: true })).toBeVisible();
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * 5 — FIP gating
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("floating-IP gating", () => {
  test("disabled with no network; enabled after a network is selected; exact label", async ({
    page,
  }) => {
    await gotoCreate(page);
    await waitForPickersReady(page);

    // Label is exactly "Assign a floating IP" (no "(public)" wording).
    const fip = page.getByRole("checkbox", { name: "Assign a floating IP" });
    await expect(fip).toHaveCount(1);
    await expect(
      page.getByRole("checkbox", { name: /Assign a floating \(public\) IP/ }),
    ).toHaveCount(0);

    // No network selected → disabled + gating hint.
    await expect(fip).toBeDisabled();
    await expect(fip).not.toBeChecked();
    await expect(
      page.getByText("Attach a network or port first", { exact: false }),
    ).toBeVisible();

    // Select a network → enabled, but still unchecked: FIP is opt-in —
    // attaching a network only enables the option, it never auto-checks it.
    await selectPrivateNetwork(page);
    await expect(fip).toBeEnabled({ timeout: 5000 });
    await expect(fip).not.toBeChecked();
  });

  test("attach-mode None hard-disables the FIP checkbox", async ({ page }) => {
    await gotoCreate(page);
    await waitForPickersReady(page);

    await page.getByRole("tab", { name: "None", exact: true }).click();
    const fip = page.getByRole("checkbox", { name: "Assign a floating IP" });
    await expect(fip).toBeDisabled();
    await expect(fip).not.toBeChecked();
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * 6 — Summary correctness
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("summary correctness", () => {
  test("auth row is always 'Key pair'; Source row is 'name · size GB'", async ({
    page,
  }) => {
    await gotoCreate(page);
    await waitForPickersReady(page);

    const summary = page.locator("#grp-summary");

    // "Key pair" row with the auto-selected key name. There is no auth segment
    // control, so this label never switches.
    await expect(summary.getByText("Key pair", { exact: true })).toBeVisible({ timeout: 8000 });
    await expect(summary.getByText("my-ssh-key", { exact: true })).toBeVisible();

    // Source row is the simplified "name · size GB" (image · boot-volume size).
    await expect(
      summary.getByText("Ubuntu 22.04 LTS · 80 GB", { exact: true }),
    ).toBeVisible();
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * 7 — Provisioning flow
 * ═══════════════════════════════════════════════════════════════════════════ */

test.describe("provisioning flow", () => {
  test("single + FIP: Creating → Active → Assigning floating IP → Done with IP", async ({
    page,
  }) => {
    const consoleErrors = trackConsoleErrors(page);
    await gotoCreate(page, { pollScenario: "active" });
    // ignore unused-warning when the assertion below is relaxed
    void consoleErrors;
    await waitForPickersReady(page);

    // FIP is opt-in: select a network to enable the checkbox, then explicitly
    // check it.
    await selectPrivateNetwork(page);
    const fip = page.getByRole("checkbox", { name: "Assign a floating IP" });
    await expect(fip).toBeEnabled({ timeout: 5000 });
    await fip.click();

    const cta = page.getByRole("button", { name: "Create Instance" });
    await expect(cta).toBeEnabled({ timeout: 5000 });
    await cta.click();

    // Submit navigates to /servers; the create toast settles, then the CHAINED
    // FIP op resolves to "Assigned Floating IP {ip} to Instance …" — both success
    // toasts.
    await page.waitForURL("**/servers");
    // "is being created" settles FIRST (immediately on accept); the chained
    // "Assigned Floating IP" toast only resolves once the FIP op completes.
    // Check the earlier one before waiting up to 20s on the later one — by
    // then the first toast's auto-dismiss window may already have elapsed.
    // No `$` anchor: the toast's own text runs the title straight into its
    // "Open instance" action link with no separator (see servers-create.spec.ts).
    await expect(
      page.locator('[data-sonner-toast][data-type="success"]', {
        hasText: /is being created/,
      }),
    ).toBeVisible();
    await expect(
      page.locator('[data-sonner-toast][data-type="success"]', {
        hasText: `Assigned Floating IP ${MOCK_FIP_ADDRESS}`,
      }),
    ).toBeVisible({ timeout: 20000 });

    // No React/runtime errors from the create flow. The app shell can emit benign
    // 404s from the catch-all mock; filter those out.
    const realErrors = consoleErrors.filter(
      (e) => !/404|Failed to load resource|net::ERR/i.test(e),
    );
    expect(realErrors).toEqual([]);
  });

  test("FIP partial-failure: instance kept → persisting error toast (no in-card Retry/Skip)", async ({ page }) => {
    await gotoCreate(page, { pollScenario: "fip-fail", fail: { fip: true } });
    await waitForPickersReady(page);
    await selectPrivateNetwork(page);
    // FIP is opt-in: explicitly check it so the chained FIP step runs and can
    // fail.
    const fip = page.getByRole("checkbox", { name: "Assign a floating IP" });
    await expect(fip).toBeEnabled({ timeout: 5000 });
    await fip.click();

    await page.getByRole("button", { name: "Create Instance" }).click();
    await page.waitForURL("**/servers");

    // Kept-instance partial-failure copy on a persisting error toast (not a
    // rollback); there is no in-card Retry/Skip affordance.
    await expect(toast(page, "error")).toBeVisible({ timeout: 20000 });
    await expect(toast(page, "error").locator("[data-description]")).toContainText(
      /created, but floating IP assignment failed/i,
    );
    await expect(page.getByRole("button", { name: "Retry floating IP" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Skip" })).toHaveCount(0);
    await expect(page.getByText("Floating IP could not be assigned")).toHaveCount(0);
  });

  test("batch (max>1): background info toast + reservation → filtered Instances list", async ({
    page,
  }) => {
    await gotoCreate(page, { delayMs: 200 });
    await waitForPickersReady(page);

    // Select the network first (the FIP checkbox is gated on it), then toggle the
    // FIP checkbox (batch skips FIP — no per-member IDs) and set max=3.
    await selectPrivateNetwork(page);
    await page.getByRole("checkbox", { name: "Assign a floating IP" }).click();
    await page.getByLabel("Count").fill("3");

    // CTA label reflects the batch count.
    const cta = page.getByRole("button", { name: /Create .*instances/i });
    await expect(cta).toBeEnabled({ timeout: 5000 });
    await cta.click();

    // A light info toast ("Creating 3 instances" → "3 instances requested")
    // tracks the batch.
    await expect(
      page.locator("[data-sonner-toast]", { hasText: /3 instances/i }),
    ).toBeVisible({ timeout: 10000 });

    // Resolves to a reservation and navigates to the filtered list.
    await page.waitForURL(`**reservation_id=${MOCK_RESERVATION_ID}**`, { timeout: 15000 });
    expect(new URL(page.url()).searchParams.get("reservation_id")).toBe(MOCK_RESERVATION_ID);
  });
});
