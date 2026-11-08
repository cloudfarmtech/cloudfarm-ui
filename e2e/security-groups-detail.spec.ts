/**
 * Security Group (Neutron) DETAIL E2E flows (Playwright) for the
 * SecurityGroupsDetailClient screen (route /security-groups/[id]).
 *
 * Data is read DIRECT from Neutron. This spec proves the full operator
 * MANAGE flow (rules table presentation, add/delete rule with validation +
 * 400/409 error surfacing, associated ports with its own state machine, edit,
 * delete) on the OpenAPI/Neutron mock.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * E2E FLOW MODEL. Each step is grounded in the Neutron security-group API + the
 * implementation (use-security-group-detail.ts, use-security-group-ports.ts,
 * use-security-group-detail-actions.ts, AddRuleDialog.tsx, add-rule-validate.ts).
 *
 * ADD-RULE DIALOG: it opens on Preset = Custom (nothing prefilled), a 2×3 grid
 * (Ether type · Direction · Protocol / Port range · Remote · CIDR) with a SINGLE
 * Port-range field, defaults Direction=Ingress + Protocol=TCP, and a Remote Select
 * (CIDR / Security group / Any). Picking a Preset prefills the fields; editing any
 * field flips Preset back to Custom. ICMP / "Any" protocol disables the Port-range
 * field (shows "—"). The single Port-range field FANS OUT: "80" → 1 POST → 1 row;
 * "80,443" (and the "Web (80, 443)" preset) → 2 POSTs → 2 rows; "1-50000" → 1 POST
 * (min=1,max=50000) → 1 row; a PARTIAL failure (one of the two POSTs rejected)
 * surfaces "Added 1 of 2…; <port> failed: <reason>" with the succeeded row present
 * and the failed one absent. Associated ports is a
 * PEER SECTION INSIDE the accordion (lazy independent query), collapsed by default.
 *
 * Flow: "Manage one security group"
 *  | # | User action                       | System response                                   |
 *  |---|-----------------------------------|---------------------------------------------------|
 *  | 1 | Open /security-groups/[id]        | identity header (name, id, default marker), action|
 *  |   |                                   | bar (Add rule · Edit · Delete), Rules accordion   |
 *  | 2 | (read rules)                      | seeded defaults visible; Direction arrow+label;   |
 *  |   |                                   | ICMP → Type/Code; Remote = CIDR / peer NAME / Any |
 *  | 3 | Add rule (preset/Custom + fan-out)| Custom default; preset prefills then flips back;  |
 *  |   |                                   | ICMP/Any disables ports (—); "80"→1 POST/1 row;   |
 *  |   |                                   | "80,443"→2 POST/2 rows; PARTIAL "1 of 2"; bad     |
 *  |   |                                   | combo blocks submit BEFORE POST; 400/409 verbatim |
 *  | 4 | Associated ports (in accordion)   | expand peer section → own loading → ready w/      |
 *  |   |                                   | instance/router/LB links; empty/error own state;  |
 *  |   |                                   | error here never breaks the rules table           |
 *  | 5 | Edit group                        | PUT → toast + header reflects it                  |
 *  | 6 | Delete a rule                     | confirm ("rules can't be edited", no seeded-default|
 *  |   |                                   | caution) → DELETE → gone                          |
 *  | 7 | Delete group                      | default DISABLED+tooltip; in-use 409 verbatim;    |
 *  |   |                                   | unused → type-the-NAME → DELETE → /security-groups|
 *  | 8 | Data states                       | loading skeleton · not-found(404) · ports states  |
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import {
  installSecurityGroupsMock,
  SG_IDS,
  type SgMockCtx,
  type SgMockInit,
} from "./fixtures/mock-security-groups";

test.use({ viewport: { width: 1440, height: 1400 } });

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
  id: string = SG_IDS.webTier,
  init: SgMockInit = {},
): Promise<SgMockCtx> {
  const ctx = await installSecurityGroupsMock(page, init);
  await page.goto(`/security-groups/${id}`);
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

async function openAddRule(page: Page) {
  await page.getByRole("button", { name: "Add rule" }).first().click();
  const dlg = dialog(page);
  await expect(dlg).toBeVisible();
  // The dialog title is generated (`confirmTitle(VERBS.add, "Rule")`).
  await expect(dlg.getByRole("heading", { name: "Add rule" })).toBeVisible();
  return dlg;
}

/* --- Add-rule dialog field accessors (2×3 grid + Preset + Remote) --- */
type Dlg = ReturnType<typeof dialog>;
const presetSel = (dlg: Dlg) => dlg.getByLabel("Preset");
const etherSel = (dlg: Dlg) => dlg.getByLabel("Ether type");
const directionSel = (dlg: Dlg) => dlg.getByLabel("Direction");
const protocolSel = (dlg: Dlg) => dlg.getByLabel("Protocol");
const remoteSel = (dlg: Dlg) => dlg.getByLabel("Remote");
/** The single, ENABLED Port-range field (the disabled "—" variant uses a separate
 *  accessible name, "Port range — not applicable", so this never matches it). */
