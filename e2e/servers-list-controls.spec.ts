/**
 * Instances list (`/servers`) toolbar controls E2E (Playwright) against the
 * intercepted skyline mock:
 *
 *   Columns show/hide menu: "Columns" button opens a checkbox menu; default
 *        visible = Name·Status·Fixed IP·Floating IP·Flavor·Image (the fixed and
 *        floating addresses are distinct, always-visible columns); optional
 *        (hidden) = Availability Zone·ID·Created·Key Pair; Name & Status are
 *        always-on (locked, cannot hide); a toggle persists to localStorage
 *        `cf-servers-colvis` and survives reload; Reset restores defaults.
 *   Floating IP column (default-visible): 0 → muted em-dash (never blank,
 *        private title), 1 → address + copy, many → first address + "+N".
 *   Auto-refresh toolbar: "Updated HH:MM:SS" stamp, a manual "Refresh"
 *        (forces a new GET /extension/servers + a toast), and an "Auto"
 *        segmented control [Off|10s|30s|60s] defaulting to Off, where 10s drives
 *        a periodic refetch.
 *
 * All flows run against the mock — no live cloud is touched. The auto-refresh
 * test uses `stableServers` (no transitioning row) so the always-on 5s
 * transition-poll is off and the Auto control is the sole refetch source,
 * keeping the cadence assertion deterministic.
 *
 * Selectors prefer accessible roles/labels/text; the app carries no test-only hooks.
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installVmListMock,
  stableServers,
  terminalServers,
  type MockServer,
  type VmListMockCtx,
} from "./fixtures/mock-vms";
import { seedSession, singleProjectSession } from "./fixtures/mock-overview";

const VM_LIST = "/servers";
const COLVIS_KEY = "cf-servers-colvis";

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function gotoVmList(
  page: Page,
  init: Parameters<typeof installVmListMock>[1] = {},
): Promise<VmListMockCtx> {
  await seedSession(page, singleProjectSession);
  const ctx = await installVmListMock(page, { servers: stableServers, ...init });
  await page.goto(VM_LIST);
  return ctx;
}

function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(name) });
}

/* --------------------------- FilterBar + selection ------------------------ */

function filterInput(page: Page) {
  return page.getByRole("combobox").first();
}
async function addOptionFilter(page: Page, field: string, value: string) {
  await filterInput(page).click();
  const panel = page.locator("[data-cf-filter-panel]");
  await expect(panel).toBeVisible();
  await panel.getByRole("option", { name: field }).first().click();
  await panel.getByRole("option", { name: value, exact: true }).first().click();
}
async function selectRow(page: Page, name: string) {
  const cb = row(page, name).getByRole("checkbox", { name: "Select row" });
  await cb.hover();
  await cb.click();
}

/** A column header by its visible label. Resizable headers fold the resize
 *  handle's title into their accessible name → match an anchored prefix. */
function colHeader(page: Page, label: string) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return page.getByRole("columnheader", { name: new RegExp("^" + escaped) });
}

/* ------------------------------- Columns menu ----------------------------- */

function columnsButton(page: Page) {
  return page.getByRole("button", { name: "Columns" });
}
async function openColumnsMenu(page: Page) {
  const btn = columnsButton(page);
  await expect(btn).toHaveAttribute("aria-expanded", "false");
  await btn.click();
  await expect(btn).toHaveAttribute("aria-expanded", "true");
}
function colMenuItem(page: Page, label: string) {
  return page.getByRole("menuitemcheckbox", { name: label });
}
async function readColVis(page: Page): Promise<Record<string, boolean> | null> {
  return page.evaluate((k) => {
    const raw = localStorage.getItem(k);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : null;
  }, COLVIS_KEY);
}

/* ========================================================================== *
 * Columns show/hide menu
 * ========================================================================== */

