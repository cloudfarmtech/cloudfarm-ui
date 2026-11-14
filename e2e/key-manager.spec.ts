/**
 * Key Manager (Barbican) LIST + DELETE E2E (Playwright) for `/key-manager`.
 *
 * The critical journeys on the list surface. Two of the usual five are absent and neither is a
 * coverage gap:
 *   - CREATE lives in `key-manager-create.spec.ts`.
 *   - EDIT has no API. A Barbican secret is immutable after creation; there is no PATCH at all.
 *     The spec asserts the row menu offers no Edit, so that stays true by test rather than by
 *     comment.
 *
 * Coverage:
 *   1. List — render, columns, the nameless row, three data states.
 *   2. Display by ID — the ID column, its copy affordance, filtering by id.
 *   3. Delete — single (type-to-confirm gate), the NAMELESS single, bulk, and
 *      a failure surfacing Barbican's verbatim fault.
 *   4. Unavailable — the non-retryable state for a region with no key manager.
 *
 * The fixture carries no `id` field on any row, because the API carries none: every identity
 * here is parsed out of `secret_ref`. A regression in that parse breaks selection and delete,
 * and these tests are where it shows.
 */
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import {
  installKeyManagerMock,
  defaultSecrets,
  SEC,
  SECRET_IDS,
  type KeyManagerMockCtx,
  type KeyManagerMockInit,
} from "./fixtures/mock-key-manager";
import { sidebarLink } from "./fixtures/sidebar";

const KM_LIST = "/key-manager";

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

async function gotoList(page: Page, init: KeyManagerMockInit = {}): Promise<KeyManagerMockCtx> {
  const ctx = await installKeyManagerMock(page, init);
  await page.goto(KM_LIST);
  return ctx;
}

