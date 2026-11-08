/**
 * Login screen E2E flows (Playwright) against an intercepted skyline mock. Covers: the form's
 * essential fields, happy path (single project), multi-project picker + re-scope, invalid
 * credentials, service unavailable, client-side required-field validation, and a light a11y smoke
 * (tab order + announced error region). No live backend is contacted.
 *
 * Selectors prefer accessible roles/labels.
 */
import { test, expect } from "@playwright/test";
import {
  installSkylineMock,
  fulfillProfile,
  fulfillError,
  waitForRootNavigation,
} from "./fixtures/mock-skyline";
import {
  singleProjectProfile,
  multiProjectProfile,
  switchedToBProfile,
  PROJECTS,
  VALID_CREDENTIALS,
} from "./fixtures/profiles";

const SESSION_KEY = "cloudfarm.session";

const AUTH_ERROR = "The username or password is incorrect.";
const UNAVAILABLE_ERROR =
  "Sign-in is temporarily unavailable. Try again in a moment.";

async function fillCredentials(page: import("@playwright/test").Page) {
  await page.getByLabel("Username").fill(VALID_CREDENTIALS.username);
  await page.getByLabel("Password").fill(VALID_CREDENTIALS.password);
}

/**
 * The single submit button, matched structurally so the locator survives the
 * label flip to "Signing in…" (which would no longer match a /sign in/i name).
 */
function submitButton(page: import("@playwright/test").Page) {
  return page.locator('form button[type="submit"]');
}

/**
 * The app's inline error node, scoped to its `aria-live="polite"` container so
 * it never collides with Next.js's global `__next-route-announcer__` (which is
 * also `role="alert"`).
 */
function appAlert(page: import("@playwright/test").Page) {
  return page.locator('[aria-live="polite"]').getByRole("alert");
}

test.describe("Login — form essentials", () => {
  test("renders all fields, prefilled domain, dynamic regions, button and helper text", async ({
    page,
  }) => {
    // Serve a two-region catalog so the dynamic option-list is observable and we
    // can assert the (verbatim) backend strings reach the <option>s.
    await installSkylineMock(page, {
      login: (r) => fulfillProfile(r, singleProjectProfile),
      regions: ["staging", "eu1"],
    });
    await page.goto("/login");

    await expect(page.getByRole("heading", { name: /sign in to your private cloud/i })).toBeVisible();
    await expect(page.getByLabel("Username")).toBeVisible();
    await expect(page.getByLabel("Password")).toBeVisible();

    // Domain is prefilled with "Default".
    await expect(page.getByLabel("Domain")).toHaveValue("Default");

    // Region select is DYNAMIC: it loads from GET /contrib/regions. After load
    // it exposes exactly the mocked regions (verbatim), defaults to the first,
    // and becomes enabled.
    const region = page.getByLabel("Region");
    await expect(region).toBeVisible();
    // Defaults to the first loaded region (proves load resolved + default wiring).
    await expect(region).toHaveValue("staging");
    await expect(region).toBeEnabled();
    await expect(region.locator("option")).toHaveCount(2);
    const optionValues = await region.locator("option").evaluateAll((els) =>
      els.map((el) => (el as HTMLOptionElement).value),
    );
    expect(optionValues).toEqual(["staging", "eu1"]);

    // Sign in is enabled once a region is available.
    const signIn = page.getByRole("button", { name: /^sign in$/i });
    await expect(signIn).toBeVisible();
    await expect(signIn).toBeEnabled();
    await expect(page.getByText(/need access\? contact your administrator\./i)).toBeVisible();

    // No console errors on a clean render.
    const errors: string[] = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.waitForTimeout(200);
    expect(errors, errors.join("\n")).toHaveLength(0);
  });
});

test.describe("Login — region catalog states", () => {
  test("loaded: region defaults to the first entry and Sign in is enabled", async ({
    page,
  }) => {
    await installSkylineMock(page, {
      login: (r) => fulfillProfile(r, singleProjectProfile),
      regions: ["staging"],
    });
    await page.goto("/login");

    const region = page.getByLabel("Region");
    await expect(region).toHaveValue("staging");
    await expect(region).toBeEnabled();
    await expect(page.getByRole("option", { name: "staging" })).toBeAttached();
    await expect(page.getByRole("button", { name: /^sign in$/i })).toBeEnabled();
  });

  test("error (500): shows the load-failure message and disables Sign in", async ({
    page,
  }) => {
    await installSkylineMock(page, {
      login: (r) => fulfillProfile(r, singleProjectProfile),
      regions: (route) => fulfillError(route, 500),
    });
    await page.goto("/login");

    // The select carries a non-selectable failure option and renders a visible
    // helper message beneath it.
    await expect(
      page.getByText(/we couldn’t load regions\. refresh the page to try again\./i),
    ).toBeVisible();
    await expect(
      page.getByRole("option", { name: /we couldn’t load regions/i }),
    ).toBeAttached();
    // No region is available → Sign in stays disabled (cannot submit).
    await expect(page.getByRole("button", { name: /^sign in$/i })).toBeDisabled();
    await expect(page.getByLabel("Region")).toBeDisabled();
  });

  test("empty ([]): shows 'no regions' and keeps Sign in disabled", async ({
    page,
  }) => {
    await installSkylineMock(page, {
      login: (r) => fulfillProfile(r, singleProjectProfile),
      regions: [],
    });
    await page.goto("/login");

    // The empty catalog surfaces a non-selectable "no regions" option (an
    // <option> is never "visible" while the select is collapsed, so assert it
    // is present in the accessibility tree).
    await expect(
      page.getByRole("option", { name: /no regions available/i }),
    ).toBeAttached();
    await expect(page.getByRole("button", { name: /^sign in$/i })).toBeDisabled();
    await expect(page.getByLabel("Region")).toBeDisabled();
  });
});

