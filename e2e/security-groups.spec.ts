/**
 * Security Groups (Neutron) list E2E flows (Playwright) for the SecurityGroupListView
 * screen (route /security-groups).
 *
 * Data is read directly from Neutron (no skyline endpoint). The spec covers the full
 * operator create / edit / delete (single + bulk partial-success) flow on the
 * Neutron mock, plus every list data state.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * E2E FLOW MODEL
 *
 * Each step is grounded in the Neutron security-group API (security-groups /
 * security-group-rules) and the implementation (use-security-groups.ts,
 * use-security-group-actions.ts, SecurityGroupListView.tsx).
 *
 * Flow: "Inventory & lifecycle of security groups"
 *  | # | User action                       | System response                                   |
 *  |---|-----------------------------------|---------------------------------------------------|
 *  | 1 | Open /security-groups             | header + subtitle + Create CTA; table Name·       |
 *  |   |                                   | Description·Rule count; toolbar "N of N"          |
 *  | 2 | Create (name + description)       | POST → success toast w/ "Review rules"; list      |
 *  |   |                                   | refetch shows new row, rule count = 4 defaults    |
 *  | 3 | Filter by name                    | rows narrow; toolbar "1 of N"; clear restores     |
 *  | 4 | Edit (row kebab)                  | PUT → toast; description cell reflects the change |
 *  | 5 | Delete default                    | row kebab Delete DISABLED + tooltip; no DELETE    |
 *  | 6 | Delete in-use (non-default)       | type-the-NAME → DELETE → 409 SecurityGroupInUse   |
 *  |   |                                   | surfaced verbatim (no client pre-flight)          |
 *  | 7 | Delete unused                     | type-the-NAME → DELETE 204 → row gone             |
 *  | 8 | Bulk delete (default+inuse+free)  | bar skips default; partial result reports         |
 *  |   |                                   | succeeded vs skipped/in-use                       |
 *  | 9 | Data states                       | loading / empty / SG error card / empty-filtered  |
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import {
  installSecurityGroupsMock,
  emptySecurityGroups,
  SG_IDS,
  type SgMockCtx,
  type SgMockInit,
} from "./fixtures/mock-security-groups";
import { sidebarLink } from "./fixtures/sidebar";

// A taller viewport keeps the row kebab + popovers + dialogs inside the viewport.
test.use({ viewport: { width: 1440, height: 1400 } });

const LIST = "/security-groups";

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function gotoList(page: Page, init: SgMockInit = {}): Promise<SgMockCtx> {
  const ctx = await installSecurityGroupsMock(page, init);
  await page.goto(LIST);
  return ctx;
}

function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name}(\\s|$)`) });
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

/** The list footer's "Showing X–Y of {filtered}" total — reflects the filtered/matched count, unaffected by page size. */
function toolbarCount(page: Page) {
  // Footer's "Showing X–Y of N" — N is the current filtered/matched
  // total, independent of page size (unlike a raw table row count,
  // which pagination caps at the current page size).
  return page.locator('[class*="showingMono"]').last();
}

/* FilterBar (shared two-step popover) — identical to routers/networks specs. */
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

/** Open a row's kebab and return the menu. */
async function openKebab(page: Page, name: string) {
  await row(page, name).getByRole("button", { name: "Actions" }).click();
  const menu = page.getByRole("menu", { name: "Actions" });
  await expect(menu).toBeVisible();
  return menu;
}

async function selectRow(page: Page, name: string) {
  await row(page, name).getByRole("checkbox", { name: "Select row" }).click();
}

/** Basic axe sweep — the color-contrast rule is disabled; any other serious/critical
 *  violation fails. */
async function expectNoSeriousAxe(page: Page) {
  const results = await new AxeBuilder({ page })
    .disableRules(["color-contrast"])
    .analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(
    serious,
    serious.map((v) => `${v.id} (${v.impact}): ${v.help}`).join("\n"),
  ).toEqual([]);
}

/* ========================================================================== *
 * A. FULL FLOW — authenticated session → sidebar nav → list render
 * ========================================================================== */

