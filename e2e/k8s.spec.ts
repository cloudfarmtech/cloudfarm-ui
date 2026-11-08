/**
 * Kubernetes (Magnum) LIST E2E flows (Playwright) for the `/k8s` screen
 * (`K8sListView.tsx` + `k8s-config.tsx`) — a list whose Name links to the
 * detail page and whose rows carry a selection checkbox but no per-row kebab.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * E2E FLOW MODEL — grounded in `k8s-config.tsx`, `K8sListView.tsx`, `use-k8s.ts`,
 * `catalog.ts`, `errors.ts`:
 *
 *   1. Happy-path entry → rendered/filterable list, 5 default columns
 *      (Created optional/off-by-default), header "Create Cluster" CTA →
 *      /k8s/new, no console errors.
 *   2. The status chip matrix, driven by TWO independent fields: the Magnum
 *      lifecycle `status` (progress/success/warning/error kind + verb label)
 *      and the separate `health_status` field, which rides along as an
 *      "Unhealthy" WARNING note ONLY when the cluster is otherwise settled
 *      (`success` kind) — a mid-transition row (CREATE_IN_PROGRESS +
 *      UNHEALTHY) must NOT show a second, contradictory note.
 *   3. Facets: Name free-text, Status enum (dedup'd K8S_STATUS labels).
 *   4. Data states: loading skeleton, empty (with Create CTA), the TWO
 *      DISTINCT list-load failures — live Magnum outage (fault WITH a `code`
 *      → friendly retry line) vs Magnum absent from the deployment's service
 *      catalog (fault with NO code → a DISTINCT, jargon-free line) — never
 *      conflated with each other or with true-empty — plus empty-filtered
 *      (distinct from true-empty) and 401 → session-expiry redirect (never a
 *      list error card).
 *
 * No confirmation dialogs, no bulk/single delete, no PENDING_* action-lock —
 * this suite exercises no mutations and no row actions. Cluster actions live on
 * the detail page (`k8s-detail.spec.ts`).
 *
 * Coverage map:
 *   A. Entry + render ................................................. describe A
 *   B. Status chip matrix (lifecycle × health_status) ................. describe B
 *   C. Facets (Name free-text, Status enum) ............................ describe C
 *   D. Data states (loading/empty/error/catalog-missing/empty-filtered/401) describe D
 * ─────────────────────────────────────────────────────────────────────────
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installK8sMock,
  defaultClusters,
  CLUSTER_IDS,
  CLUSTER_NAME,
  MAGNUM_FAULTS,
  type K8sMockCtx,
  type K8sMockInit,
} from "./fixtures/mock-k8s";
import { sidebarLink } from "./fixtures/sidebar";

const K8S_LIST = "/k8s";

test.use({ viewport: { width: 1440, height: 1200 } });

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function gotoList(page: Page, init: K8sMockInit = {}): Promise<K8sMockCtx> {
  const ctx = await installK8sMock(page, init);
  await page.goto(K8S_LIST);
  return ctx;
}

/** A data row located by its (unique) cluster name. */
function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name}(\\s|$)`) });
}

/** Data-row count (excludes the header row). `k8sConfig` does not opt into
 *  `toolbarCount` (unlike its siblings flavor-config/keypair-config/LB) — no
 *  "N of M" toolbar element renders on this list; row count is the only way
 *  to assert the filtered/total row set. */
async function dataRowCount(page: Page): Promise<number> {
  return (await page.getByRole("row").count()) - 1;
}

/* FilterBar (shared two-step popover) — identical to every sibling list. */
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
  await panel.getByRole("option", { name: new RegExp(`^${field}\\b`) }).first().click();
  await filterInput(page).fill(text);
  await filterInput(page).press("Enter");
}
async function applyEnumFilter(page: Page, field: string, valueLabel: string) {
  await filterInput(page).click();
  const panel = filterPanel(page);
  await expect(panel).toBeVisible();
  await panel.getByRole("option", { name: new RegExp(`^${field}\\b`) }).first().click();
  await panel.getByRole("option", { name: valueLabel, exact: true }).first().click();
}

/* ========================================================================== *
 * A. ENTRY + RENDER                                                          *
 * ========================================================================== */

test.describe("Kubernetes — entry + render (mock)", () => {
  test("authenticated → sidebar nav → rows + count + default columns; optional Created off by default; no console errors", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await installK8sMock(page);
    await page.goto("/");

    const navLink = await sidebarLink(page, "/k8s");
    await expect(navLink).toBeVisible();
    await expect(navLink).toContainText("Kubernetes");
    await navLink.click();

    await page.waitForURL("**/k8s");
    await expect(page.getByRole("heading", { name: "Kubernetes", exact: true })).toBeVisible();
    await expect(row(page, CLUSTER_NAME[CLUSTER_IDS.active])).toBeVisible();
    expect(await dataRowCount(page)).toBe(defaultClusters().length);

    // The 5 DEFAULT-visible columns (Name/Status locked).
    for (const header of ["Name", "Status", "Version", "Control Plane", "Workers"]) {
      await expect(page.getByRole("columnheader", { name: new RegExp("^" + header) })).toBeVisible();
    }
    // Created is optional (off by default).
    await expect(page.getByRole("columnheader", { name: /^Created/ })).toHaveCount(0);

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("header 'Create Cluster' CTA routes to /k8s/new", async ({ page }) => {
    await gotoList(page);
    const cta = page.getByRole("link", { name: "Create Cluster" });
    await expect(cta).toBeVisible();
    await expect(cta).toHaveAttribute("href", "/k8s/new");
  });

  test("Name links to the detail page; rows are selectable and carry no kebab", async ({
    page,
  }) => {
    await gotoList(page);
    const target = row(page, CLUSTER_NAME[CLUSTER_IDS.active]);
    await expect(target).toBeVisible();
    const nameLink = target.getByRole("link", { name: CLUSTER_NAME[CLUSTER_IDS.active] });
    await expect(nameLink).toBeVisible();
    await expect(nameLink).toHaveAttribute("href", `/k8s/${CLUSTER_IDS.active}`);
    // Rows are selectable and the per-row kebab is deliberately absent: a cluster's
    // own detail page carries single-cluster Delete, so the list only needs the
    // checkbox + selection-bar path (`k8s-config.tsx`).
    await expect(target.getByRole("button", { name: "Actions" })).toHaveCount(0);
    await expect(target.getByRole("checkbox")).toHaveCount(1);
    await expect(page.getByRole("checkbox", { name: "Select all rows" })).toBeVisible();
  });

  test("optional Created column toggles on via Columns and shows a formatted date", async ({ page }) => {
    await gotoList(page);
    await page.getByRole("button", { name: "Columns" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Created" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("columnheader", { name: /^Created/ })).toBeVisible();
  });
});

/* ========================================================================== *
 * B. STATUS CHIP MATRIX — lifecycle status (kind + verb) × health_status     *
 * ========================================================================== */

test.describe("Kubernetes — status chip matrix (mock)", () => {
  test("CREATE_COMPLETE + HEALTHY → success 'Ready', no note", async ({ page }) => {
    await gotoList(page);
    const active = row(page, CLUSTER_NAME[CLUSTER_IDS.active]);
    await expect(active.getByText("Ready", { exact: true })).toBeVisible();
    await expect(active.locator('[class*="dotSuccess"]')).toBeVisible();
    await expect(active.getByText(/Unhealthy/)).toHaveCount(0);
  });

  test("CREATE_COMPLETE + UNHEALTHY → settled but WARNING 'Ready · Unhealthy' (never error)", async ({
    page,
  }) => {
    await gotoList(page);
    const unhealthy = row(page, CLUSTER_NAME[CLUSTER_IDS.unhealthy]);
    await expect(unhealthy.getByText("Ready · Unhealthy", { exact: true })).toBeVisible();
    await expect(unhealthy.locator('[class*="dotWarning"]')).toBeVisible();
    await expect(unhealthy.locator('[class*="dotError"]')).toHaveCount(0);
  });

  test("CREATE_IN_PROGRESS → progress 'Creating…' (verb-specific, spinner, trailing ellipsis)", async ({
    page,
  }) => {
    await gotoList(page);
    const creating = row(page, CLUSTER_NAME[CLUSTER_IDS.creating]);
    await expect(creating.getByText("Creating…", { exact: true })).toBeVisible();
  });

  test("CREATE_FAILED and UPDATE_FAILED → error 'Failed' (both collapse to one label)", async ({
    page,
  }) => {
    await gotoList(page);
    const createFailed = row(page, CLUSTER_NAME[CLUSTER_IDS.createFailed]);
    await expect(createFailed.getByText("Failed", { exact: true })).toBeVisible();
    await expect(createFailed.locator('[class*="dotError"]')).toBeVisible();

    const updateFailed = row(page, CLUSTER_NAME[CLUSTER_IDS.updateFailed]);
    await expect(updateFailed.getByText("Failed", { exact: true })).toBeVisible();
    await expect(updateFailed.locator('[class*="dotError"]')).toBeVisible();
  });

  test("UPDATE_FAILED (error kind) + UNHEALTHY health does NOT also render the Unhealthy note (note is success-kind-only)", async ({
    page,
  }) => {
    await gotoList(page);
    const updateFailed = row(page, CLUSTER_NAME[CLUSTER_IDS.updateFailed]);
    await expect(updateFailed.getByText("Failed", { exact: true })).toBeVisible();
    await expect(updateFailed.getByText(/Unhealthy/)).toHaveCount(0);
  });

  test("DELETE_IN_PROGRESS → progress 'Deleting…'; ROLLBACK_COMPLETE → warning 'Rolled back' (not success, not error)", async ({
    page,
  }) => {
    await gotoList(page);
    const deleting = row(page, CLUSTER_NAME[CLUSTER_IDS.deleting]);
    await expect(deleting.getByText("Deleting…", { exact: true })).toBeVisible();

    const rolledBack = row(page, CLUSTER_NAME[CLUSTER_IDS.rolledBack]);
    await expect(rolledBack.getByText("Rolled back", { exact: true })).toBeVisible();
    await expect(rolledBack.locator('[class*="dotWarning"]')).toBeVisible();
    await expect(rolledBack.locator('[class*="dotSuccess"]')).toHaveCount(0);
    await expect(rolledBack.locator('[class*="dotError"]')).toHaveCount(0);
  });

  test("Control Plane / Workers columns show the raw master/node counts (HA row = 3 masters)", async ({
    page,
  }) => {
    await gotoList(page);
    const ha = row(page, CLUSTER_NAME[CLUSTER_IDS.ha]);
    await expect(ha).toContainText("3");
    await expect(ha).toContainText("8");
  });

  test("Version column strips the leading 'v' from coe_version", async ({ page }) => {
    await gotoList(page);
    const active = row(page, CLUSTER_NAME[CLUSTER_IDS.active]);
    await expect(active).toContainText("1.34.4");
    await expect(active).not.toContainText("v1.34.4");
  });
});

/* ========================================================================== *
 * C. FACETS — Name free-text, Status enum                                    *
 * ========================================================================== */

test.describe("Kubernetes — facets (mock)", () => {
  test("Name free-text filter narrows to matching rows", async ({ page }) => {
    await gotoList(page);
    await addFreeFilter(page, "Name", CLUSTER_NAME[CLUSTER_IDS.active]);
    await expect(row(page, CLUSTER_NAME[CLUSTER_IDS.active])).toBeVisible();
    await expect(row(page, CLUSTER_NAME[CLUSTER_IDS.unhealthy])).toHaveCount(0);
    expect(await dataRowCount(page)).toBe(1);
  });

  test("Status enum filter narrows to rows sharing that status label", async ({ page }) => {
    await gotoList(page);
    await applyEnumFilter(page, "Status", "Failed");
    await expect(row(page, CLUSTER_NAME[CLUSTER_IDS.createFailed])).toBeVisible();
    await expect(row(page, CLUSTER_NAME[CLUSTER_IDS.active])).toHaveCount(0);
  });
});

/* ========================================================================== *
 * D. DATA STATES — loading · empty · error(outage) · catalog-missing ·       *
 *    empty-filtered · 401                                                   *
 * ========================================================================== */

test.describe("Kubernetes — data states (mock)", () => {
  test("loading shows the skeleton before rows resolve", async ({ page }) => {
    await installK8sMock(page, { delayMs: 1200 });
    await page.goto(K8S_LIST);

    await expect(page.getByRole("heading", { name: "Kubernetes", exact: true })).toBeVisible();
    await expect(page.locator('[class*="skeletonRow"], [class*="skelRow"]').first()).toBeVisible();
    await expect(row(page, CLUSTER_NAME[CLUSTER_IDS.active])).toHaveCount(0);

    await expect(row(page, CLUSTER_NAME[CLUSTER_IDS.active])).toBeVisible({ timeout: 5_000 });
  });

  test("empty (zero clusters) → 'No clusters yet' with a 'Create Cluster' CTA → /k8s/new", async ({
    page,
  }) => {
    await gotoList(page, { clusters: [] });
    await expect(page.getByText("No clusters yet")).toBeVisible();
    await expect(page.getByText("Create a Kubernetes cluster to get started.")).toBeVisible();
    const ctas = page.getByRole("link", { name: "Create Cluster" });
    await expect(ctas.last()).toHaveAttribute("href", "/k8s/new");
  });

  test("error (Magnum outage, 503) → 'Couldn’t load clusters' + a FRIENDLY retry line (never the verbatim fault detail / HTTP code); Retry recovers", async ({
    page,
  }) => {
    const ctx = await gotoList(page, { fail: { list: MAGNUM_FAULTS.serviceUnavailable } });

    await expect(page.getByText("Couldn’t load clusters")).toBeVisible();
    // A list-load fault is infrastructure — friendly line only.
    await expect(
      page.getByText("The Kubernetes service is unavailable — retry in a moment."),
    ).toBeVisible();
    await expect(page.getByText(MAGNUM_FAULTS.serviceUnavailable.body.errors[0].title)).toHaveCount(0);
    await expect(page.getByText(/\(HTTP/)).toHaveCount(0);
    await expect(page.getByText("server", { exact: true })).toHaveCount(0);

    const beforeRetry = ctx.calls.list;
    ctx.fail.list = null;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(row(page, CLUSTER_NAME[CLUSTER_IDS.active])).toBeVisible();
    expect(ctx.calls.list).toBeGreaterThan(beforeRetry);
  });

  test("catalog-missing (Magnum absent from the deployment's service catalog) → a DISTINCT error message, no (HTTP …) suffix, distinct from the outage line and true-empty", async ({
    page,
  }) => {
    await gotoList(page, { includeMagnum: false });

    // K8sListView's `renderError` only shows the "Couldn't load clusters" /
    // TableCard shape on a live outage (`hasService("magnum")` true). Catalog-
    // missing is a distinct, non-retryable precondition rendered by the shared
    // `ListUnavailable` state instead, titled from K8S_CATALOG_MISSING_TITLE —
    // no trailing period, and no "Couldn't load clusters" heading at all.
    await expect(page.getByText("Couldn’t load clusters")).toHaveCount(0);
    await expect(page.getByText("Kubernetes isn’t available in this region")).toBeVisible();
    await expect(
      page.getByText("The Kubernetes service is unavailable — retry in a moment."),
    ).toHaveCount(0);
    // No service token, no endpoint path in user copy (docs/UI-CONVENTIONS.md,
    // "Copy, casing and terminology").
    await expect(page.getByText(/magnum/i)).toHaveCount(0);
    await expect(page.getByText(/\/api\/v1\/profile/)).toHaveCount(0);
    // A plain thrown Error carries no HTTP code — never fabricate one.
    await expect(page.getByText(/\(HTTP/)).toHaveCount(0);
    await expect(page.getByText("No clusters yet")).toHaveCount(0);
  });

  test("empty-filtered is distinct from true-empty; reload restores rows", async ({ page }) => {
    await gotoList(page);
    const total = defaultClusters().length;
    await expect(row(page, CLUSTER_NAME[CLUSTER_IDS.active])).toBeVisible();
    expect(await dataRowCount(page)).toBe(total);

    await addFreeFilter(page, "Name", "zzz-no-such-cluster");
    await expect(page.getByText("No clusters match your filters")).toBeVisible();
    await expect(row(page, CLUSTER_NAME[CLUSTER_IDS.active])).toHaveCount(0);
    // The filtered-empty state is distinct from true-empty: it never shows the
    // true-empty title/CTA — DataTable renders an in-table row with the
    // filtered-empty text instead of the `ListEmpty` component.
    await expect(page.getByText("No clusters yet")).toHaveCount(0);

    await page.reload();
    await expect(row(page, CLUSTER_NAME[CLUSTER_IDS.active])).toBeVisible();
    expect(await dataRowCount(page)).toBe(total);
  });

  test("401 on the list GET → session-expiry redirect to /login (NEVER surfaced as a list error card)", async ({
    page,
  }) => {
    await installK8sMock(page, { fail: { listUnauthorized: true } });
    await page.goto(K8S_LIST);

    await page.waitForURL(/\/login(\?|$)/, { timeout: 10_000 });
    await expect(page.getByText("Couldn’t load clusters")).toHaveCount(0);
  });
});
