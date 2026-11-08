/**
 * Ports (Neutron) DETAIL E2E flows (Playwright) for `/ports/[id]`
 * (`PortsDetailClient` — status-chip-only header + an attachment-aware action bar
 * [primary cluster + a "More" overflow menu]; four accordion sections — Overview /
 * Fixed IPs / Security Groups [collapsible chips → per-group rule tables] /
 * Address Pairs; dialogs: Edit, Edit tags, Add fixed IP, Add address pair, Delete,
 * Detach, Remove fixed IP, Remove address pair).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ACTION MODEL (portActionSet) — WHICH controls sit in the
 * primary cluster vs the "More" overflow menu, by attachment class:
 *
 *   attachmentClass  primary cluster              More (overflow)
 *   ---------------  ---------------------------  ------------------------
 *   instance         Go to instance · Detach       Edit · Add fixed IP
 *   router           Go to router                  Edit · Add fixed IP · Delete
 *   unattached       Edit · Add fixed IP           Delete
 *   system           (none)                        Edit · Add fixed IP · Delete
 *
 * Every gated control lives in the "More" menu as a plain-disabled
 * `menuitem` (aria-disabled, NO lock glyph), carrying the SHORT menu reason
 * (portActionShortReason), distinct from the full edit-gate reason:
 *   instance → "managed by its instance"   router → "managed by its router"
 *   system → "system-managed port"
 *
 * Add fixed IP lives ONLY in the action bar — the Fixed IPs section is
 * the sub-table + gated row-delete. Address Pairs (one noun, "address pair") keeps its own
 * in-section Add. Transport mocked: fixtures/mock-ports.ts → installPortDetailMock (which also
 * serves GET /security-groups/{id} for the Security Groups section).
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import {
  installPortDetailMock,
  detailPort,
  detailInstancePort,
  detailRouterPort,
  detailDhcpPort,
  detailPortSecurityOffPort,
  type PortDetailMockCtx,
  type PortDetailMockInit,
} from "./fixtures/mock-ports";

test.use({ viewport: { width: 1440, height: 1500 } });

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function gotoDetail(page: Page, init: PortDetailMockInit = {}): Promise<PortDetailMockCtx> {
  const ctx = await installPortDetailMock(page, init);
  const id = (init.port ?? detailPort()).id;
  await page.goto(`/ports/${id}`);
  return ctx;
}

function dialog(page: Page) {
  return page.getByRole("dialog");
}
/** The Overview accordion panel — Radix gives every open panel a `region` named
 *  by its trigger. Scoping to it keeps a page-wide assertion from also matching
 *  a dialog that has not finished leaving. */
function overviewRegion(page: Page) {
  return page.getByRole("region", { name: /^Overview/ });
}
function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
}
async function expandSection(page: Page, label: RegExp) {
  await page.getByRole("button", { name: label }).click();
}
/** Open the action-bar "More" overflow menu. */
async function openMore(page: Page) {
  await page.getByRole("button", { name: "More" }).click();
}

/** DetailHeader splits the title into head/tail spans; tolerate the optional
 *  inserted space at that boundary (mirrors routers-detail.spec.ts). */
function headingName(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (escaped.length <= 7) return new RegExp(`^${escaped}$`);
  return new RegExp(`^${escaped.slice(0, -7)} ?${escaped.slice(-7)}$`);
}

/* ============================ 1 · render + identity ====================== */

