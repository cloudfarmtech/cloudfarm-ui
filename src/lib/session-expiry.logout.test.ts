/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const logout = vi.hoisted(() => vi.fn<() => Promise<void>>());
// Hoisted, not inline in the factory: the factory re-runs after every
// `vi.resetModules()`, so an inline `vi.fn()` would be a fresh spy no test
// could hold a reference to.
const clearSession = vi.hoisted(() => vi.fn<() => void>());
const persistSession = vi.hoisted(() => vi.fn<(profile: unknown) => void>());
vi.mock("./auth", () => ({ logout, clearSession, persistSession }));

/**
 * Shared by both describe blocks below. `vi.resetModules()` is the point: it
 * drops the one-shot `handling` latch in `session-expiry` and the sign-out flag
 * in `sign-out-state`, so each test starts from a cold module graph and gets its
 * modules through a dynamic `import` inside the test body.
 */
function freshModules() {
  vi.resetModules();
  logout.mockReset();
  logout.mockResolvedValue(undefined);
  clearSession.mockReset();
  persistSession.mockReset();
  Object.defineProperty(window, "location", {
    value: { pathname: "/servers", assign: vi.fn() },
    writable: true,
  });
}

describe("handleSessionExpired", () => {
  beforeEach(freshModules);

  it("asks the server to end the session too", async () => {
    const { handleSessionExpired } = await import("./session-expiry");
    handleSessionExpired();
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it("redirects without waiting for the server", async () => {
    let settle: () => void = () => {};
    logout.mockReturnValue(new Promise<void>((resolve) => { settle = resolve; }));
    const { handleSessionExpired } = await import("./session-expiry");

    handleSessionExpired();

    // The redirect has already happened while the logout is still pending.
    expect(window.location.assign).toHaveBeenCalledWith("/login?expired=1");
    settle();
  });

  it("is still idempotent across a burst of parallel 401s", async () => {
    const { handleSessionExpired } = await import("./session-expiry");
    handleSessionExpired();
    handleSessionExpired();
    handleSessionExpired();
    expect(logout).toHaveBeenCalledTimes(1);
    expect(window.location.assign).toHaveBeenCalledTimes(1);
  });

  it("survives a rejected logout without throwing", async () => {
    logout.mockRejectedValue(new Error("offline"));
    const { handleSessionExpired } = await import("./session-expiry");
    expect(() => handleSessionExpired()).not.toThrow();
  });

  it("attaches a rejection handler to the logout call, so it cannot go unhandled", async () => {
    // `not.toThrow()` alone would pass even if the rejection were left
    // unhandled — a rejected promise never throws out of a synchronous caller
    // on its own. The real risk this call guards against is an *unhandled*
    // rejection, which a plain `not.toThrow()` assertion cannot see (in this
    // vitest/jsdom setup, `process.on("unhandledRejection", ...)` does not
    // reliably fire even without a `.catch()`, so that route is not usable
    // either). Assert directly on the mechanism instead: a thenable
    // spy stands in for the promise `logout()` returns, and the handler is
    // proven attached only if `.then` or `.catch` was actually called on it.
    const then = vi.fn();
    const doCatch = vi.fn();
    logout.mockReturnValue({ then, catch: doCatch } as unknown as Promise<void>);
    const { handleSessionExpired } = await import("./session-expiry");

    handleSessionExpired();

    expect(then.mock.calls.length + doCatch.mock.calls.length).toBeGreaterThan(0);
  });
});

/**
 * The sign-out suppression. `endSession()` ends the SERVER session, so anything
 * still talking to `/api/v1/*` afterwards — and the session-renewal timer in
 * particular, which is a raw `setTimeout` and was never a query — comes back
 * 401. Without suppression that 401 is read as an expiry and the operator is
 * hard-navigated to /login?expired=1 with "Your session expired" one step after
 * pressing Sign out.
 *
 * Both modules are imported dynamically INSIDE each test, after the shared
 * `resetModules()`, so writer and reader share one fresh `sign-out-state`
 * instance and no test inherits another's flag.
 */
describe("handleSessionExpired — during a deliberate sign-out", () => {
  beforeEach(freshModules);

  /** Shape is irrelevant: `persistSession` is mocked. */
  const profile = { uuid: "session-2" } as never;

  it("still redirects when no sign-out is in progress, so the flag is not simply always on", async () => {
    const { handleSessionExpired } = await import("./session-expiry");

    handleSessionExpired();

    expect(window.location.assign).toHaveBeenCalledWith("/login?expired=1");
    expect(clearSession).toHaveBeenCalledTimes(1);
  });

  it("does nothing once a sign-out has started", async () => {
    const { handleSessionExpired } = await import("./session-expiry");
    const { endSession } = await import("./session-lifecycle");

    await endSession();
    handleSessionExpired();

    expect(window.location.assign).not.toHaveBeenCalled();
    // The expiry path's own side effects are skipped too, not just the
    // redirect: it did not clear the session again, and the single `logout`
    // call on record is the one `endSession()` made.
    expect(clearSession).not.toHaveBeenCalled();
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it("suppresses a 401 that lands WHILE the logout round-trip is in flight", async () => {
    // The concrete case: the renewal timer fires `GET /profile`, the
    // server has already destroyed the session, apiFetch calls
    // handleSessionExpired() — all of it inside `await logout()`.
    const { handleSessionExpired } = await import("./session-expiry");
    const { endSession } = await import("./session-lifecycle");
    logout.mockImplementation(async () => {
      handleSessionExpired();
    });

    await endSession();

    expect(window.location.assign).not.toHaveBeenCalled();
    expect(clearSession).not.toHaveBeenCalled();
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it("redirects again for a genuine expiry after the next sign-in in the same tab", async () => {
    // Sign-out is a soft navigation, so the flag is still in memory on /login.
    // `establishSession()` has to clear it, and the suppressed call must not
    // have armed the one-shot `handling` latch on its way out either.
    const { handleSessionExpired } = await import("./session-expiry");
    const { endSession, establishSession } = await import("./session-lifecycle");

    await endSession();
    handleSessionExpired();
    expect(window.location.assign).not.toHaveBeenCalled();

    establishSession(profile);
    handleSessionExpired();

    expect(window.location.assign).toHaveBeenCalledTimes(1);
    expect(window.location.assign).toHaveBeenCalledWith("/login?expired=1");
    expect(clearSession).toHaveBeenCalledTimes(1);
  });
});