const portsInput = (dlg: Dlg) => dlg.getByLabel("Port range", { exact: true });
/** The Add-rule FormDialog's submit. `submitVerbLabel(VERBS.add)` = the bare
 *  verb "Add" (the dialog's own title is the generated "Add rule"); the page's
 *  "Add rule" trigger is a separate, unchanged label on `page`, so this stays
 *  dialog-scoped + exact. */
const addRuleSubmit = (dlg: Dlg) => dlg.getByRole("button", { name: "Add", exact: true });

/** Open Add rule, type a Port-range, leave Protocol = TCP, and submit. */
async function addRuleWithPorts(page: Page, ports: string) {
  const dlg = await openAddRule(page);
  await portsInput(dlg).fill(ports);
  await addRuleSubmit(dlg).click();
  return dlg;
}

/** Scope an assertion to the Rules accordion section (id from the AccordionItem),
 *  so toast copy that echoes a port number never contaminates row assertions. */
const rulesSection = (page: Page) => page.locator("#section-rules");

/** Zero axe violations at ANY impact level, color-contrast excepted
 *  (CONTRIBUTING.md, "Accessibility baseline"). A narrower serious/critical filter
 *  would let a moderate `heading-order` regression ship. */
async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).disableRules(["color-contrast"]).analyze();
  const { violations } = results;
  expect(violations, violations.map((v) => `${v.id} (${v.impact}): ${v.help}`).join("\n")).toEqual([]);
}

/* ============================ 1 · render + identity ====================== */

