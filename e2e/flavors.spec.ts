/**
 * Flavors (Nova) read-only list + View dialog + Launch deep-link E2E flows
 * (Playwright) for the flavors list screen (`/flavors`).
 *
 * E2E FLOW MODEL (read-only reference list: NO status chip, NO auto-refresh,
 * NO create/edit/delete). The single member action is "Launch instance with this flavor".
 * The load-bearing areas:
 *
 *   1. List ........ columns (Name · vCPUs · RAM GiB · Root Disk · Category chip);
 *                    default sort size-ascending (vCPUs asc → RAM asc) with the
 *                    vCPUs=4 tie group s1.private(16 GiB) BEFORE r1.large(32 GiB);
 *                    RAM rendered in GiB ("0.5 GiB", "8 GiB"); the shared list toolbar;
 *                    "{filtered} of {total} flavors" count.
 *   2. Data states . loading skeleton · empty (iconed, "No flavors available",
 *                    NO create CTA) · error (danger panel + verbatim Nova copy +
 *                    Retry) · empty-filtered ("No flavors match your filters").
 *   3. Filter ...... by Category and by Access (Public/Private); the count updates.
 *   4. Taxonomy ..... `flavor_families` empty/error ⇒ Category COLUMN AND FACET
 *                    omitted, list still renders.
 *   5. View ........ read-only spec KV (RAM GiB + MiB context, Category and
 *                    Access as plain words, Disabled-only-when-disabled,
 *                    Description-only-when-set, copyable ID) + the extra specs,
 *                    one row per property inside the "Details" disclosure, in
 *                    their three states: populated (ordered namespace-then-key) /
 *                    EMPTY dict ({}) → the "No extra specs" body line, no
 *                    disclosure / "Extra specs aren’t available." (absent). The
 *                    dialog's accessible name is the generated "View Flavor";
 *                    the flavor name is the subject line beneath it.
 *   6. Launch ...... "Launch instance with this flavor" (row kebab AND the View's
 *                    PRIMARY footer action, beside an outline Close) →
 *                    `/servers/new?flavor=<id>` and the create flow PRESELECTS
 *                    that flavor; on a DISABLED flavor the View's Launch action
 *                    is simply absent (header X only) and the kebab item is
 *                    disabled-with-reason ("disabled, can’t launch new instances").
 *
 * Nova MV 2.79 `GET /flavors/detail` is the only read; the Category is derived
 * from each flavor's extra_specs against the skyline `flavor_families` taxonomy
 * (see fixtures/mock-flavors.ts). READ-ONLY — no mutation endpoint is modeled.
 */
import { test, expect, type Locator, type Page } from "@playwright/test";

import {
  installFlavorsMock,
  defaultFlavors,
  FL,
  FL_NAME,
  type FlavorsMockCtx,
  type FlavorsMockInit,
} from "./fixtures/mock-flavors";
import { sidebarLink } from "./fixtures/sidebar";

const FLAVORS_LIST = "/flavors";

// A taller viewport keeps the row kebab + dialog inside the viewport.
test.use({ viewport: { width: 1440, height: 1400 } });

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function gotoFlavors(page: Page, init: FlavorsMockInit = {}): Promise<FlavorsMockCtx> {
  const ctx = await installFlavorsMock(page, init);
  await page.goto(FLAVORS_LIST);
  return ctx;
}