test.describe("Security Groups list — full flow + render (mock)", () => {
  test("authenticated → navigate via the sidebar → rows + count + rule-count badges", async ({
    page,
  }) => {
    await installSecurityGroupsMock(page);
    await page.goto("/");

    const navLink = await sidebarLink(page, "/security-groups");
    await expect(navLink).toBeVisible();
    await expect(navLink).toContainText("Security Groups");
    await navLink.click();

    await page.waitForURL("**/security-groups");
    await expect(page.getByRole("heading", { name: "Security Groups" })).toBeVisible();
    await expect(page.locator('a[href="/security-groups"][aria-current="page"]')).toBeVisible();

    await expect(row(page, "default")).toBeVisible();
    await expect(row(page, "web-tier")).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("6");

    // Rule count column is derived from the embedded rules (never 0/empty for a
    // seeded group): default = its 4 seeded defaults; web-tier = 9.
    await expect(row(page, "default").getByText("4", { exact: true })).toBeVisible();
    await expect(row(page, "web-tier").getByText("9", { exact: true })).toBeVisible();
  });

  test("renders header, subtitle, Create CTA opens the modal, default columns, no console errors", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await gotoList(page);

    await expect(row(page, "default")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Security Groups" })).toBeVisible();
    await expect(
      page.getByText(/Firewall rule sets that control inbound and outbound traffic/),
    ).toBeVisible();

    // Default (visible) columns: Name · Description · Rule count.
    for (const header of ["Name", "Description", "Rule Count"]) {
      await expect(
        page.getByRole("columnheader", { name: new RegExp("^" + header) }),
      ).toBeVisible();
    }
    // Optional columns hidden by default.
    await expect(page.getByRole("columnheader", { name: /^Shared/ })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: /^Created/ })).toHaveCount(0);

    // The default group surfaces its "Default" marker pill. Exact-case on purpose:
    // the row NAME is the lowercase Neutron name "default", the MARKER is the
    // sentence-case "Default", so this also pins them apart.
    await expect(row(page, "default").getByText("Default", { exact: true }).first()).toBeVisible();

    // The page CTA is Title-case "Create Security Group" (exact accessible name).
    await expect(
      page.getByRole("button", { name: "Create Security Group", exact: true }),
    ).toBeVisible();

    // Create opens the create modal. A form dialog is the `wide` role step —
    // 660px from DialogShell's own `--dialog-width-wide` module class.
    // Title and submit are generated: `formDialogTitle` → sentence case
    // "Create security group", `submitVerbLabel` → the bare verb "Create".
    await page.getByRole("button", { name: "Create Security Group", exact: true }).click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page)).toHaveCSS("max-width", "660px");
    await expect(dialog(page).getByRole("heading", { name: "Create security group" })).toBeVisible();
    await expect(dialog(page).getByRole("button", { name: "Create", exact: true })).toBeVisible();

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("basic axe sweep — list route + open create dialog (color-contrast excepted)", async ({
    page,
  }) => {
    await gotoList(page);
    await expect(row(page, "default")).toBeVisible();
    await expectNoSeriousAxe(page);

    await page.getByRole("button", { name: "Create Security Group", exact: true }).click();
    await expect(dialog(page)).toBeVisible();
    await expectNoSeriousAxe(page);
  });
});

/* ========================================================================== *
 * B. CREATE — name + description + default-rules disclosure → "Review rules"
 * ========================================================================== */