test.describe("Ports detail — entry & identity", () => {
  test("populated unattached port: header, overview, four sections, no AZ field", async ({ page }) => {
    const errors = trackConsoleErrors(page);
    await gotoDetail(page);

    await expect(page.getByRole("heading", { name: headingName("reserved-db-vip") })).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy port ID" })).toBeVisible();

    // Overview is open by default — Admin state, Attachment + the "normal" note,
    // Network link and MAC all live here.
    await expect(page.getByText("Admin State").first()).toBeVisible();
    // Admin-state reads Enabled/Disabled, not Up/Down.
    // Scoped to the field's own row — Port security also reads "Enabled" on
    // this same page, so an unscoped exact match strict-mode-violates.
    const adminStateField = page.getByText("Admin State").first().locator("..");
    await expect(adminStateField.getByText("Enabled", { exact: true })).toBeVisible();
    // Header status chip reads "Down" (neutral) for this DOWN port.
    await expect(page.getByText("Down", { exact: true }).first()).toBeVisible();
    // DOWN + unattached → the "normal" helper line shows (under Attachment).
    await expect(page.getByText("Down is normal for an unattached port.")).toBeVisible();
    await expect(page.getByRole("link", { name: "prod-vpc" })).toHaveAttribute(
      "href",
      "/networks/a1b2c3d4-1e2f-4a3b-8c4d-0f1a2b3c4d50",
    );
    await expect(page.getByText("fa:16:3e:11:22:33")).toBeVisible();
    await expect(page.locator('[class*="tag"]').getByText("reserved", { exact: true })).toBeVisible();

    // Neutron ports have no availability zone, so the field is omitted — never fabricated.
    await expect(page.getByText("Availability Zone")).toHaveCount(0);
    await expect(page.getByText(/^AZ$/)).toHaveCount(0);

    // The four accordion sections.
    await expect(page.getByRole("button", { name: /Fixed IPs/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Security Groups/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Address Pairs/ })).toBeVisible();

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("an attached, ACTIVE port does NOT show the 'Down is normal' helper", async ({ page }) => {
    await gotoDetail(page, { port: detailInstancePort() });
    await expect(page.getByText(/Down is normal/)).toHaveCount(0);
  });

  test("Fixed IPs section lists the IP + subnet sub-table", async ({ page }) => {
    await gotoDetail(page);
    await expandSection(page, /Fixed IPs/);
    await expect(page.getByText("10.0.0.42")).toBeVisible();
    await expect(page.getByText("prod-web")).toBeVisible();
  });

  test("Security Groups: SG chip links to detail and expands to its rule table", async ({ page }) => {
    await gotoDetail(page);
    await expandSection(page, /Security Groups/);

    const chip = page.getByRole("link", { name: "default" });
    await expect(chip).toHaveAttribute("href", "/security-groups/sg-default");

    // Expand the collapsible SG chip → its per-group rule table appears.
    await page.getByRole("button", { name: /toggle rules for default/ }).click();
    await expect(page.getByText("Ingress").first()).toBeVisible();
    await expect(page.getByText("Egress").first()).toBeVisible();
  });

  test("Security Groups: a TCP/CIDR rule renders protocol + port + remote", async ({ page }) => {
    // The instance port carries both `default` and `web`; `web` has the concrete
    // TCP 80 / 0.0.0.0/0 rule (exercises the protocol-uppercase + CIDR-remote cells).
    await gotoDetail(page, { port: detailInstancePort() });
    await expandSection(page, /Security Groups/);
    await page.getByRole("button", { name: /toggle rules for web/ }).click();
    await expect(page.getByText("TCP").first()).toBeVisible();
    await expect(page.getByText("80", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("0.0.0.0/0").first()).toBeVisible();
  });
});

/* ============================ 2 · edit + tags ============================= */

test.describe("Ports detail — Edit + tags (mock)", () => {
  test("Edit: change name/description/admin-state/SGs → PUT carries the full patch", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page);
    // Editable unattached port → Edit is a primary action-bar button.
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const dlg = dialog(page);
    await expect(dlg).toBeVisible();

    await dlg.getByLabel("Name").fill("db-vip-renamed");
    await dlg.getByLabel("Description").fill("Renamed VIP.");
    await dlg.getByRole("switch", { name: "Admin state" }).click(); // Up → Down
    // TransferList renders its options as `<button aria-pressed>`, not checkboxes
    // (transfer-list.tsx) — matches the sibling pattern in ports-create.spec.ts.
    await dlg.getByRole("button", { name: /^web/i }).click(); // attach the "web" SG

    // EditPortDialog is a FormDialog: the submit label is generated from the
    // verb ("edit" → "Save"), not hand-written per screen.
    await dlg.getByRole("button", { name: "Save", exact: true }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Edited Port reserved-db-vip");

    expect(ctx.calls.put).toHaveLength(1);
    const patch = ctx.calls.put[0] as {
      name?: string;
      description?: string;
      admin_state_up?: boolean;
      security_groups?: string[];
    };
    expect(patch.name).toBe("db-vip-renamed");
    expect(patch.description).toBe("Renamed VIP.");
    expect(patch.admin_state_up).toBe(false);
    expect(patch.security_groups).toEqual(expect.arrayContaining(["sg-default", "sg-web"]));

    await expect(page.getByRole("heading", { name: headingName("db-vip-renamed") })).toBeVisible();
  });

  test("Edit tags: add + remove a tag → PUT /ports/{id}/tags", async ({ page }) => {
    const ctx = await gotoDetail(page);
    // Tags edit affordance lives in the (open-by-default) Overview.
    await page.getByRole("button", { name: "Edit tags" }).click();
    const dlg = dialog(page);
    await expect(dlg).toBeVisible();

    // Each chip's remove control is named after its own tag; the draft commits
    // on Enter; the submit label is generated from the verb.
    await dlg.getByRole("button", { name: "Remove reserved" }).click();
    const draft = dlg.getByPlaceholder("Add a tag…");
    await draft.fill("vip");
    await draft.press("Enter");
    await dlg.getByRole("button", { name: "Save", exact: true }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    expect(ctx.calls.tags).toHaveLength(1);
    expect(ctx.calls.tags[0]).toEqual(["vip"]);

    // Scoped to the Overview region: an unscoped `getByText("vip")` races the dialog's
    // exit, because the still-unmounting dialog holds a `FormDialog` tag chip with the
    // same text and strict mode then sees two nodes.
    await expect(dlg).toBeHidden();
    await expect(
      overviewRegion(page).getByText("vip", { exact: true }),
    ).toBeVisible();
  });

  // rules="tag" reaches every Edit-tags consumer; the behaviour is pinned on this
  // one consumer rather than on each of them.
  test("Edit tags: a comma commits, a duplicate is refused visibly, the draft keeps its text", async ({
    page,
  }) => {
    await gotoDetail(page);
    await page.getByRole("button", { name: "Edit tags" }).click();
    const dlg = dialog(page);
    const draft = dlg.getByLabel("Tags");

    // A comma is a COMMIT key: one draft, two chips.
    await draft.fill("web,edge");
    await draft.press("Enter");
    await expect(dlg.getByRole("button", { name: "Remove web" })).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Remove edge" })).toBeVisible();

    // A duplicate is refused IN the field, with the text kept — the dialog does not
    // drop it silently.
    await draft.fill("web");
    await draft.press("Enter");
    await expect(dlg.getByText("That tag is already in the list.")).toBeVisible();
    await expect(draft).toHaveValue("web");
    await expect(dlg.getByRole("button", { name: "Remove web" })).toHaveCount(1);

    // A slash is refused too, and blur does not sneak it through.
    await draft.fill("a/b");
    await draft.press("Tab");
    await expect(dlg.getByText("A tag can’t contain a slash.")).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Remove a/b" })).toHaveCount(0);

    // axe over the dialog in its refused state — the message must be reachable,
    // not merely coloured. color-contrast is excepted (CONTRIBUTING.md, "Accessibility baseline").
    const results = await new AxeBuilder({ page }).disableRules(["color-contrast"]).analyze();
    expect(
      results.violations,
      results.violations.map((v) => `${v.id} (${v.impact}): ${v.help}`).join("\n"),
    ).toEqual([]);
    const withContrast = await new AxeBuilder({ page }).analyze();
    for (const v of withContrast.violations.filter((v) => v.id === "color-contrast")) {
      for (const node of v.nodes) {
        console.log(`color-contrast (${v.impact}): ${v.help} — ${node.target.join(" ")}`);
      }
    }
  });

  // The two derived tokens (--tag-chip-max-w, --tag-field-max-h) are GEOMETRY,
  // and geometry is exactly what the unit tests cannot see: clip-tooltip's
  // `useClipped` returns early when ResizeObserver is undefined, which is the
  // jsdom case, so a chip is never "clipped" there. This is the only place the
  // clamp, the tooltip and the scroll are actually measured.
  test("a long chip clamps and reveals on hover; a full field scrolls instead of growing", async ({
    page,
  }) => {
    await gotoDetail(page);
    await page.getByRole("button", { name: "Edit tags" }).click();
    const dlg = dialog(page);
    const draft = dlg.getByLabel("Tags");

    // A 60-character tag — the ceiling rules="tag" allows.
    const long = "l" + "o".repeat(57) + "ng";
    expect(long).toHaveLength(60);
    await draft.fill(long);
    await draft.press("Enter");

    const chipText = dlg.getByText(long, { exact: true });
    await expect(chipText).toBeVisible();

    // CLAMPED: the text track overflows its own --tag-chip-max-w box.
    const clamp = await chipText.evaluate((el) => ({
      scroll: el.scrollWidth,
      client: el.clientWidth,
      max: getComputedStyle(el).maxWidth,
    }));
    expect(clamp.max).toBe("288px");
    expect(clamp.scroll).toBeGreaterThan(clamp.client);

    // REVEALED on hover, by the shared clip tooltip — not a title attribute,
    // which is invisible to the keyboard and fires whether or not text is cut.
    await expect(chipText).not.toHaveAttribute("title", /./);
    await chipText.hover();
    await expect(page.getByRole("tooltip").filter({ hasText: long })).toBeVisible();

    // A chip that FITS must not get a spurious tooltip — the frame's own
    // overflow-y:auto makes it the clipping ancestor, so the ancestor branch of
    // useClipped measures against it.
    await draft.fill("short");
    await draft.press("Enter");
    const shortChip = dlg.getByText("short", { exact: true });
    await shortChip.hover();
    await expect(page.getByRole("tooltip").filter({ hasText: "short" })).toHaveCount(0);

    // FILL the field to the cap and confirm the FRAME scrolls rather than the
    // dialog growing without bound.
    const before = (await dlg.boundingBox())!.height;
    await draft.fill(Array.from({ length: 45 }, (_, i) => `bulk-${i}`).join(","));
    await draft.press("Enter");
    await expect(dlg.getByRole("button", { name: "Remove bulk-44" })).toBeVisible();

    const frame = await chipText.evaluate((el) => {
      const f = el.closest("div[class*='frame']") as HTMLElement;
      return { client: f.clientHeight, scroll: f.scrollHeight, max: getComputedStyle(f).maxHeight };
    });
    expect(frame.max).toBe("120px");
    expect(frame.client).toBeLessThanOrEqual(120);
    expect(frame.scroll).toBeGreaterThan(frame.client);

    // The dialog grew by at most the field's own cap, not by 50 chip rows.
    const after = (await dlg.boundingBox())!.height;
    expect(after - before).toBeLessThanOrEqual(120);
  });

  // The queue defers each onAdd by a tick, so the FIRST accepted tag is
  // emitted synchronously instead: a draft committed by the blur that clicking
  // Save itself causes has to be applied before the submit handler reads the
  // list, or the commonest path there is — type a tag, click Save — loses it.
  test("a draft committed by blur alone still reaches the submitted list", async ({ page }) => {
    const ctx = await gotoDetail(page);
    await page.getByRole("button", { name: "Edit tags" }).click();
    const dlg = dialog(page);
    const save = dlg.getByRole("button", { name: "Save", exact: true });

    // No Enter — the commit happens on blur.
    await dlg.getByLabel("Tags").fill("typed-not-entered");
    await save.click();

    // Committing on blur adds a chip, which grows the field and moves the
    // footer out from under the pointer, so that first click can land on
    // nothing. The layout shift is not what this test is about — the tag surviving is.
    // Click again if the dialog is still open.
    await expect(dlg.getByRole("button", { name: "Remove typed-not-entered" })).toBeVisible();
    if (await dlg.isVisible()) await save.click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    expect(ctx.calls.tags).toHaveLength(1);
    expect(ctx.calls.tags[0]).toContain("typed-not-entered");
  });
});

/* ======================== 3 · fixed IPs (0..n collection) ================= */

test.describe("Ports detail — Fixed IPs (mock)", () => {
  test("Add fixed IP (action-bar): PUT replaces the WHOLE array (existing + new)", async ({ page }) => {
    const ctx = await gotoDetail(page);
    // Add fixed IP is a primary action-bar control for an editable port.
    await page.getByRole("button", { name: "Add fixed IP" }).click();

    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    await dlg.getByLabel("Subnet").selectOption("sub-1b");
    await dlg.getByLabel("IP address").fill("10.0.1.9");
    // The dialog TITLE is "Add fixed IP"; its submit is the generated bare verb.
    // `exact` keeps it off the action-bar trigger behind the modal.
    await dlg.getByRole("button", { name: "Add", exact: true }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    // Verb-identity: the trigger/dialog verb ("Add") is the one that survives
    // to the toast — never VERBS.create's "Creating/Created".
    await expect(toastTitle(page, "success")).toContainText("Added Fixed IP 10.0.1.9");
    expect(ctx.calls.put).toHaveLength(1);
    const patch = ctx.calls.put[0] as { fixed_ips?: Array<{ subnet_id?: string; ip_address?: string }> };
    expect(patch.fixed_ips).toEqual(
      expect.arrayContaining([
        { subnet_id: "sub-1", ip_address: "10.0.0.42" }, // pre-existing, preserved
        { subnet_id: "sub-1b", ip_address: "10.0.1.9" }, // newly added
      ]),
    );
    expect(patch.fixed_ips).toHaveLength(2);
  });

  test("Remove fixed IP: destructive confirm carries the connectivity-drop WARNING caveat; PUT omits it", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page);
    await expandSection(page, /Fixed IPs/);
    await page.getByRole("button", { name: "Remove fixed IP 10.0.0.42" }).click();

    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole("heading", { name: "Remove fixed IP" })).toBeVisible();
    await expect(
      dlg.getByText(/changes this port.s addressing and can drop connectivity on a live port/),
    ).toBeVisible();

    await dlg.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });

    const patch = ctx.calls.put[0] as { fixed_ips?: unknown[] };
    expect(patch.fixed_ips).toEqual([]);
  });

  test("removing the last fixed IP shows the empty state (Add fixed IP stays in the action bar)", async ({
    page,
  }) => {
    await gotoDetail(page, {
      port: { ...detailPort(), fixed_ips: [] },
    });
    await expandSection(page, /Fixed IPs/);
    await expect(page.getByText("No fixed IPs: this port holds no addresses.")).toBeVisible();
    // Add fixed IP is the primary action-bar control, not an in-section button.
    await expect(page.getByRole("button", { name: "Add fixed IP" })).toBeVisible();
  });
});