test.describe("Columns menu (mock)", () => {
  test("default-visible set is exactly Name·Status·Fixed IP·Floating IP·Flavor·Image; optional ones are hidden", async ({
    page,
  }) => {
    const consoleErrors = trackConsoleErrors(page);
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    // Default visible.
    for (const h of ["Name", "Status", "Fixed IP", "Floating IP", "Flavor", "Image"]) {
      await expect(colHeader(page, h)).toBeVisible();
    }
    // Optional columns are hidden out of the box.
    for (const h of ["Availability Zone", "ID", "Created", "Key Pair"]) {
      await expect(colHeader(page, h)).toHaveCount(0);
    }

    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });

  test("the menu reflects state; Name & Status are locked (always-on, cannot hide)", async ({
    page,
  }) => {
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    await openColumnsMenu(page);

    // Locked rows: checked + disabled (the always-on Name & Status).
    for (const h of ["Name", "Status"]) {
      const item = colMenuItem(page, h);
      await expect(item).toBeDisabled();
      await expect(item).toHaveAttribute("aria-checked", "true");
    }
    // Default columns: checked + enabled.
    for (const h of ["Fixed IP", "Floating IP", "Flavor", "Image"]) {
      const item = colMenuItem(page, h);
      await expect(item).toBeEnabled();
      await expect(item).toHaveAttribute("aria-checked", "true");
    }
    // Optional columns: unchecked + enabled.
    for (const h of ["Availability Zone", "ID", "Created", "Key Pair"]) {
      const item = colMenuItem(page, h);
      await expect(item).toBeEnabled();
      await expect(item).toHaveAttribute("aria-checked", "false");
    }

    // Clicking a LOCKED item is a no-op: it stays checked and nothing persists.
    await colMenuItem(page, "Name").click({ force: true });
    await expect(colMenuItem(page, "Name")).toHaveAttribute("aria-checked", "true");
  });

  test("Floating IP renders by default with no toggle; hiding it persists to localStorage and survives reload", async ({
    page,
  }) => {
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();
    expect(await readColVis(page)).toBeNull(); // pristine — no stored prefs
    await expect(colHeader(page, "Floating IP")).toBeVisible();

    await openColumnsMenu(page);
    await colMenuItem(page, "Floating IP").click();
    await expect(colMenuItem(page, "Floating IP")).toHaveAttribute(
      "aria-checked",
      "false",
    );

    // Close the menu, then assert the column actually hid.
    await page.keyboard.press("Escape");
    await expect(columnsButton(page)).toHaveAttribute("aria-expanded", "false");
    await expect(colHeader(page, "Floating IP")).toHaveCount(0);

    // Persisted under the documented key with the locked + other default columns intact.
    const stored = await readColVis(page);
    expect(stored).not.toBeNull();
    expect(stored!.floating).toBe(false);
    expect(stored!.name).toBe(true);
    expect(stored!.status).toBe(true);

    // Reload → the stored preference is re-read and re-applied on mount.
    await page.reload();
    await expect(row(page, "web-frontend")).toBeVisible();
    await expect(colHeader(page, "Floating IP")).toHaveCount(0);
    expect((await readColVis(page))!.floating).toBe(false);
  });

  test("hiding a default column persists; Reset clears the preference and restores defaults", async ({
    page,
  }) => {
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    // Hide a DEFAULT column (Image) + enable two OPTIONAL ones (ID, Created).
    await openColumnsMenu(page);
    await colMenuItem(page, "Image").click();
    await colMenuItem(page, "ID").click();
    await colMenuItem(page, "Created").click();
    await page.keyboard.press("Escape");

    await expect(colHeader(page, "Image")).toHaveCount(0);
    await expect(colHeader(page, "ID")).toBeVisible();
    await expect(colHeader(page, "Created")).toBeVisible();

    const stored = await readColVis(page);
    expect(stored!.image).toBe(false);
    expect(stored!.id).toBe(true);
    expect(stored!.created).toBe(true);

    // Reset → preference removed, defaults restored.
    await openColumnsMenu(page);
    await page.getByRole("button", { name: "Reset" }).click();
    await page.keyboard.press("Escape");

    expect(await readColVis(page)).toBeNull();
    await expect(colHeader(page, "Image")).toBeVisible();
    await expect(colHeader(page, "ID")).toHaveCount(0);
    await expect(colHeader(page, "Created")).toHaveCount(0);
  });
});

/* ========================================================================== *
 * Floating IP column (0 / 1 / many)
 * ========================================================================== */