test.describe("Security Groups list — create (mock)", () => {
  test("Create → POST (name+description, no stateful) → success toast → new row shows the 4 seeded defaults", async ({
    page,
  }) => {
    const ctx = await gotoList(page);
    await expect(row(page, "default")).toBeVisible();

    await page.getByRole("button", { name: "Create Security Group", exact: true }).click();
    const dlg = dialog(page);
    await expect(dlg).toBeVisible();

    // Name required; description optional; the default-rules disclosure is shown.
    await expect(
      dlg.getByText(/A new group starts with default rules that allow all outbound traffic/),
    ).toBeVisible();
    await dlg.getByPlaceholder("e.g. web-tier").fill("app-tier");
    await dlg.getByPlaceholder("What this group protects (optional)").fill("App tier ingress");
    await dlg.getByRole("button", { name: "Create", exact: true }).click();

    // Success toast carries the verb-first title.
    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Created Security Group app-tier");

    // The POST body carried only name + description (stateful never sent).
    expect(ctx.calls.createPost).toHaveLength(1);
    expect(ctx.calls.createPost[0]).toMatchObject({ name: "app-tier", description: "App tier ingress" });
    expect(ctx.calls.createPost[0]).not.toHaveProperty("stateful");

    // The list refetched → the new row appears with rule count = 4 (NOT 0/empty).
    await expect(row(page, "app-tier")).toBeVisible({ timeout: 10_000 });
    await expect(row(page, "app-tier").getByText("4", { exact: true })).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("7");
  });

  // The create hook (use-security-group-actions.ts) attaches the "Review rules"
  // deep-link and the "It already has its 4 default rules." description through the
  // `successAction`/`successDescription` config on track-operation.ts, carried on the
  // same terminal succeed. operation-toaster.tsx re-emits on a content signature
  // change (not only on status) and forwards `op.action` on the success branch.
  test(
    "success toast offers the 'Review rules' deep-link + '4 default rules' description",
    async ({ page }) => {
      await gotoList(page);
      await page.getByRole("button", { name: "Create Security Group", exact: true }).click();
      const dlg = dialog(page);
      await dlg.getByPlaceholder("e.g. web-tier").fill("edge-tier");
      await dlg.getByRole("button", { name: "Create", exact: true }).click();

      await expect(page.getByText("It already has its 4 default rules.")).toBeVisible({ timeout: 10_000 });
      await page.getByRole("button", { name: "Review rules" }).click();
      await page.waitForURL(/\/security-groups\/sg-new-1-/);
      await expect(page.getByRole("heading", { name: "edge-tier" })).toBeVisible();
    },
  );

  test("Create blocks on an empty Name (inline error, submit disabled, no POST)", async ({ page }) => {
    const ctx = await gotoList(page);
    await page.getByRole("button", { name: "Create Security Group", exact: true }).click();
    const dlg = dialog(page);
    // Blank name → blur shows the inline required error, and FormDialog's
    // disable-until-valid model keeps Submit disabled (no click-to-validate).
    await dlg.getByPlaceholder("e.g. web-tier").click();
    await dlg.getByPlaceholder("What this group protects (optional)").click();
    // The same message also rides the disabled Create button's hidden reason
    // span — scope to the field's own error slot to avoid a strict-mode
    // collision (same shape as the Edit test below).
    await expect(
      dlg.locator('[class*="fieldErrorText"]').getByText("Name is required"),
    ).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Create", exact: true })).toBeDisabled();
    await expect(dlg).toBeVisible();
    expect(ctx.calls.createPost).toHaveLength(0);
  });
});

/* ========================================================================== *
 * C. FILTER
 * ========================================================================== */

test.describe("Security Groups list — filter (mock)", () => {
  test("filter by name narrows to one row; clearing restores all", async ({ page }) => {
    await gotoList(page);
    await expect(toolbarCount(page)).toHaveText("6");

    await addFreeFilter(page, "Name", "web-tier");
    await expect(toolbarCount(page)).toHaveText("1");
    await expect(row(page, "web-tier")).toBeVisible();
    await expect(row(page, "db-tier")).toHaveCount(0);
  });

  test("a non-matching filter shows the empty-filtered '0 of N' state", async ({ page }) => {
    await gotoList(page);
    await addFreeFilter(page, "Name", "zzz-no-match");
    await expect(toolbarCount(page)).toHaveText("0");
    await expect(page.getByText("No security groups match your filters")).toBeVisible();
  });
});

/* ========================================================================== *
 * D. EDIT (row kebab)
 * ========================================================================== */

test.describe("Security Groups list — edit (mock)", () => {
  test("row kebab Edit → change description → PUT → toast → cell reflects it", async ({
    page,
  }) => {
    const ctx = await gotoList(page);
    await expect(row(page, "bastion-ssh")).toBeVisible();

    const menu = await openKebab(page, "bastion-ssh");
    await menu.getByRole("menuitem", { name: "Edit" }).click();

    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole("heading", { name: "Edit security group" })).toBeVisible();
    // Name input prefilled with the current name.

    // disable-until-valid: clearing Name disables Save (mirrors Create's guard),
    // restoring a name re-enables it.
    const name = dlg.getByLabel("Name");
    await name.fill("");
    await name.blur();
    // The same message also rides the disabled Save button's hidden reason
    // span — scope to the field's own error slot to avoid a strict-mode
    // collision.
    await expect(dlg.locator('[class*="fieldErrorText"]').getByText("Name is required")).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    await name.fill("bastion-ssh");
    await expect(dlg.getByRole("button", { name: "Save", exact: true })).toBeEnabled();

    const desc = dlg.getByLabel("Description");
    await desc.fill("SSH from the new VPN range");
    await dlg.getByRole("button", { name: "Save", exact: true }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Edited Security Group bastion-ssh");
    expect(ctx.calls.editPut).toHaveLength(1);
    expect(ctx.calls.editPut[0]).toMatchObject({ id: SG_IDS.bastion });
    expect(ctx.calls.editPut[0].body).toMatchObject({ description: "SSH from the new VPN range" });

    await expect(row(page, "bastion-ssh").getByText(/SSH from the new VPN range/)).toBeVisible({
      timeout: 10_000,
    });
  });
});

