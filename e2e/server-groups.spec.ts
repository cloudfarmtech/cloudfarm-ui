/**
 * Server Groups (Nova) list + dialog E2E flows (Playwright) for the server-groups
 * list screen (`/server-groups`) and its dialogs (Create conditional-reveal / View
 * members / Delete + bulk partial-result).
 *
 * The four areas covered:
 *   1. List ...... columns (Name · Policy badge · Members count) + data states
 *                  (loading skeleton / empty optional-hint / error + Retry).
 *   2. Create .... default = Anti-affinity; Max-per-host VISIBLE for anti and
 *                  DISAPPEARS (and is NOT sent) for any other policy; duplicate
 *                  name WARNS but submits; create-POST omit-rules asserted on the
 *                  inspected request body for all three cases.
 *   3. View ...... read-only KV — Policy as plain text (never the raw hyphenated
 *                  token) · max/host — the canonical empty dash when Nova has no
 *                  rule · Members as ONE row, instance names joined by ", ",
 *                  each name a real `/servers/{id}` link (raw UUID as the link
 *                  text on a join miss — never a fabricated name), friendly
 *                  empty copy for a group with no instances; ID/Project/User
 *                  behind the Details disclosure, always (Nova returns them
 *                  unconditionally). NO edit. The dialog's accessible name is
 *                  the group's own name, with "Server group" riding along as a
 *                  small eyebrow.
 *   4. Delete .... single SIMPLE confirm (NOT type-to-confirm — this call site
 *                  passes no `gate`) + live-instance caveat; bulk names its
 *                  targets in one comma-joined list, with partial-success via
 *                  tracked Sonner (NO result modal). Delete is BY ID.
 *
 * Nova microversion 2.79: single `policy` string + optional `rules.max_server_per_host`.
 * Member name-join source is Nova GET /servers/detail (see
 * fixtures/mock-server-groups.ts).
 */
import { test, expect, type Locator, type Page } from "@playwright/test";

import {
  installServerGroupsMock,
  SG,
  SRV,
  SERVER_NAMES,
  UNRESOLVED_UUID,
  ANTI_ONLY_400,
  type ServerGroupsMockCtx,
  type ServerGroupsMockInit,
} from "./fixtures/mock-server-groups";
import { sidebarLink } from "./fixtures/sidebar";

const SG_LIST = "/server-groups";

// A taller viewport keeps the row kebab + dialogs inside the viewport.
test.use({ viewport: { width: 1440, height: 1400 } });

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function gotoSgList(page: Page, init: ServerGroupsMockInit = {}): Promise<ServerGroupsMockCtx> {
  const ctx = await installServerGroupsMock(page, init);
  await page.goto(SG_LIST);
  return ctx;
}