test.describe("Login — happy path (single project)", () => {
  test("shows loading, persists session, navigates to root, no picker", async ({ page }) => {
    const ctx = await installSkylineMock(page, {
      login: async (route) => {
        // Delay so the in-flight loading state is observable.
        await new Promise((r) => setTimeout(r, 400));
        await fulfillProfile(route, singleProjectProfile);
      },
    });

    await page.goto("/login");
    await fillCredentials(page);

    const rootNav = waitForRootNavigation(page);
    const button = submitButton(page);
    await button.click();

    // In-flight: button disabled and shows the progress label.
    await expect(button).toBeDisabled();
    await expect(button).toHaveText(/signing in/i);

    // The login request carried the exact credential payload.
    await rootNav;
    expect(ctx.loginCalls).toHaveLength(1);
    expect(ctx.loginCalls[0]).toEqual(VALID_CREDENTIALS);

    // Single-project: the picker is never shown.
    await expect(page.getByRole("heading", { name: /choose a project/i })).toHaveCount(0);

    // Session snapshot was persisted by the success branch.
    const stored = await page.evaluate((k) => window.sessionStorage.getItem(k), SESSION_KEY);
    expect(stored).toBeTruthy();
    const snapshot = JSON.parse(stored as string);
    expect(snapshot.project.id).toBe(PROJECTS.A.id);

    // No switch_project call for a single-project user.
    expect(ctx.switchCalls).toHaveLength(0);

    // The raw Keystone token never reaches the browser's script context.
    // `/api/auth/login` strips it from the JSON body and sets it as an
    // HttpOnly cookie instead (src/lib/auth.ts) — there is nothing for page
    // script to read, before or after a successful sign-in.
    const token = await page.evaluate(() =>
      window.localStorage.getItem("cloudfarm.keystone_token"),
    );
    expect(token).toBeNull();
  });
});

test.describe("Login — multi-project picker", () => {
  test("shows both projects, re-scopes the chosen id, then navigates", async ({ page }) => {
    const ctx = await installSkylineMock(page, {
      login: (route) => fulfillProfile(route, multiProjectProfile),
      switchProject: (route) => fulfillProfile(route, switchedToBProfile),
    });

    await page.goto("/login");
    await fillCredentials(page);
    await page.getByRole("button", { name: /sign in/i }).click();

    // Picker appears as one Project select listing BOTH projects by name.
    await expect(page.getByRole("heading", { name: /choose a project/i })).toBeVisible();
    const projectSelect = page.getByLabel("Project");
    await expect(projectSelect.getByRole("option", { name: PROJECTS.A.name })).toHaveCount(1);
    await expect(projectSelect.getByRole("option", { name: PROJECTS.B.name })).toHaveCount(1);

    // Select project B → switch_project must be called with B's id, then navigate.
    const rootNav = waitForRootNavigation(page);
    await projectSelect.selectOption({ label: PROJECTS.B.name });
    await page.getByRole("button", { name: "Continue" }).click();
    await rootNav;

    expect(ctx.switchCalls).toEqual([PROJECTS.B.id]);

    const stored = await page.evaluate((k) => window.sessionStorage.getItem(k), SESSION_KEY);
    const snapshot = JSON.parse(stored as string);
    expect(snapshot.project.id).toBe(PROJECTS.B.id);
  });
});