/** A data row located by its flavor name (word-bounded so "m1.large" ≠ "m1.xlarge"). */
function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name.replace(/\./g, "\\.")}(\\s|$)`) });
}

/** The Name-cell button that opens the View dialog. Its accessible name is the
 *  flavor name itself (the `title="View …"` does NOT win over the text content);
 *  a DISABLED flavor's button reads "<name> Disabled", so anchor on the prefix. */
function nameButton(page: Page, name: string) {
  return row(page, name).getByRole("button", { name: new RegExp(`^${name.replace(/\./g, "\\.")}`) });
}

/** The list footer's "Showing X–Y of {filtered}" total — reflects the filtered/matched count, unaffected by page size. */
function toolbarCount(page: Page) {
  // Footer's "Showing X–Y of N" — N is the current filtered/matched
  // total, independent of page size (unlike a raw table row count,
  // which pagination caps at the current page size).
  return page.locator('[class*="showingMono"]').last();
}

/** Open a row's kebab and return its menu. */
async function openKebab(page: Page, name: string) {
  await row(page, name).getByRole("button", { name: "Actions" }).click();
  const menu = page.getByRole("menu", { name: "Actions" });
  await expect(menu).toBeVisible();
  return menu;
}

/** The View dialog's accessible name is the flavor's OWN name (it IS the
 *  header title); the resource type rides along beside it as a small eyebrow. */
const FL_KIND = "Flavor";

/** Open the View dialog by clicking the flavor Name cell (NOT a navigation).
 *  Asserts BOTH the dialog name (the flavor) and the type eyebrow, so "which
 *  flavor am I looking at, and what kind of thing is it" stays covered. */
async function openView(page: Page, name: string) {
  await nameButton(page, name).click();
  const dlg = page.getByRole("dialog", { name });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByText(FL_KIND, { exact: true })).toBeVisible();
  return dlg;
}

/** A dialog row's VALUE. The body is a definition list, so the value is the dd
 *  right after the dt carrying that label — precise enough to assert on one
 *  row when several share a rendering (two MissDashes, three zeros). */
function valueOf(dlg: Locator, label: string) {
  return dlg
    .locator("dt")
    .filter({ hasText: new RegExp(`^${label}$`) })
    .locator("xpath=following-sibling::dd[1]");
}

/** Bump rows-per-page to 50 so every seeded flavor renders on one page (the
 *  default page size is 10 and the directory has 14). */
async function showAllRows(page: Page) {
  await page.getByRole("combobox", { name: "Rows per page" }).selectOption("50");
}

/** Open the two-step FilterBar, pick an enum field, then a value option. The
 *  field options carry a trailing hint — the count of choices behind the field
 *  ("Category 5") — so anchor the field match on its prefix; the value rows are
 *  bare labels (exact). */
async function applyEnumFilter(page: Page, field: string, valueLabel: string) {
  await page.getByRole("combobox", { name: "Filter field" }).click();
  const panel = page.locator("[data-cf-filter-panel]");
  await expect(panel).toBeVisible();
  await panel.getByRole("option", { name: new RegExp(`^${field}\\b`) }).first().click();
  await panel.getByRole("option", { name: valueLabel, exact: true }).first().click();
}

/* ========================================================================== *
 * A. ENTRY + RENDER — authenticated nav → list render + columns + count +      *
 *    default size-ascending sort (vCPUs=4 tie: s1.private BEFORE r1.large).     *
 * ========================================================================== */

test.describe("Flavors — entry + render (mock)", () => {
  test("authenticated → sidebar nav → rows + count + columns + GiB RAM; NO status/create/auto-refresh", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await installFlavorsMock(page);
    await page.goto("/");

    const navLink = await sidebarLink(page, "/flavors");
    await expect(navLink).toBeVisible();
    await navLink.click();
    await page.waitForURL("**/flavors");

    await expect(page.getByRole("heading", { name: "Flavors", exact: true })).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("14");

    // Default visible columns: Name (locked) · vCPUs · RAM · Root Disk · Category.
    for (const header of ["Name", "vCPUs", "RAM", "Root Disk", "Category"]) {
      await expect(page.getByRole("columnheader", { name: new RegExp("^" + header) })).toBeVisible();
    }
    // Read-only reference data ⇒ NO Status column.
    await expect(page.getByRole("columnheader", { name: /^Status/ })).toHaveCount(0);
    // The Name cell is a View button (never a navigation).
    await expect(nameButton(page, "m1.small")).toBeVisible();
    // `View <name>` only repeated the label already on screen — the link-like
    // name button carries no native title.
    await expect(nameButton(page, "m1.small")).not.toHaveAttribute("title");

    // RAM renders in GiB — integer when whole, one decimal for 512 MiB.
    await expect(row(page, "t1.nano").getByText("0.5 GiB")).toBeVisible();
    await expect(row(page, "m1.large").getByText("8 GiB")).toBeVisible();

    // Read-only envelope: the shared list toolbar (Updated / Refresh / Auto /
    // Columns, standard on every list), and NONE of the stateful affordances.
    await expect(page.getByRole("button", { name: "Refresh" })).toBeVisible();
    await expect(
      page.getByRole("tablist", { name: "Auto-refresh interval" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^Create/ })).toHaveCount(0);

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("default sort is size-ascending (vCPUs asc → RAM asc); the vCPUs=4 tie orders s1.private (16 GiB) BEFORE r1.large (32 GiB)", async ({
    page,
  }) => {
    await gotoFlavors(page);
    await expect(toolbarCount(page)).toHaveText("14");

    // Read the rendered Name-cell order from the (page-1) table body. The Name
    // button carries no `title` (it only ever repeated the visible label); the
    // name itself is the inner span wearing the shared `.cf-resource-link`
    // class, which is a stable global — the module class beside it is hashed and
    // would not survive a production build.
    const names = await page
      .locator("table button .cf-resource-link")
      .evaluateAll((els) => els.map((e) => e.textContent?.trim() ?? ""));

    // The two smallest are the 1-vCPU pair, ascending by RAM (t1.nano 512 MiB
    // before m1.small 2 GiB).
    expect(names[0]).toBe("t1.nano");
    expect(names[1]).toBe("m1.small");

    // The vCPUs=4 tie group, ordered by RAM asc: c1.medium(4) z1.large(8)
    // m1.large(8) s1.private(16) r1.large(32). The load-bearing assertion:
    // s1.private (16 GiB) sorts BEFORE r1.large (32 GiB).
    const sPriv = names.indexOf("s1.private");
    const rLarge = names.indexOf("r1.large");
    expect(sPriv).toBeGreaterThan(-1);
    expect(rLarge).toBeGreaterThan(-1);
    expect(sPriv).toBeLessThan(rLarge);

    // And the whole vCPUs=4 block is internally RAM-ascending.
    const cMed = names.indexOf("c1.medium");
    const zLarge = names.indexOf("z1.large");
    const mLarge = names.indexOf("m1.large");
    expect(cMed).toBeLessThan(zLarge);
    expect(zLarge).toBeLessThan(mLarge);
    expect(mLarge).toBeLessThan(sPriv);
  });

  test("the Category chip uses the FRIENDLY family label (derived from extra_specs), never a raw taxonomy id", async ({
    page,
  }) => {
    await gotoFlavors(page);
    await showAllRows(page); // g1.xlarge sits on page 2 at the default size

    // Derived from the property matchers in defaultFamilies().
    await expect(row(page, "r1.large").getByText("Memory optimized")).toBeVisible();
    await expect(row(page, "c1.medium").getByText("Compute optimized")).toBeVisible();
    await expect(row(page, "g1.xlarge").getByText("GPU", { exact: true })).toBeVisible();
    await expect(row(page, "z1.large").getByText("High clock speed")).toBeVisible();
    await expect(row(page, "m1.small").getByText("General purpose")).toBeVisible();

    // No raw snake_case taxonomy id leaks into the UI.
    await expect(page.getByText("memory_optimized")).toHaveCount(0);
    await expect(page.getByText("heterogeneous_computing")).toHaveCount(0);
  });
});

/* ========================================================================== *
 * B. DATA STATES — loading skeleton · true-empty (iconed, NO create CTA) ·     *
 *    error (verbatim Nova copy + Retry that genuinely refetches) ·            *
 *    empty-filtered.                                                          *
 * ========================================================================== */

test.describe("Flavors — data states (mock)", () => {
  test("loading shows the skeleton before rows resolve", async ({ page }) => {
    await installFlavorsMock(page, { delayMs: 1200 });
    await page.goto(FLAVORS_LIST);

    await expect(page.getByRole("heading", { name: "Flavors", exact: true })).toBeVisible();
    await expect(page.locator('[class*="skeletonRow"], [class*="skelRow"]').first()).toBeVisible();
    await expect(row(page, "m1.small")).toHaveCount(0);

    await expect(row(page, "m1.small")).toBeVisible({ timeout: 5_000 });
  });

  test("empty (zero flavors) → iconed 'No flavors available' + operator-defined copy; NO create CTA", async ({
    page,
  }) => {
    await gotoFlavors(page, { flavors: [] });

    await expect(page.getByText("No flavors available")).toBeVisible();
    await expect(page.getByText(/defined by your cloud operator/)).toBeVisible();
    // Read-only: empty NEVER offers a Create affordance.
    await expect(page.getByRole("button", { name: /^Create/ })).toHaveCount(0);
    await expect(page.getByText(/Couldn.t load flavors/)).toHaveCount(0);
  });

  test("error (Nova 503) → danger panel + verbatim config copy + Retry; Retry genuinely re-requests", async ({
    page,
  }) => {
    const ctx = await gotoFlavors(page, { fail: { listStatus: 503 } });

    await expect(page.getByText(/Couldn.t load flavors/)).toBeVisible();
    await expect(
      page.getByText("The compute service is unavailable — retry in a moment."),
    ).toBeVisible();

    const beforeRetry = ctx.calls.list;
    ctx.fail.listStatus = null; // recover the backend
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(row(page, "m1.small")).toBeVisible();
    expect(ctx.calls.list).toBeGreaterThan(beforeRetry);
  });

  test("empty-filtered (a name matching no flavor) → 'No flavors match your filters' inside the table", async ({
    page,
  }) => {
    await gotoFlavors(page);
    await expect(toolbarCount(page)).toHaveText("14");

    // Free-text Name filter that matches nothing.
    await page.getByRole("combobox", { name: "Filter field" }).click();
    const panel = page.locator("[data-cf-filter-panel]");
    await panel.getByRole("option", { name: /^Name\b/ }).first().click();
    await page.getByRole("combobox", { name: "Filter value" }).fill("zzz-no-such-flavor");
    await page.getByRole("combobox", { name: "Filter value" }).press("Enter");

    await expect(toolbarCount(page)).toHaveText("0");
    await expect(page.getByText("No flavors match your filters")).toBeVisible();
  });
});

/* ========================================================================== *
 * C. FILTER — by Category and by Access; the count updates.                    *
 * ========================================================================== */

test.describe("Flavors — filter (mock)", () => {
  test("filter by Category = Memory optimized → 3 of 14 (only the memory flavors)", async ({
    page,
  }) => {
    await gotoFlavors(page);
    await expect(toolbarCount(page)).toHaveText("14");

    await applyEnumFilter(page, "Category", "Memory optimized");

    await expect(toolbarCount(page)).toHaveText("3");
    await expect(row(page, "r1.large")).toBeVisible();
    await expect(row(page, "s1.private")).toBeVisible();
    await expect(row(page, "r1.xlarge")).toBeVisible();
    await expect(row(page, "c1.medium")).toHaveCount(0);
  });

  test("filter by Access = Private → 1 of 14 (only s1.private)", async ({ page }) => {
    await gotoFlavors(page);

    await applyEnumFilter(page, "Access", "Private");

    await expect(toolbarCount(page)).toHaveText("1");
    await expect(row(page, "s1.private")).toBeVisible();
    await expect(row(page, "m1.small")).toHaveCount(0);
  });

  test("filter by Access = Public → 13 of 14 (everything but s1.private)", async ({ page }) => {
    await gotoFlavors(page);

    await applyEnumFilter(page, "Access", "Public");

    await expect(toolbarCount(page)).toHaveText("13");
    await expect(row(page, "s1.private")).toHaveCount(0);
  });
});

/* ========================================================================== *
 * D. TAXONOMY-ABSENT — flavor_families empty/error ⇒ the Category COLUMN AND    *
 *    the Category FACET are omitted; the flavor list still renders.            *
 * ========================================================================== */

test.describe("Flavors — taxonomy-absent (mock)", () => {
  test("flavor_families returns [] → no Category column, no Category facet; the list still renders", async ({
    page,
  }) => {
    await gotoFlavors(page, { families: [] });

    // List renders fully.
    await expect(toolbarCount(page)).toHaveText("14");
    await expect(row(page, "m1.small")).toBeVisible();

    // The Category column is gone.
    await expect(page.getByRole("columnheader", { name: /^Category/ })).toHaveCount(0);

    // The Category facet is gone from the FilterBar (Name + Access remain).
    await page.getByRole("combobox", { name: "Filter field" }).click();
    const panel = page.locator("[data-cf-filter-panel]");
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("option", { name: /^Category\b/ })).toHaveCount(0);
    await expect(panel.getByRole("option", { name: /^Access\b/ })).toBeVisible();
  });

  test("flavor_families read FAILS (503) → same taxonomy-absent degrade (never blocks the list)", async ({
    page,
  }) => {
    await gotoFlavors(page, { fail: { familiesFail: true } });

    await expect(toolbarCount(page)).toHaveText("14");
    await expect(row(page, "m1.small")).toBeVisible();
    await expect(page.getByRole("columnheader", { name: /^Category/ })).toHaveCount(0);
  });
});

/* ========================================================================== *
 * E. VIEW — read-only spec KV (RAM GiB + MiB context, Category and Access as    *
 *    plain words, conditional Disabled + Description, copyable ID) and the      *
 *    per-property extra specs in the Details disclosure across three states.    *
 * ========================================================================== */

test.describe("Flavors — View dialog (mock)", () => {
  test("Name cell opens the read-only View: the BODY carries the footprint, the Details zone the rest; NO edit", async ({
    page,
  }) => {
    await gotoFlavors(page);

    // s1.private: private + has a description; vCPUs=4 / 16 GiB / ephemeral+swap.
    const dlg = await openView(page, "s1.private");

    await expect(dlg.getByText("vCPUs")).toBeVisible();
    await expect(dlg.getByText("16 GiB")).toBeVisible(); // RAM in GiB
    // Category and Access both read as plain words here; the marker/chip
    // treatment stays in the list column, where it earns its scan value.
    await expect(dlg.getByText("Memory optimized")).toBeVisible();
    await expect(dlg.locator('[class*="marker"]')).toHaveCount(0);
    // Access reads as the bare word — the list's chip treatment does not follow
    // the field into the dialog.
    await expect(dlg.getByText("Private", { exact: true })).toBeVisible();
    await expect(dlg.locator('[class*="accessChip"]')).toHaveCount(0);
    // Description, Swap, Ephemeral and the ID are CONSULTED, not scanned — the
    // body does not carry them, the Details disclosure does.
    await expect(dlg.getByText("Reserved profile for the data-platform tenant.")).toHaveCount(0);
    await expect(dlg.getByText("2,048 MiB")).toHaveCount(0);
    await expect(dlg.getByRole("button", { name: /Copy/ })).toHaveCount(0);

    await dlg.getByRole("button", { name: "Details" }).click();
    await expect(dlg.getByText("Reserved profile for the data-platform tenant.")).toBeVisible();
    await expect(dlg.getByText("2,048 MiB")).toBeVisible(); // Swap, thousands-separated
    // Copyable ID affordance.
    await expect(dlg.getByRole("button", { name: /Copy/ })).toBeAttached();

    // Read-only: NO edit / save affordance anywhere.
    await expect(dlg.getByRole("button", { name: /edit/i })).toHaveCount(0);
    await expect(dlg.getByRole("button", { name: /save/i })).toHaveCount(0);

    // The footer Close is a second dismiss path on this dialog, so it carries
    // the same focus-return contract the header X does: focus lands back on the
    // Name cell that opened it, never on <body>.
    await dlg.getByRole("button", { name: "Close" }).last().click();
    await expect(dlg).toBeHidden();
    await expect(nameButton(page, "s1.private")).toBeFocused();
  });

  // Every field Nova returns is STATED, not merely present-when-interesting: a
  // reader comparing this dialog against `openstack flavor show` must find the
  // same fields, and an absent row cannot be told from a field that does not
  // exist. Disabled reads "No", an unset Description takes the MissDash.
  test("an ENABLED flavor with no description still STATES Disabled and Description; Category 'Other' when unmatched", async ({
    page,
  }) => {
    await gotoFlavors(page);

    // x1.custom: enabled, no description, matches no family ⇒ Category = Other.
    const dlg = await openView(page, "x1.custom");

    await expect(dlg.getByText("Other — no matching family")).toBeVisible();
    await expect(dlg.getByText("Disabled", { exact: true })).toBeVisible();
    await expect(dlg.getByText("No", { exact: true })).toBeVisible();

    await dlg.getByRole("button", { name: "Details" }).click();
    // An unset description is a MissDash, never a blank row — asserted on its
    // OWN row, since an unmapped rxtx_factor renders the same dash.
    await expect(valueOf(dlg, "Description")).toHaveText("—");
  });

  // A flavor that asks for 0 root disk leaves the size to whatever boots the
  // instance (the image, or a boot volume) — so `0 GiB` would read as a
  // broken flavor rather than as the deliberate configuration it is.
  test("a ZERO root disk states its meaning, in the dialog AND the list column — never '0 GiB'", async ({
    page,
  }) => {
    await gotoFlavors(page, {
      flavors: defaultFlavors().map((f) =>
        f.name === "t1.nano" ? { ...f, disk: 0 } : f,
      ),
    });

    const cell = row(page, "t1.nano");
    await expect(cell.getByText("Sized from the image or boot volume")).toBeVisible();
    await expect(cell.getByText("0 GiB")).toHaveCount(0);

    const dlg = await openView(page, "t1.nano");
    await expect(valueOf(dlg, "Root Disk")).toHaveText("Sized from the image or boot volume");

    // …and the treatment is scoped to the ROOT disk alone. Ephemeral 0 and
    // swap 0 are honest zeros — Nova means "none", not "decided elsewhere" —
    // so they keep the plain size reading, one disclosure down.
    await dlg.getByRole("button", { name: "Details" }).click();
    await expect(valueOf(dlg, "Ephemeral")).toHaveText("0 GiB");
    await expect(valueOf(dlg, "Swap")).toHaveText("0 MiB");
  });

  // rxtx_factor rides in the machine-facing Details zone beside the extra
  // specs: Nova returns it for every flavor, it takes effect only when the
  // network backend implements the QoS extension, and MV 2.102 removes it.
  test("the Details zone states RXTX factor for every flavor, even one with no extra specs", async ({
    page,
  }) => {
    await gotoFlavors(page);

    const dlg = await openView(page, "t1.nano");
    await dlg.getByRole("button", { name: "Details" }).click();
    await expect(dlg.getByText("RXTX factor", { exact: true })).toBeVisible();
    await expect(dlg.getByText("1", { exact: true })).toBeVisible();
  });

  test("a DISABLED flavor's View shows the Disabled row", async ({ page }) => {
    await gotoFlavors(page);
    await showAllRows(page); // p1.large sits on page 2

    const dlg = await openView(page, "p1.large");
    await expect(dlg.getByText("Disabled", { exact: true })).toBeVisible();
    await expect(dlg.getByText(/New instances can.t use this flavor/)).toBeVisible();
  });

  test("extra-specs state 1 — POPULATED: one row per property in the Details disclosure, keys ordered namespace-then-key", async ({ page }) => {
    await gotoFlavors(page);
    await showAllRows(page); // c1.xlarge sits on page 2

    // c1.xlarge carries a multi-namespace extra_specs dict; specSort orders by
    // namespace (substring before ':') then full key. Each spec is its own row
    // in the Details zone, closed until asked for.
    const dlg = await openView(page, "c1.xlarge");
    await expect(dlg.locator('[class*="specLabel"]')).toHaveCount(0);
    await dlg.getByRole("button", { name: "Details" }).click();

    // Each key reads as a field LABEL — namespace dropped, underscores spaced —
    // while the ORDER still follows the full key's namespace-then-key sort.
    const keys = await dlg.locator('[class*="specLabel"]').allTextContents();
    expect(keys).toEqual([
      "pinned",
      "cpu policy",
      "cpu thread policy",
      "numa mempolicy",
      "numa nodes",
    ]);
    // The exact API key is never lost — it rides along as the row's title.
    await expect(dlg.locator('[title="hw:cpu_policy"]')).toBeVisible();
    // …and each key's own value sits beside it, not in a `key = value` line.
    await expect(dlg.getByText("dedicated", { exact: true })).toBeVisible();
  });

  // An empty group inside a dialog is one muted line supplied by emptyText,
  // never MissDash: a dash answers "no value", not "nothing here yet". A
  // PRESENT-and-empty extra_specs dict renders that line, never the
  // dash and never the "unavailable" copy (state 3's, which is a different
  // shape — the field is ABSENT, not empty).
  test("extra-specs state 2 — EMPTY dict ({}) → the 'No extra specs' emptyText line, never the dash or the 'unavailable' copy", async ({
    page,
  }) => {
    await gotoFlavors(page);

    const dlg = await openView(page, "t1.nano");
    // The fallback sits where the specs themselves would be — inside Details,
    // not stranded in the body.
    await dlg.getByRole("button", { name: "Details" }).click();
    await expect(dlg.getByText("Extra specs", { exact: true })).toBeVisible();
    await expect(dlg.getByText("No extra specs", { exact: true })).toBeVisible();
    await expect(dlg.locator('[class*="specLabel"]')).toHaveCount(0);
    await expect(dlg.getByText("Extra specs aren’t available.")).toHaveCount(0);
  });

  test("extra-specs state 3 — ABSENT (extra_specs missing) → 'Extra specs aren’t available.' (never fabricated {})", async ({
    page,
  }) => {
    await gotoFlavors(page);

    const dlg = await openView(page, "m1.xlarge");
    await dlg.getByRole("button", { name: "Details" }).click();
    await expect(dlg.getByText("Extra specs aren’t available.")).toBeVisible();
    await expect(dlg.locator('[class*="specLabel"]')).toHaveCount(0);
  });

  test("taxonomy-absent → the View OMITS the Category row but still renders the spec body", async ({
    page,
  }) => {
    await gotoFlavors(page, { families: [] });

    const dlg = await openView(page, "r1.large");
    await expect(dlg.getByText("Category", { exact: true })).toHaveCount(0);
    await expect(dlg.getByText("32 GiB")).toBeVisible(); // spec body still renders
  });
});

/* ========================================================================== *
 * F. LAUNCH DEEP-LINK — "Launch instance with this flavor" (row kebab AND View *
 *    footer) → /servers/new?flavor=<id> with the create flow PRESELECTING the   *
 *    flavor. A DISABLED flavor suppresses Launch in BOTH places.               *
 * ========================================================================== */

/** Assert the instance-create flow landed with `flavor` preselected: the Flavor
 *  combobox itself shows the flavor name + its vCPU count (which differs from
 *  the default flavors[0] = t1.nano @ 1 vCPU, so a passing assertion proves the
 *  seed took rather than the list merely defaulting to its first row). */
async function expectCreatePreselected(page: Page, id: string, vcpus: number) {
  await page.waitForURL(new RegExp(`/servers/new\\?flavor=${id}`));
  const flavorField = page.getByRole("combobox", { name: "Flavor" });
  const name = FL_NAME[id].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await expect(flavorField).toHaveValue(new RegExp(`${name}\\b`), { timeout: 15_000 });
  await expect(flavorField).toHaveValue(new RegExp(`${vcpus} vCPU`));
}

test.describe("Flavors — Launch deep-link (mock)", () => {
  test("row kebab → Launch navigates to /servers/new?flavor=<id> and the create flow preselects the flavor", async ({
    page,
  }) => {
    await gotoFlavors(page);

    const menu = await openKebab(page, "r1.large");
    await menu.getByRole("menuitem", { name: "Launch instance with this flavor" }).click();

    await expectCreatePreselected(page, FL.r1large, 4);
  });

  test("View footer → Launch navigates to /servers/new?flavor=<id> and preselects (different flavor proves it's not flavors[0])", async ({
    page,
  }) => {
    await gotoFlavors(page);
    await showAllRows(page); // g1.xlarge sits on page 2

    const dlg = await openView(page, "g1.xlarge");
    // Launch is the dialog's PRIMARY footer action, with an outline Close
    // beside it (so "Close" matches both the header X and that button).
    await expect(dlg.getByRole("button", { name: "Close" })).toHaveCount(2);
    await dlg.getByRole("button", { name: /Launch instance/ }).click();

    await expectCreatePreselected(page, FL.g1xlarge, 8);
  });

  test("DISABLED flavor — kebab Launch is disabled-with-reason ('flavor disabled'); never navigates", async ({
    page,
  }) => {
    await gotoFlavors(page);
    await showAllRows(page); // p1.large sits on page 2

    const menu = await openKebab(page, "p1.large");
    const launchItem = menu.getByRole("menuitem", { name: /Launch instance with this flavor/ });
    await expect(launchItem).toBeDisabled();
    // The disabled-reason hint is surfaced on the item.
    await expect(launchItem).toContainText("disabled, can’t launch new instances");

    // View details still works (read-only inspection is always allowed).
    await menu.getByRole("menuitem", { name: "View details" }).click();
    const dlg = page.getByRole("dialog", { name: "p1.large" });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(FL_KIND, { exact: true })).toBeVisible();
  });

  // ViewDialog has no free-form footer slot — a screen varies it only through
  // the named action props, which ViewFlavorDialog omits for an un-launchable
  // flavor. The reason is carried in the Disabled ROW ("Yes. New instances
  // can't use this flavor.").
  test("DISABLED flavor — the View's Launch action is absent, and with it the footer Close; the header X is the only dismiss", async ({
    page,
  }) => {
    await gotoFlavors(page);
    await showAllRows(page); // p1.large sits on page 2

    const dlg = await openView(page, "p1.large");
    await expect(dlg.getByText(/New instances can.t use this flavor/)).toBeVisible();
    await expect(dlg.getByRole("button", { name: /Launch instance/ })).toHaveCount(0);
    // No primary action, so there is no footer Close — a read-only dialog has
    // nothing to commit, so the header X is the whole dismiss vocabulary.
    const close = dlg.getByRole("button", { name: "Close" });
    await expect(close).toHaveCount(1);
    await close.click();
    await expect(dlg).toBeHidden();
  });
});

/* ========================================================================== *
 * G. REFRESH — the manual Refresh re-requests the Nova list. Auto defaults Off. *
 * ========================================================================== */

test.describe("Flavors — refresh (mock)", () => {
  test("Refresh re-requests the Nova flavor list", async ({ page }) => {
    const ctx = await gotoFlavors(page);
    await expect(toolbarCount(page)).toHaveText("14");

    const before = ctx.calls.list;
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect.poll(() => ctx.calls.list).toBeGreaterThan(before);
  });
});

/* sanity: the fixture exposes exactly the seeded directory size the specs assume. */
test("fixture sanity — defaultFlavors seeds 14 flavors", () => {
  expect(defaultFlavors()).toHaveLength(14);
});
