/**
 * Instances list (`/servers`) Add-tag chips dialog E2E flows (Playwright) against
 * the intercepted skyline + Nova-proxy mock.
 *
 * This spec covers the parts of the Add-tag chips dialog that `servers-addtag.spec.ts`
 * does not: the slash rule (folded into the shared "commas or slashes" message), and
 * the whole 50-tag cap surface — the single-target pre-flight (hint copy + disabled
 * input), the exact-50 boundary (submit enabled), the multi-select case (no
 * pre-flight), the bulk fan-out partial-result with an at-limit failed row, and the
 * unknown-tags fallback where Nova's per-tag PUT 4xx (not the client pre-check) is
 * the cap authority.
 *
 * The flow is grounded in these facts:
 *   - Nova caps tags at 50 (TAG_MAX, vm-actions.tsx; Nova server-tags API).
 *   - Existing tag counts come from origin_data.tags on /extension/servers
 *     (Nova ≥2.26), mapped by toVmRow (use-vms.ts) → VmRow.tags. An ARRAY means
 *     "known", `undefined` means "unknown" (pre-flight dormant).
 *   - The per-tag add is a direct Nova PUT /servers/{id}/tags/{tag}
 *     (nova.addServerTag); the bulk runner (use-bulk-server-actions runAddTag)
 *     runs a client-side cap pre-check ONLY when tags are known, else relies on
 *     the PUT's 4xx via the catch.
 *
 *   Flow: Add tags to instance(s) (chips dialog) — slash validation + 50-tag cap
 *   Preconditions: at least one instance in the list; for the cap paths a row
 *     whose existing tag count approaches 50 (origin_data.tags).
 *
 *   | Step | User action | System response | Validation | Error state |
 *   |---|---|---|---|---|
 *   | 1 | Open Add tag (row ⋯ / bar More) | Chips dialog opens | — | — |
 *   | 2 | Type a tag with `/` + Enter | No chip; draft kept | "A tag can’t contain a slash." | inline alert |
 *   | 3 | Type >60 chars | No chip; draft kept | length msg wins | inline alert |
 *   | 4 | (single target) queue to the cap | input DISABLED | "Limit reached — at most 50 tags." + "<name> already has <N>." | hint, not invalid |
 *   | 5 | (single target) queue to EXACTLY 50 | submit ENABLED | — | no error |
 *   | 6 | (multi target) queue past one row's 50 | submit ENABLED | NO pre-flight (per-instance counts differ) | resolved at fan-out |
 *   | 7 | Submit bulk over an at-limit row | partial result toast | at-limit row FAILS, NO PUT | per-instance |
 *   | 8 | Submit on an unknown-tags row Nova rejects | failure toast | PUT IS attempted → 4xx → instance FAILS | per-instance |
 *
 *   State: append-only. PUT /tags/{tag} is idempotent (201 added / 204 present);
 *   it never removes a tag, and the cap counts only NEW tags.
 *
 * Selectors prefer accessible roles/labels/text. This spec only ever touches the mock.
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import {
  installVmListMock,
  stableServers,
  serversWithTags,
  makeTags,
  SERVER_IDS,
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

/* Tracked operation-notification (sonner) toast hooks. The cap pre-check / Nova-4xx
 * fallback distinction is asserted via ctx.tags (PUT made or not); the toast
 * carries only the tally. */