test.describe("Security Group detail — entry, identity, rules presentation", () => {
  test("populated detail renders identity, action bar, and the combined Rules table", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await gotoDetail(page);

    await expect(page.getByRole("heading", { name: "web-tier", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy security group ID" })).toBeVisible();

    // Action bar.
    await expect(page.getByRole("button", { name: "Add rule" }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Edit", exact: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Delete", exact: true }).first()).toBeVisible();

    // Rules table column headers.
    for (const h of ["Direction", "Ether Type", "Protocol", "Port Range", "Remote", "Description"]) {
      await expect(page.getByText(h, { exact: true }).first()).toBeVisible();
    }

    // Direction renders BOTH a colored arrow glyph AND a neutral text label.
    await expect(page.getByText("Ingress").first()).toBeVisible();
    await expect(page.getByText("Egress").first()).toBeVisible();

    // Rules summary reflects the embedded count (9 rules · 7 ingress, 2 egress).
    await expect(page.getByText(/9 rules · 7 ingress, 2 egress/)).toBeVisible();

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("rule presentation — ICMP shows Type/Code (not a port); Remote = CIDR / peer NAME / Any, never a raw UUID", async ({
    page,
  }) => {
    await gotoDetail(page);

    // ICMP rule's range is rendered as Type/Code, not a port number.
    await expect(page.getByText("Type Any / Code Any")).toBeVisible();

    // CIDR remotes render verbatim.
    await expect(page.getByText("0.0.0.0/0").first()).toBeVisible();
    await expect(page.getByText("10.8.0.0/16")).toBeVisible();

    // Peer-group remotes resolve to the group NAME, rendered as a ResourceLink to its
    // detail page — no icon, no "self ·" prefix, no UUID.
    //  - the seeded intra-group rules → this group's own name ("web-tier")
    //  - the Redis rule → the peer group's name ("cache-tier")
    await expect(rulesSection(page).getByText("web-tier", { exact: true })).toHaveCount(2); // IPv4 + IPv6 self rules
    await expect(rulesSection(page).getByText("cache-tier", { exact: true })).toBeVisible();

    // Raw peer UUIDs are NEVER rendered.
    await expect(page.getByText(SG_IDS.cache, { exact: true })).toHaveCount(0);
    await expect(page.getByText(/self ·/)).toHaveCount(0);
  });

  test("basic axe sweep — detail route + open Add-rule dialog (color-contrast excepted)", async ({
    page,
  }) => {
    await gotoDetail(page);
    await expect(page.getByRole("heading", { name: "web-tier", exact: true })).toBeVisible();
    await expectNoAxeViolations(page);

    await openAddRule(page);
    await expectNoAxeViolations(page);
  });
});

/* ============================ 2 · add rule =============================== */

test.describe("Security Group detail — add rule: dialog (preset/Custom + grid)", () => {
  test("opens on Custom — nothing prefilled, defaults Ingress/TCP/CIDR, single Port-range field", async ({
    page,
  }) => {
    await gotoDetail(page);
    const dlg = await openAddRule(page);

    // Preset defaults to Custom (a convenience prefill only — nothing pre-applied).
    await expect(presetSel(dlg)).toHaveValue("custom");
    // Defaults: Direction = Ingress, Protocol = TCP, Remote = CIDR (0.0.0.0/0).
    await expect(directionSel(dlg)).toHaveValue("ingress");
    await expect(protocolSel(dlg)).toHaveValue("tcp");
    await expect(etherSel(dlg)).toHaveValue("IPv4");
    await expect(remoteSel(dlg)).toHaveValue("cidr");
    await expect(dlg.getByLabel("CIDR")).toHaveValue("0.0.0.0/0");
    // A SINGLE Port-range field (not min/max), empty by default. (The six grid
    // controls above — Ether type · Direction · Protocol / Port range · Remote ·
    // CIDR — are each resolved by their accessible label, proving the 2×3 grid.)
    await expect(portsInput(dlg)).toHaveValue("");
    // Submit is enabled for this valid default (TCP, all ports, 0.0.0.0/0).
    await expect(addRuleSubmit(dlg)).toBeEnabled();
  });

  test("selecting the SSH preset prefills TCP/22; editing a field flips Preset back to Custom", async ({
    page,
  }) => {
    await gotoDetail(page);
    const dlg = await openAddRule(page);

    await presetSel(dlg).selectOption("ssh");
    await expect(protocolSel(dlg)).toHaveValue("tcp");
    await expect(portsInput(dlg)).toHaveValue("22");
    await expect(presetSel(dlg)).toHaveValue("ssh");

    // Editing ANY field is a manual override → the Preset reverts to Custom.
    await portsInput(dlg).fill("22,2222");
    await expect(presetSel(dlg)).toHaveValue("custom");
  });

  test("ICMP protocol disables the Port-range field (shows —)", async ({ page }) => {
    await gotoDetail(page);
    const dlg = await openAddRule(page);
    await protocolSel(dlg).selectOption("icmp");
    const disabled = dlg.getByLabel("Port range — not applicable");
    await expect(disabled).toBeDisabled();
    await expect(disabled).toHaveValue("—");
  });

  test("'Any' protocol disables the Port-range field (shows —)", async ({ page }) => {
    await gotoDetail(page);
    const dlg = await openAddRule(page);
    await protocolSel(dlg).selectOption("any");
    const disabled = dlg.getByLabel("Port range — not applicable");
    await expect(disabled).toBeDisabled();
    await expect(disabled).toHaveValue("—");
  });
});

test.describe("Security Group detail — add rule: PORT-RANGE FAN-OUT", () => {
  // db-tier (5 seeded rules, no 80/443/8080) is the clean base for fan-out row
  // assertions — none of the ports below collide with its seeded rules.
  test("single port 8080 → ONE POST → ONE new rule row", async ({ page }) => {
    const ctx = await gotoDetail(page, SG_IDS.dbTier);
    await expect(page.getByText(/5 rules ·/)).toBeVisible();

    await addRuleWithPorts(page, "8080");

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Added Rule");

    // Exactly ONE POST, carrying min===max===8080.
    expect(ctx.calls.addRulePost).toHaveLength(1);
    expect(ctx.calls.addRulePost[0]).toMatchObject({
      security_group_id: SG_IDS.dbTier,
      protocol: "tcp",
      port_range_min: 8080,
      port_range_max: 8080,
    });
    // ONE new row → 5 → 6, with an 8080 port cell.
    await expect(page.getByText(/6 rules ·/)).toBeVisible({ timeout: 10_000 });
    await expect(rulesSection(page).getByText("8080", { exact: true })).toBeVisible();
  });

  test("comma list 8080,8443 → TWO POSTs → TWO new rule rows", async ({ page }) => {
    const ctx = await gotoDetail(page, SG_IDS.dbTier);
    await expect(page.getByText(/5 rules ·/)).toBeVisible();

    await addRuleWithPorts(page, "8080,8443");

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });

    // TWO POSTs — one per comma-separated port group.
    expect(ctx.calls.addRulePost).toHaveLength(2);
    expect(ctx.calls.addRulePost.map((b) => b.port_range_min as number).sort((a, b) => a - b)).toEqual([8080, 8443]);
    expect(ctx.calls.addRulePost.every((b) => b.port_range_min === b.port_range_max)).toBe(true);

    // TWO new rows → 5 → 7, with both 8080 and 8443 cells.
    await expect(page.getByText(/7 rules ·/)).toBeVisible({ timeout: 10_000 });
    await expect(rulesSection(page).getByText("8080", { exact: true })).toBeVisible();
    await expect(rulesSection(page).getByText("8443", { exact: true })).toBeVisible();
  });

  test("the 'Web (80, 443)' preset → TWO POSTs (TCP 80 + TCP 443) → TWO new rows", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, SG_IDS.dbTier);
    await expect(page.getByText(/5 rules ·/)).toBeVisible();

    const dlg = await openAddRule(page);
    await presetSel(dlg).selectOption("web");
    // The preset prefilled the single Port-range field with the comma list.
    await expect(portsInput(dlg)).toHaveValue("80,443");
    await addRuleSubmit(dlg).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });

    expect(ctx.calls.addRulePost).toHaveLength(2);
    expect(ctx.calls.addRulePost.map((b) => b.port_range_min as number).sort((a, b) => a - b)).toEqual([80, 443]);
    expect(ctx.calls.addRulePost.every((b) => b.protocol === "tcp")).toBe(true);

    await expect(page.getByText(/7 rules ·/)).toBeVisible({ timeout: 10_000 });
    await expect(rulesSection(page).getByText("80", { exact: true })).toBeVisible();
    await expect(rulesSection(page).getByText("443", { exact: true })).toBeVisible();
  });

  test("range 1-50000 → ONE POST (min=1, max=50000) → ONE new row", async ({ page }) => {
    const ctx = await gotoDetail(page, SG_IDS.dbTier);
    await expect(page.getByText(/5 rules ·/)).toBeVisible();

    await addRuleWithPorts(page, "1-50000");

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    expect(ctx.calls.addRulePost).toHaveLength(1);
    expect(ctx.calls.addRulePost[0]).toMatchObject({ port_range_min: 1, port_range_max: 50000 });

    await expect(page.getByText(/6 rules ·/)).toBeVisible({ timeout: 10_000 });
    // PortRangeCell renders a span as "min–max" (en-dash).
    await expect(rulesSection(page).getByText("1–50000", { exact: true })).toBeVisible();
  });

  test("PARTIAL success — 443 rejected: toast reports 'Added 1 of 2…; 443 failed', 80 row present, 443 absent", async ({
    page,
  }) => {
    // db-tier has neither 80 nor 443 in its seed, so the surviving 80 row and the
    // absent 443 row are unambiguous. The mock fails ONLY the 443 POST (409).
    const ctx = await gotoDetail(page, SG_IDS.dbTier, {
      fail: { failRulePorts: new Set([443]) },
    });
    await expect(page.getByText(/5 rules ·/)).toBeVisible();

    await addRuleWithPorts(page, "80,443");

    // Both ports were attempted (Promise.all — never abort on the first failure).
    expect(ctx.calls.addRulePost).toHaveLength(2);
    expect(ctx.calls.addRulePost.map((b) => b.port_range_min as number).sort((a, b) => a - b)).toEqual([80, 443]);

    // The partial result is surfaced on a single success toast: "Added 1 of 2…"
    // with the per-port failure + reason in the description.
    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Added 1 of 2 Rules");
    await expect(toast(page, "success")).toContainText("443 failed:");
    await expect(toast(page, "success")).toContainText(ctx.msg.addRulePartial);

    // The succeeded rule (80) landed → 5 → 6; the failed rule (443) is NOT a row
    // (scope to the Rules section so the toast's "443" copy can't leak in).
    await expect(page.getByText(/6 rules ·/)).toBeVisible({ timeout: 10_000 });
    await expect(rulesSection(page).getByText("80", { exact: true })).toBeVisible();
    await expect(rulesSection(page).getByText("443", { exact: true })).toHaveCount(0);
  });
});

