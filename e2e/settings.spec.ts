/**
 * User Settings (`/settings`) E2E flows (Playwright).
 *
 * Coverage map:
 *   A  Shell / navigation
 *   B  Profile (read-only + friendly-retry email error)
 *   C  Password (204 happy / 400 verbatim / 401 inline-no-logout / client validation)
 *   D  Application Credentials (one-time SecretReveal ack interlock)
 *   E  EC2 credentials (reveal-at-rest SecretField, asymmetric with D)
 *   F  Raw DialogContent reachability at 1365×768
 *
 * Password change and every empty/error state are mock-only by design — never
 * exercised live. This file is the mock suite.
 */
import { test, expect, type Page, type Locator } from "@playwright/test";

import {
  installSettingsMock,
  defaultAppCreds,
  defaultEc2Creds,
  PROJECT_NAME,
  type SettingsMockCtx,
  type SettingsMockInit,
} from "./fixtures/mock-settings";

// A taller viewport keeps dialogs + expanded rows inside the viewport.
test.use({ viewport: { width: 1440, height: 1400 } });

/* --------------------------------- helpers -------------------------------- */

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function gotoSettings(
  page: Page,
  path = "/settings",
  init: SettingsMockInit = {},
): Promise<SettingsMockCtx> {
  const ctx = await installSettingsMock(page, init);
  await page.goto(path);
  return ctx;
}

/** An Application-Credentials data row located by its credential name. */
function acRow(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(`(^|\\s)${name}(\\s|$)`) });
}

/** An EC2 DataTable row located by its access key (the row identity). The access
 * SecretField renders the full value in the DOM even when truncated, so a
 * `hasText` match resolves the row. */
function ec2Row(page: Page, access: string) {
  return page.getByRole("row").filter({ hasText: access });
}

function successToast(page: Page, text: string | RegExp) {
  return page.locator('[data-sonner-toast][data-type="success"]').filter({ hasText: text });
}
function anyToast(page: Page, type: "success" | "error") {
  return page.locator(`[data-sonner-toast][data-type="${type}"]`);
}

/** The row-kebab "Actions" trigger for an Application-Credentials table row. */
function acActionsButton(page: Page, name: string) {
  return acRow(page, name).getByRole("button", { name: "Actions" });
}

/** The row-kebab "Actions" trigger for an EC2 DataTable row, scoped by access key. */
function ec2ActionsButton(page: Page, access: string) {
  return ec2Row(page, access).getByRole("button", { name: "Actions" });
}

async function openKebab(actionsButton: Locator) {
  await actionsButton.click();
  const menu = actionsButton.page().getByRole("menu", { name: "Actions" });
  await expect(menu).toBeVisible();
  return menu;
}

/** The one-time SecretReveal card for Application Credentials. */
function acRevealCard(page: Page) {
  return page.getByRole("dialog", { name: "Application credential created" });
}

/**
 * The Profile section container. Scoping is required: the console chrome
 * (AccountMenu trigger, ProjectSwitcher) persistently renders the SAME
 * strings the Profile panel shows (the user's name, the active project name),
 * so an unscoped `page.getByText(...)` would hit a Playwright strict-mode
 * violation (>1 match).
 */
function profileSection(page: Page) {
  return page.getByRole("heading", { name: "Profile", exact: true }).locator("xpath=..");
}

/**
 * A specific FieldRow's value container within the Profile panel, addressed by
 * its label. Needed because "Platform Team" legitimately renders TWICE (it is
 * both the "Default project" value and the sole entry in "Projects") — a plain
 * text query can't disambiguate which row is being asserted.
 */
function profileField(page: Page, label: string) {
  return profileSection(page)
    .getByText(label, { exact: true })
    .locator("xpath=following-sibling::div[1]");
}

/* ========================================================================== *
 * A. SHELL / NAVIGATION                                                      *
 * ========================================================================== */