test.describe("Login — invalid credentials (401)", () => {
  test("shows auth error, clears password, no redirect, leaks no raw detail", async ({
    page,
  }) => {
    await installSkylineMock(page, { login: (route) => fulfillError(route, 401) });

    await page.goto("/login");
    await fillCredentials(page);
    await page.getByRole("button", { name: /sign in/i }).click();

    // Inline auth error in the announced (role=alert) region.
    const alert = appAlert(page);
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(AUTH_ERROR);

    // No redirect — still on /login with the form visible.
    expect(new URL(page.url()).pathname).toBe("/login");
    await expect(page.getByLabel("Username")).toBeVisible();

    // Password cleared.
    await expect(page.getByLabel("Password")).toHaveValue("");

    // No raw API/status text surfaced.
    const body = await page.locator("body").innerText();
    expect(body).not.toMatch(/401/);
    expect(body).not.toMatch(/Request failed/i);
    expect(body).not.toMatch(/must not be shown/i);

    // No session persisted on failure.
    const stored = await page.evaluate((k) => window.sessionStorage.getItem(k), SESSION_KEY);
    expect(stored).toBeNull();
  });

  // After a failed login the field is momentarily `disabled` (submitting=true), so
  // focus returns to it only once submitting flips back to false; otherwise
  // keyboard users are left on <body>.
  test("returns keyboard focus to the username field after a failed login", async ({
    page,
  }) => {
    await installSkylineMock(page, { login: (route) => fulfillError(route, 401) });

    await page.goto("/login");
    await fillCredentials(page);
    await page.getByRole("button", { name: /sign in/i }).click();

    await expect(appAlert(page)).toContainText(AUTH_ERROR);
    await expect(page.getByLabel("Username")).toBeFocused();
  });
});

test.describe("Login — service unavailable (503)", () => {
  test("shows the distinct unavailable message, no redirect", async ({ page }) => {
    await installSkylineMock(page, { login: (route) => fulfillError(route, 503) });

    await page.goto("/login");
    await fillCredentials(page);
    await page.getByRole("button", { name: /sign in/i }).click();

    const alert = appAlert(page);
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(UNAVAILABLE_ERROR);
    // Distinct from the auth copy.
    await expect(alert).not.toContainText(AUTH_ERROR);

    expect(new URL(page.url()).pathname).toBe("/login");
    const stored = await page.evaluate((k) => window.sessionStorage.getItem(k), SESSION_KEY);
    expect(stored).toBeNull();
  });

  test("network abort is also treated as unavailable", async ({ page }) => {
    await installSkylineMock(page, {
      login: (route) => route.abort("failed"),
    });

    await page.goto("/login");
    await fillCredentials(page);
    await page.getByRole("button", { name: /sign in/i }).click();

    await expect(appAlert(page)).toContainText(UNAVAILABLE_ERROR);
    expect(new URL(page.url()).pathname).toBe("/login");
  });
});

test.describe("Login — client-side validation", () => {
  test("blocks submit with empty fields and makes NO login request", async ({ page }) => {
    const ctx = await installSkylineMock(page, {
      login: (route) => fulfillProfile(route, singleProjectProfile),
    });

    await page.goto("/login");
    await page.getByRole("button", { name: /sign in/i }).click();

    await expect(page.getByText("Username is required")).toBeVisible();
    await expect(page.getByText("Password is required")).toBeVisible();

    // No network call left the browser.
    await page.waitForTimeout(200);
    expect(ctx.loginCalls).toHaveLength(0);
    expect(new URL(page.url()).pathname).toBe("/login");
  });

  test("blocks submit when only the password is missing", async ({ page }) => {
    const ctx = await installSkylineMock(page, {
      login: (route) => fulfillProfile(route, singleProjectProfile),
    });

    await page.goto("/login");
    await page.getByLabel("Username").fill("john");
    await page.getByRole("button", { name: /sign in/i }).click();

    await expect(page.getByText("Password is required")).toBeVisible();
    await expect(page.getByText("Username is required")).toHaveCount(0);
    await page.waitForTimeout(200);
    expect(ctx.loginCalls).toHaveLength(0);
  });
});

test.describe("Login — a11y smoke (light)", () => {
  test("tab order reaches all fields + button and error region is announced", async ({
    page,
  }) => {
    await installSkylineMock(page, { login: (route) => fulfillError(route, 401) });
    await page.goto("/login");

    // The Region <select> is disabled until its catalog loads (and disabled
    // controls are skipped in the tab sequence). Wait for the LOADED state so
    // the field participates in tab order before asserting it.
    await expect(page.getByLabel("Region")).toBeEnabled();

    // Tab order: Username -> Password -> Domain -> Region -> Sign in.
    await page.getByLabel("Username").focus();
    await expect(page.getByLabel("Username")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Password")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Domain")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Region")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: /sign in/i })).toBeFocused();

    // The error surfaces in an assertive role=alert node inside an aria-live region.
    await fillCredentials(page);
    await page.getByRole("button", { name: /sign in/i }).click();
    // The global sonner <Toaster/> also mounts an [aria-live="polite"] region
    // (its empty "Notifications" deck), so scope to the LOGIN form's live region —
    // the one that actually carries the error alert.
    const liveRegion = page
      .locator('[aria-live="polite"]')
      .filter({ has: page.getByRole("alert") });
    const alert = liveRegion.getByRole("alert");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(AUTH_ERROR);
    // The error copy lives inside the polite aria-live region (announced).
    await expect(liveRegion).toContainText(AUTH_ERROR);
  });
});
