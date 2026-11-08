/**
 * Instances list (`/servers`) Add-tag chips E2E flows (Playwright) against the
 * intercepted skyline + Nova-proxy mock.
 *
 * The Add-tag dialog is a chips field (the shared `TagField`): tags are committed via
 * Enter or blur, removed via ×, deduped with a warning, validated (1–60 chars, no
 * slash), and submitted as an append-only fan-out — one Nova
 * `PUT /servers/{id}/tags/{tag}` per tag per selected instance (Nova has no batch
 * endpoint; the PUT never removes a tag).
 *
 * Add tag is non-destructive and idempotent (PUT → 201 added / 204 already
 * present), so — unlike Stop/Delete — the whole flow runs against the mock here, and
 * a single real tag-add is additionally smoked against the live cloud in
 * `servers-addtag-live-smoke.spec.ts`.
 *
 * Flow coverage:
 *
 *   1. Bulk Add tag (happy path, multi-chip) — select N rows → selection-bar
 *      "More" ▾ → "Add tag" → dialog "Add tags" (the targets ride the footer
 *      note) → commit several tags as chips (Enter / blur) → submit → a tracked
 *      summary toast reports the tally. Fan-out = one PUT per tag per instance
 *      (N×K PUTs). Locked rows are tagged (Add tag is state/lock-agnostic).
 *   2. Per-row Add tag — a row's ⋯ menu exposes "Add tag" after the lock/unlock
 *      divider, before Delete, enabled even on a locked row → dialog "Add tags"
 *      → submit a single tag → success toast + one PUT for that id.
 *   3. Chips mechanics — Enter commits a chip; blur commits a chip; × removes a
 *      chip; only committed chips are submitted (append-only).
 *   4. Validation — rejected on commit, with the reason on the field: a comma
 *      commits (one chip per piece); a slash → "A tag can’t contain a slash.";
 *      empty/whitespace → nothing commits and no error; 61 chars → "A tag must be
 *      1–60 characters."; 60 chars → commits; dedupe → "That tag is already in the
 *      list.".
 *   5. Partial-result path — one target's tag PUT 409s while the rest 201 → the
 *      summary toast reports "X of N"; the toast is dismissible.
 *
 * Destructive bulk actions (Delete/Stop/…) are not run live; their full
 * assertions live on the mock in resource-list.spec.ts. This spec only ever
 * touches the mock.
 *
 * Selectors prefer accessible roles/labels/text.
 */
import { test, expect, type Page } from "@playwright/test";

import {
  installVmListMock,
  stableServers,
  SERVER_IDS,
  CONFLICT_ID,
  type VmListMockCtx,
} from "./fixtures/mock-vms";
import { seedSession, singleProjectSession } from "./fixtures/mock-overview";

const VM_LIST = "/servers";

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

/* Global operation-notification (sonner) toast hooks. A bulk action reports ONE
 * tracked toast carrying only the tally; there is no result panel and no
 * per-instance reason rows. The live table is per-row truth. The PUT-fan-out
 * assertions (ctx.tags) are the authoritative coverage. */
function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
}

/** Seed a session + Nova catalog, install the mock, then land on the list. */
async function gotoVmList(
  page: Page,
  init: Parameters<typeof installVmListMock>[1] = {},
): Promise<VmListMockCtx> {
  await seedSession(page, singleProjectSession);
  const ctx = await installVmListMock(page, { servers: stableServers, ...init });
  await page.goto(VM_LIST);
  return ctx;
}

/** A body data row addressed by the instance name it contains. */
function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(name) });
}

// Rows set a hover state on mouseenter; hover before clicking so the first
// click's toggle is not swallowed by the hover re-render (faithful to a real
// user, and deterministic).
async function selectRow(page: Page, name: string) {
  const cb = row(page, name).getByRole("checkbox", { name: "Select row" });
  await cb.hover();
  await cb.click();
}
async function openRowMenu(page: Page, name: string) {
  const trigger = row(page, name).getByRole("button", { name: "Actions" });
  await trigger.hover();
  await trigger.click();
}

