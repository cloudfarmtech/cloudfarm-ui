/**
 * Playwright route interception for the skyline-apiserver auth endpoints.
 *
 * The app calls the SAME ORIGIN, real Next.js route handlers under
 * `/api/auth/...` (login, switch_project, profile, logout — see
 * `src/lib/auth.ts`), which themselves talk to skyline server-side. The
 * browser never calls `/api/v1/login` or `/api/v1/switch_project`, so those
 * mounts are the ones intercepted here; no separate server is started and no
 * real backend is touched. Each helper records the requests it sees so specs
 * can assert on call counts and the exact `{project_id}` re-scope path.
 *
 * The pre-auth region catalog (`GET /contrib/regions`) is served from
 * `/api/v1/contrib/regions`.
 */
import type { Page, Route } from "@playwright/test";

export interface LoginHandlerCtx {
  /** Parsed JSON bodies of every POST /login seen. */
  loginCalls: Array<Record<string, unknown>>;
  /** Decoded project ids passed to POST /switch_project/{id}. */
  switchCalls: string[];
}

export interface MockOptions {
  /** Handler for POST /api/auth/login. */
  login: (route: Route, ctx: LoginHandlerCtx) => Promise<void> | void;
  /** Handler for POST /api/auth/switch_project/{id} (optional). */
  switchProject?: (route: Route, ctx: LoginHandlerCtx) => Promise<void> | void;
  /**
   * Pre-auth region catalog served at GET /api/v1/contrib/regions (consumed by
   * `useRegions()` on the login screen). Either a static `string[]` body (200)
   * or a full Route handler so a spec can drive the loading / error / empty
   * states. Defaults to {@link DEFAULT_REGIONS}.
   */
  regions?: string[] | ((route: Route, ctx: LoginHandlerCtx) => Promise<void> | void);
}

/**
 * Default pre-auth region catalog returned by the login mock: a single-region
 * list, so the region Select reaches its loaded state, defaults to "staging",
 * and the Sign in button becomes enabled.
 */
export const DEFAULT_REGIONS = ["staging"] as const;

const SESSION_COOKIE =
  "session=fake-skyline-session; Path=/; HttpOnly; SameSite=Lax";

/** Fulfill a route with a skyline-style JSON body + session Set-Cookie. */
export async function fulfillProfile(route: Route, profile: unknown, status = 200) {
  await route.fulfill({
    status,
    headers: { "Set-Cookie": SESSION_COOKIE },
    contentType: "application/json",
    body: JSON.stringify(profile),
  });
}

/** Fulfill with a non-2xx status (no useful body — the UI must not leak it). */
export async function fulfillError(route: Route, status: number) {
  await route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify({ detail: `internal code ${status} — must not be shown` }),
  });
}

export async function installSkylineMock(
  page: Page,
  options: MockOptions,
): Promise<LoginHandlerCtx> {
  const ctx: LoginHandlerCtx = { loginCalls: [], switchCalls: [] };

  // Pre-auth region catalog. Registered before /login so the login form's
  // `useRegions()` fetch resolves from the mock (never the dev-server proxy).
  const regionsOpt = options.regions ?? Array.from(DEFAULT_REGIONS);
  await page.route("**/api/v1/contrib/regions", async (route) => {
    if (typeof regionsOpt === "function") {
      await regionsOpt(route, ctx);
    } else {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(regionsOpt),
      });
    }
  });

  await page.route("**/api/auth/login", async (route) => {
    try {
      const raw = route.request().postData();
      ctx.loginCalls.push(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
    } catch {
      ctx.loginCalls.push({});
    }
    await options.login(route, ctx);
  });

  await page.route("**/api/auth/switch_project/*", async (route) => {
    const url = new URL(route.request().url());
    const id = decodeURIComponent(url.pathname.split("/switch_project/")[1] ?? "");
    ctx.switchCalls.push(id);
    if (options.switchProject) {
      await options.switchProject(route, ctx);
    } else {
      await route.fulfill({ status: 404, body: "{}" });
    }
  });

  return ctx;
}

/**
 * Resolves when the App Router issues its client navigation to the app root
 * (`router.push("/")`). Next.js fetches the RSC payload for `/` (either with an
 * `RSC: 1` header or an `?_rsc=` query param) — observing that request proves
 * the success path navigated away from `/login`, even when `/` then redirects
 * back to `/login` because no session snapshot is stored. Call BEFORE submitting.
 */
export function waitForRootNavigation(page: Page) {
  return page.waitForRequest(
    (req) => {
      try {
        const u = new URL(req.url());
        if (u.pathname !== "/") return false;
        return req.headers()["rsc"] === "1" || u.searchParams.has("_rsc");
      } catch {
        return false;
      }
    },
    { timeout: 10_000 },
  );
}
