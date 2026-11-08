import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * session-expiry.test.ts — behavioral tests for `handleSessionExpired`, the
 * prod-wired 401 sign-out called from `apiFetch` (api.ts) on every authenticated
 * 401. Two invariants: (a) it clears all auth material, and (b) its one-shot
 * guard collapses a burst of concurrent 401s to a single redirect.
 *
 * `handleSessionExpired` redirects via a real `window.location.assign` (no
 * injected seam), so we stub `window.location` with a spy. Its module-level
 * one-shot guard (`handling`) is reset between cases with `vi.resetModules()` +
 * a fresh dynamic `import` of the module.
 */

const KS_KEY = "cloudfarm.keystone_token";
const realLocation = window.location;

describe("session expiry — handleSessionExpired", () => {
  let assign: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    // Fresh module instance per test so the one-shot `handling` guard resets
    // without a test-only reset seam in production code.
    vi.resetModules();
    window.localStorage.clear();
    window.sessionStorage.clear();
    // jsdom's window.location.assign is non-configurable and a no-op; swap the
    // whole location for a stub whose `assign` we can observe. pathname "/" so
    // defaultRedirect does not short-circuit (it skips only on "/login").
    assign = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { pathname: "/", assign },
    });
  });

  afterEach(() => {
    Object.defineProperty(window, "location", {
      configurable: true,
      value: realLocation,
    });
  });

  it("clears a legacy localStorage token and redirects to /login on session expiry", async () => {
    // The browser holds no live token to clear — the HttpOnly cookie is
    // server-owned — but `clearSession()` still evicts a token an older build
    // left behind under this key (see auth.ts). Seeding it here proves that
    // eviction runs on this path.
    window.localStorage.setItem(KS_KEY, "stale-legacy-token");
    const { handleSessionExpired, EXPIRED_PARAM } = await import("./session-expiry");

    handleSessionExpired();

    expect(window.localStorage.getItem(KS_KEY)).toBeNull(); // auth material cleared
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(`/login?${EXPIRED_PARAM}=1`);
  });

  it("is idempotent across a burst of concurrent 401s (single redirect)", async () => {
    const { handleSessionExpired } = await import("./session-expiry");

    handleSessionExpired();
    handleSessionExpired();
    handleSessionExpired();

    expect(assign).toHaveBeenCalledTimes(1);
  });
});
