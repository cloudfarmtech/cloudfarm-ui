/**
 * Sign out — E2E coverage (Playwright) against an intercepted skyline mock. No
 * live backend is contacted.
 *
 * Sign-out is a mutation (it ends the server session), so CONTRIBUTING.md,
 * "Verification" owes it one affected flow on top of the unit coverage in
 * `AccountMenu.test.tsx` and `session-lifecycle.test.ts`. Those prove the
 * component calls `endSession()` and that `endSession()` calls `logout()` in
 * the right order against mocked modules; neither proves a real `POST
 * /api/auth/logout` request leaves the browser when the button is pressed.
 * This spec is the one place that does. (The route itself best-effort forwards
 * to skyline's logout endpoint server-side — see
 * `src/app/api/auth/logout/route.ts` — and the browser never calls that
 * endpoint directly.)
 *
 * Selectors prefer accessible roles/labels; the account menu trigger is
 * scoped to the topbar's `<header>` because full console pages also carry
 * other `aria-expanded` controls (the project switcher, the sidebar's
 * collapsible nav groups) that would otherwise collide with an unscoped
 * `getByRole("button", { expanded: false })`.
 */
import { test, expect } from "@playwright/test";
import {
  installSkylineMock,
  fulfillProfile,
  waitForRootNavigation,
} from "./fixtures/mock-skyline";
import { singleProjectProfile, VALID_CREDENTIALS } from "./fixtures/profiles";

async function signIn(page: import("@playwright/test").Page) {
  await page.goto("/login");
  await page.getByLabel("Username").fill(VALID_CREDENTIALS.username);
  await page.getByLabel("Password").fill(VALID_CREDENTIALS.password);
  const rootNav = waitForRootNavigation(page);
  await page.locator('form button[type="submit"]').click();
  await rootNav;
  // /settings only needs the session snapshot the login flow just persisted
  // (SettingsShell reads it from sessionStorage) — it does not transit the
  // Overview's own unmocked resource-list reads the console root page does.
  await page.goto("/settings");
}

function accountMenuTrigger(page: import("@playwright/test").Page) {
  return page.locator("header").getByRole("button", { expanded: false });
}

async function signOut(page: import("@playwright/test").Page) {
  await accountMenuTrigger(page).click();
  await page.getByRole("menuitem", { name: /sign out/i }).click();
}

test.describe("Sign out", () => {
  test("issues POST /api/auth/logout and returns to /login", async ({ page }) => {
    await installSkylineMock(page, {
      login: (route) => fulfillProfile(route, singleProjectProfile),
    });
    const logoutCalls: string[] = [];
    await page.route("**/api/auth/logout", async (route) => {
      logoutCalls.push(route.request().method());
      await route.fulfill({ status: 204 });
    });

    await signIn(page);
    await signOut(page);

    await expect(page).toHaveURL(/\/login$/);
    expect(logoutCalls).toEqual(["POST"]);
  });

  test("still returns to /login, with no expired-session state, when /logout answers 401", async ({
    page,
  }) => {
    await installSkylineMock(page, {
      login: (route) => fulfillProfile(route, singleProjectProfile),
    });
    await page.route("**/api/auth/logout", (route) =>
      route.fulfill({ status: 401, contentType: "application/json", body: "{}" }),
    );

    await signIn(page);
    await signOut(page);

    // Exactly /login, no ?expired=1: a failed /logout call is the point of
    // signing out (the session is already gone), not a session that "expired"
    // out from under the operator while they were doing something else.
    await expect(page).toHaveURL(/\/login$/);
    expect(new URL(page.url()).searchParams.get("expired")).toBeNull();
  });
});