test.describe("Security Group detail — add rule: validation + Neutron errors", () => {
  test("client-side gate — IPv4 CIDR with IPv6 ether type blocks submit BEFORE any POST", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page);
    const dlg = await openAddRule(page);

    // Switching Ether type alone does not produce a mismatch: a CIDR field
    // still holding a family default follows the new family (cidrForEther in
    // AddRuleDialog). So the gate has to be earned by hand — pick IPv6, then
    // type an IPv4 CIDR the operator actually meant.
    await etherSel(dlg).selectOption("IPv6");
    await dlg.getByLabel("CIDR").fill("0.0.0.0/0");
    await expect(
      dlg.getByText(/This is an IPv4 CIDR: set Ether type to IPv4, or use an IPv6 CIDR/),
    ).toBeVisible();
    await expect(addRuleSubmit(dlg)).toBeDisabled();
    expect(ctx.calls.addRulePost).toHaveLength(0);
  });

  test("client-side gate — an invalid port range (max < min) blocks submit BEFORE any POST", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page);
    const dlg = await openAddRule(page);

    // Single Port-range field, protocol stays TCP. A backwards range is rejected
    // with its own message, distinct from the malformed-shape error.
    await portsInput(dlg).fill("100-50");
    await expect(
      dlg.getByText(/The start of a range must not be higher than its end/),
    ).toBeVisible();
    await expect(addRuleSubmit(dlg)).toBeDisabled();
    expect(ctx.calls.addRulePost).toHaveLength(0);
  });

  test("Neutron 400 invalid-combo surfaces verbatim on the error toast", async ({ page }) => {
    const ctx = await gotoDetail(page, SG_IDS.webTier, { fail: { addRule400: true } });
    const dlg = await openAddRule(page);
    await addRuleSubmit(dlg).click();

    await expect(toast(page, "error")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "error")).toContainText("Failed to add Rule");
    await expect(toast(page, "error")).toContainText(ctx.msg.addRule400);
  });

  test("Neutron 409 duplicate-rule surfaces verbatim on the error toast", async ({ page }) => {
    const ctx = await gotoDetail(page, SG_IDS.webTier, { fail: { addRuleDup: true } });
    const dlg = await openAddRule(page);
    await addRuleSubmit(dlg).click();

    await expect(toast(page, "error")).toBeVisible({ timeout: 10_000 });
    await expect(toast(page, "error")).toContainText(ctx.msg.addRuleDup);
  });
});