test.describe("Settings — shell + navigation (mock)", () => {
  test("AccountMenu 'User settings' reaches /settings (Profile tab)", async ({
    page,
  }) => {
    await installSettingsMock(page);
    await page.goto("/");

    const trigger = page.getByRole("button", { name: /john/ });
    await expect(trigger).toBeVisible();
    await trigger.click();
    await page.getByRole("menuitem", { name: "User settings" }).click();
    await page.waitForURL("**/settings");
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Profile" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("heading", { name: "Profile", exact: true })).toBeVisible();
  });

  test("tab clicks route client-side to each per-tab URL; no sidebar resource is marked active", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await gotoSettings(page);

    await expect(page.getByRole("heading", { name: "Profile", exact: true })).toBeVisible();
    // The account zone is not a sidebar resource — nothing carries aria-current.
    await expect(page.locator('[aria-current="page"]')).toHaveCount(0);

    await page.getByRole("tab", { name: "Password" }).click();
    await page.waitForURL("**/settings/password");
    await expect(page.getByRole("heading", { name: "Password", exact: true })).toBeVisible();

    await page.getByRole("tab", { name: "Application Credentials" }).click();
    await page.waitForURL("**/settings/application-credentials");
    await expect(page.getByRole("heading", { name: "Application Credentials", exact: true })).toBeVisible();

    await page.getByRole("tab", { name: "EC2 credentials" }).click();
    await page.waitForURL("**/settings/ec2");
    await expect(page.getByRole("heading", { name: "EC2 Credentials", exact: true })).toBeVisible();

    await expect(page.locator('[aria-current="page"]')).toHaveCount(0);
    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("deep link renders the target tab directly, without visiting Profile first", async ({
    page,
  }) => {
    await gotoSettings(page, "/settings/ec2");
    await expect(page.getByRole("heading", { name: "EC2 Credentials", exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: "EC2 credentials" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tab", { name: "Profile" })).toHaveAttribute("aria-selected", "false");
  });

  test("keyboard: ArrowDown/Home/End move focus and activate the tab (roving tablist)", async ({
    page,
  }) => {
    await gotoSettings(page);
    const profileTab = page.getByRole("tab", { name: "Profile" });
    await profileTab.focus();
    await expect(profileTab).toBeFocused();

    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("tab", { name: "Password" })).toBeFocused();
    await page.waitForURL("**/settings/password");
    await expect(page.getByRole("tab", { name: "Password" })).toHaveAttribute("aria-selected", "true");

    await page.keyboard.press("End");
    await expect(page.getByRole("tab", { name: "EC2 credentials" })).toBeFocused();
    await page.waitForURL("**/settings/ec2");

    await page.keyboard.press("Home");
    await expect(page.getByRole("tab", { name: "Profile" })).toBeFocused();
    await page.waitForURL("**/settings");
  });
});

/* ========================================================================== *
 * B. PROFILE (read-only)                                                     *
 * ========================================================================== */

test.describe("Settings — Profile (mock)", () => {
  test("renders name / email / domain / default project / projects / roles from session + enrich", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await gotoSettings(page, "/settings");
    const section = profileSection(page);

    await expect(section.getByText("john", { exact: true })).toBeVisible();
    await expect(section.getByText("john@cloudfarm.example")).toBeVisible();
    await expect(section.getByText("Default", { exact: true })).toBeVisible();
    await expect(profileField(page, "Default project")).toHaveText(PROJECT_NAME);
    await expect(profileField(page, "Projects")).toContainText(PROJECT_NAME);
    await expect(section.getByText("member", { exact: true })).toBeVisible();

    // Read-only: no edit/save affordance anywhere on the panel.
    await expect(section.getByRole("button", { name: /^edit/i })).toHaveCount(0);
    await expect(section.getByRole("button", { name: /^save/i })).toHaveCount(0);

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("email enrich: loading skeleton, then the resolved value", async ({ page }) => {
    await gotoSettings(page, "/settings", { delayMs: 800 });
    await expect(page.getByTestId("email-loading")).toBeVisible();
    await expect(profileSection(page).getByText("john@cloudfarm.example")).toBeVisible({ timeout: 5_000 });
  });

  test("email read failure → friendly retry line (NOT a raw service+code); Retry re-fetches", async ({
    page,
  }) => {
    const ctx = await gotoSettings(page, "/settings", { fail: { userStatus: 503 } });
    const section = profileSection(page);

    await expect(section.getByText("Couldn’t load email")).toBeVisible();
    // Never a raw service name + HTTP code inline (CONTRIBUTING.md, "Required states").
    await expect(section.getByText(/503/)).toHaveCount(0);
    await expect(section.getByText(/Service Unavailable/)).toHaveCount(0);

    // Every other session-derived field still renders — the whole panel is
    // never gated on the email enrich.
    await expect(section.getByText("john", { exact: true })).toBeVisible();
    await expect(profileField(page, "Default project")).toHaveText(PROJECT_NAME);

    const before = ctx.calls.userGet;
    ctx.fail.userStatus = null;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(section.getByText("john@cloudfarm.example")).toBeVisible();
    expect(ctx.calls.userGet).toBeGreaterThan(before);
  });
});

/* ========================================================================== *
 * C. PASSWORD                                                                *
 * ========================================================================== */

test.describe("Settings — Password (mock, never live)", () => {
  async function fillForm(page: Page, current: string, next: string, confirm: string) {
    await page.locator("#cf-pw-current").fill(current);
    await page.locator("#cf-pw-new").fill(next);
    await page.locator("#cf-pw-confirm").fill(confirm);
  }

  test("204 happy path → success toast, form clears, no secret echoed", async ({ page }) => {
    const ctx = await gotoSettings(page, "/settings/password");
    await fillForm(page, "OldPass1", "NewPass2", "NewPass2");
    await page.getByRole("button", { name: "Change password" }).click();

    await expect(successToast(page, "Changed password")).toBeVisible();
    await expect(page.getByText("Your password was changed.")).toBeVisible();

    await expect(page.locator("#cf-pw-current")).toHaveValue("");
    await expect(page.locator("#cf-pw-new")).toHaveValue("");
    await expect(page.locator("#cf-pw-confirm")).toHaveValue("");

    expect(ctx.calls.passwordPosts).toHaveLength(1);
    const body = ctx.calls.passwordPosts[0].user as Record<string, unknown>;
    expect(body.original_password).toBe("OldPass1");
    expect(body.password).toBe("NewPass2");

    // Never echoed anywhere in the DOM.
    await expect(page.getByText("NewPass2")).toHaveCount(0);
  });

  test("400 security_compliance → verbatim message inline; form NOT cleared", async ({ page }) => {
    await gotoSettings(page, "/settings/password", { fail: { passwordStatus: 400 } });
    await fillForm(page, "OldPass1", "short", "short");
    await page.getByRole("button", { name: "Change password" }).click();

    await expect(
      page.getByText(
        "The password does not meet the requirements: the password must be at least 8 characters long and contain letters and numbers. (HTTP 400)",
      ),
    ).toBeVisible();

    await expect(page.locator("#cf-pw-current")).toHaveValue("OldPass1");
    await expect(page.locator("#cf-pw-new")).toHaveValue("short");
    await expect(anyToast(page, "success")).toHaveCount(0);
  });

  test("401 wrong current password → inline 'current password incorrect', NO logout redirect", async ({
    page,
  }) => {
    await gotoSettings(page, "/settings/password", { fail: { passwordStatus: 401 } });
    await fillForm(page, "WrongOldPass", "NewPass2", "NewPass2");
    await page.getByRole("button", { name: "Change password" }).click();

    await expect(page.getByText("That is not your current password.")).toBeVisible();

    // The global 401→sign-out handler must NOT have fired for this call.
    await expect(page).toHaveURL(/\/settings\/password$/);
    await expect(page.getByRole("heading", { name: "Password", exact: true })).toBeVisible();
    const session = await page.evaluate(() => window.sessionStorage.getItem("cloudfarm.session"));
    expect(session).not.toBeNull();
  });

  test("client validation: mismatched confirmation blocks submit (no POST fired)", async ({ page }) => {
    const ctx = await gotoSettings(page, "/settings/password");
    await fillForm(page, "OldPass1", "NewPass2", "Different1");

    await expect(page.getByText("This does not match the new password.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Change password" })).toBeDisabled();
    expect(ctx.calls.passwordPosts).toHaveLength(0);
  });

  test("submit is disabled until all three fields are filled", async ({ page }) => {
    await gotoSettings(page, "/settings/password");
    await expect(page.getByRole("button", { name: "Change password" })).toBeDisabled();
    await fillForm(page, "OldPass1", "NewPass2", "NewPass2");
    await expect(page.getByRole("button", { name: "Change password" })).toBeEnabled();
  });
});

/* ========================================================================== *
 * D. APPLICATION CREDENTIALS — one-time SecretReveal ack interlock            *
 * ========================================================================== */

test.describe("Settings — Application Credentials — data states (mock)", () => {
  test("list renders columns + rows spanning restricted/unrestricted/never-expires", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await gotoSettings(page, "/settings/application-credentials");

    for (const header of ["Name", "Expires", "Access", "Project"]) {
      await expect(page.getByRole("columnheader", { name: new RegExp("^" + header) })).toBeVisible();
    }
    await expect(acRow(page, "ci-deploy").getByText("Restricted")).toBeVisible();
    await expect(acRow(page, "legacy-admin-script").getByText("Unrestricted")).toBeVisible();
    await expect(acRow(page, "terraform-prod").getByText("Never")).toBeVisible();
    await expect(acRow(page, "ci-deploy").getByText(PROJECT_NAME)).toBeVisible();

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("loading shows the skeleton before rows resolve", async ({ page }) => {
    await gotoSettings(page, "/settings/application-credentials", { delayMs: 1000 });
    await expect(page.locator('[class*="skelRow"]').first()).toBeVisible();
    await expect(acRow(page, "ci-deploy")).toHaveCount(0);
    await expect(acRow(page, "ci-deploy")).toBeVisible({ timeout: 5_000 });
  });

  test("empty shows 'No application credentials yet' + Create CTA", async ({ page }) => {
    await gotoSettings(page, "/settings/application-credentials", { appCreds: [] });
    await expect(page.getByText("No application credentials yet")).toBeVisible();
    await expect(page.getByRole("button", { name: "Create credential" })).toBeVisible();
  });

  test("error shows the friendly retry line (never raw service+code); Retry re-requests", async ({
    page,
  }) => {
    const ctx = await gotoSettings(page, "/settings/application-credentials", {
      fail: { appCredListStatus: 503 },
    });
    await expect(page.getByText("Couldn’t load application credentials")).toBeVisible();
    await expect(page.getByText(/503/)).toHaveCount(0);

    const before = ctx.calls.appCredList;
    ctx.fail.appCredListStatus = null;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(acRow(page, "ci-deploy")).toBeVisible();
    expect(ctx.calls.appCredList).toBeGreaterThan(before);
  });
});

test.describe("Settings — Application Credentials — create + reveal (mock)", () => {
  test("create → SecretReveal ack interlock → close: row appears WITHOUT the secret (one-time, discriminating)", async ({
    page,
  }) => {
    await gotoSettings(page, "/settings/application-credentials");

    await page.getByRole("button", { name: "Create credential" }).click();
    const form = page.getByRole("dialog", { name: "Create application credential" });
    await expect(form).toBeVisible();
    await form.getByLabel("Name", { exact: false }).fill("e2e-created-cred");
    // Default role subset: the one session role ("member") is pre-selected.
    await expect(form.getByRole("checkbox", { name: "member" })).toBeChecked();

    // `useApplicationCredentialActions().create` invalidates (and thus refetches) the
    // list as soon as the create POST resolves — before the dialog shows the reveal
    // phase, not on Done. Register the listener before the submit click, not after the
    // ack, or it hangs forever.
    const refetch = page.waitForResponse(
      (r) => /\/application_credentials$/.test(new URL(r.url()).pathname) && r.request().method() === "GET",
    );
    await form.getByRole("button", { name: "Create", exact: true }).click();

    const card = acRevealCard(page);
    await expect(card).toBeVisible();
    await expect(card.getByText("e2e-created-cred", { exact: true })).toBeVisible();
    const pre = card.locator("pre").first();
    await expect(pre).toContainText("SECRET_ONETIME_MARKER_xyz");

    /* -- ack interlock: pre-ack no Close, Done disabled, Escape/backdrop no-op */
    await expect(card.getByRole("button", { name: "Close" })).toHaveCount(0);
    const done = card.getByRole("button", { name: "Done" });
    await expect(done).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(card).toBeVisible();
    await page.locator('[class*="backdrop"]').click({ position: { x: 6, y: 6 } });
    await expect(card).toBeVisible();

    await card.getByRole("checkbox", { name: /I.ve saved the secret/ }).click();
    await expect(card.getByRole("button", { name: "Close" })).toBeVisible();
    await expect(done).toBeEnabled();

    // The refetch (registered above, right before the create submit) already
    // resolved by now; assert its wire body has no `secret` key anywhere —
    // the one-time-vs-re-fetchable assertion.
    await done.click();
    await expect(card).toBeHidden();
    const res = await refetch;
    const listBody = (await res.json()) as { application_credentials: Array<Record<string, unknown>> };
    for (const cred of listBody.application_credentials) {
      expect("secret" in cred).toBe(false);
    }

    await expect(successToast(page, "Created Application Credential e2e-created-cred")).toBeVisible();
    await expect(acRow(page, "e2e-created-cred")).toBeVisible({ timeout: 10_000 });

    // No reveal/eye affordance anywhere in this section — it never carries a
    // re-viewable secret (contrast the EC2 tab's SecretField).
    await expect(page.getByRole("button", { name: /^Reveal/ })).toHaveCount(0);
  });

  test("name collision → 409 verbatim inline; no advance to reveal", async ({ page }) => {
    await gotoSettings(page, "/settings/application-credentials");
    await page.getByRole("button", { name: "Create credential" }).click();
    const form = page.getByRole("dialog", { name: "Create application credential" });
    await form.getByLabel("Name", { exact: false }).fill("ci-deploy"); // already in the seeded list
    await form.getByRole("button", { name: "Create", exact: true }).click();

    await expect(form.getByText("Duplicate entry found with name ci-deploy. (HTTP 409)")).toBeVisible();
    await expect(acRevealCard(page)).toHaveCount(0);
    await expect(form).toBeVisible();
    await expect(anyToast(page, "success")).toHaveCount(0);
  });

  test("Create is disabled until a name is entered", async ({ page }) => {
    await gotoSettings(page, "/settings/application-credentials");
    await page.getByRole("button", { name: "Create credential" }).click();
    const form = page.getByRole("dialog", { name: "Create application credential" });
    await expect(form.getByRole("button", { name: "Create", exact: true })).toBeDisabled();
    await form.getByLabel("Name", { exact: false }).fill("ok-name");
    await expect(form.getByRole("button", { name: "Create", exact: true })).toBeEnabled();
  });
});

test.describe("Settings — Application Credentials — delete (mock)", () => {
  test("single delete → ConfirmDialog (verbatim caveat) → 204 → row gone + toast", async ({ page }) => {
    const ctx = await gotoSettings(page, "/settings/application-credentials");
    await openKebab(acActionsButton(page, "ci-deploy"));
    await page.getByRole("menuitem", { name: "Delete" }).click();

    const dlg = page.getByRole("dialog", { name: "Delete Application Credential" });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(/Any CLI, Terraform, or CI using this credential loses access immediately/)).toBeVisible();
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(successToast(page, "Deleted Application Credential ci-deploy")).toBeVisible();
    expect(ctx.calls.appCredDeletes).toContain(defaultAppCreds()[0].id);
    await expect(acRow(page, "ci-deploy")).toHaveCount(0, { timeout: 10_000 });
  });

  // `useApplicationCredentialActions().removeCredentials` is bulk-capable (fan-out
  // delete with partial-success handling, as in Key Pairs); the section passes
  // `selectable`/`selectionBar` to `DataTable`, so rows carry a selection checkbox.
  test("bulk delete: select 3 rows, one 404 the rest 204 → partial-success toast", async ({
    page,
  }) => {
    const ctx = await gotoSettings(page, "/settings/application-credentials", {
      fail: { appCredDeleteMiss: new Set([defaultAppCreds()[1].id]) },
    });

    for (const name of ["ci-deploy", "terraform-prod", "legacy-admin-script"]) {
      // Fails fast (rather than the default ~30s action timeout) with a clear
      // "not found" message when the selection checkbox does not exist.
      await expect(acRow(page, name).getByRole("checkbox", { name: "Select row" })).toBeVisible({
        timeout: 5_000,
      });
      await acRow(page, name).getByRole("checkbox", { name: "Select row" }).click();
    }
    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    const confirm = page.getByRole("dialog", { name: "Delete Application Credentials" });
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Delete 3" }).click();

    await expect(anyToast(page, "success")).toBeVisible({ timeout: 10_000 });
    expect(ctx.calls.appCredDeletes.length).toBeGreaterThanOrEqual(3);
  });
});

/* ========================================================================== *
 * E. EC2 CREDENTIALS — reveal-at-rest SecretField (asymmetric with app-cred)  *
 * ========================================================================== */

test.describe("Settings — EC2 credentials — data states (mock)", () => {
  test("list renders access-key rows in an Access key / Secret key table (no Project/Name, no status chip)", async ({ page }) => {
    const errors = trackConsoleErrors(page);
    await gotoSettings(page, "/settings/ec2");

    const creds = defaultEc2Creds();
    for (const c of creds) {
      await expect(ec2Row(page, c.access)).toBeVisible();
    }
    // The two key columns are present.
    await expect(page.getByRole("columnheader", { name: /^Access key/ })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: /^Secret key/ })).toBeVisible();
    // No Project/Name column and no status chip — EC2 creds carry no name/status.
    await expect(page.getByRole("columnheader", { name: /^Project/ })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: /^Name/ })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: /^Status/ })).toHaveCount(0);

    expect(errors, errors.join("\n")).toHaveLength(0);
  });

  test("loading shows the skeleton before rows resolve", async ({ page }) => {
    await gotoSettings(page, "/settings/ec2", { delayMs: 1000 });
    await expect(page.locator('[class*="skelRow"]').first()).toBeVisible();
    await expect(ec2Row(page, defaultEc2Creds()[0].access)).toBeVisible({ timeout: 5_000 });
  });

  // The empty title names the collection, not the row noun.
  test("empty shows 'No EC2 credentials yet' + Create CTA", async ({ page }) => {
    await gotoSettings(page, "/settings/ec2", { ec2Creds: [] });
    await expect(page.getByText("No EC2 credentials yet")).toBeVisible();
    await expect(page.getByRole("button", { name: "Create EC2 credentials" })).toBeVisible();
  });

  test("error shows the friendly retry line (never raw service+code); Retry re-requests", async ({
    page,
  }) => {
    const ctx = await gotoSettings(page, "/settings/ec2", { fail: { ec2ListStatus: 503 } });
    await expect(page.getByText("Couldn’t load EC2 credentials")).toBeVisible();
    await expect(page.getByText(/503/)).toHaveCount(0);

    const before = ctx.calls.ec2List;
    ctx.fail.ec2ListStatus = null;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(ec2Row(page, defaultEc2Creds()[0].access)).toBeVisible();
    expect(ctx.calls.ec2List).toBeGreaterThan(before);
  });
});

