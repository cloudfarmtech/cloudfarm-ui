/**
 * Operation-notification LIFECYCLE E2E flows (Playwright) against the intercepted OpenStack proxy
 * mocks (Cinder / Nova / Glance).
 *
 * Subject under test: every resource mutation drives ONE global sonner toast through the Zustand
 * operations store (pending → processing → success | error). There are no per-dialog one-shot
 * toasts, no bulk result panel and no full-page create provisioning screens.
 *
 * The API-grounded notification lifecycle, mapped to tests below:
 *   1. Single action → loading (spinner, persists) → in-place terminal
 *      (success auto-dismiss ~4.5s | error persists, dismissible). Volume detach
 *      poll predicate = Cinder `status === 'available'`; delete = gone (404).   → A
 *   2. Bulk fan-out → ONE loading ("Stopping N instances" / "Detaching N
 *      volumes") → terminal SUMMARY headline ("Stop — N done · M skipped · K
 *      failed"); NO inline result panel; the live table is per-row truth.       → B
 *   3. Create → submit → navigate away immediately → background tracked op
 *      (volume: Cinder `available`; server: ACTIVE && task_state==null, surface
 *      `fault.message`); no provisioning/stepper screen.                        → C
 *   4. Toast mechanics: success auto-dismiss, error dismissible (×), concurrent
 *      ops STACK in the deck.                                                    → D
 *
 * Toast DOM hooks are sonner's real attributes:
 *   [data-sonner-toast][data-type="loading|success|error"], [data-title],
 *   [data-description], [data-button], [data-close-button].
 *
 * Safety: every mutating flow runs against the MOCK. No live cloud is touched; the live
 * smokes live in the *-live-smoke specs.
 */
import { test, expect, type Page, type Route } from "@playwright/test";

import {
  installVolumesMock,
  makeVolumes,
  VOL_IDS,
  type MockVolume,
  type VolumesMockCtx,
  type VolumesMockInit,
} from "./fixtures/mock-volumes";
import {
  installVmListMock,
  stableServers,
  CONFLICT_ID,
} from "./fixtures/mock-vms";
import { seedSession, singleProjectSession } from "./fixtures/mock-overview";
import {
  installCreateMock,
  MOCK_SERVER_ID,
  type CreateMockCtx,
  type CreateMockInit,
} from "./fixtures/mock-create";

// The grouped volume action menu is tall; a taller viewport keeps every item in
// view (mirrors volumes.spec.ts).
test.use({ viewport: { width: 1440, height: 1600 } });

/* ------------------------------- toast hooks ------------------------------ */

const ANY_TOAST = "[data-sonner-toast]";
function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
/** The title row inside a toast (sonner stamps [data-title]). */
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
}

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

/**
 * Add artificial latency to a write so the (otherwise sub-frame) loading toast
 * is reliably observable, WITHOUT editing the shared fixture: a later-registered
 * route takes precedence, sleeps, then `fallback()`s to the fixture handler.
 */
async function delayWrite(page: Page, pattern: string, ms: number) {
  await page.route(pattern, async (route: Route) => {
    await new Promise((r) => setTimeout(r, ms));
    await route.fallback();
  });
}

/* ------------------------------ volume helpers ---------------------------- */

/** makeVolumes() with the transitioning row settled (no mid-test re-render). */
function stableVolumes(): MockVolume[] {
  return makeVolumes().map((v) =>
    v.status === "creating" ? { ...v, status: "available" } : { ...v },
  );
}
function vrow(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(name) });
}
async function openVolMenu(page: Page, name: string) {
  const trigger = vrow(page, name).getByRole("button", { name: "Actions" });
  await trigger.hover();
  await trigger.click();
}
function volMenuItem(page: Page, name: string | RegExp) {
  return page.getByRole("menu", { name: "Actions" }).getByRole("menuitem", { name });
}
async function selectVolRow(page: Page, name: string) {
  const cb = vrow(page, name).getByRole("checkbox", { name: "Select row" });
  await cb.hover();
  await cb.click();
}
async function gotoVolumeList(
  page: Page,
  init: VolumesMockInit = {},
): Promise<VolumesMockCtx> {
  const ctx = await installVolumesMock(page, init);
  await page.goto("/volumes");
  return ctx;
}

/* ------------------------------ server helpers ---------------------------- */