/* ============================ 3 · associated ports ====================== */

test.describe("Security Group detail — associated ports (peer section INSIDE the accordion)", () => {
  /** The "Associated ports" accordion trigger (collapsed by default — only Rules is
   *  open). Expanding it mounts the section body; returns the section container so
   *  every assertion can be scoped INSIDE the accordion item (never a standalone). */
  async function expandAssociations(page: Page) {
    const trigger = page.getByRole("button", { name: /Associated Ports/ });
    await expect(trigger).toBeVisible();
    // It's an accordion trigger, collapsed by default → its body is NOT yet mounted.
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    return page.locator("#section-associations");
  }

  test("collapsed-by-default → expand → own loading → ready with instance/router/LB deep-links, all INSIDE the accordion", async ({
    page,
  }) => {
    await gotoDetail(page, SG_IDS.webTier, { portsDelayMs: 2000 });
    await expect(page.getByRole("heading", { name: "web-tier", exact: true })).toBeVisible();

    const section = await expandAssociations(page);

    // Its OWN loading state (separate from the primary read): shimmer skeleton rows
    // inside the accordion section — the ports link is not mounted yet.
    await expect(section.locator('a[href="/servers/srv-web-01"]')).toBeHidden();

    // Resolves to the four ports with correctly classified + linked sources, every
    // link nested under #section-associations.
    const instanceLink = section.locator('a[href="/servers/srv-web-01"]');
    await expect(instanceLink).toBeVisible({ timeout: 10_000 });
    await expect(instanceLink).toContainText("web-prod-01");

    const routerLink = section.locator('a[href="/routers/rtr-edge-01"]');
    await expect(routerLink).toBeVisible();
    await expect(routerLink).toContainText("edge-router");

    const lbLink = section.locator('a[href="/load-balancers/lb-web-01"]');
    await expect(lbLink).toBeVisible();
    await expect(lbLink).toContainText("web-lb-vip");

    // The ready section reflects its count on the accordion trigger (4 ports).
    await expect(page.getByRole("button", { name: /Associated Ports\s*4/ })).toBeVisible();
  });

  test("empty ports surface shows the 'Not used by any ports' note inside the section", async ({
    page,
  }) => {
    const section = await (async () => {
      await gotoDetail(page, SG_IDS.dbTier);
      await expect(page.getByRole("heading", { name: "db-tier", exact: true })).toBeVisible();
      return expandAssociations(page);
    })();
    await expect(section.getByText("Not used by any ports.")).toBeVisible({ timeout: 10_000 });
  });

  test("a ports-call ERROR renders the section error WITHOUT breaking the rules table", async ({
    page,
  }) => {
    await gotoDetail(page, SG_IDS.webTier, { fail: { ports: true } });

    // The rules table above (open by default) is unaffected.
    await expect(page.getByText(/9 rules ·/)).toBeVisible();
    await expect(page.getByText("Type Any / Code Any")).toBeVisible();

    // Expand the peer section → it shows its OWN error + Retry, scoped inside it.
    const section = await expandAssociations(page);
    await expect(section.getByText("Couldn’t load associated ports")).toBeVisible({ timeout: 10_000 });
    await expect(section.getByRole("button", { name: "Retry" })).toBeVisible();
  });
});