/** A data row located by its server-group name. */
function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name}(\\s|$)`) });
}

/** The list footer's "Showing X–Y of {filtered}" total — reflects the filtered/matched count, unaffected by page size. */
function toolbarCount(page: Page) {
  // Footer's "Showing X–Y of N" — N is the current filtered/matched
  // total, independent of page size (unlike a raw table row count,
  // which pagination caps at the current page size).
  return page.locator('[class*="showingMono"]').last();
}

function successToast(page: Page, text: string) {
  return page.locator('[data-sonner-toast][data-type="success"]').filter({ hasText: text });
}
function anyToast(page: Page, type: "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}

/** Open a row's kebab and return the menu. */
async function openKebab(page: Page, name: string) {
  await row(page, name).getByRole("button", { name: "Actions" }).click();
  const menu = page.getByRole("menu", { name: "Actions" });
  await expect(menu).toBeVisible();
  return menu;
}

/** Open the Create dialog. The page CTA keeps its full "Create Server Group"
 *  label; the dialog's own submit is the bare generated verb (`createSubmit`). */
async function openCreate(page: Page) {
  await page.getByRole("button", { name: "Create Server Group" }).first().click();
  const form = page.getByRole("dialog", { name: "Create Server Group" });
  await expect(form).toBeVisible();
  return form;
}

/** The FormDialog submit — `submitVerbLabel(VERBS.create)` = "Create". Exact +
 *  dialog-scoped so it can never resolve the page CTA or the dialog title. */
function createSubmit(form: Locator) {
  return form.getByRole("button", { name: "Create", exact: true });
}

/* ========================================================================== *
 * A. ENTRY + RENDER — authenticated nav → list render + columns + count        *
 * ========================================================================== */

test.describe("Server Groups — entry + render (mock)", () => {
  test("authenticated → navigate via the sidebar → rows + count + columns + policy badges", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await installServerGroupsMock(page);
    await page.goto("/");

    const navLink = await sidebarLink(page, "/server-groups");
    await expect(navLink).toBeVisible();
    await navLink.click();
    await page.waitForURL("**/server-groups");

    await expect(page.getByRole("heading", { name: "Server Groups", exact: true })).toBeVisible();
    await expect(toolbarCount(page)).toHaveText("6");

    // Default visible columns: Name (locked) · Policy · Members. (Max/Host +
    // Project are optional, hidden-by-default columns.)
    for (const header of ["Name", "Policy", "Members"]) {
      await expect(page.getByRole("columnheader", { name: new RegExp("^" + header) })).toBeVisible();
    }
    await expect(page.getByRole("columnheader", { name: /^Max\/Host/ })).toHaveCount(0);

    // Name is a View button (never a navigation; its accessible name IS the
    // group name). Policy badge uses the FRIENDLY label (never the raw token).
    await expect(
      row(page, SG.webFrontend).getByRole("button", { name: SG.webFrontend, exact: true }),
    ).toBeVisible();
    await expect(row(page, SG.webFrontend).getByText("Anti-affinity")).toBeVisible();
    await expect(row(page, SG.cacheRing).getByText("Affinity", { exact: true })).toBeVisible();
    await expect(row(page, SG.batchPool).getByText("Soft anti-affinity")).toBeVisible();
    await expect(row(page, SG.mlTrain).getByText("Soft affinity")).toBeVisible();

    // Members count cell — "3 instances" / muted "No instances".
    await expect(row(page, SG.webFrontend).getByText("3 instances")).toBeVisible();
    await expect(row(page, SG.edgeSpare).getByText("No instances")).toBeVisible();

    // No raw hyphenated policy token leaks into the UI.
    await expect(page.getByText("soft-anti-affinity")).toHaveCount(0);

    expect(errors, errors.join("\n")).toHaveLength(0);
  });
});

/* ========================================================================== *
 * B. DATA STATES — loading skeleton · true-empty (optional hint + CTA) ·       *
 *    error (verbatim Nova-connection copy + Retry that genuinely refetches).   *
 * ========================================================================== */

test.describe("Server Groups — data states (mock)", () => {
  test("loading shows the skeleton before rows resolve", async ({ page }) => {
    await installServerGroupsMock(page, { delayMs: 1200 });
    await page.goto(SG_LIST);

    await expect(page.getByRole("heading", { name: "Server Groups", exact: true })).toBeVisible();
    await expect(page.locator('[class*="skeletonRow"]').first()).toBeVisible();
    await expect(row(page, SG.webFrontend)).toHaveCount(0);

    await expect(row(page, SG.webFrontend)).toBeVisible({ timeout: 5_000 });
  });

  test("empty (zero groups) shows the optional-hint copy + Create CTA — empty is NORMAL, not an error", async ({
    page,
  }) => {
    await gotoSgList(page, { groups: [] });

    await expect(page.getByText("No server groups yet")).toBeVisible();
    // Optional-hint framing (no implication that something is wrong).
    await expect(page.getByText(/optional scheduling hints/)).toBeVisible();
    // No error chrome.
    await expect(page.getByText(/Couldn.t load server groups/)).toHaveCount(0);

    // The empty-state Create CTA opens the Create dialog.
    await page.getByRole("button", { name: "Create Server Group" }).first().click();
    await expect(page.getByRole("dialog", { name: "Create Server Group" })).toBeVisible();
  });

  test("error (Nova 503) shows the error card + verbatim message + Retry; Retry re-requests", async ({
    page,
  }) => {
    const ctx = await gotoSgList(page, { fail: { listStatus: 503 } });

    await expect(page.getByText(/Couldn.t load server groups/)).toBeVisible();
    await expect(page.getByText(/The compute service is unavailable/)).toBeVisible();

    const beforeRetry = ctx.calls.list;
    ctx.fail.listStatus = null; // recover the backend
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(row(page, SG.webFrontend)).toBeVisible();
    expect(ctx.calls.list).toBeGreaterThan(beforeRetry); // Retry genuinely re-requested
  });
});

/* ========================================================================== *
 * C. CREATE — default Anti-affinity; the Max-per-host field is VISIBLE for     *
 *    anti-affinity and DISAPPEARS for any other policy; on success the dialog  *
 *    closes, the list refetches, and the new EMPTY group appears.             *
 * ========================================================================== */

test.describe("Server Groups — create (mock)", () => {
  test("default = Anti-affinity; Max field reveals for anti and disappears for affinity; success adds the new empty group", async ({
    page,
  }) => {
    const ctx = await gotoSgList(page, { groups: [] }); // start empty for a clean count

    const form = await openCreate(page);

    // Default policy is Anti-affinity (the radio is pre-checked).
    await expect(form.getByRole("radio", { name: "Anti-affinity", exact: true })).toBeChecked();
    // The conditional Max-per-host field is VISIBLE for the default policy.
    await expect(form.locator("#cf-sg-max")).toBeVisible();

    // Switch to Affinity → the Max field DISAPPEARS (conditional reveal).
    await form.getByRole("radio", { name: "Affinity", exact: true }).click();
    await expect(form.locator("#cf-sg-max")).toHaveCount(0);

    // Switch back to Anti-affinity → the field returns; fill name + max.
    await form.getByRole("radio", { name: "Anti-affinity", exact: true }).click();
    await expect(form.locator("#cf-sg-max")).toBeVisible();
    await form.locator("#cf-sg-name").fill("rack-spread");
    await form.locator("#cf-sg-max").fill("3");

    await createSubmit(form).click();

    await expect(successToast(page, "Created Server Group rack-spread")).toBeVisible();
    // List-only resource (no per-id server-group route) → the success toast
    // deep-links to the collection.
    await expect(
      successToast(page, "Created Server Group rack-spread").getByRole("button", { name: "Open server groups" }),
    ).toBeVisible();
    await expect(form).toBeHidden();

    // The created group is EMPTY (members: []) and appears after the refetch.
    await expect(row(page, "rack-spread")).toBeVisible({ timeout: 10_000 });
    await expect(row(page, "rack-spread").getByText("No instances")).toBeVisible();

    // The create POST carried anti-affinity + the max RULE.
    expect(ctx.calls.createPost).toHaveLength(1);
    expect(ctx.calls.createPost[0].name).toBe("rack-spread");
    expect(ctx.calls.createPost[0].policy).toBe("anti-affinity");
    expect(ctx.calls.createPost[0].rules).toEqual({ max_server_per_host: 3 });
  });

  test("Create button is disabled until a name is entered (required-field gate)", async ({
    page,
  }) => {
    await gotoSgList(page, { groups: [] });
    const form = await openCreate(page);
    await expect(createSubmit(form)).toBeDisabled();
    await form.locator("#cf-sg-name").fill("ok-name");
    await expect(createSubmit(form)).toBeEnabled();
  });

  test("duplicate name WARNS but still submits (Nova allows duplicate group names)", async ({
    page,
  }) => {
    // Start from the seeded list so web-frontend already exists → a same-named
    // create raises the non-blocking duplicate WARN.
    const ctx = await gotoSgList(page);
    await expect(toolbarCount(page)).toHaveText("6");

    const form = await openCreate(page);
    await form.locator("#cf-sg-name").fill(SG.webFrontend);

    // The duplicate warning shows, and the submit stays ENABLED (warn ≠ block).
    await expect(form.getByText(/already exists\.\s+Duplicate names are allowed/)).toBeVisible();
    const submit = createSubmit(form);
    await expect(submit).toBeEnabled();
    await submit.click();

    await expect(successToast(page, `Created Server Group ${SG.webFrontend}`)).toBeVisible();
    await expect(form).toBeHidden();
    // The duplicate genuinely submitted → the grand total grew to 7.
    await expect(toolbarCount(page)).toHaveText("7", { timeout: 10_000 });
    expect(ctx.calls.createPost).toHaveLength(1);
    expect(ctx.calls.createPost[0].name).toBe(SG.webFrontend);
  });
});

/* ========================================================================== *
 * D. CREATE PAYLOAD — the omit-rules contract on the INSPECTED request body:   *
 *    anti+max → rules:{max_server_per_host}; anti+blank → NO rules; other      *
 *    policy → NO rules (Nova 400s if rules is sent for a non-anti policy).     *
 * ========================================================================== */

test.describe("Server Groups — create payload omit-rules (mock)", () => {
  test("anti-affinity + BLANK max → POST omits `rules` entirely", async ({ page }) => {
    const ctx = await gotoSgList(page, { groups: [] });
    const form = await openCreate(page);

    await expect(form.getByRole("radio", { name: "Anti-affinity", exact: true })).toBeChecked();
    await form.locator("#cf-sg-name").fill("anti-default");
    // Leave Max blank → Nova default → `rules` must be OMITTED.
    await createSubmit(form).click();

    await expect(successToast(page, "Created Server Group anti-default")).toBeVisible();
    expect(ctx.calls.createPost).toHaveLength(1);
    expect(ctx.calls.createPost[0].policy).toBe("anti-affinity");
    expect("rules" in ctx.calls.createPost[0]).toBe(false);
  });

  test("non-anti policy (affinity) → POST omits `rules` and never shows the Max field", async ({
    page,
  }) => {
    const ctx = await gotoSgList(page, { groups: [] });
    const form = await openCreate(page);

    await form.getByRole("radio", { name: "Affinity", exact: true }).click();
    // The Max field is not even rendered for a non-anti policy.
    await expect(form.locator("#cf-sg-max")).toHaveCount(0);
    await form.locator("#cf-sg-name").fill("pack-together");
    await createSubmit(form).click();

    await expect(successToast(page, "Created Server Group pack-together")).toBeVisible();
    expect(ctx.calls.createPost).toHaveLength(1);
    expect(ctx.calls.createPost[0].policy).toBe("affinity");
    expect("rules" in ctx.calls.createPost[0]).toBe(false);
  });

  test("each non-anti policy POSTs its policy with NO rules", async ({ page }) => {
    const cases: Array<{ label: string; policy: string }> = [
      { label: "Soft anti-affinity", policy: "soft-anti-affinity" },
      { label: "Soft affinity", policy: "soft-affinity" },
    ];
    for (const c of cases) {
      const ctx = await gotoSgList(page, { groups: [] });
      const form = await openCreate(page);
      await form.getByRole("radio", { name: c.label, exact: true }).click();
      await expect(form.locator("#cf-sg-max")).toHaveCount(0);
      await form.locator("#cf-sg-name").fill(`grp-${c.policy}`);
      await createSubmit(form).click();

      await expect(successToast(page, `Created Server Group grp-${c.policy}`)).toBeVisible();
      expect(ctx.calls.createPost[0].policy).toBe(c.policy);
      expect("rules" in ctx.calls.createPost[0]).toBe(false);
    }
  });

  test("Nova rejects a create → the verbatim message surfaces inline; the dialog stays open; no advance", async ({
    page,
  }) => {
    const ctx = await gotoSgList(page, {
      groups: [],
      fail: { createFault: { status: ANTI_ONLY_400.status, body: ANTI_ONLY_400.body } },
    });
    const form = await openCreate(page);
    await form.locator("#cf-sg-name").fill("doomed");
    await createSubmit(form).click();

    // The verbatim Nova message surfaces inline (formatNovaError appends "(HTTP 400)").
    await expect(form.getByText("Conflicting policies configured!")).toBeVisible();
    // No advance: dialog stays open, no success toast, list unchanged.
    await expect(form).toBeVisible();
    await expect(anyToast(page, "success")).toHaveCount(0);
    expect(ctx.calls.createPost).toHaveLength(1);
  });
});

/* ========================================================================== *
 * E. VIEW MEMBERS — read-only KV + the Members row: a single comma-separated    *
 *    list of instance names, each name a real `/servers/{id}` link (a comma     *
 *    list of links, not a titled sub-list). An unresolved member renders its    *
 *    raw UUID as the link text — never a fabricated name, and there is no       *
 *    per-member marker slot in a comma list. Empty group → friendly empty       *
 *    copy, no anchors. No edit.                                                 *
 * ========================================================================== */

/** Every View dialog's accessible name is the group's own name (it is the header
 *  title); the resource type rides along beside it as a small eyebrow. */
const SG_KIND = "Server group";

test.describe("Server Groups — view members (mock)", () => {
  test("Name cell opens the read-only View: subject line · policy text · max · comma-linked members; NO edit affordance", async ({
    page,
  }) => {
    await gotoSgList(page);

    // The Name cell (not a navigation) opens the View dialog.
    await row(page, SG.webFrontend)
      .getByRole("button", { name: SG.webFrontend, exact: true })
      .click();
    const dlg = page.getByRole("dialog", { name: SG.webFrontend });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(SG_KIND, { exact: true })).toBeVisible();

    // Policy renders as plain text (friendly label) — never a badge, never the
    // raw hyphenated token.
    await expect(dlg.getByText("Anti-affinity", { exact: true })).toBeVisible();
    await expect(dlg.getByText("anti-affinity", { exact: true })).toHaveCount(0);
    await expect(dlg.getByText("Max Instances per Host")).toBeVisible();

    // Members: each resolved name is a real link to /servers/{id}, the ", "
    // separators are plain text outside the anchors — no count header, no
    // per-member "Open" button, no mono UUID sub-line.
    for (const [uuid, name] of [
      [SRV.web1, "web-01"],
      [SRV.web2, "web-02"],
      [SRV.web3, "web-03"],
    ] as const) {
      await expect(dlg.getByRole("link", { name, exact: true })).toHaveAttribute(
        "href",
        `/servers/${uuid}`,
      );
    }
    await expect(dlg.getByRole("button", { name: "Open", exact: true })).toHaveCount(0);
    // No member-count header ("3 instances") — "Max Instances per Host" is a
    // distinct row label and stays.
    await expect(dlg.getByText(/^\d+\s*instances?$/i)).toHaveCount(0);

    // Read-only + immutable: NO edit / save affordance anywhere.
    await expect(dlg.getByRole("button", { name: /edit/i })).toHaveCount(0);
    await expect(dlg.getByRole("button", { name: /save/i })).toHaveCount(0);

    // The identifier fields sit behind the closed Details disclosure — open it
    // and assert each copy button by its distinct accessible name.
    await dlg.getByRole("button", { name: "Details" }).click();
    await expect(dlg.getByRole("button", { name: "Copy server group ID" })).toBeVisible();

    await dlg.getByRole("button", { name: "Close" }).last().click();
    await expect(dlg).toBeHidden();
  });

  test("kebab → View details opens the same dialog; a join miss falls back to the raw UUID as the link text (no fabricated name)", async ({
    page,
  }) => {
    await gotoSgList(page);

    // db-pair: anti-affinity with NO max → the canonical empty dash; one member
    // UUID is NOT in the servers directory → the raw UUID is the link text.
    const menu = await openKebab(page, SG.dbPair);
    await menu.getByRole("menuitem", { name: "View details" }).click();
    const dlg = page.getByRole("dialog", { name: SG.dbPair });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(SG_KIND, { exact: true })).toBeVisible();

    // Max with no rule renders the ValueCell empty primitive — never a
    // fabricated number (an absent value is <MissDash /> on every surface).
    await expect(dlg.getByText("Max Instances per Host")).toBeVisible();
    await expect(dlg.getByTitle("No value")).toBeVisible();

    // The resolved member is a link by its joined name; the unresolved member
    // is a link by its RAW UUID — no invented name, no "unresolved" marker (a
    // comma list has no slot for one).
    await expect(dlg.getByRole("link", { name: "db-primary", exact: true })).toHaveAttribute(
      "href",
      `/servers/${SRV.db1}`,
    );
    await expect(
      dlg.getByRole("link", { name: UNRESOLVED_UUID, exact: true }),
    ).toHaveAttribute("href", `/servers/${UNRESOLVED_UUID}`);
    expect(SERVER_NAMES[UNRESOLVED_UUID]).toBeUndefined();
  });

  test("an EMPTY group's View shows the friendly empty copy + no member links", async ({
    page,
  }) => {
    await gotoSgList(page);

    await row(page, SG.edgeSpare)
      .getByRole("button", { name: SG.edgeSpare, exact: true })
      .click();
    const dlg = page.getByRole("dialog", { name: SG.edgeSpare });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(SG_KIND, { exact: true })).toBeVisible();

    await expect(dlg.getByText("No instances in this group yet.")).toBeVisible();
    await expect(dlg.getByRole("link")).toHaveCount(0);
  });

  test("a non-anti-affinity group's View OMITS the Max-per-host row", async ({ page }) => {
    await gotoSgList(page);

    await row(page, SG.cacheRing)
      .getByRole("button", { name: SG.cacheRing, exact: true })
      .click();
    const dlg = page.getByRole("dialog", { name: SG.cacheRing });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(SG_KIND, { exact: true })).toBeVisible();

    await expect(dlg.getByText("Affinity", { exact: true })).toBeVisible();
    // Max Instances per Host is anti-affinity-only — absent for affinity.
    await expect(dlg.getByText("Max Instances per Host")).toHaveCount(0);
  });
});

/* ========================================================================== *
 * F. VIEW — Project/User render unconditionally, behind the Details            *
 *    disclosure (Nova returns them on every session, admin or not).            *
 * ========================================================================== */

test.describe("Server Groups — view identifier fields (mock)", () => {
  test("a non-admin session still sees Project + User once Details is opened", async ({ page }) => {
    await gotoSgList(page);

    await row(page, SG.webFrontend)
      .getByRole("button", { name: SG.webFrontend, exact: true })
      .click();
    const dlg = page.getByRole("dialog", { name: SG.webFrontend });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(SG_KIND, { exact: true })).toBeVisible();

    // Closed by default — not in the DOM until the disclosure opens.
    await expect(dlg.getByText("Project")).toHaveCount(0);

    await dlg.getByRole("button", { name: "Details" }).click();
    await expect(dlg.getByText("Project")).toBeVisible();
    await expect(dlg.getByText("User")).toBeVisible();
    await expect(dlg.getByText("proj-a-0001")).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Copy project ID" })).toBeVisible();
    await expect(dlg.getByRole("button", { name: "Copy user ID" })).toBeVisible();
  });

  // The Project LIST column (buildServerGroupsConfig's admin-gated
  // `projectColumn`, colClass "optional") is a separate admin gate from the
  // View dialog's Details zone above — it controls whether the column is
  // even offered in the Columns popover, not whether it starts visible.
  test("admin session → the Columns popover offers Project; turning it on reveals the column with the group's project id", async ({
    page,
  }) => {
    await gotoSgList(page, { admin: true });

    await page.getByRole("button", { name: "Columns" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Project" }).click();
    await page.keyboard.press("Escape");

    await expect(page.getByRole("columnheader", { name: "Project" })).toBeVisible();
    await expect(row(page, SG.webFrontend).getByText("proj-a-0001", { exact: true })).toBeVisible();
  });
});

/* ========================================================================== *
 * G. DELETE — single SIMPLE confirm (NO type-to-confirm) + the live-instance   *
 *    caveat → DELETE by id → row gone + tracked-Sonner success toast.          *
 * ========================================================================== */

test.describe("Server Groups — delete single (mock)", () => {
  test("single: simple confirm (no type-to-confirm box) + live-instance caveat → DELETE by id → row gone + toast", async ({
    page,
  }) => {
    const ctx = await gotoSgList(page);

    const menu = await openKebab(page, SG.cacheRing);
    await menu.getByRole("menuitem", { name: "Delete" }).click();
    const dlg = page.getByRole("dialog", { name: "Delete Server Group" });
    await expect(dlg).toBeVisible();

    // SIMPLE confirm — there is NO type-to-confirm text box.
    await expect(dlg.getByRole("textbox")).toHaveCount(0);
    // The live-instance caveat copy is present (verbatim).
    await expect(
      dlg.getByText(
        /Instances in this group keep running\. Deleting the group only removes the scheduling rule for future instances\./,
      ),
    ).toBeVisible();

    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(successToast(page, `Deleted Server Group ${SG.cacheRing}`)).toBeVisible();
    // Delete keyed on the group ID (sg-9b04 = cache-ring), not the name.
    expect(ctx.calls.deletes).toContain("sg-9b04");
    await expect(row(page, SG.cacheRing)).toHaveCount(0, { timeout: 10_000 });
  });
});

/* ========================================================================== *
 * H. BULK DELETE — comma-joined name-list confirm + PARTIAL success (one 404,  *
 *    the rest 204) reported via tracked Sonner (NO result modal). Delete fans  *
 *    out per id; the failed row remains; selection clears.                     *
 * ========================================================================== */

test.describe("Server Groups — bulk delete partial (mock)", () => {
  test("bulk partial — one id 404s, the rest 204 → 'Deleted 2 of 3 Server Groups' tracked toast (no result modal); failed row remains", async ({
    page,
  }) => {
    // db-pair (sg-2c91) DELETE 404s; web-frontend (sg-7f3a) + cache-ring
    // (sg-9b04) succeed.
    const ctx = await gotoSgList(page, { fail: { deleteMiss: new Set(["sg-2c91"]) } });

    // Select the three rows.
    for (const name of [SG.webFrontend, SG.dbPair, SG.cacheRing]) {
      await row(page, name).getByRole("checkbox", { name: "Select row" }).click();
    }

    // The selection bar fans out the bulk delete; the confirm names every target
    // in one comma-joined list under the lede.
    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    const confirm = page.getByRole("dialog", { name: "Delete Server Groups" });
    await expect(confirm).toBeVisible();
    // A named target list (NOT type-to-confirm — this call site passes no `gate`).
    await expect(confirm.getByRole("textbox")).toHaveCount(0);
    await expect(confirm.getByText(SG.webFrontend)).toBeVisible();
    await expect(confirm.getByText(SG.dbPair)).toBeVisible();
    await confirm.getByRole("button", { name: "Delete 3 server groups", exact: true }).click();

    // Partial success → ONE tracked Sonner success toast ("Deleted 2 of 3 …").
    // No "Delete results" modal (partial results ride the toast).
    await expect(successToast(page, "Deleted 2 of 3 Server Groups")).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByRole("dialog", { name: "Delete results" })).toHaveCount(0);

    // One DELETE per id — no batch endpoint (partial success is genuine).
    expect(ctx.calls.deletes).toEqual(
      expect.arrayContaining(["sg-7f3a", "sg-2c91", "sg-9b04"]),
    );

    // List reflects the successful deletions; the failed row remains; selection
    // cleared (no selection bar).
    await expect(row(page, SG.webFrontend)).toHaveCount(0, { timeout: 10_000 });
    await expect(row(page, SG.cacheRing)).toHaveCount(0);
    await expect(row(page, SG.dbPair)).toBeVisible();
    await expect(page.getByText(/\bselected\b/)).toHaveCount(0);
  });

  test("bulk all-success → 'Deleted 2 Server Groups' tracked toast; both rows leave", async ({
    page,
  }) => {
    const ctx = await gotoSgList(page);

    for (const name of [SG.batchPool, SG.mlTrain]) {
      await row(page, name).getByRole("checkbox", { name: "Select row" }).click();
    }
    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    const confirm = page.getByRole("dialog", { name: "Delete Server Groups" });
    await confirm.getByRole("button", { name: "Delete 2 server groups", exact: true }).click();

    await expect(successToast(page, "Deleted 2 Server Groups")).toBeVisible({ timeout: 10_000 });
    expect(ctx.calls.deletes).toEqual(expect.arrayContaining(["sg-4e18", "sg-6a55"]));
    await expect(row(page, SG.batchPool)).toHaveCount(0, { timeout: 10_000 });
    await expect(row(page, SG.mlTrain)).toHaveCount(0);
  });
});

/* ========================================================================== *
 * I. FILTER — the policy filter narrows the rows; clearing restores them.      *
 * ========================================================================== */

test.describe("Server Groups — filter (mock)", () => {
  test("filtering by Policy = Anti-affinity narrows the count and shows only anti groups", async ({
    page,
  }) => {
    await gotoSgList(page);
    await expect(toolbarCount(page)).toHaveText("6");

    // Open the FilterBar, pick the Policy field, choose the Anti-affinity option.
    await page.getByRole("combobox").first().click();
    const panel = page.locator("[data-cf-filter-panel]");
    await expect(panel).toBeVisible();
    await panel.getByRole("option", { name: "Policy" }).first().click();
    await panel.getByRole("option", { name: "Anti-affinity", exact: true }).first().click();

    // web-frontend, db-pair, edge-spare are anti-affinity (3 of 6).
    await expect(toolbarCount(page)).toHaveText("3");
    await expect(row(page, SG.webFrontend)).toBeVisible();
    await expect(row(page, SG.dbPair)).toBeVisible();
    await expect(row(page, SG.cacheRing)).toHaveCount(0);
  });
});