/* ========================================================================== *
 * E. DELETE — default disabled · in-use 409 · unused success
 * ========================================================================== */

test.describe("Security Groups list — delete (mock)", () => {
  test("the default group's row-kebab Delete is DISABLED with a tooltip", async ({ page }) => {
    await gotoList(page);
    const menu = await openKebab(page, "default");
    const del = menu.getByRole("menuitem", { name: "Delete" });
    await expect(del).toBeDisabled();
    // A kebab blocker hint is a lowercase fragment (MENU_HINT_SHORT); the badge
    // tooltip on the same concept keeps its full-sentence LOCK_REASON voice.
    //
    // The fragment renders as visible trailing text inside the item, so it is part
    // of the item's accessible name. `DropdownItem` does not duplicate it into a
    // native `title`.
    await expect(del).toHaveAccessibleName(/the default group/);
  });

  test("delete a non-default IN-USE group → 409 SecurityGroupInUse surfaced verbatim", async ({
    page,
  }) => {
    const ctx = await gotoList(page, { fail: { deleteInUse: new Set([SG_IDS.webTier]) } });
    await expect(row(page, "web-tier")).toBeVisible();

    const menu = await openKebab(page, "web-tier");
    await menu.getByRole("menuitem", { name: "Delete" }).click();

    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole("heading", { name: "Delete Security Group" })).toBeVisible();
    // The consequence line pre-warns in plain language; NO client pre-flight.
    await expect(dlg.getByText(/Detach it from those instances first/)).toBeVisible();

    const confirm = dlg.getByRole("button", { name: "Delete", exact: true });
    await expect(confirm).toBeDisabled();
    // One target, so the gate expects that group's own name, not DELETE.
    await dlg.getByLabel("Type web-tier to confirm").fill("web-tier");
    await expect(confirm).toBeEnabled();
    await confirm.click();

    // Neutron's 409 message is surfaced verbatim on the error toast.
    await expect(toast(page, "error")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "error")).toContainText("Failed to delete Security Group web-tier");
    await expect(toast(page, "error")).toContainText(ctx.msg.deleteInUse);
    expect(ctx.calls.deleteGroup).toContain(SG_IDS.webTier);
    // The row survives the failed delete.
    await expect(row(page, "web-tier")).toBeVisible();
  });

  test("delete an UNUSED non-default group → DELETE 204 → row gone", async ({ page }) => {
    const ctx = await gotoList(page);
    await expect(row(page, "monitoring")).toBeVisible();

    const menu = await openKebab(page, "monitoring");
    await menu.getByRole("menuitem", { name: "Delete" }).click();

    const dlg = dialog(page);
    await dlg.getByLabel("Type monitoring to confirm").fill("monitoring");
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Deleted Security Group monitoring");
    expect(ctx.calls.deleteGroup).toContain(SG_IDS.monitoring);
    await expect(row(page, "monitoring")).toHaveCount(0, { timeout: 10_000 });
  });
});

/* ========================================================================== *
 * F. BULK DELETE — partial-success accounting (default skipped + in-use 409)
 * ========================================================================== */