/* ============================ 4 · edit group ============================ */

test.describe("Security Group detail — edit", () => {
  test("Edit → change name → PUT → toast → header reflects it", async ({ page }) => {
    const ctx = await gotoDetail(page);

    await page.getByRole("button", { name: "Edit", exact: true }).first().click();
    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole("heading", { name: "Edit security group" })).toBeVisible();
    await dlg.getByLabel("Name").fill("web-tier-renamed");
    await dlg.getByRole("button", { name: "Save", exact: true }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Edited Security Group web-tier-renamed");
    expect(ctx.calls.editPut).toHaveLength(1);
    expect(ctx.calls.editPut[0]).toMatchObject({ id: SG_IDS.webTier });
    expect(ctx.calls.editPut[0].body).toMatchObject({ name: "web-tier-renamed" });

    await expect(page.getByRole("heading", { name: "web-tier-renamed", exact: true })).toBeVisible({
      timeout: 10_000,
    });
  });
});

/* ============================ 5 · delete a rule ========================= */

test.describe("Security Group detail — delete a rule", () => {
  test("confirm ('rules can't be edited' + summary, no 'seeded default' caution) → DELETE → the rule disappears", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page);
    await expect(page.getByText(/9 rules ·/)).toBeVisible();

    // Delete the first rule (an egress allow-all seeded default).
    await page.getByRole("button", { name: "Delete rule" }).first().click();
    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole("heading", { name: "Delete rule" })).toBeVisible();
    // The "rules can't be edited — delete + re-add" copy is the `consequence` line
    // (curly apostrophe, per docs/UI-CONVENTIONS.md, "Copy, casing and terminology") …
    await expect(dlg.getByText(/Rules can’t be edited/)).toBeVisible();
    await expect(dlg.getByText(/Deleting and re-adding is the only way/)).toBeVisible();
    // … plus the rule summary, which IS the target's identity and so is named
    // by the generated lede instead of sitting in a bespoke box.
    await expect(dlg.getByText(/·\s*from/)).toBeVisible();
    // … and NO "seeded default" caution.
    await expect(dlg.getByText(/seeded default|default rule/i)).toHaveCount(0);

    // The confirm label is generated from the verb: "Delete", not "Delete rule"
    // (the row trigger keeps the longer aria-label).
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Deleted Rule");
    expect(ctx.calls.deleteRule).toHaveLength(1);

    // The refetch reflects one fewer rule (9 → 8).
    await expect(page.getByText(/8 rules ·/)).toBeVisible({ timeout: 10_000 });
  });
});