/** Open the selection-bar "More ▾" overflow menu and click an item by name. */
async function moreMenu(page: Page, item: string) {
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

function dialog(page: Page) {
  return page.getByRole("dialog");
}
/** The chips text field. Addressed by its label: `TagField` takes the field's
 *  id, so the dialog's own <label htmlFor> reaches it — and at the cap the
 *  placeholder becomes "Limit reached", so a placeholder locator would stop
 *  finding the very state these specs assert. */
function tagInput(page: Page) {
  return dialog(page).getByLabel("Tags");
}
/** The form's submit — the label is GENERATED from the verb ("Add"). */
function submitBtn(page: Page) {
  return dialog(page).getByRole("button", { name: "Add", exact: true });
}

/* ========================================================================== *
 * 1 — BULK Add tag (multi-chip happy path, live Nova fan-out on the mock)
 * ========================================================================== */

test.describe("Bulk Add tag — multi-chip fan-out (mock)", () => {
  test("More ▸ Add tag → commit several tags → one PUT per tag per row (locked included)", async ({
    page,
  }) => {
    const consoleErrors = trackConsoleErrors(page);
    const ctx = await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    // Select three rows — one is LOCKED (web-frontend): Add tag must still apply
    // to it, since it is neither state- nor lock-gated.
    await selectRow(page, "web-frontend"); // locked
    await selectRow(page, "api-gateway");
    await selectRow(page, "data-cruncher");
    await expect(page.getByText("3 selected", { exact: true })).toBeVisible();

    // The verb lives behind the bar's "More" overflow (not a primary bar button).
    await moreMenu(page, "Add tag");

    // Dialog opens, titled for the count, with the per-instance append explanation.
    const d = dialog(page);
    // The title is generated ("Add" + Tags); who gets the tags is the footer note.
    await expect(d.getByRole("heading", { name: "Add tags" })).toBeVisible();
    await expect(
      d.getByText("Added to each of the 3 selected instances. Existing tags are left unchanged."),
    ).toBeVisible();

    const input = tagInput(page);

    // Commit the first chip with Enter…
    await input.fill("team-payments");
    await input.press("Enter");
    await expect(d.getByText("team-payments")).toBeVisible();
    await expect(input).toHaveValue(""); // committing clears the draft

    // …and the second chip by blurring the field (the other commit affordance).
    await input.fill("env-prod");
    await input.blur();
    await expect(d.getByText("env-prod")).toBeVisible();
    await expect(input).toHaveValue("");

    // Two committed chips × 3 instances; the submit label stays the verb.
    const submit = submitBtn(page);
    await expect(submit).toBeEnabled();
    await submit.click();

    // Dialog closes; the tracked-op summary toast reports the tally (no inline
    // result panel, per-instance rows or no-batch footnote).
    await expect(d).toHaveCount(0);
    await expect(toastTitle(page, "success")).toHaveText(
      "Tagged 3 Instances",
      { timeout: 15_000 },
    );
    await expect(page.getByText("Add tag — result")).toHaveCount(0);
    await expect(page.getByText(/Nova has no batch endpoint/)).toHaveCount(0);

    // APPEND-ONLY fan-out: one PUT per tag per selected id = 3 rows × 2 tags = 6,
    // and every selected instance (incl. the LOCKED web-frontend) got BOTH tags.
    expect(ctx.tags).toHaveLength(6);
    for (const name of ["web-frontend", "api-gateway", "data-cruncher"]) {
      const tagsForRow = ctx.tags
        .filter((t) => t.id === SERVER_IDS[name])
        .map((t) => t.tag)
        .sort();
      expect(tagsForRow).toEqual(["env-prod", "team-payments"]);
    }
    // Add tag never routes through the lifecycle /action or DELETE surfaces.
    expect(ctx.actions).toHaveLength(0);
    expect(ctx.deletes).toHaveLength(0);

    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });

  test("a draft is committed on blur, and only a committed chip enables the submit", async ({
    page,
  }) => {
    const ctx = await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    await selectRow(page, "api-gateway");
    await selectRow(page, "data-cruncher");
    await moreMenu(page, "Add tag");

    const d = dialog(page);
    // The shared TagField owns the draft: it becomes a chip on Enter or blur,
    // and only a queued chip can be submitted.
    const input = tagInput(page);
    await input.fill("owner-team");
    const submit = submitBtn(page);
    await expect(submit).toBeDisabled();
    await input.blur();
    await expect(d.getByText("owner-team")).toBeVisible();
    await expect(submit).toBeEnabled();
    await submit.click();

    await expect(toastTitle(page, "success")).toHaveText(
      "Tagged 2 Instances",
      { timeout: 15_000 },
    );
    expect(ctx.tags).toHaveLength(2);
    expect(ctx.tags.every((t) => t.tag === "owner-team")).toBe(true);
    expect(new Set(ctx.tags.map((t) => t.id))).toEqual(
      new Set([SERVER_IDS["api-gateway"], SERVER_IDS["data-cruncher"]]),
    );
  });
});

/* ========================================================================== *
 * 2 — PER-ROW Add tag (single-target fan-out; enabled on a locked row)
 * ========================================================================== */

test.describe("Per-row Add tag (mock)", () => {
  test("the ⋯ menu exposes Add tag after lock/unlock, before Delete, enabled on a LOCKED row", async ({
    page,
  }) => {
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    // web-frontend is LOCKED — its mutators are disabled, but Add tag must be
    // present AND enabled.
    await openRowMenu(page, "web-frontend");

    const addTag = page.getByRole("menuitem", { name: "Add tag", exact: true });
    await expect(addTag).toBeVisible();
    await expect(addTag).toBeEnabled();

    // Ordering: …Unlock (lock/unlock slot) → Add tag → Delete.
    const labels = await page.getByRole("menuitem").allInnerTexts();
    const idx = (re: RegExp) => labels.findIndex((l) => re.test(l));
    expect(idx(/Unlock/)).toBeGreaterThanOrEqual(0);
    expect(idx(/Add tag/)).toBeGreaterThan(idx(/Unlock/));
    expect(idx(/Delete/)).toBeGreaterThan(idx(/Add tag/));
  });

  test("per-row Add tag on a locked row opens the single dialog and fires one PUT", async ({
    page,
  }) => {
    const ctx = await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    await openRowMenu(page, "web-frontend");
    await page.getByRole("menuitem", { name: "Add tag", exact: true }).click();

    // Single-target dialog: the generated title, and a note naming the instance.
    const d = dialog(page);
    await expect(d.getByRole("heading", { name: "Add tags" })).toBeVisible();
    await expect(
      d.getByText("Added to web-frontend. Existing tags are left unchanged."),
    ).toBeVisible();

    const submit = submitBtn(page);
    await expect(submit).toBeDisabled();
    await tagInput(page).fill("owner-ops");
    await tagInput(page).press("Enter");
    await expect(submit).toBeEnabled();
    await submit.click();

    await expect(toastTitle(page, "success")).toHaveText(
      "Tagged Instance web-frontend",
      { timeout: 15_000 },
    );

    // Exactly one PUT, for the locked row, with the typed tag.
    expect(ctx.tags).toEqual([
      { id: SERVER_IDS["web-frontend"], tag: "owner-ops" },
    ]);
  });
});

/* ========================================================================== *
 * 3 — Chips mechanics (commit via Enter/blur, remove via ×, dedupe)
 * ========================================================================== */

test.describe("Add-tag chips mechanics (mock)", () => {
  test("× removes a committed chip; a removed chip is not sent", async ({
    page,
  }) => {
    const ctx = await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    await openRowMenu(page, "api-gateway");
    await page.getByRole("menuitem", { name: "Add tag", exact: true }).click();
    const d = dialog(page);
    const input = tagInput(page);

    // Commit two chips, then remove the first via its × control.
    await input.fill("keep-me");
    await input.press("Enter");
    await input.fill("drop-me");
    await input.press("Enter");
    await expect(d.getByText("keep-me")).toBeVisible();
    await expect(d.getByText("drop-me")).toBeVisible();

    await d.getByRole("button", { name: "Remove drop-me" }).click();
    await expect(d.getByText("drop-me")).toHaveCount(0);
    await expect(d.getByText("keep-me")).toBeVisible();

    await submitBtn(page).click();

    await expect(toast(page, "success")).toBeVisible({ timeout: 15_000 });
    // Only the surviving chip reached Nova.
    expect(ctx.tags).toEqual([
      { id: SERVER_IDS["api-gateway"], tag: "keep-me" },
    ]);
  });

  test("a duplicate chip is blocked with the dedupe warning and is never queued", async ({
    page,
  }) => {
    const ctx = await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    await openRowMenu(page, "api-gateway");
    await page.getByRole("menuitem", { name: "Add tag", exact: true }).click();
    const d = dialog(page);
    const input = tagInput(page);

    await input.fill("env");
    await input.press("Enter");
    await expect(d.getByText("env")).toBeVisible();

    // Committing the same value again is rejected ON COMMIT, with the dedupe
    // reason on the field itself (a rejection a field owns renders there).
    await input.fill("env");
    await input.press("Enter");
    await expect(d.getByText("That tag is already in the list.")).toBeVisible();
    // Still exactly one chip — the duplicate never queued.
    await expect(d.getByText("env")).toHaveCount(1);

    await submitBtn(page).click();
    await expect(toast(page, "success")).toBeVisible({ timeout: 15_000 });
    expect(ctx.tags).toEqual([{ id: SERVER_IDS["api-gateway"], tag: "env" }]);
  });
});

/* ========================================================================== *
 * 4 — Validation inside the Add-tag dialog
 * ========================================================================== */

test.describe("Add-tag validation (mock)", () => {
  test("a comma COMMITS; whitespace / slash / 61-char are refused with the text kept", async ({
    page,
  }) => {
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    await selectRow(page, "api-gateway");
    await selectRow(page, "data-cruncher");
    await moreMenu(page, "Add tag");

    const d = dialog(page);
    const submit = submitBtn(page);
    const input = tagInput(page);

    // Pristine empty → submit disabled, NO error shown.
    await expect(submit).toBeDisabled();
    await expect(d.getByRole("alert")).toHaveCount(0);

    // A comma is a commit key. One draft becomes two chips, and the submit is
    // enabled by them.
    await input.fill("team,payments");
    await input.press("Enter");
    await expect(d.getByRole("button", { name: "Remove team" })).toBeVisible();
    await expect(d.getByRole("button", { name: "Remove payments" })).toBeVisible();
    await expect(submit).toBeEnabled();

    // Whitespace-only → trims to empty → nothing commits, and it is not an
    // error: committing nothing is not a refusal.
    await input.fill("   ");
    await input.press("Enter");
    await expect(input).toHaveValue("");
    await expect(d.getByText(/can’t contain|must be 1–60/)).toHaveCount(0);

    // A slash is refused, and the draft keeps its text.
    await input.fill("team/billing");
    await input.press("Enter");
    await expect(d.getByText("A tag can’t contain a slash.")).toBeVisible();
    await expect(input).toHaveValue("team/billing");

    // 61 chars → refused with the length message, text kept.
    await input.fill("a".repeat(61));
    await input.press("Enter");
    await expect(d.getByText("A tag must be 1–60 characters.")).toBeVisible();
    await expect(input).toHaveValue("a".repeat(61));

    // 60 chars (upper boundary) → commits, and the message clears with it.
    await input.fill("a".repeat(60));
    await input.press("Enter");
    await expect(d.getByText(/can’t contain|must be 1–60/)).toHaveCount(0);
    await expect(submit).toBeEnabled();
  });

  test("a pasted comma list yields one chip per tag", async ({
    page,
  }) => {
    // Every call site appends to the list it captured at its own render, so
    // firing three onAdd calls inside one event would let React batch them and
    // the last would win — the paste would arrive as "eu". Assert the CHIPS,
    // not the call count.
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    await selectRow(page, "api-gateway");
    await moreMenu(page, "Add tag");

    const d = dialog(page);
    const input = tagInput(page);
    await input.fill("web, prod, eu");
    await input.press("Enter");

    await expect(d.getByRole("button", { name: "Remove web" })).toBeVisible();
    await expect(d.getByRole("button", { name: "Remove prod" })).toBeVisible();
    await expect(d.getByRole("button", { name: "Remove eu" })).toBeVisible();
    await expect(d.getByRole("button", { name: /^Remove / })).toHaveCount(3);
  });

  test("Backspace on an empty draft removes the last chip", async ({ page }) => {
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    await selectRow(page, "api-gateway");
    await moreMenu(page, "Add tag");

    const d = dialog(page);
    const input = tagInput(page);
    await input.fill("web,prod");
    await input.press("Enter");
    await expect(d.getByRole("button", { name: /^Remove / })).toHaveCount(2);

    await input.press("Backspace");
    await expect(d.getByRole("button", { name: "Remove prod" })).toHaveCount(0);
    await expect(d.getByRole("button", { name: "Remove web" })).toBeVisible();
  });
});

/* ========================================================================== *
 * 5 — Partial-result path (one target 409s, the rest succeed)
 * ========================================================================== */

test.describe("Add tag — partial result (mock)", () => {
  test("a 409 on one target yields a partial-result summary toast with the right tally", async ({
    page,
  }) => {
    // cache-node (CONFLICT_ID) rejects its tag PUT with 409; api-gateway succeeds.
    const ctx = await gotoVmList(page, { conflictIds: [CONFLICT_ID] });
    await expect(row(page, "web-frontend")).toBeVisible();

    await selectRow(page, "api-gateway"); // 201 → added
    await selectRow(page, "cache-node"); // 409 → failed
    await expect(page.getByText("2 selected", { exact: true })).toBeVisible();

    await moreMenu(page, "Add tag");
    await tagInput(page).fill("batch-2024");
    await tagInput(page).press("Enter");
    await submitBtn(page).click();

    // Any successes → success-toned summary toast with the "X of N" headline; the
    // done/skipped/failed tally rides the description. There is no result panel,
    // per-instance reason rows or footnote.
    await expect(toastTitle(page, "success")).toHaveText(
      "Tagged 1 of 2 Instances",
      { timeout: 15_000 },
    );
    await expect(page.getByText("Add tag — result")).toHaveCount(0);
    await expect(page.getByText(/Nova has no batch endpoint/)).toHaveCount(0);

    // Both eligible rows PUT — the 409 is a real backend response, not a skip.
    expect(ctx.tags).toHaveLength(2);
    expect(new Set(ctx.tags.map((t) => t.id))).toEqual(
      new Set([SERVER_IDS["api-gateway"], SERVER_IDS["cache-node"]]),
    );

    // The summary toast is dismissible via its close button.
    await toast(page, "success").locator("[data-close-button]").click();
    await expect(toast(page, "success")).toHaveCount(0);
  });

  test("partial failure is GENERIC across non-2xx: 403 + 404 + 409 fail, the rest succeed", async ({
    page,
  }) => {
    // The fan-out must surface ANY non-2xx as a per-instance failure, not just
    // 409. Force three distinct failure families on three different targets while a
    // fourth succeeds — proving the handling is status-agnostic. All four are
    // ACTIVE rows on page 1 (Add tag is state- and lock-agnostic):
    //   data-cruncher → 403 (policy denied)
    //   cache-node    → 404 (server deleted between list and submit)
    //   web-frontend  → 409 (conflicting state; also a LOCKED row)
    //   api-gateway   → 201 (success)
    const ctx = await gotoVmList(page, {
      tagStatusById: {
        [SERVER_IDS["data-cruncher"]]: 403,
        [SERVER_IDS["cache-node"]]: 404,
        [SERVER_IDS["web-frontend"]]: 409,
      },
    });
    await expect(row(page, "web-frontend")).toBeVisible();

    await selectRow(page, "api-gateway"); // 201 → done
    await selectRow(page, "data-cruncher"); // 403 → failed
    await selectRow(page, "cache-node"); // 404 → failed
    await selectRow(page, "web-frontend"); // 409 → failed (locked, still tagged)
    await expect(page.getByText("4 selected", { exact: true })).toBeVisible();

    await moreMenu(page, "Add tag");
    await tagInput(page).fill("audit-2026");
    await tagInput(page).press("Enter");
    await submitBtn(page).click();

    // Mixed tally: exactly one succeeded, three failed → success-toned summary
    // toast with the "X of N" headline (the failure count rides the description).
    // The status-agnostic handling is proven by ctx.tags below (every selected row
    // PUT, regardless of the backend status returned).
    await expect(toastTitle(page, "success")).toHaveText(
      "Tagged 1 of 4 Instances",
      { timeout: 15_000 },
    );
    await expect(page.getByText("Add tag — result")).toHaveCount(0);

    // Every selected eligible row PUT — none were skipped; the non-2xx are real
    // backend responses the fan-out caught per instance (403 / 404 / 409 alike).
    expect(ctx.tags).toHaveLength(4);
    expect(new Set(ctx.tags.map((t) => t.id))).toEqual(
      new Set([
        SERVER_IDS["api-gateway"],
        SERVER_IDS["data-cruncher"],
        SERVER_IDS["cache-node"],
        SERVER_IDS["web-frontend"],
      ]),
    );

    await toast(page, "success").locator("[data-close-button]").click();
    await expect(toast(page, "success")).toHaveCount(0);
  });
});