/* =================== 4 · address pairs — port-security gate ======= */

test.describe("Ports detail — address pairs (mock)", () => {
  test("port security OFF: 'Add address pair' is disabled with the exact reason", async ({
    page,
  }) => {
    await gotoDetail(page, { port: detailPortSecurityOffPort() });
    await expandSection(page, /Address Pairs/);
    const btn = page.getByRole("button", { name: "Add address pair" }).first();
    await expect(btn).toBeDisabled();
    await btn.hover();
    await expect(page.getByRole("tooltip")).toHaveText("Turn on port security to add address pairs.");
  });

  test("port security ON: add a pair → PUT replaces the whole allowed_address_pairs array", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page); // detailPort() has port_security_enabled: true
    await expandSection(page, /Address Pairs/);
    await page.getByRole("button", { name: "Add address pair" }).first().click();

    const dlg = dialog(page);
    await dlg.getByLabel("IP address").fill("10.0.0.99");
    await dlg.getByLabel("MAC address").fill("aa:bb:cc:dd:ee:ff");
    // Title "Add address pair"; the submit is the generated bare verb.
    await dlg.getByRole("button", { name: "Add", exact: true }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    // Verb-identity: the trigger/dialog verb ("Add") is the one that survives
    // to the toast — never VERBS.create's "Creating/Created".
    await expect(toastTitle(page, "success")).toContainText("Added Address Pair 10.0.0.99");
    const patch = ctx.calls.put[0] as { allowed_address_pairs?: Array<{ ip_address?: string; mac_address?: string }> };
    expect(patch.allowed_address_pairs).toEqual([
      { ip_address: "10.0.0.99", mac_address: "aa:bb:cc:dd:ee:ff" },
    ]);
  });

  test("a blank MAC omits mac_address from the pair body", async ({ page }) => {
    const ctx = await gotoDetail(page);
    await expandSection(page, /Address Pairs/);
    await page.getByRole("button", { name: "Add address pair" }).first().click();
    const dlg = dialog(page);
    await dlg.getByLabel("IP address").fill("10.0.0.50");
    await dlg.getByRole("button", { name: "Add", exact: true }).click();
    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    const patch = ctx.calls.put[0] as { allowed_address_pairs?: Array<Record<string, unknown>> };
    expect(patch.allowed_address_pairs?.[0]).toEqual({ ip_address: "10.0.0.50" });
  });

  test("remove a pair: no caveat (unlike fixed IP), PUT array without it", async ({ page }) => {
    const ctx = await gotoDetail(page, {
      port: { ...detailPort(), allowed_address_pairs: [{ ip_address: "10.0.9.9", mac_address: "aa:aa:aa:aa:aa:aa" }] },
    });
    await expandSection(page, /Address Pairs/);
    await page.getByRole("button", { name: "Remove address pair 10.0.9.9" }).click();
    const dlg = dialog(page);
    await expect(dlg.getByRole("heading", { name: "Remove address pair" })).toBeVisible();
    await dlg.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    const patch = ctx.calls.put[0] as { allowed_address_pairs?: unknown[] };
    expect(patch.allowed_address_pairs).toEqual([]);
  });
});