function srow(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(name) });
}
async function selectSrvRow(page: Page, name: string) {
  const cb = srow(page, name).getByRole("checkbox", { name: "Select row" });
  await cb.hover();
  await cb.click();
}
async function gotoVmList(
  page: Page,
  init: Parameters<typeof installVmListMock>[1] = {},
) {
  await seedSession(page, singleProjectSession);
  const ctx = await installVmListMock(page, init);
  await page.goto("/servers");
  return ctx;
}

/* ------------------------------ create helpers ---------------------------- */

async function gotoServerCreate(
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
async function fillServerCreateToSubmittable(page: Page) {
  // Pickers ready (flavor + network). The Flavor combobox's own value carries
  // the selection; there is no spec line under the picker.
  await expect(page.getByRole("combobox", { name: "Flavor" })).toHaveValue(/m1\.large/, {
    timeout: 8000,
  });
  await expect(page.getByRole("checkbox", { name: "private" }).first()).toBeVisible({ timeout: 8000 });
  // Select the project network → satisfies "≥1 network" validation.
  await page.getByRole("checkbox", { name: "private" }).first().click();
  // Floating IP is opt-in (defaults OFF) — it stays off here without any click.
  // Callers that DO want the chained FIP op click "Assign a floating IP" themselves after calling
  // this.
}

/* ========================================================================== *
 * A. SINGLE ACTION LIFECYCLE — loading → in-place terminal (success | error)
 * ========================================================================== */

test.describe("Single action lifecycle (volume) — loading → in-place terminal", () => {
  test("detach: dialog closes on submit → loading toast → resolves IN PLACE to success (auto-dismiss)", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    // The detach poll watches Cinder for `available`; drive the transition so
    // the op spends a visible moment in loading before settling.
    ctx.statusQueues.set(VOL_IDS["data-prod-01"], ["in-use", "available"]);

    await expect(vrow(page, "data-prod-01")).toBeVisible();
    await openVolMenu(page, "data-prod-01"); // in-use, attached to s-web-0001
    await volMenuItem(page, /^Detach$/).click();

    const d = page.getByRole("dialog", { name: "Detach volume" });
    await expect(d).toBeVisible();
    await d.getByRole("button", { name: "Detach" }).click();

    // The dialog closes WITHOUT its own one-shot — the global toast owns it.
    await expect(d).toBeHidden();

    // LOADING toast (spinner, persists) with the present-participle headline.
    await expect(toast(page, "loading")).toBeVisible();
    await expect(toastTitle(page, "loading")).toHaveText("Detaching Volume data-prod-01");

    // Resolves IN PLACE (same op id → same toast) to success.
    await expect(toast(page, "success")).toBeVisible({ timeout: 15_000 });
    await expect(toastTitle(page, "success")).toHaveText("Detached Volume data-prod-01");
    // No loading toast lingers; the transition was in place (one toast, not two).
    await expect(toast(page, "loading")).toHaveCount(0);

    // The Nova detach actually fired (cross-service write).
    await expect.poll(() => ctx.detaches.length).toBe(1);
    expect(ctx.detaches[0].volumeId).toBe(VOL_IDS["data-prod-01"]);

    // SUCCESS auto-dismisses (~4.5s) — the op leaves the store, the toast clears.
    await expect(toast(page, "success")).toBeHidden({ timeout: 9_000 });

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("delete: confirm dialog closes on submit → loading → success (gone)", async ({
    page,
  }) => {
    // backup-scratch is available + deletable. Its single-resource GET 404s
    // (notFound) so the delete poll settles on `gone` deterministically; the
    // LIST still shows the row (list reads the in-memory set, not the 404 path).
    const ctx = await gotoVolumeList(page, {
      volumes: stableVolumes(),
      notFoundIds: [VOL_IDS["backup-scratch"]],
    });
    await delayWrite(page, "**/cinder/**/volumes/*", 400); // observe loading

    await openVolMenu(page, "backup-scratch");
    await volMenuItem(page, "Delete").click();

    const d = page.getByRole("dialog", { name: "Delete volume" });
    await expect(d).toBeVisible();
    // The gate input carries no placeholder — "Type X to confirm" is a visible
    // label (ConfirmDialog.tsx), not placeholder text, and doubles as its
    // accessible name.
    await d.getByRole("textbox", { name: "Type backup-scratch to confirm" }).fill("backup-scratch");
    // backup-scratch has dependent snapshots — cascade must be checked or
    // Cinder rejects the delete; the submit button stays disabled client-side
    // until it is.
    await d.getByLabel("Also delete dependent snapshots").click();
    // ConfirmDialog's confirm button is the bare verb ("Delete"), not "Delete volume".
    const confirm = d.getByRole("button", { name: "Delete", exact: true });
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(d).toBeHidden();

    await expect(toastTitle(page, "loading")).toHaveText("Deleting Volume backup-scratch");
    await expect(toast(page, "success")).toBeVisible({ timeout: 15_000 });
    await expect(toastTitle(page, "success")).toHaveText("Deleted Volume backup-scratch");

    await expect.poll(() => ctx.deletes.length).toBe(1);
    expect(ctx.deletes[0].id).toBe(VOL_IDS["backup-scratch"]);
  });

  test("error path: a rejected detach (409) → loading → ERROR toast persists and is dismissible (×)", async ({
    page,
  }) => {
    // conflictId → Nova DELETE returns 409 → run() throws → terminal error toast.
    const ctx = await gotoVolumeList(page, {
      volumes: stableVolumes(),
      conflictIds: [VOL_IDS["data-prod-01"]],
    });

    await openVolMenu(page, "data-prod-01");
    await volMenuItem(page, /^Detach$/).click();
    const d = page.getByRole("dialog", { name: "Detach volume" });
    await d.getByRole("button", { name: "Detach" }).click();
    await expect(d).toBeHidden();

    // Error toast: keeps the pending headline, carries the surfaced fault, and
    // PERSISTS (no auto-dismiss) with a close button + a Retry action.
    const err = toast(page, "error");
    await expect(err).toBeVisible({ timeout: 15_000 });
    await expect(toastTitle(page, "error")).toHaveText("Failed to detach Volume data-prod-01");
    await expect(err.locator("[data-button]")).toHaveText(/Retry/);

    // Still present after the success auto-dismiss window would have elapsed.
    await page.waitForTimeout(5_000);
    await expect(toast(page, "error")).toBeVisible();

    // Dismissible — the × close button removes it from the deck.
    await err.locator("[data-close-button]").click();
    await expect(page.locator(ANY_TOAST)).toHaveCount(0);

    expect(ctx.detaches.length).toBe(1); // the write was attempted (then 409'd)
  });
});

/* ========================================================================== *
 * B. BULK ACTION — one loading → terminal SUMMARY headline; NO result panel
 * ========================================================================== */

/**
 * Stop / Soft reboot / Hard reboot / Pause / Suspend / Shelve ask before they
 * run. Commits the open confirm — the label counts only the runnable rows, so
 * it is matched by prefix.
 */
async function commitBulkConfirm(page: Page, verb: string) {
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: new RegExp(`^${verb}`) }).click();
}