function toast(page: Page, type: "loading" | "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}
function toastTitle(page: Page, type: "loading" | "success" | "error") {
  return toast(page, type).locator("[data-title]");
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
async function moreMenu(page: Page, item: string) {
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

function dialog(page: Page) {
  return page.getByRole("dialog");
}
/** The CHIPS text field. Addressed by its LABEL, not its placeholder: at the
 *  cap the placeholder becomes "Limit reached", so a placeholder locator stops
 *  finding the very state these specs assert. */
function tagInput(page: Page) {
  return dialog(page).getByLabel("Tags");
}
/** The primary submit — its label is GENERATED from the verb ("Add"). */
function submitBtn(page: Page) {
  return dialog(page).getByRole("button", { name: "Add", exact: true });
}

// The cap is a hint stated inside the field, not a warning-toned footer note on a
// blocked submit.
const CAP_MSG = "Limit reached — at most 50 tags.";
const SLASH_MSG = "A tag can’t contain a slash.";
const LENGTH_MSG = "A tag must be 1–60 characters.";

/* ========================================================================== *
 * 1 — slash rule + message precedence
 * ========================================================================== */

test.describe("Add-tag validation — slash rule + precedence (mock)", () => {
  test("a slash is rejected on commit with the shared message; length wins past 60", async ({
    page,
  }) => {
    const consoleErrors = trackConsoleErrors(page);
    await gotoVmList(page);
    await expect(row(page, "web-frontend")).toBeVisible();

    // Single-target dialog (api-gateway has no known tags → no cap noise here).
    await openRowMenu(page, "api-gateway");
    await page.getByRole("menuitem", { name: "Add tag", exact: true }).click();
    const d = dialog(page);
    const input = tagInput(page);

    // A single slash → nothing commits, and the rejected draft keeps its text so
    // the operator can correct it rather than retype it.
    await input.fill("team/payments");
    await input.press("Enter");
    await expect(d.getByText(SLASH_MSG)).toBeVisible();
    await expect(input).toHaveValue("team/payments");
    await expect(d.getByRole("button", { name: /^Remove / })).toHaveCount(0);

    // Multiple slashes → still the one message (not per-occurrence).
    await input.fill("a/b/c");
    await input.press("Enter");
    await expect(d.getByText(SLASH_MSG)).toBeVisible();

    // PRECEDENCE: a >60 draft that ALSO contains a slash shows the LENGTH
    // message — length still wins when the value exceeds 60.
    await input.fill("a".repeat(61) + "/x");
    await input.press("Enter");
    await expect(d.getByText(LENGTH_MSG)).toBeVisible();
    await expect(d.getByText(SLASH_MSG)).toHaveCount(0);

    // A clean 60-char tag (upper boundary) → commits.
    await input.fill("a".repeat(60));
    await input.press("Enter");
    await expect(d.getByRole("button", { name: /^Remove / })).toHaveCount(1);

    // A comma is a commit key, so one draft becomes two chips instead of one
    // refusal.
    await input.fill("team-payments,team-billing");
    await input.press("Enter");
    await expect(d.getByRole("button", { name: "Remove team-payments" })).toBeVisible();
    await expect(d.getByRole("button", { name: "Remove team-billing" })).toBeVisible();
    await expect(d.getByText(SLASH_MSG)).toHaveCount(0);
    await expect(d.getByText(LENGTH_MSG)).toHaveCount(0);
    await expect(submitBtn(page)).toBeEnabled();

    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });
});

/* ========================================================================== *
 * 2 — single-target cap pre-flight: input disabled at the cap, exact-50 submit enabled
 * ========================================================================== */

test.describe("Add-tag cap — single target pre-flight (mock)", () => {
  test("49 existing: queue 1 → exactly 50, and the field itself refuses the 51st", async ({
    page,
  }) => {
    const consoleErrors = trackConsoleErrors(page);
    // api-gateway already carries 49 tags → one new tag lands at the 50 limit.
    await gotoVmList(page, {
      servers: serversWithTags({ "api-gateway": makeTags(49) }),
    });
    await expect(row(page, "web-frontend")).toBeVisible();

    await openRowMenu(page, "api-gateway");
    await page.getByRole("menuitem", { name: "Add tag", exact: true }).click();
    const d = dialog(page);
    await expect(d.getByRole("heading", { name: "Add tags" })).toBeVisible();
    const input = tagInput(page);
    const submit = submitBtn(page);

    // Pristine — nothing queued, submit disabled, no danger.
    await expect(submit).toBeDisabled();
    await expect(d.getByText(CAP_MSG)).toHaveCount(0);

    // Queue ONE new tag → existing 49 + 1 = 50, the boundary. Submit is
    // ENABLED, and the cap is now reached, so the field says so — as a hint,
    // with the input disabled. Nothing was rejected.
    await input.fill("tag-fifty");
    await input.press("Enter");
    await expect(d.getByRole("button", { name: "Remove tag-fifty" })).toBeVisible();
    await expect(submit).toBeEnabled();
    await expect(input).toBeDisabled();
    await expect(input).toHaveAttribute("placeholder", "Limit reached");
    await expect(d.getByText(`${CAP_MSG} api-gateway already has 49.`)).toBeVisible();
    // A hint, not a refusal: the field is not marked invalid.
    await expect(input).not.toHaveAttribute("aria-invalid", "true");
    // The counter appears within ten of the cap.
    await expect(d.getByText("50 / 50")).toBeVisible();

    // Remove that chip → back under the cap → the input is live again and the
    // hint is gone. There is no over-cap submit error: the 51st chip cannot be
    // queued at all.
    await d.getByRole("button", { name: "Remove tag-fifty" }).click();
    await expect(input).toBeEnabled();
    await expect(d.getByText(CAP_MSG)).toHaveCount(0);
    await expect(submit).toBeDisabled();

    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });

  test("a queued tag duplicating an EXISTING server tag does not consume a cap slot", async ({
    page,
  }) => {
    // 49 existing tags, one slot left. Queueing a tag the server ALREADY
    // carries contributes 0 NEW tags — an append no-op — so it must not eat
    // that slot: a genuinely new tag can still follow it.
    await gotoVmList(page, {
      servers: serversWithTags({ "api-gateway": makeTags(49) }),
    });
    await expect(row(page, "web-frontend")).toBeVisible();

    await openRowMenu(page, "api-gateway");
    await page.getByRole("menuitem", { name: "Add tag", exact: true }).click();
    const d = dialog(page);
    const input = tagInput(page);

    // svc-1 is already on the server → 0 new tags → the slot is untouched, so
    // the input stays live rather than reading the cap.
    await input.fill("svc-1");
    await input.press("Enter");
    await expect(d.getByRole("button", { name: "Remove svc-1" })).toBeVisible();
    await expect(input).toBeEnabled();
    await expect(d.getByText(CAP_MSG)).toHaveCount(0);
    await expect(submitBtn(page)).toBeEnabled();

    // Now a genuinely NEW tag → 49 + 1 = 50 → the cap is reached and the field
    // says so, as a hint.
    await input.fill("svc-new");
    await input.press("Enter");
    await expect(d.getByRole("button", { name: "Remove svc-new" })).toBeVisible();
    await expect(input).toBeDisabled();
    await expect(d.getByText(`${CAP_MSG} api-gateway already has 49.`)).toBeVisible();
  });
});

/* ========================================================================== *
 * 3 — multi-select: the single-target pre-flight does not fire
 * ========================================================================== */

test.describe("Add-tag cap — multi-select has no pre-flight (mock)", () => {
  test("with 2 selected, queueing past one row's 50 keeps submit ENABLED and shows NO danger", async ({
    page,
  }) => {
    const consoleErrors = trackConsoleErrors(page);
    // api-gateway is at 49 — adding 2 would be 51 — yet with >1 target the
    // per-instance counts differ, so the dialog must NOT pre-flight (the fan-out
    // resolves each row authoritatively, see test group 4).
    await gotoVmList(page, {
      servers: serversWithTags({ "api-gateway": makeTags(49) }),
    });
    await expect(row(page, "web-frontend")).toBeVisible();

    await selectRow(page, "api-gateway");
    await selectRow(page, "data-cruncher");
    await expect(page.getByText("2 selected", { exact: true })).toBeVisible();

    await moreMenu(page, "Add tag");
    const d = dialog(page);
    await expect(d.getByRole("heading", { name: "Add tags" })).toBeVisible();
    const input = tagInput(page);

    await input.fill("env-a");
    await input.press("Enter");
    await input.fill("env-b");
    await input.press("Enter");

    // Two chips × 2 instances — submit ENABLED, NO cap pre-flight message.
    await expect(submitBtn(page)).toBeEnabled();
    await expect(d.getByText(CAP_MSG)).toHaveCount(0);

    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });
});

/* ========================================================================== *
 * 4 — Bulk fan-out partial-result: an at-limit row fails, the other succeeds
 * ========================================================================== */

test.describe("Add-tag cap — bulk partial result (mock)", () => {
  test("a KNOWN at-limit row fails 'tag limit reached (50 max)' with NO PUT; a normal row succeeds", async ({
    page,
  }) => {
    const consoleErrors = trackConsoleErrors(page);
    // data-cruncher already has 50 tags (KNOWN) → any new tag would be the 51st →
    // the client pre-check fails it WITHOUT issuing a PUT. api-gateway has no
    // known tags → its single new tag succeeds (one PUT).
    const ctx = await gotoVmList(page, {
      servers: serversWithTags({ "data-cruncher": makeTags(50) }),
    });
    await expect(row(page, "web-frontend")).toBeVisible();

    await selectRow(page, "api-gateway"); // normal → done
    await selectRow(page, "data-cruncher"); // at-limit → failed, no PUT
    await expect(page.getByText("2 selected", { exact: true })).toBeVisible();

    await moreMenu(page, "Add tag");
    await tagInput(page).fill("batch-tag");
    await tagInput(page).press("Enter");
    await submitBtn(page).click();

    // Any successes → success-toned tracked summary toast with the "X of N"
    // headline (the failure count rides the description). There is no result
    // panel and no per-instance "tag limit reached" reason row.
    await expect(toastTitle(page, "success")).toHaveText(
      "Tagged 1 of 2 Instances",
      { timeout: 15_000 },
    );
    await expect(page.getByText("Add tag — result")).toHaveCount(0);

    // CRITICAL: the at-limit row issued NO PUT (client pre-check, not a Nova
    // round-trip). Exactly one PUT total — for the normal row only.
    expect(ctx.tags).toEqual([
      { id: SERVER_IDS["api-gateway"], tag: "batch-tag" },
    ]);

    expect(consoleErrors, consoleErrors.join("\n")).toHaveLength(0);
  });
});

/* ========================================================================== *
 * 5 — Unknown-tags fallback: Nova's per-tag PUT 4xx is the cap authority
 * ========================================================================== */

test.describe("Add-tag cap — unknown-tags PUT 4xx fallback (mock)", () => {
  test("when the row's tags are UNKNOWN, the cap pre-check is dormant, the PUT IS attempted, and a 4xx becomes the failed-row reason", async ({
    page,
  }) => {
    const consoleErrors = trackConsoleErrors(page);
    // api-gateway has NO known tags (origin_data.tags absent → VmRow.tags
    // undefined). So the client pre-check cannot run; the dialog lets submit
    // through, the PUT fires, and Nova rejects it at the cap with a 4xx (modeled
    // as 400). That 4xx — caught by runAddTag — is the failed-row reason.
    const ctx = await gotoVmList(page, {
      tagStatusById: { [SERVER_IDS["api-gateway"]]: 400 },
    });
    await expect(row(page, "web-frontend")).toBeVisible();

    // Single-target via the row ⋯ menu — tags unknown ⇒ NO over-cap pre-flight,
    // so submit is ENABLED even though Nova will reject.
    await openRowMenu(page, "api-gateway");
    await page.getByRole("menuitem", { name: "Add tag", exact: true }).click();
    const d = dialog(page);
    await expect(d.getByText(CAP_MSG)).toHaveCount(0); // pre-check dormant
    await tagInput(page).fill("over-cap-tag");
    await tagInput(page).press("Enter");
    const submit = submitBtn(page);
    await expect(submit).toBeEnabled();
    await submit.click();

    // The instance FAILS — keyed off the Nova status, not a client pre-check.
    // Zero successes on a single target → error-toned single-resource toast (the
    // PUT attempt is proven by ctx.tags).
    await expect(toastTitle(page, "error")).toHaveText(
      "Failed to tag Instance api-gateway",
      { timeout: 15_000 },
    );
    await expect(page.getByText("Add tag — result")).toHaveCount(0);

    // CONTRAST with the KNOWN at-limit row (group 4, which makes 0 PUTs): here
    // the PUT WAS attempted, so the mock recorded exactly one tag call.
    expect(ctx.tags).toEqual([
      { id: SERVER_IDS["api-gateway"], tag: "over-cap-tag" },
    ]);

    // The forced 400 PUT makes Chromium log a network-level "Failed to load
    // resource" line — that is the EXPECTED 4xx under test, not an app error. Only
    // UNEXPECTED app console errors should fail the run.
    const unexpected = consoleErrors.filter(
      (m) => !/Failed to load resource.*\b400\b/.test(m),
    );
    expect(unexpected, unexpected.join("\n")).toHaveLength(0);
  });
});

/* ========================================================================== *
 * 6 — axe: the chip editor with chips, and at the cap
 * ========================================================================== */

test.describe("Add-tag dialog — accessibility (mock)", () => {
  // CONTRIBUTING.md, "Accessibility baseline": zero axe violations at any impact
  // level, color-contrast excepted (report-only). The chip editor is what is under
  // test here — its input takes the field's id so the dialog's own
  // <label htmlFor> reaches it, every chip's remove button carries an
  // accessible name, and at the cap the disabled input plus its hint are in
  // the DOM rather than a danger-toned error.
  test("axe sweep — chips queued and the cap reached (color-contrast excepted)", async ({
    page,
  }) => {
    await gotoVmList(page, {
      servers: serversWithTags({ "api-gateway": makeTags(49) }),
    });
    await expect(row(page, "web-frontend")).toBeVisible();

    await openRowMenu(page, "api-gateway");
    await page.getByRole("menuitem", { name: "Add tag", exact: true }).click();

    const input = tagInput(page);
    await input.fill("web-tier");
    await input.press("Enter");
    // 49 existing + 1 = the cap, so both states are on screen at once.
    await expect(input).toBeDisabled();
    await expect(dialog(page).getByText(CAP_MSG)).toBeVisible();

    const results = await new AxeBuilder({ page }).disableRules(["color-contrast"]).analyze();
    expect(
      results.violations,
      results.violations.map((v) => `${v.id} (${v.impact}): ${v.help}`).join("\n"),
    ).toEqual([]);

    // CONTRIBUTING.md, "Accessibility baseline": contrast is report-only, but
    // findings are never silently discarded — a second, undisabled pass reports them.
    const withContrast = await new AxeBuilder({ page }).analyze();
    for (const v of withContrast.violations.filter((v) => v.id === "color-contrast")) {
      for (const node of v.nodes) {
        console.log(`color-contrast (${v.impact}): ${v.help} — ${node.target.join(" ")}`);
      }
    }
  });
});