/* ==================== 5 · attachment-class branching (More menu) ========== */

test.describe("Ports detail — instance-attached port: Detach, not Delete (mock)", () => {
  test("Detach + Go to instance are primary; Edit is gated inside More; no Delete anywhere", async ({
    page,
  }) => {
    await gotoDetail(page, { port: detailInstancePort() });

    const detachBtn = page.getByRole("button", { name: "Detach", exact: true });
    await expect(detachBtn).toBeVisible();
    await expect(page.getByRole("link", { name: "Go to instance" })).toHaveAttribute(
      "href",
      "/servers/srv-web-01",
    );

    // Edit + Add fixed IP live disabled in the More menu (short instance reason).
    await openMore(page);
    const editItem = page.getByRole("menuitem", { name: "Edit" });
    await expect(editItem).toHaveAttribute("aria-disabled", "true");
    await editItem.locator("[data-slot='tooltip-trigger']").hover();
    await expect(page.getByRole("tooltip")).toHaveText("managed by its instance");
    // An instance-attached port has NO Delete control (Detach replaces it).
    await expect(page.getByRole("menuitem", { name: "Delete" })).toHaveCount(0);
  });

  test("Detach: confirm names the instance; port PERSISTS unattached; Delete then in More", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, { port: detailInstancePort() });
    await page.getByRole("button", { name: "Detach", exact: true }).click();

    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    // Two distinct nodes carry a "web-01…" string: the GENERATED lede names
    // the confirm's target (the PORT, web-01-eth0) and the consequence clause
    // names the INSTANCE (web-01) that loses the interface. Each is pinned to its
    // own line; a bare substring match on "web-01" resolves to both.
    await expect(dlg.getByText("Detach port web-01-eth0?")).toBeVisible();
    await expect(dlg.getByText(/^web-01 loses this network interface/)).toBeVisible();

    await dlg.getByRole("button", { name: "Detach", exact: true }).click();
    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    expect(ctx.calls.detach).toBe(1);

    // Stays on the SAME detail URL — detach never navigates.
    await expect(page).toHaveURL(new RegExp(`/ports/${detailInstancePort().id}$`));
    // Refetch reflects the new reality: unattached → Edit primary, Delete in More.
    await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole("button", { name: "Detach", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Go to instance" })).toHaveCount(0);
    await openMore(page);
    await expect(page.getByRole("menuitem", { name: "Delete" })).toBeVisible();
  });
});