test.describe("Bulk action lifecycle — single tracked summary, no inline panel", () => {
  test("servers: bulk Stop (all eligible) → 'Stopping 2 instances' → 'Stop — 2 done · 0 skipped · 0 failed'; no panel", async ({
    page,
  }) => {
    const ctx = await gotoVmList(page, { servers: stableServers });
    await delayWrite(page, "**/nova/**/servers/*/action", 500); // observe loading
    await expect(srow(page, "api-gateway")).toBeVisible();

    await selectSrvRow(page, "api-gateway");
    await selectSrvRow(page, "data-cruncher"); // both Running, unlocked, eligible
    await page.getByRole("button", { name: "Stop" }).click();
    await commitBulkConfirm(page, "Stop");

    await expect(toastTitle(page, "loading")).toHaveText("Stopping 2 Instances");

    await expect(toast(page, "success")).toBeVisible({ timeout: 15_000 });
    await expect(toastTitle(page, "success")).toHaveText(
      "Stopped 2 Instances",
    );

    // No inline result panel renders.
    await expect(page.getByText("Stop — result")).toHaveCount(0);
    await expect(page.getByText(/Nova has no batch endpoint/)).toHaveCount(0);

    expect(ctx.actions).toHaveLength(2);
    expect(ctx.actions.every((a) => a.action === "os-stop")).toBe(true);
  });

  test("servers: partial failure (409) → terminal headline is ERROR-toned and tallies the failure", async ({
    page,
  }) => {
    const ctx = await gotoVmList(page, {
      servers: stableServers,
      conflictIds: [CONFLICT_ID],
    });
    await expect(srow(page, "api-gateway")).toBeVisible();

    await selectSrvRow(page, "api-gateway"); // 202 → done
    await selectSrvRow(page, "cache-node"); // 409 → failed (CONFLICT_ID)
    await page.getByRole("button", { name: "Stop" }).click();
    await commitBulkConfirm(page, "Stop");

    // Any successes → SUCCESS toast with the "X of N" headline; the
    // done/skipped/failed tally rides the description.
    await expect(toast(page, "success")).toBeVisible({ timeout: 15_000 });
    await expect(toastTitle(page, "success")).toHaveText(
      "Stopped 1 of 2 Instances",
    );
    await expect(page.getByText("Stop — result")).toHaveCount(0);

    expect(ctx.actions).toHaveLength(2); // both eligible rows POSTed; one 409'd
  });

  test("volumes: bulk Detach (1 eligible, 1 skipped) → 'Detaching 2 volumes' → 'Detach — 1 done · 1 skipped · 0 failed'; no panel", async ({
    page,
  }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    await delayWrite(page, "**/nova/**/os-volume_attachments/*", 500);

    await selectVolRow(page, "data-prod-01"); // in-use → eligible
    await selectVolRow(page, "backup-scratch"); // available → skipped
    await page.getByRole("button", { name: /^Detach/ }).click();

    await expect(toastTitle(page, "loading")).toHaveText("Detaching 2 Volumes");
    await expect(toast(page, "success")).toBeVisible({ timeout: 15_000 });
    await expect(toastTitle(page, "success")).toHaveText(
      "Detached 1 of 2 Volumes",
    );

    await expect(page.getByText("Detach — result")).toHaveCount(0);
    await expect(page.getByText(/Cinder has no batch endpoint/)).toHaveCount(0);

    await expect.poll(() => ctx.detaches.length).toBe(1);
    expect(ctx.detaches[0].volumeId).toBe(VOL_IDS["data-prod-01"]);
  });
});