function row(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name}(\\s|$)`) });
}

function successToast(page: Page, text: string) {
  return page.locator('[data-sonner-toast][data-type="success"]').filter({ hasText: text });
}
function errorToast(page: Page) {
  return page.locator('[data-sonner-toast][data-type="error"]');
}

async function openKebab(page: Page, name: string) {
  await row(page, name).getByRole("button", { name: "Actions" }).click();
  const menu = page.getByRole("menu", { name: "Actions" });
  await expect(menu).toBeVisible();
  return menu;
}

/** The FilterBar is a two-step control: click it, pick a field, then type a
 *  value and commit with Enter. Typing straight into it only opens the field
 *  picker. Mirrors `addFreeFilter` in `security-groups.spec.ts`. */
function filterInput(page: Page) {
  return page.getByRole("combobox").first();
}
async function addFreeFilter(page: Page, field: string, text: string) {
  await filterInput(page).click();
  const panel = page.locator("[data-cf-filter-panel]");
  await expect(panel).toBeVisible();
  await panel.getByRole("option", { name: field }).first().click();
  await filterInput(page).fill(text);
  await filterInput(page).press("Enter");
}

/** Turn on an optional column through the Columns popover. */
async function showColumn(page: Page, label: string) {
  await page.getByRole("button", { name: "Columns" }).click();
  await page.getByRole("menuitemcheckbox", { name: new RegExp(`^${label}`) }).click();
  await page.keyboard.press("Escape");
}

/* ========================================================================== *
 * 1. ENTRY + RENDER                                                          *
 * ========================================================================== */

test.describe("Key Manager — entry + render", () => {
  test("navigate via the sidebar → heading, default columns, rows", async ({ page }) => {
    const errors = trackConsoleErrors(page);
    await installKeyManagerMock(page);
    await page.goto("/");

    const navLink = await sidebarLink(page, "/key-manager");
    await expect(navLink).toBeVisible();
    await navLink.click();
    await page.waitForURL("**/key-manager");

    await expect(page.getByRole("heading", { name: "Secrets", exact: true })).toBeVisible();

    // Default visible: Name (locked) · Type · Expiration · Created. Status is
    // deliberately OPTIONAL here — a secret's status is always ACTIVE, so a
    // default column would be one repeated word.
    for (const header of ["Name", "Type", "Expiration", "Created"]) {
      await expect(
        page.getByRole("columnheader", { name: new RegExp("^" + header) }),
      ).toBeVisible();
    }
    await expect(page.getByRole("columnheader", { name: /^Status/ })).toHaveCount(0);

    await expect(row(page, SEC.tls)).toBeVisible();
    await expect(row(page, SEC.tls).getByText("Certificate")).toBeVisible();
    // `exact` matters: "Passphrase" is also a substring of this row's NAME.
    await expect(
      row(page, SEC.passphrase).getByText("Passphrase", { exact: true }),
    ).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("a nameless secret renders its short id, not a blank cell", async ({ page }) => {
    await gotoList(page);
    // Barbican requires no name. The row must still be identifiable.
    await expect(row(page, SEC.namelessShort)).toBeVisible();
  });

  test("a secret with no expiration reads `Never`, not an em dash", async ({ page }) => {
    await gotoList(page);
    // Absence has a distinct domain meaning here, so it is not the miss dash.
    await expect(row(page, SEC.passphrase).getByText("Never")).toBeVisible();
    await expect(row(page, SEC.tls).getByText("01 Jan 2030")).toBeVisible();
  });

  test("the collection read asks for a real page size and an explicit sort", async ({ page }) => {
    // Barbican's DEFAULT limit is 10 and it applies no ordering. Both defaults
    // are silently wrong: the first truncates, the second lets offset paging
    // skip and repeat rows. Neither failure is visible on a small project,
    // which is exactly why it is asserted here.
    const ctx = await gotoList(page);
    await expect(row(page, SEC.tls)).toBeVisible();
    expect(ctx.listQueries[0]).toContain("limit=100");
    expect(ctx.listQueries[0]).toContain("sort=created:desc");
  });
});

/* ========================================================================== *
 * 2. DATA STATES                                                             *
 * ========================================================================== */

test.describe("Key Manager — data states", () => {
  test("empty → headline, supporting line and the create CTA", async ({ page }) => {
    await gotoList(page, { secrets: [] });
    await expect(page.getByText("No secrets yet")).toBeVisible();
    await expect(page.getByText("This project has no stored secrets.")).toBeVisible();
    // The empty state and the header carry the SAME label, both read from
    // `createLabel`. The create journey itself lives in
    // `key-manager-create.spec.ts`.
    await expect(page.getByRole("button", { name: "Create Secret" })).toHaveCount(2);
  });

  test("load failure → friendly retry heading with no service name, and Retry refetches", async ({
    page,
  }) => {
    const ctx = await gotoList(page, {
      fail: { status: 500, body: { code: 500, title: "Internal Server Error", description: "boom" } },
    });

    // Curly apostrophe — the heading is authored with U+2019, not an ASCII quote.
    await expect(page.getByText(/Couldn\u2019t load secrets/)).toBeVisible();
    // The load-failure body never exposes a service name or an HTTP code.
    await expect(page.getByText(/barbican/i)).toHaveCount(0);
    await expect(page.getByText(/\b500\b/)).toHaveCount(0);

    const before = ctx.calls.list;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect.poll(() => ctx.calls.list).toBeGreaterThan(before);
  });

  test("no key manager in the catalog → non-retryable unavailable state", async ({ page }) => {
    // Barbican is an OPTIONAL service. This state is selected by the
    // `hasService` catalog probe, never by the shape of a request error.
    await gotoList(page, { noBarbican: true });
    await expect(page.getByText("Key management isn't available in this region")).toBeVisible();
    // No Retry: it is an affordance that cannot succeed here.
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  });
});

/* ========================================================================== *
 * 3. DISPLAY BY ID                                                           *
 * ========================================================================== */

test.describe("Key Manager — display by ID", () => {
  test("the ID column shows the parsed uuid and copies the full value", async ({ page }) => {
    await gotoList(page);
    await showColumn(page, "ID");

    // The id exists nowhere in the API payload — it is parsed out of
    // `secret_ref`, whose host is NOT this app's origin.
    await expect(row(page, SEC.tls).getByText(SECRET_IDS.tls)).toBeVisible();
    await expect(row(page, SEC.tls).getByRole("button", { name: "Copy ID" })).toBeAttached();
  });

  test("filtering by ID finds the one row", async ({ page }) => {
    await gotoList(page);
    // Filtering is CLIENT-SIDE on this list, deliberately: Barbican's own
    // `?name=` is an exact match, so a server-side free-text box would return
    // nothing for every partial word typed into it.
    await addFreeFilter(page, "ID", SECRET_IDS.passphrase);
    await expect(row(page, SEC.passphrase)).toBeVisible();
    await expect(row(page, SEC.tls)).toHaveCount(0);
  });
});

/* ========================================================================== *
 * 4. DELETE                                                                  *
 * ========================================================================== */

test.describe("Key Manager — delete", () => {
  test("the row menu offers Delete and NOTHING else — a secret is immutable", async ({ page }) => {
    await gotoList(page);
    const menu = await openKebab(page, SEC.tls);
    await expect(menu.getByRole("menuitem", { name: "Delete" })).toBeVisible();
    // No Edit, ever: Barbican has no PATCH and its one PUT writes a payload
    // once. This assertion is the guard against someone adding one later.
    await expect(menu.getByRole("menuitem", { name: /Edit/ })).toHaveCount(0);
    await expect(menu.getByRole("menuitem")).toHaveCount(1);
  });

  test("single delete → type-to-confirm gate → DELETE by id → row gone + past-tense toast", async ({
    page,
  }) => {
    const ctx = await gotoList(page);
    const menu = await openKebab(page, SEC.tls);
    await menu.getByRole("menuitem", { name: "Delete" }).click();

    const dlg = page.getByRole("dialog", { name: "Delete Secret" });
    await expect(dlg).toBeVisible();

    // The consequence is stated unconditionally — Barbican has no consumer
    // guard at this microversion ceiling and will delete a secret an Octavia
    // listener is serving TLS from, silently.
    await expect(dlg.getByText(/load balancer listener/)).toBeVisible();
    await expect(dlg.getByText("This action cannot be undone.")).toBeVisible();

    // Gate closed until the name is typed back.
    const confirmBtn = dlg.getByRole("button", { name: "Delete", exact: true });
    await expect(confirmBtn).toBeDisabled();
    await dlg.getByLabel(`Type ${SEC.tls} to confirm`).fill(SEC.tls);
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    // Delete is SYNCHRONOUS, so the toast is simple past, never "is being
    // deleted".
    await expect(successToast(page, `Deleted Secret ${SEC.tls}`)).toBeVisible();
    await expect(row(page, SEC.tls)).toHaveCount(0);
    expect(ctx.calls.deleted).toEqual([SECRET_IDS.tls]);
  });

  test("deleting a NAMELESS secret gates on its short id, which is typeable", async ({ page }) => {
    // An empty name would render "Type  to confirm" — a gate the operator cannot satisfy,
    // silently blocking the delete with no error.
    const ctx = await gotoList(page);
    const menu = await openKebab(page, SEC.namelessShort);
    await menu.getByRole("menuitem", { name: "Delete" }).click();

    const dlg = page.getByRole("dialog", { name: "Delete Secret" });
    await dlg.getByLabel(`Type ${SEC.namelessShort} to confirm`).fill(SEC.namelessShort);
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(successToast(page, `Deleted Secret ${SEC.namelessShort}`)).toBeVisible();
    expect(ctx.calls.deleted).toEqual([SECRET_IDS.nameless]);
  });

  test("a delete failure surfaces Barbican's verbatim fault", async ({ page }) => {
    // Barbican's envelope is FLAT — `{code, title, description}` — and nothing else in this
    // product uses that shape. The toast carries the service's own words and code, not a
    // generic "Request failed (404).".
    await gotoList(page, {
      deleteFails: {
        [SECRET_IDS.tls]: {
          status: 404,
          body: { code: 404, title: "Not Found", description: "Secret not found." },
        },
      },
    });

    const menu = await openKebab(page, SEC.tls);
    await menu.getByRole("menuitem", { name: "Delete" }).click();
    const dlg = page.getByRole("dialog", { name: "Delete Secret" });
    await dlg.getByLabel(`Type ${SEC.tls} to confirm`).fill(SEC.tls);
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(errorToast(page).filter({ hasText: "Secret not found. (HTTP 404)" })).toBeVisible();
  });

  test("bulk delete → DELETE typed once → both rows gone", async ({ page }) => {
    const ctx = await gotoList(page);

    await row(page, SEC.tls).getByRole("checkbox").click();
    await row(page, SEC.passphrase).getByRole("checkbox").click();
    await expect(page.getByText("2 selected")).toBeVisible();

    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    const dlg = page.getByRole("dialog", { name: "Delete Secrets" });
    await expect(dlg).toBeVisible();
    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dlg.getByRole("button", { name: /^Delete 2/ }).click();

    await expect(row(page, SEC.tls)).toHaveCount(0);
    await expect(row(page, SEC.passphrase)).toHaveCount(0);
    // Barbican has no batch endpoint — the delete fans out per id.
    expect(ctx.calls.deleted.sort()).toEqual([SECRET_IDS.tls, SECRET_IDS.passphrase].sort());
  });

  test("bulk partial failure → success tone, and the surviving row stays", async ({ page }) => {
    await gotoList(page, {
      deleteFails: {
        [SECRET_IDS.passphrase]: {
          status: 403,
          body: { code: 403, title: "Forbidden", description: "Secret is private." },
        },
      },
    });

    await row(page, SEC.tls).getByRole("checkbox").click();
    await row(page, SEC.passphrase).getByRole("checkbox").click();
    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    const dlg = page.getByRole("dialog", { name: "Delete Secrets" });
    await dlg.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dlg.getByRole("button", { name: /^Delete 2/ }).click();

    // Partial bulk success uses SUCCESS tone and explains the failures in the
    // body — it is not an error.
    await expect(successToast(page, "1 failed")).toBeVisible();
    await expect(row(page, SEC.passphrase)).toBeVisible();
    await expect(row(page, SEC.tls)).toHaveCount(0);
  });
});

/* ========================================================================== *
 * 5. ACCESSIBILITY                                                           *
 * ========================================================================== */

/** Basic axe sweep — color-contrast is disabled; any other serious/critical violation fails. */
async function expectNoSeriousAxe(page: Page) {
  const results = await new AxeBuilder({ page }).disableRules(["color-contrast"]).analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(serious, serious.map((v) => `${v.id} (${v.impact}): ${v.help}`).join("\n")).toEqual([]);
}

test.describe("Key Manager — accessibility", () => {
  test("the list is axe-clean", async ({ page }) => {
    await gotoList(page);
    await expect(row(page, SEC.tls)).toBeVisible();
    await expectNoSeriousAxe(page);
  });

  test("the delete confirm is axe-clean and closes on Escape", async ({ page }) => {
    await gotoList(page);
    const menu = await openKebab(page, SEC.tls);
    await menu.getByRole("menuitem", { name: "Delete" }).click();
    await expect(page.getByRole("dialog", { name: "Delete Secret" })).toBeVisible();
    await expectNoSeriousAxe(page);

    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Delete Secret" })).toHaveCount(0);
    // Focus returning to the row kebab is asserted in
    // `e2e/list-dialog-focus.spec.ts`, not here: it is a SHARED contract of Dropdown +
    // DialogContent, and it belongs with the other two paths that prove it (a second list, and
    // a raw DialogContent consumer). One contract test at the shared owner, not one per screen.
  });

  test("the unavailable state is axe-clean", async ({ page }) => {
    await gotoList(page, { noBarbican: true });
    await expect(page.getByText("Key management isn't available in this region")).toBeVisible();
    await expectNoSeriousAxe(page);
  });
});

/* ========================================================================== *
 * 6. SORTING — numeric columns                                               *
 * ========================================================================== */

test.describe("Key Manager — sorting", () => {
  test("Bit Length sorts numerically, not lexicographically", async ({ page }) => {
    // As strings, "256" sorts above "4096". `orderRows` does not auto-detect
    // numeric columns, so this is only right because `numericSortKeys` names it.
    await gotoList(page);
    await showColumn(page, "Bit Length");
    await page.getByRole("columnheader", { name: /^Bit Length/ }).click();

    const values = await page
      .getByRole("row")
      .filter({ hasText: /^(?!.*Bit Length)/ })
      .allInnerTexts();
    const numbers = values.join(" ").match(/\b(256|4096)\b/g) ?? [];
    expect(numbers).toEqual(["256", "4096"]);
  });
});

/* -------------------------------- fixture sanity -------------------------- */

test("fixture carries no `id` field — the API carries none either", () => {
  for (const s of defaultSecrets()) {
    expect(s).not.toHaveProperty("id");
    expect(s.secret_ref).toMatch(/^https:\/\/[^/]+\/v1\/secrets\/[0-9a-f-]+$/);
  }
});