test.describe("Ports detail — router-owned port: Delete gated in More + Go to router (mock)", () => {
  test("Go to router links; Delete disabled in More with the router reason; no lock glyph; no Detach", async ({
    page,
  }) => {
    await gotoDetail(page, { port: detailRouterPort() });

    await expect(page.getByRole("link", { name: "Go to router" })).toHaveAttribute(
      "href",
      "/routers/rtr-edge-01",
    );
    await expect(page.getByRole("button", { name: "Detach", exact: true })).toHaveCount(0);

    await openMore(page);
    const del = page.getByRole("menuitem", { name: "Delete" });
    await expect(del).toHaveAttribute("aria-disabled", "true");
    await del.locator("[data-slot='tooltip-trigger']").hover();
    await expect(page.getByRole("tooltip")).toHaveText("managed by its router");
    // No padlock glyph — a plain-disabled item with the trash glyph only.
    await expect(del.locator("svg")).toHaveCount(1);
  });
});

test.describe("Ports detail — DHCP system port: fully read-only (mock)", () => {
  test("Edit + Delete gated in More (system reason); no Go-to link; empty SG section", async ({ page }) => {
    await gotoDetail(page, { port: detailDhcpPort() });

    await expect(page.getByRole("link", { name: /Go to/ })).toHaveCount(0);

    await openMore(page);
    const editItem = page.getByRole("menuitem", { name: "Edit" });
    await expect(editItem).toHaveAttribute("aria-disabled", "true");
    await editItem.locator("[data-slot='tooltip-trigger']").hover();
    await expect(page.getByRole("tooltip")).toHaveText("system-managed port");
    await expect(page.getByRole("menuitem", { name: "Delete" })).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");

    await expandSection(page, /Security Groups/);
    await expect(page.getByText("System-managed: no security groups.")).toBeVisible();
  });
});