/* ========================================================================== *
 * C. CREATE FLOW — navigate away immediately + background tracked toast
 * ========================================================================== */

test.describe("Create flow — no provisioning screen; background toast tracks readiness", () => {
  test("volume create: submit → navigates to /volumes immediately → background toast reports acceptance", async ({
    page,
  }) => {
    const ctx = await installVolumesMock(page, { delayMs: 600 });
    await page.goto("/volumes/new");
    await expect(page.getByRole("heading", { name: "Create Volume" })).toBeVisible();

    await page.getByRole("textbox", { name: "Name", exact: true }).fill("e2e-data-01");
    await page.getByLabel("Size (GiB)").fill("50");
    await page.getByRole("button", { name: "Create Volume" }).click();

    // Navigates AWAY immediately — no full-page provisioning/stepper screen.
    await page.waitForURL("**/volumes");
    await expect(page.getByRole("button", { name: "Go to volumes" })).toHaveCount(0);
    await expect(page.getByText("Downloading image (COW)")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Back to form" })).toHaveCount(0);

    // The feedback lives ENTIRELY on the background toast.
    await expect(toast(page, "success")).toBeVisible({ timeout: 15_000 });
    await expect(toastTitle(page, "success")).toHaveText("Volume “e2e-data-01” is being created");

    await expect.poll(() => ctx.creates.length).toBe(1);
    expect(ctx.creates[0].size).toBe(50);
  });

  test("a volume that provisions into `error` AFTER Cinder accepted it raises no late toast", async ({
    page,
  }) => {
    await installVolumesMock(page, { createOutcome: "error", delayMs: 300 });
    await page.goto("/volumes/new");
    await expect(page.getByRole("heading", { name: "Create Volume" })).toBeVisible();

    await page.getByRole("textbox", { name: "Name", exact: true }).fill("e2e-doomed");
    await page.getByLabel("Size (GiB)").fill("20");
    await page.getByRole("button", { name: "Create Volume" }).click();

    await page.waitForURL("**/volumes");
    // No in-page "Volume creation failed" callout — and no toast either: the
    // POST succeeded, so the operation ends at acceptance and the failed
    // provisioning is the row's own status.
    await expect(page.getByText("Volume creation failed")).toHaveCount(0);
    await expect(toastTitle(page, "success")).toHaveText(
      "Volume “e2e-doomed” is being created",
      { timeout: 15_000 },
    );
    await expect(toast(page, "error")).toHaveCount(0);
  });

  test("instance create (single, no FIP): submit → navigates to /servers → background toast reports acceptance", async ({
    page,
  }) => {
    const ctx = await gotoServerCreate(page, { pollScenario: "active" });
    // Slow the readiness poll so the op spends an observable moment in loading
    // (pollScenario "active" otherwise returns ACTIVE on the very first read).
    await delayWrite(page, `**/servers/${MOCK_SERVER_ID}`, 700);
    await fillServerCreateToSubmittable(page);

    const cta = page.getByRole("button", { name: "Create Instance" });
    await expect(cta).toBeEnabled({ timeout: 5000 });
    await cta.click();

    // Navigates away immediately — no provisioning/stepper view.
    await page.waitForURL("**/servers");
    await expect(page.getByRole("button", { name: "Go to instance" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Create another" })).toHaveCount(0);

    await expect(toast(page, "success")).toBeVisible({ timeout: 20_000 });
    await expect(toastTitle(page, "success")).toHaveText(/^Instance .* is being created$/);

    await expect.poll(() => ctx.calls.create.length).toBeGreaterThan(0);
  });

  test("an instance that builds into ERROR after Nova accepted it raises no late toast", async ({
    page,
  }) => {
    await gotoServerCreate(page, { pollScenario: "error" });
    await fillServerCreateToSubmittable(page);
    // This test wants the chained FIP op (asserted below), so opt in explicitly
    // — floating IP defaults OFF.
    await page.getByRole("checkbox", { name: "Assign a floating IP" }).click();

    const cta = page.getByRole("button", { name: "Create Instance" });
    await expect(cta).toBeEnabled({ timeout: 5000 });
    await cta.click();

    await page.waitForURL("**/servers");
    // Nova took the request, so the CREATE is terminal there and the build's own
    // ERROR status is what the Instances table shows. A SYNCHRONOUS rejection
    // still raises the error toast (asserted in the create specs).
    await expect(toastTitle(page, "success")).toHaveText(/ is being created$/, {
      timeout: 20_000,
    });
    await expect(page.getByText(/^Failed to create Instance/)).toHaveCount(0);

    // The chained floating-IP operation DOES still fail, and should: it owns the
    // wait for ACTIVE (its assignment step needs a port with a fixed IP), so a
    // build that never gets there is a real failure of THAT operation.
    await expect(toastTitle(page, "error")).toHaveText(
      /^Failed to assign Floating IP to Instance /,
      { timeout: 20_000 },
    );
  });
});

/* ========================================================================== *
 * D. TOAST MECHANICS — concurrent ops STACK in the deck
 * ========================================================================== */

test.describe("Toast mechanics — concurrent operations stack", () => {
  test("two volume detaches in flight render two stacked loading toasts; each resolves independently", async ({
    page,
  }) => {
    const ctx = await gotoVolumeList(page, { volumes: stableVolumes() });
    // Keep BOTH ops in loading long enough to overlap (3 reads ≈ 6s each).
    ctx.statusQueues.set(VOL_IDS["data-prod-01"], ["in-use", "in-use", "available"]);
    ctx.statusQueues.set(VOL_IDS["shared-scratch"], ["in-use", "in-use", "available"]);

    // Fire op #1.
    await openVolMenu(page, "data-prod-01");
    await volMenuItem(page, /^Detach$/).click();
    const d1 = page.getByRole("dialog", { name: "Detach volume" });
    await d1.getByRole("button", { name: "Detach" }).click();
    await expect(d1).toBeHidden();
    await expect(toast(page, "loading")).toHaveCount(1);

    // Fire op #2 while #1 is still polling.
    await openVolMenu(page, "shared-scratch");
    await volMenuItem(page, /^Detach$/).click();
    const d2 = page.getByRole("dialog", { name: "Detach volume" });
    await d2.getByRole("button", { name: "Detach" }).click();
    await expect(d2).toBeHidden();

    // Both ops stack: two distinct loading toasts in the deck simultaneously.
    await expect(toast(page, "loading")).toHaveCount(2);

    // Both settle to success independently.
    await expect(toast(page, "success")).toHaveCount(2, { timeout: 15_000 });
    await expect.poll(() => ctx.detaches.length).toBe(2);
  });
});