// Three rows spanning the floating-IP cardinalities the cell renders.
const floatingFixture: MockServer[] = [
  {
    id: "f0000000-0000-4000-8000-000000000001",
    name: "fip-none",
    status: "ACTIVE",
    image_name: "Ubuntu 24.04 LTS",
    flavor: "m1.small",
    az: "eu1-a",
    fixed_addresses: ["10.0.0.10"],
    floating_addresses: [], // 0 → muted em-dash, never blank
    task_state: "",
    locked: false,
    created_at: new Date().toISOString(),
  },
  {
    id: "f0000000-0000-4000-8000-000000000002",
    name: "fip-one",
    status: "ACTIVE",
    image_name: "Ubuntu 24.04 LTS",
    flavor: "m1.small",
    az: "eu1-a",
    fixed_addresses: ["10.0.0.11"],
    floating_addresses: ["203.0.113.40"], // 1 → address + copy
    task_state: "",
    locked: false,
    created_at: new Date().toISOString(),
  },
  {
    id: "f0000000-0000-4000-8000-000000000003",
    name: "fip-many",
    status: "ACTIVE",
    image_name: "Ubuntu 24.04 LTS",
    flavor: "m1.small",
    az: "eu1-a",
    fixed_addresses: ["10.0.0.12"],
    floating_addresses: ["203.0.113.41", "203.0.113.42", "203.0.113.43"], // many → first + "+2"
    task_state: "",
    locked: false,
    created_at: new Date().toISOString(),
  },
  {
    // 4 floating IPs → first + "+3" (N = total − 1, with N ≠ the 3-IP case so the
    // overflow count is verified as a real formula, not a fixed "+2"). The full
    // list is exposed via the cell title; OpenStack does not guarantee
    // `floating_addresses` order, so the spec asserts set membership, not order.
    id: "f0000000-0000-4000-8000-000000000004",
    name: "fip-quad",
    status: "ACTIVE",
    image_name: "Ubuntu 24.04 LTS",
    flavor: "m1.small",
    az: "eu1-a",
    fixed_addresses: ["10.0.0.13"],
    floating_addresses: [
      "203.0.113.51",
      "203.0.113.52",
      "203.0.113.53",
      "203.0.113.54",
    ],
    task_state: "",
    locked: false,
    created_at: new Date().toISOString(),
  },
];

test.describe("Floating IP column (mock)", () => {
  test("renders 0 → em-dash (private), 1 → address+copy, many → first + +N", async ({
    page,
  }) => {
    const consoleErrors = trackConsoleErrors(page);
    await gotoVmList(page, { servers: floatingFixture });
    await expect(row(page, "fip-none")).toBeVisible();
    await expect(colHeader(page, "Floating IP")).toBeVisible();

    // 0 floating IPs → muted em-dash, NEVER blank; private explanation in title.
    const none = row(page, "fip-none");
    await expect(
      none.locator('[title="No floating IP: private"]'),
    ).toBeVisible();
    await expect(none.locator('[title="No floating IP: private"]')).toHaveText(
      "—",
    );

    // 1 floating IP → the address plus its own copy affordance.
    const one = row(page, "fip-one");
    await expect(one).toContainText("203.0.113.40");
    await expect(
      one.getByRole("button", { name: "Copy floating IP" }),
    ).toBeVisible();

    // Many → first address + a muted "+2" overflow count; full list in the title.
    const many = row(page, "fip-many");
    await expect(many).toContainText("203.0.113.41");
    await expect(many).toContainText("+2");
    await expect(
      many.locator('[title="203.0.113.41, 203.0.113.42, 203.0.113.43"]'),
    ).toBeVisible();

    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });

  test("a 4-FIP row shows first + '+3' (N = total−1) with ALL addresses in the title (order-agnostic)", async ({
    page,
  }) => {
    const consoleErrors = trackConsoleErrors(page);
    await gotoVmList(page, { servers: floatingFixture });
    await expect(row(page, "fip-quad")).toBeVisible();
    await expect(colHeader(page, "Floating IP")).toBeVisible();

    const quad = row(page, "fip-quad");
    const expected = [
      "203.0.113.51",
      "203.0.113.52",
      "203.0.113.53",
      "203.0.113.54",
    ];

    // First address is shown inline; the overflow count is total − 1 = +3 (NOT a
    // hard-coded "+2" — proves the N formula for a different cardinality).
    await expect(quad).toContainText(expected[0]);
    await expect(quad).toContainText("+3");

    // The full list lives in the cell title. `floating_addresses` order is not
    // guaranteed by OpenStack, so assert SET MEMBERSHIP of all 4, not a fixed
    // comma-joined string. The wrapping span carries both the "+3" and the title.
    const titleAttr = await quad
      .locator("span[title]")
      .filter({ hasText: "+3" })
      .getAttribute("title");
    expect(titleAttr, "the overflow cell must carry a title").not.toBeNull();
    const inTitle = (titleAttr ?? "").split(",").map((s) => s.trim());
    expect(new Set(inTitle)).toEqual(new Set(expected)); // all 4, any order
    expect(inTitle).toHaveLength(expected.length); // no duplicates / extras

    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });

  test("a floating-IP-only difference does NOT move task_state → no transition-poll (Neutron op)", async ({
    page,
  }) => {
    // Associating / disassociating a floating IP is a Neutron operation. It does not
    // set the server's Nova `task_state`, so a FIP change is invisible to the
    // always-on 5s transition-poll (which only fires while a row is mid-Nova-operation).
    // The Floating IP column therefore updates only on a manual Refresh or an
    // Auto-cadence tick — never via the transition-poll. The poll must not be
    // armed for at-rest rows that merely have floating IPs.
    test.slow(); // waits past the 5s transition-poll window
    const ctx = await gotoVmList(page, { servers: floatingFixture });
    await expect(row(page, "fip-one")).toBeVisible();
    await expect.poll(() => ctx.calls.servers.length).toBeGreaterThan(0);

    // Auto is Off and every row is at rest (task_state "") despite carrying FIPs.
    await expect(
      page
        .getByRole("tablist", { name: "Auto-refresh interval" })
        .getByRole("tab", { name: "Off", exact: true }),
    ).toHaveAttribute("aria-selected", "true");

    const before = ctx.calls.servers.length;
    // Past the 5s poll window (and short of any Auto interval — Auto is Off): a
    // FIP-bearing-but-idle row must NOT trigger a background refetch.
    await page.waitForTimeout(7000);
    expect(ctx.calls.servers.length).toBe(before);

    // …and a manual Refresh IS the path that re-reads the column: it fires a GET.
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect.poll(() => ctx.calls.servers.length).toBeGreaterThan(before);
  });
});