/* ============================ 6 · delete (editable) ======================= */

test.describe("Ports detail — delete an editable unattached port (mock)", () => {
  test("More → Delete → confirm → DELETE fires → navigates to /ports → success toast", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page);
    await openMore(page);
    await page.getByRole("menuitem", { name: "Delete" }).click();

    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole("heading", { name: "Delete Port" })).toBeVisible();
    await expect(dlg.getByText("This action cannot be undone.")).toBeVisible();

    const confirm = dlg.getByRole("button", { name: "Delete", exact: true });
    await expect(confirm).toBeDisabled();
    // ONE target, so the gate expects that port's own name.
    await dlg.getByLabel("Type reserved-db-vip to confirm").fill("reserved-db-vip");
    await expect(confirm).toBeEnabled();
    await confirm.click();

    await page.waitForURL("**/ports");
    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Deleted Port reserved-db-vip");
    expect(ctx.calls.delete).toBe(1);
  });

  test("a 409 race on delete surfaces Neutron's message verbatim; stays on the detail page", async ({
    page,
  }) => {
    const ctx = await gotoDetail(page, { fail: { delete409: true } });
    await openMore(page);
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const dlg = dialog(page);
    await dlg.getByLabel("Type reserved-db-vip to confirm").fill("reserved-db-vip");
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toast(page, "error")).toBeVisible({ timeout: 10_000 });
    await expect(toast(page, "error").locator("[data-description]")).toContainText(
      "Unable to complete operation on port: the port is in use.",
    );
    expect(ctx.calls.delete).toBe(1);
    await expect(page).toHaveURL(new RegExp(`/ports/${detailPort().id}$`));
  });
});