/* ============================ 6 · delete group ========================== */

test.describe("Security Group detail — delete group", () => {
  test("the default group's action-bar Delete is DISABLED with a tooltip", async ({ page }) => {
    await gotoDetail(page, SG_IDS.default);
    await expect(page.getByRole("heading", { name: "default", exact: true })).toBeVisible();
    const del = page.getByRole("button", { name: "Delete", exact: true }).first();
    await expect(del).toBeDisabled();
    await expect(del).not.toHaveAttribute("title");
    await del.hover();
    // Same DEFAULT_REASON constant the Default marker uses — one fact, one sentence.
    await expect(page.getByRole("tooltip")).toHaveText("The default security group. It can’t be deleted.");
  });

  test("an IN-USE non-default group → 409 SecurityGroupInUse surfaced verbatim (no navigation)", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, SG_IDS.webTier, {
      fail: { deleteInUse: new Set([SG_IDS.webTier]) },
    });

    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(/it can’t be deleted\. See/)).toBeVisible();
    // ONE target, so the gate expects that group's own name.
    await dlg.getByLabel("Type web-tier to confirm").fill("web-tier");
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toast(page, "error")).toBeVisible({ timeout: 10_000 });
    await expect(toast(page, "error")).toContainText(ctx.msg.deleteInUse);
    expect(ctx.calls.deleteGroup).toContain(SG_IDS.webTier);
    // Still on the detail page (no navigation on failure).
    await expect(page).toHaveURL(new RegExp(`/security-groups/${SG_IDS.webTier}$`));
  });

  test("an UNUSED group → type its NAME → DELETE 204 → navigate back to /security-groups", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, SG_IDS.monitoring);
    await expect(page.getByRole("heading", { name: "monitoring", exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    const confirm = dlg.getByRole("button", { name: "Delete", exact: true });
    await expect(confirm).toBeDisabled();
    await dlg.getByLabel("Type monitoring to confirm").fill("monitoring");
    await expect(confirm).toBeEnabled();
    await confirm.click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Deleted Security Group monitoring");
    expect(ctx.calls.deleteGroup).toContain(SG_IDS.monitoring);
    await page.waitForURL("**/security-groups");
  });
});

/* ============================ 7 · data states =========================== */