/* ========================================================================== *
 * Auto-refresh toolbar (Updated stamp, manual Refresh, Auto cadence)
 * ========================================================================== */

test.describe("Auto-refresh (mock)", () => {
  test('shows an "Updated HH:MM:SS" stamp and Auto defaults to Off', async ({
    page,
  }) => {
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    await expect(page.getByText("Updated")).toBeVisible();
    // The stamp is HH:MM:SS.
    await expect(
      page.getByText(/^\d{2}:\d{2}:\d{2}$/).first(),
    ).toBeVisible();

    // Auto segmented control defaults to Off (the four options are present).
    const auto = page.getByRole("tablist", { name: "Auto-refresh interval" });
    await expect(auto).toBeVisible();
    for (const v of ["Off", "10s", "30s", "60s"]) {
      await expect(auto.getByRole("tab", { name: v, exact: true })).toBeVisible();
    }
    await expect(auto.getByRole("tab", { name: "Off", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  test("manual Refresh fires a new GET /extension/servers and a confirmation toast", async ({
    page,
  }) => {
    // stableServers → no transitioning row → no always-on 5s poll, so the only
    // new request after load is the one the manual Refresh triggers.
    const ctx = await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    // Let the initial load settle, then snapshot the request count.
    await expect.poll(() => ctx.calls.servers.length).toBeGreaterThan(0);
    const before = ctx.calls.servers.length;

    await page.getByRole("button", { name: "Refresh" }).click();

    // A fresh list fetch fired, and the manual refresh surfaces a success toast.
    await expect.poll(() => ctx.calls.servers.length).toBeGreaterThan(before);
    await expect(page.getByText("List refreshed")).toBeVisible();
  });

  test("Auto = 10s drives a periodic background refetch", async ({ page }) => {
    test.slow(); // the assertion waits on a real 10s interval tick
    const ctx = await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();
    await expect.poll(() => ctx.calls.servers.length).toBeGreaterThan(0);

    const before = ctx.calls.servers.length;
    await page
      .getByRole("tablist", { name: "Auto-refresh interval" })
      .getByRole("tab", { name: "10s", exact: true })
      .click();
    await expect(
      page
        .getByRole("tablist", { name: "Auto-refresh interval" })
        .getByRole("tab", { name: "10s", exact: true }),
    ).toHaveAttribute("aria-selected", "true");

    // Within ~one-and-a-half intervals the periodic refetch must have fired.
    await expect
      .poll(() => ctx.calls.servers.length, { timeout: 16_000 })
      .toBeGreaterThan(before);
  });

  test("Auto=Off at rest does NOT keep polling: terminal ERROR + UNKNOWN rows never arm the 5s poll", async ({
    page,
  }) => {
    // The transition-poll fires ONLY while a row is mid-operation (non-empty
    // task_state OR a status in the `transitioning` bucket). With Auto=Off and a
    // fixture where NO row is transitioning — including an ERROR and an UNKNOWN
    // row, both in the `error` bucket with task_state "" — the list must sit at
    // rest with NO steady-state background GETs. A terminal/indeterminate row
    // must NOT be mistaken for "in flight" and spun forever.
    test.slow(); // waits past the 5s transition-poll window
    const ctx = await gotoVmList(page, { servers: terminalServers });
    await expect(row(page, "calm-active")).toBeVisible();
    // ERROR and UNKNOWN both render in the "Error" bucket (not a spinner).
    await expect(row(page, "errored-vm")).toContainText("Error");
    await expect(row(page, "unknown-vm")).toContainText("Error");
    await expect.poll(() => ctx.calls.servers.length).toBeGreaterThan(0);

    // Auto defaults to Off.
    await expect(
      page
        .getByRole("tablist", { name: "Auto-refresh interval" })
        .getByRole("tab", { name: "Off", exact: true }),
    ).toHaveAttribute("aria-selected", "true");

    // Over a window well past the 5s poll cadence, the request count must be
    // FLAT — the poll never armed because nothing is transitioning.
    const before = ctx.calls.servers.length;
    await page.waitForTimeout(7000);
    expect(ctx.calls.servers.length).toBe(before);
  });

  test("a background refetch (manual Refresh + Auto tick) preserves page, filter, sort AND selection", async ({
    page,
  }) => {
    // A refetch fired mid-multi-select (for bulk tagging) must not reset the view.
    // We build a rich view state — filtered + sorted + small page size + page 2 +
    // a 2-row selection — then fire BOTH refetch sources and re-assert it all.
    test.slow(); // the Auto-tick half waits on a real 10s interval
    const ctx = await gotoVmList(page); // stableServers → no transition-poll noise
    await expect(row(page, "web-frontend")).toBeVisible();

    // Filter (Running) → sort (Name asc) → page size 5 → page 2. (Filter, sort and
    // page-size changes each reset the cursor, so navigate to page 2 LAST.)
    await addOptionFilter(page, "Status", "Running");
    // `addOptionFilter` leaves the filter panel OPEN (it supports authoring
    // several filters in one visit), so dismiss it before touching the table —
    // the same Escape idiom this spec already uses for the Columns menu. Without
    // it, the click below lands on a panel option that overlaps the header
    // instead of on the header, which is also what a real user would hit.
    await page.keyboard.press("Escape");
    await colHeader(page, "Name").click(); // sort Name ascending
    await page.getByLabel("Rows per page").selectOption("5");
    await page.getByRole("button", { name: "Page 2" }).click();

    // 7 Running rows, sorted asc, page size 5 → page 2 = web-frontend, worker-07.
    await expect(page.getByText(/Showing 6.7 of 7/)).toBeVisible();
    await expect(row(page, "web-frontend")).toBeVisible();
    await expect(row(page, "worker-07")).toBeVisible();
    await expect(row(page, "api-gateway")).toHaveCount(0); // page-1 row → proves page 2

    // Multi-row selection (the bulk-tag precondition).
    await selectRow(page, "web-frontend");
    await selectRow(page, "worker-07");
    await expect(page.getByText("2 selected", { exact: true })).toBeVisible();

    const assertViewPreserved = async () => {
      // Selection intact (both rows still checked, bar still reads 2).
      await expect(page.getByText("2 selected", { exact: true })).toBeVisible();
      await expect(
        row(page, "web-frontend").getByRole("checkbox", { name: "Select row" }),
      ).toBeChecked();
      await expect(
        row(page, "worker-07").getByRole("checkbox", { name: "Select row" }),
      ).toBeChecked();
      // Page + page size + filter intact (the summary encodes all three).
      await expect(page.getByText(/Showing 6.7 of 7/)).toBeVisible();
      await expect(row(page, "api-gateway")).toHaveCount(0);
      // Sort intact.
      await expect(colHeader(page, "Name")).toHaveAttribute(
        "aria-sort",
        "ascending",
      );
    };

    // 1) Manual Refresh → a fresh GET fires; the whole view state survives.
    await expect.poll(() => ctx.calls.servers.length).toBeGreaterThan(0);
    const beforeManual = ctx.calls.servers.length;
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect.poll(() => ctx.calls.servers.length).toBeGreaterThan(beforeManual);
    await assertViewPreserved();

    // 2) Auto = 10s tick → a background refetch fires; the view STILL survives.
    await page
      .getByRole("tablist", { name: "Auto-refresh interval" })
      .getByRole("tab", { name: "10s", exact: true })
      .click();
    const beforeAuto = ctx.calls.servers.length;
    await expect
      .poll(() => ctx.calls.servers.length, { timeout: 16_000 })
      .toBeGreaterThan(beforeAuto);
    await assertViewPreserved();
  });
});