test.describe("Settings — EC2 credentials — create (single POST, no form) (mock)", () => {
  test("Create EC2 credentials → single POST {tenant_id} → row appears immediately, no dialog/gate", async ({
    page,
  }) => {
    const ctx = await gotoSettings(page, "/settings/ec2");

    await page.getByRole("button", { name: "Create EC2 credentials" }).click();
    // No dialog is ever shown for EC2 create — asymmetric with app-cred.
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await expect(successToast(page, "Created Access Key")).toBeVisible({ timeout: 10_000 });
    expect(ctx.calls.ec2CreatePosts).toBe(1);
    const created = ctx.ec2Creds.at(-1)!;
    await expect(ec2Row(page, created.access)).toBeVisible();
  });
});

test.describe("Settings — EC2 credentials — SecretField reveal-at-rest (mock)", () => {
  test("row: Access key always shown (no reveal toggle); Secret key masked → reveal → copy → re-mask (repeatable)", async ({
    page,
  }) => {
    const [alpha] = defaultEc2Creds();
    await gotoSettings(page, "/settings/ec2");

    const row = ec2Row(page, alpha.access);
    await expect(row).toBeVisible();

    // Column headers label the cells, so SecretField carries no per-cell label —
    // button names are the generic "Copy value" / "Reveal value" / "Hide value".
    // Access key: always shown inline, copy-only, NO reveal toggle (revealable=false).
    const accessCell = row.getByRole("cell").filter({ hasText: alpha.access });
    await expect(accessCell.getByText(alpha.access)).toBeVisible();
    await expect(accessCell.getByRole("button", { name: /^Reveal/ })).toHaveCount(0);
    await expect(accessCell.getByRole("button", { name: /^Copy/ })).toBeVisible();

    // Secret key: masked by default (dots, not the raw value). The row's only
    // reveal toggle belongs to the secret cell.
    await expect(row.getByText(alpha.secret)).toHaveCount(0);
    const reveal = row.getByRole("button", { name: /^Reveal/ });
    await expect(reveal).toHaveCount(1);
    await reveal.click();
    await expect(row.getByText(alpha.secret)).toBeVisible();

    // Copy works while revealed (scoped to the secret cell).
    const secretCell = row.getByRole("cell").filter({ hasText: alpha.secret });
    await secretCell.getByRole("button", { name: /^Copy/ }).click();

    // Toggle re-masks — repeatable, unlike the one-time app-cred reveal.
    await row.getByRole("button", { name: /^Hide/ }).click();
    await expect(row.getByText(alpha.secret)).toHaveCount(0);
    await expect(row.getByRole("button", { name: /^Reveal/ })).toBeVisible();
  });

  test("no ack checkbox, no one-time framing, and the generic admin-gated EC2 path is never called", async ({
    page,
  }) => {
    // Register the response listener before navigating — the list query fires
    // on mount, so listening after `goto` resolves risks missing it.
    const ctx = await installSettingsMock(page);
    const resPromise = page.waitForResponse(
      (r) => /\/credentials\/OS-EC2$/.test(new URL(r.url()).pathname) && r.request().method() === "GET",
    );
    await page.goto("/settings/ec2");

    await expect(page.getByRole("checkbox", { name: /I.ve saved/ })).toHaveCount(0);
    await expect(page.getByText(/shown once/i)).toHaveCount(0);
    await expect(page.getByText(/can.t (be shown|see) again/i)).toHaveCount(0);

    // The wire body the section renders from carries `secret` on every row
    // (re-fetchable — the opposite of the app-cred list).
    const res = await resPromise;
    const body = (await res.json()) as { credentials: Array<Record<string, unknown>> };
    expect(body.credentials.length).toBeGreaterThan(0);
    for (const cred of body.credentials) {
      expect(typeof cred.secret).toBe("string");
      expect((cred.secret as string).length).toBeGreaterThan(0);
    }

    expect(ctx.calls.genericEc2Path).toBe(0);
  });
});