test.describe("Security Group detail — data states", () => {
  test("loading skeleton resolves to the ready page", async ({ page }) => {
    await installSecurityGroupsMock(page, { delayMs: 1200 });
    await page.goto(`/security-groups/${SG_IDS.webTier}`);
    await expect(page.getByText("Back to Security Groups")).toBeVisible();
    await expect(page.getByRole("heading", { name: "web-tier", exact: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "web-tier", exact: true })).toBeVisible({
      timeout: 6_000,
    });
  });

  test("not-found (404) shows the friendly not-found state", async ({ page }) => {
    await installSecurityGroupsMock(page, { fail: { detailNotFound: true } });
    await page.goto(`/security-groups/${SG_IDS.webTier}`);
    await expect(page.getByRole("heading", { name: "Security group not found" })).toBeVisible({
      timeout: 10_000,
    });
  });

  /* ---------------------------------------------------------------------- *
   * Detail-page error strategy: a failed PRIMARY read
   * (Neutron GET /v2.0/security-groups/{id}, a non-404 failure) must render
   * the ONE full-page error surface (DetailLoadError) — never the not-found
   * surface (that is reserved for a real Neutron 404) and never fabricated
   * identity chrome (name, "default" badge, enabled Add rule / Edit / Delete)
   * over a group that was never returned. Mirrors
   * images-detail-recovery.spec.ts and volumes.spec.ts's equivalent.
   *
   * `detail500` (mock-security-groups.ts) forces a 500 on the primary GET,
   * distinct from `detailNotFound`'s 404 — the two failure surfaces must not
   * be conflated.
   * ---------------------------------------------------------------------- */
  test("primary-read 500 → full-page error with curated body + Retry/Back, no jargon leak", async ({
    page,
  }) => {
    await installSecurityGroupsMock(page, { fail: { detail500: true } });
    await page.goto(`/security-groups/${SG_IDS.webTier}`);

    await expect(
      page.getByRole("heading", { name: /Couldn.t load this security group/ }),
    ).toBeVisible({ timeout: 10_000 });

    const body = page.getByText(/The network service did not answer/);
    await expect(body).toBeVisible();
    const bodyText = await body.innerText();
    expect(bodyText.toLowerCase()).not.toContain("neutron");
    expect(bodyText).not.toContain("/api/openstack");
    expect(bodyText).not.toContain("/v2.0/");
    expect(bodyText).not.toMatch(/\b[45]\d{2}\b/); // no raw HTTP status code
    expect(bodyText.toLowerCase()).not.toContain("apierror");
    expect(bodyText).not.toContain("    at "); // no stack frame

    await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Back to Security Groups" }).last()).toBeVisible();
  });

  test("primary-read 500 full-page error shows NO identity chrome (no name, no 'default' badge, no Add rule/Edit/Delete)", async ({
    page,
  }) => {
    // The default group — proves the error surface suppresses the
    // default-group protection chrome too: the failed primary read means the
    // UI cannot know this is the un-deletable `default` group, so it must not
    // render any action bar at all (neither an enabled nor a disabled one).
    await installSecurityGroupsMock(page, { fail: { detail500: true } });
    await page.goto(`/security-groups/${SG_IDS.default}`);
    await expect(
      page.getByRole("heading", { name: /Couldn.t load this security group/ }),
    ).toBeVisible({ timeout: 10_000 });

    await expect(page.getByRole("heading", { name: "default", exact: true })).toHaveCount(0);
    // Neither the lowercase Neutron NAME nor the sentence-case "Default" MARKER
    // may appear once the detail read has failed.
    await expect(page.getByText("default", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Default", { exact: true })).toHaveCount(0);
    for (const name of ["Add rule", "Edit", "Delete"]) {
      await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
    }
  });

  test("Retry re-fires the primary read → detail renders normally", async ({ page }) => {
    const ctx = await installSecurityGroupsMock(page, { fail: { detail500: true } });
    await page.goto(`/security-groups/${SG_IDS.webTier}`);
    await expect(
      page.getByRole("heading", { name: /Couldn.t load this security group/ }),
    ).toBeVisible({ timeout: 10_000 });

    const before = ctx.calls.detail;
    ctx.fail.detail500 = false; // the read now succeeds
    await page.getByRole("button", { name: "Retry", exact: true }).click();

    await expect(page.getByRole("heading", { name: "web-tier", exact: true })).toBeVisible({
      timeout: 10_000,
    });
    // Retry re-fired the SAME primary read (one or more fresh GET
    // /security-groups/{id}).
    expect(ctx.calls.detail).toBeGreaterThan(before);
    await expect(
      page.getByRole("heading", { name: /Couldn.t load this security group/ }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add rule", exact: true })).toBeVisible();
  });

  test("Back to Security Groups from the error surface lands on /security-groups", async ({
    page,
  }) => {
    await installSecurityGroupsMock(page, { fail: { detail500: true } });
    await page.goto(`/security-groups/${SG_IDS.webTier}`);
    await expect(
      page.getByRole("heading", { name: /Couldn.t load this security group/ }),
    ).toBeVisible({ timeout: 10_000 });

    await page.getByRole("button", { name: "Back to Security Groups" }).last().click();
    await page.waitForURL("**/security-groups");
    await expect(
      page.getByRole("heading", { name: /Couldn.t load this security group/ }),
    ).toHaveCount(0);
  });
});