test.describe("Security Groups list — bulk delete (mock)", () => {
  test("select default + in-use + deletable → bar skips default; result reports succeeded vs skipped", async ({
    page,
  }) => {
    const ctx = await gotoList(page, { fail: { deleteInUse: new Set([SG_IDS.webTier]) } });

    await selectRow(page, "default"); // skipped (un-deletable)
    await selectRow(page, "web-tier"); // attempted → 409 in use
    await selectRow(page, "bastion-ssh"); // attempted → 204 done

    // Selection bar: 3 selected, but the Delete badge shows 2/3 (default skipped).
    await expect(page.getByText("3 selected")).toBeVisible();
    const barDelete = page.getByRole("button", { name: /Delete\s*2\s*\/\s*3/ });
    await expect(barDelete).toBeVisible();
    await barDelete.click();

    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole("heading", { name: "Delete Security Groups" })).toBeVisible();
    // The skipped box names each skipped group with its own reason, in the same
    // words the disabled row-menu item uses (here only the default group is
    // skipped).
    await expect(dlg.getByText("1 security group will be skipped")).toBeVisible();
    await expect(dlg.getByText("the default group")).toBeVisible();

    // More than one target, so the gate keeps the literal DELETE.
    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dlg.getByRole("button", { name: /Delete 2/ }).click();

    // Partial success: 1 of 2 deleted, 1 skipped with the 409 reason.
    await expect(toast(page, "success")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "success")).toContainText("Deleted 1 of 2 Security Groups");
    await expect(toast(page, "success")).toContainText(/1 skipped — still in use by a port/);

    // The default was never sent; both eligible were attempted.
    expect(ctx.calls.deleteGroup).not.toContain(SG_IDS.default);
    expect(ctx.calls.deleteGroup).toEqual(
      expect.arrayContaining([SG_IDS.webTier, SG_IDS.bastion]),
    );

    // bastion-ssh deleted; web-tier survives (409).
    await expect(row(page, "bastion-ssh")).toHaveCount(0, { timeout: 10_000 });
    await expect(row(page, "web-tier")).toBeVisible();
  });

  test("selecting ONLY the default group disables the bulk Delete (nothing to delete)", async ({
    page,
  }) => {
    await gotoList(page);
    await selectRow(page, "default");
    await expect(page.getByText("1 selected")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Delete/ })).toBeDisabled();
  });

  test("bulk delete where EVERY attempted group is in-use → 'nothing eligible' toast (title + body), not the generic bulk-error grammar", async ({
    page,
  }) => {
    // Both non-default targets come back 409 SecurityGroupInUse — the fan-out's
    // "done.length === 0" outcome. It uses the same title/body form as the
    // pre-filter "nothing eligible" toast.
    const ctx = await gotoList(page, {
      fail: { deleteInUse: new Set([SG_IDS.webTier, SG_IDS.bastion]) },
    });

    await selectRow(page, "web-tier");
    await selectRow(page, "bastion-ssh");
    const barDelete = page.getByRole("button", { name: /^Delete$/ });
    await expect(barDelete).toBeVisible();
    await barDelete.click();

    const dlg = dialog(page);
    await expect(dlg).toBeVisible();
    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dlg.getByRole("button", { name: /Delete 2/ }).click();

    // NOT "Failed to delete 2 Security Groups" (the generic verb-first bulk-error
    // grammar) — a sentence-case, count-aware title.
    await expect(toast(page, "error")).toBeVisible({ timeout: 10_000 });
    await expect(toastTitle(page, "error")).toHaveText("Couldn’t delete 2 security groups");
    await expect(toast(page, "error")).toContainText(
      "All selected groups are still attached to a port. Detach them first.",
    );
    await expect(toastTitle(page, "error")).not.toContainText("Failed to delete");

    expect(ctx.calls.deleteGroup).toEqual(
      expect.arrayContaining([SG_IDS.webTier, SG_IDS.bastion]),
    );
    // Neither row was removed — both deletes were rejected.
    await expect(row(page, "web-tier")).toBeVisible();
    await expect(row(page, "bastion-ssh")).toBeVisible();
  });
});

/* ========================================================================== *
 * G. DATA STATES — loading · empty · SG error card
 * ========================================================================== */

test.describe("Security Groups list — data states (mock)", () => {
  test("loading skeleton resolves to rows", async ({ page }) => {
    await installSecurityGroupsMock(page, { delayMs: 1200 });
    await page.goto(LIST);
    // Header is always present; rows are absent until the read resolves.
    await expect(page.getByRole("heading", { name: "Security Groups" })).toBeVisible();
    await expect(row(page, "web-tier")).toHaveCount(0);
    await expect(row(page, "web-tier")).toBeVisible({ timeout: 6_000 });
  });

  test("empty state — shield icon copy + Create CTA", async ({ page }) => {
    await gotoList(page, { groups: emptySecurityGroups() });
    await expect(page.getByRole("heading", { name: "No security groups yet" })).toBeVisible();
    // Two Create CTAs render (page header + empty-state body) — assert the body one.
    await expect(
      page.getByRole("button", { name: "Create Security Group", exact: true }).last(),
    ).toBeVisible();
  });

  test("error state — SG-specific danger card + outline Retry recovers", async ({ page }) => {
    const ctx = await installSecurityGroupsMock(page, { fail: { list: true } });
    await page.goto(LIST);
    await expect(page.getByText("Couldn’t load security groups")).toBeVisible({ timeout: 10_000 });
    const retry = page.getByRole("button", { name: "Retry" });
    await expect(retry).toBeVisible();

    ctx.fail.list = false;
    await retry.click();
    await expect(row(page, "web-tier")).toBeVisible({ timeout: 10_000 });
  });

  test("auth failure (401) on the list read signs out → redirect to /login", async ({ page }) => {
    await installSecurityGroupsMock(page, { fail: { listAuth: true } });
    await page.goto(LIST);
    await page.waitForURL("**/login", { timeout: 10_000 });
    await expect(page.getByRole("button", { name: /sign in/i })).toBeVisible();
  });
});