test.describe("Settings — EC2 credentials — delete (mock)", () => {
  test("delete by access key → ConfirmDialog (verbatim caveat) → 204 → row gone + toast", async ({
    page,
  }) => {
    const [alpha] = defaultEc2Creds();
    const ctx = await gotoSettings(page, "/settings/ec2");

    await openKebab(ec2ActionsButton(page, alpha.access));
    await page.getByRole("menuitem", { name: "Delete access key" }).click();

    const dlg = page.getByRole("dialog", { name: "Delete Access Key" });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(/Any S3\/EC2 tooling using this access key loses access immediately/)).toBeVisible();
    await dlg.getByRole("button", { name: "Delete", exact: true }).click();

    await expect(successToast(page, `Deleted Access Key ${alpha.access}`)).toBeVisible();
    expect(ctx.calls.ec2Deletes).toContain(alpha.access);
    await expect(ec2Row(page, alpha.access)).toHaveCount(0, { timeout: 10_000 });
  });
});

/* ========================================================================== *
 * F. RAW-DIALOGCONTENT REACHABILITY AT 1365×768
 *
 * `CreateApplicationCredentialDialog` renders a raw `DialogContent` (its own
 * footer, no `DialogShell`/`FormDialog` scroll region). The Roles checkbox
 * group is role-count dependent — a project scoped with many custom roles
 * pushes the dialog's intrinsic content height past the shared 90vh clamp at a
 * 1365×768 desktop size. The base `DialogContent` clamps height with
 * `overflow-hidden`, so this raw consumer needs its own inner scroll region;
 * without one the footer (the "Create" submit) is clipped and unreachable,
 * because `DialogContent` is `position: fixed`.
 * ========================================================================== */