/* ============================ 7 · data states ============================= */

test.describe("Ports detail — data states (mock)", () => {
  test("loading shows the skeleton before the port resolves", async ({ page }) => {
    await installPortDetailMock(page, { delayMs: 1200 });
    await page.goto(`/ports/${detailPort().id}`);
    await expect(page.locator('[class*="skelHeaderRow"]')).toBeVisible();
    await expect(page.getByRole("heading", { name: headingName("reserved-db-vip") })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: headingName("reserved-db-vip") })).toBeVisible({
      timeout: 5_000,
    });
  });

  test("404 shows 'Port not found' with a Back button and NO Retry", async ({ page }) => {
    await gotoDetail(page, { fail: { notFound: true } });
    await expect(page.getByRole("heading", { name: "Port not found" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
    await page.getByRole("button", { name: "Back to Ports" }).last().click();
    await page.waitForURL("**/ports");
  });

  test("500 shows 'Couldn't load this port' with Retry, which recovers", async ({ page }) => {
    const ctx = await gotoDetail(page, { fail: { get: true } });
    await expect(page.getByRole("heading", { name: "Couldn’t load this port" })).toBeVisible();
    await expect(page.getByText(/network service did not answer/)).toBeVisible();

    ctx.fail.get = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByRole("heading", { name: headingName("reserved-db-vip") })).toBeVisible();
  });

  test("no session redirects to /login (never a blank/error detail chrome)", async ({ page }) => {
    await page.goto(`/ports/${detailPort().id}`);
    await page.waitForURL("**/login");
  });
});

/* ============================ 8 · accessibility ============================ */

test.describe("Ports detail — accessibility", () => {
  // Zero axe violations at any impact level, color-contrast excepted
  // (CONTRIBUTING.md, "Accessibility baseline") — same pattern as
  // e2e/databases-detail.spec.ts's own sweep.
  test("basic axe sweep — ready state (color-contrast excepted)", async ({ page }) => {
    await gotoDetail(page);
    await expect(page.getByRole("heading", { name: headingName("reserved-db-vip") })).toBeVisible();
    const results = await new AxeBuilder({ page }).disableRules(["color-contrast"]).analyze();
    expect(
      results.violations,
      results.violations.map((v) => `${v.id} (${v.impact}): ${v.help}`).join("\n"),
    ).toEqual([]);
  });
});