// A fine-grained-RBAC project: base roles plus per-service admin/member/reader
// roles across the services this console covers. At 1365×768 this pushes the
// dialog's content past the 90vh clamp, with the footer landing below the
// 768px viewport.
const MANY_ROLES = [
  "member",
  "admin",
  "reader",
  "service",
  "manager",
  "creator",
  "heat_stack_owner",
  "heat_stack_user",
  "swiftoperator",
  "ResellerAdmin",
  "load-balancer_member",
  "load-balancer_observer",
  "load-balancer_admin",
  "load-balancer_observer_viewer",
  ...["nova", "cinder", "neutron", "glance", "keystone", "octavia", "magnum", "swift"].flatMap(
    (svc) => [`${svc}_admin`, `${svc}_member`, `${svc}_reader`],
  ),
];

test.describe("Settings — raw dialog reachability at 1365×768 (mock)", () => {
  test.use({ viewport: { width: 1365, height: 768 } });

  test("Create application credential footer is reachable and clickable at 1365×768 with a realistic multi-role project", async ({
    page,
  }) => {
    const ctx = await gotoSettings(page, "/settings/application-credentials", {
      roles: MANY_ROLES,
    });

    await page.getByRole("button", { name: "Create credential" }).click();
    const dlg = page.getByRole("dialog", { name: "Create application credential" });
    await expect(dlg).toBeVisible();
    // Sanity: the tall content actually renders (all 38 role checkboxes).
    await expect(dlg.getByRole("checkbox", { name: MANY_ROLES.at(-1) })).toBeVisible();

    await dlg.getByLabel("Name", { exact: false }).fill("e2e-tall-cred");

    const submit = dlg.getByRole("button", { name: "Create", exact: true });

    // Scroll the way a real user would: hover the dialog and turn the wheel.
    // Deliberately not `submit.scrollIntoViewIfNeeded()`: Playwright's
    // scrollIntoView sets `scrollTop` via the DOM API even on an
    // `overflow: hidden` element (no visible scrollbar, but the CSSOM scroll
    // offset still applies), which would make this assertion pass on broken
    // markup too. A real mouse wheel over an `overflow: hidden` container does
    // not move it, while `overflow-y: auto` responds to the wheel.
    const box = await dlg.boundingBox();
    if (!box) throw new Error("dialog has no bounding box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 1000);

    // The button must land in the viewport after a genuine scroll — not stranded
    // off-screen or clipped by `overflow-hidden` with no scrollable region for a
    // raw `DialogContent` consumer.
    await expect(submit).toBeInViewport();
    await submit.click();

    // Click-through to completion (not just a geometric in-viewport check) —
    // the reveal phase's ack interlock, then Done, then the toast that only
    // fires from `onCreated` (ApplicationCredentialsSection.handleCreated).
    const card = acRevealCard(page);
    await expect(card).toBeVisible();
    await card.getByRole("checkbox", { name: /I.ve saved the secret/ }).click();
    await card.getByRole("button", { name: "Done" }).click();

    await expect(successToast(page, "Created Application Credential e2e-tall-cred")).toBeVisible();
    expect(ctx.calls.appCredCreatePosts).toHaveLength(1);
  });
});
