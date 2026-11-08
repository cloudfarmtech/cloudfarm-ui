import { renderHook } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { RENEWAL_LEAD_MS } from "@/lib/session-renewal";
import { clearSigningOut, markSigningOut } from "@/lib/sign-out-state";
import type { StoredSession } from "@/lib/auth";

const getSession = vi.fn<() => StoredSession | null>();
const renewSession = vi.fn<() => Promise<unknown>>();

vi.mock("@/lib/auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth")>("@/lib/auth");
  return {
    ...actual,
    getSession: () => getSession(),
    renewSession: () => renewSession(),
  };
});

import { useSessionRenewal } from "./use-session-renewal";

/** `exp` is a JWT claim: SECONDS since the epoch. */
function sessionExpiringIn(ms: number): StoredSession {
  return {
    region: "fra1",
    exp: Math.floor((Date.now() + ms) / 1000),
    user: { id: "u-1", name: "john", domain: { id: "d", name: "Default" } },
    project: { id: "p-1", name: "scoped", domain: { id: "d", name: "Default" } },
    projects: [],
    defaultProjectId: null,
    roles: ["member"],
  };
}

/** A renewal that lands: the snapshot afterwards expires an hour out again. */
function renewsTo(ms: number) {
  return async () => {
    getSession.mockReturnValue(sessionExpiringIn(ms));
    return {};
  };
}

/**
 * A snapshot whose `exp` is not something `msUntilRenewal` can schedule
 * against, despite `StoredSession`'s `exp: number` type. `getSession()` is a
 * blind `JSON.parse` with no validation: `JSON.stringify` drops an
 * `undefined` field entirely (an `exp` never persisted), and `exp: null`
 * round-trips as `null` (a `Profile` that came back without one). The cast
 * models exactly that runtime gap between the type and the parsed value.
 */
function sessionWithUnusableExp(exp: undefined | null): StoredSession {
  return { ...sessionExpiringIn(HOUR), exp: exp as unknown as number };
}

const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
  getSession.mockReset();
  renewSession.mockReset();
  renewSession.mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
  // The sign-out bit is module state and survives a test; a leaked `true`
  // would silently stand every later renewal down.
  clearSigningOut();
});

describe("useSessionRenewal", () => {
  it("does not renew while the session is far from expiring", () => {
    getSession.mockReturnValue(sessionExpiringIn(HOUR));

    renderHook(() => useSessionRenewal());
    vi.advanceTimersByTime(HOUR - RENEWAL_LEAD_MS - 1000);

    expect(renewSession).not.toHaveBeenCalled();
  });

  it("renews one lead ahead of exp, before the cookie can lapse", () => {
    getSession.mockReturnValue(sessionExpiringIn(HOUR));

    renderHook(() => useSessionRenewal());
    vi.advanceTimersByTime(HOUR - RENEWAL_LEAD_MS);

    expect(renewSession).toHaveBeenCalledTimes(1);
  });

  it("reschedules from the NEW exp, so a session survives past one renewal", async () => {
    getSession.mockReturnValue(sessionExpiringIn(HOUR));
    renewSession.mockImplementation(renewsTo(HOUR));

    renderHook(() => useSessionRenewal());
    await vi.advanceTimersByTimeAsync(HOUR - RENEWAL_LEAD_MS);
    expect(renewSession).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(HOUR - RENEWAL_LEAD_MS);
    expect(renewSession).toHaveBeenCalledTimes(2);
  });

  it("renews at once when the lead window is already open on mount", () => {
    // Arriving on a tab whose session is nearly out — a restored tab, or one
    // whose timer was throttled while hidden.
    getSession.mockReturnValue(sessionExpiringIn(RENEWAL_LEAD_MS / 2));

    renderHook(() => useSessionRenewal());
    vi.advanceTimersByTime(0);

    expect(renewSession).toHaveBeenCalledTimes(1);
  });

  it("re-checks when a hidden tab becomes visible again", async () => {
    // Browsers throttle timers in background tabs, which is exactly the case
    // this feature exists for: a console left open for an hour. A tab coming
    // back to the foreground reads the clock instead of trusting the timer.
    getSession.mockReturnValue(sessionExpiringIn(HOUR));
    renderHook(() => useSessionRenewal());
    expect(renewSession).not.toHaveBeenCalled();

    getSession.mockReturnValue(sessionExpiringIn(RENEWAL_LEAD_MS / 2));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);

    expect(renewSession).toHaveBeenCalledTimes(1);
  });

  it("retries a failed renewal, then stops rather than spinning", async () => {
    getSession.mockReturnValue(sessionExpiringIn(HOUR));
    renewSession.mockRejectedValue(new Error("network"));

    renderHook(() => useSessionRenewal());
    await vi.advanceTimersByTimeAsync(HOUR - RENEWAL_LEAD_MS);
    expect(renewSession).toHaveBeenCalledTimes(1);

    // Both retries land inside the lead window...
    await vi.advanceTimersByTimeAsync(RENEWAL_LEAD_MS);
    expect(renewSession).toHaveBeenCalledTimes(3);

    // ...and then it gives up: the session lapses into the existing 401 path.
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    expect(renewSession).toHaveBeenCalledTimes(3);
  });

  it("does nothing at all when there is no session", () => {
    getSession.mockReturnValue(null);

    renderHook(() => useSessionRenewal());
    vi.advanceTimersByTime(10 * HOUR);

    expect(renewSession).not.toHaveBeenCalled();
  });

  it("stops renewing once unmounted", async () => {
    getSession.mockReturnValue(sessionExpiringIn(HOUR));

    const { unmount } = renderHook(() => useSessionRenewal());
    unmount();
    await vi.advanceTimersByTimeAsync(10 * HOUR);

    expect(renewSession).not.toHaveBeenCalled();
  });

  it("never runs two renewals at once", async () => {
    getSession.mockReturnValue(sessionExpiringIn(RENEWAL_LEAD_MS / 2));
    let release!: () => void;
    renewSession.mockImplementation(
      () => new Promise((resolve) => { release = () => resolve({}); }),
    );

    renderHook(() => useSessionRenewal());
    await vi.advanceTimersByTimeAsync(0);
    expect(renewSession).toHaveBeenCalledTimes(1);

    // A visibility flip while the first call is still in flight must not stack a
    // second one on top of it.
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(renewSession).toHaveBeenCalledTimes(1);

    // Once it settles the hook re-arms from the fresh exp — one call, not two.
    getSession.mockReturnValue(sessionExpiringIn(HOUR));
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(renewSession).toHaveBeenCalledTimes(1);
  });

  it("stands down after a renewal that did not advance exp, instead of re-firing at 0ms forever", async () => {
    // A frozen snapshot, not `renewsTo`: the same object every call, so `exp`
    // genuinely never moves — the case where skyline answers 200 without
    // pushing the lead window out.
    const stuck = sessionExpiringIn(RENEWAL_LEAD_MS / 2);
    getSession.mockReturnValue(stuck);
    renewSession.mockResolvedValue({});

    renderHook(() => useSessionRenewal());
    await vi.advanceTimersByTimeAsync(0);
    expect(renewSession).toHaveBeenCalledTimes(1);

    // However far time is advanced, a same-`exp` renewal must not re-fire.
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    expect(renewSession).toHaveBeenCalledTimes(1);
  });

  it("a focus or visibilitychange while inert does not re-arm it", async () => {
    const stuck = sessionExpiringIn(RENEWAL_LEAD_MS / 2);
    getSession.mockReturnValue(stuck);
    renewSession.mockResolvedValue({});

    renderHook(() => useSessionRenewal());
    await vi.advanceTimersByTimeAsync(0);
    expect(renewSession).toHaveBeenCalledTimes(1);

    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(renewSession).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(renewSession).toHaveBeenCalledTimes(1);
  });

  it("does not survive a remount, which is what the project-switch reload actually produces", async () => {
    // `useSessionRenewal` mounts once with `[]` deps and nothing inside one
    // mount ever remounts it. What actually clears the inert latch is
    // `ProjectSwitcher`: it calls `persistSession(profile)` and then
    // `window.location.assign("/")` — a full reload
    // (`src/components/console/ProjectSwitcher.tsx`) — which tears the old
    // effect down and re-mounts this hook against a fresh closure. Modelled
    // here as `unmount()` followed by a second `renderHook()`.
    const stuck = sessionExpiringIn(RENEWAL_LEAD_MS / 2);
    getSession.mockReturnValue(stuck);
    renewSession.mockResolvedValue({});

    const { unmount } = renderHook(() => useSessionRenewal());
    await vi.advanceTimersByTimeAsync(0);
    expect(renewSession).toHaveBeenCalledTimes(1);

    // Inert on this mount: no amount of waiting re-arms it.
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    expect(renewSession).toHaveBeenCalledTimes(1);

    unmount();
    getSession.mockReturnValue(sessionExpiringIn(HOUR));
    renderHook(() => useSessionRenewal());
    await vi.advanceTimersByTimeAsync(HOUR - RENEWAL_LEAD_MS);

    expect(renewSession).toHaveBeenCalledTimes(2);
  });

  it("renews exactly once, then stands down, when the snapshot has no exp at all", async () => {
    // `msUntilRenewal` treats a missing `exp` as "renew now" (its own
    // contract: a snapshot without `exp` must not silently schedule nothing). That
    // renewal has to still be attempted — but if it comes back just as unusable, the
    // loop must stop after that one attempt instead of spinning at 0ms forever.
    getSession.mockReturnValue(sessionWithUnusableExp(undefined));
    renewSession.mockResolvedValue({});

    renderHook(() => useSessionRenewal());
    await vi.advanceTimersByTimeAsync(0);
    expect(renewSession).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10 * HOUR);
    expect(renewSession).toHaveBeenCalledTimes(1);
  });

  it("renews exactly once, then stands down, when the snapshot's exp is null", async () => {
    getSession.mockReturnValue(sessionWithUnusableExp(null));
    renewSession.mockResolvedValue({});

    renderHook(() => useSessionRenewal());
    await vi.advanceTimersByTimeAsync(0);
    expect(renewSession).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10 * HOUR);
    expect(renewSession).toHaveBeenCalledTimes(1);
  });
});

/**
 * The token lives in a cookie the SERVER mints, so a renewal that resolves after
 * sign-out is not harmless noise: `GET /api/auth/profile` answers 200 with a
 * fresh `Set-Cookie`, which lands after logout's `Max-Age=0` one — same name,
 * same path, and the browser keeps the last. The UI is on /login and the browser
 * holds a live token cookie.
 *
 * `markSigningOut()` suppresses the 401 handler but does not stand this timer
 * down, and `cancelClientQueries()` does not reach a bare `setTimeout`.
 */
describe("useSessionRenewal during sign-out", () => {
  it("does not fire a renewal once sign-out has begun", () => {
    getSession.mockReturnValue(sessionExpiringIn(HOUR));

    renderHook(() => useSessionRenewal());
    markSigningOut();
    vi.advanceTimersByTime(HOUR);

    expect(renewSession).not.toHaveBeenCalled();
  });

  it("does not re-arm the timer when a renewal already in flight resolves after sign-out", async () => {
    getSession.mockReturnValue(sessionExpiringIn(HOUR));
    let settle: (() => void) | undefined;
    renewSession.mockImplementation(
      () =>
        new Promise<unknown>((resolve) => {
          settle = () => resolve({});
        }),
    );

    renderHook(() => useSessionRenewal());
    await vi.advanceTimersByTimeAsync(HOUR - RENEWAL_LEAD_MS);
    expect(renewSession).toHaveBeenCalledTimes(1);

    markSigningOut();
    settle?.();
    await vi.advanceTimersByTimeAsync(HOUR);

    // Still one: the resolved renewal did not schedule another.
    expect(renewSession).toHaveBeenCalledTimes(1);
  });

  it("renews again once a new session is established", async () => {
    markSigningOut();
    clearSigningOut();
    getSession.mockReturnValue(sessionExpiringIn(HOUR));
    // Each renewal pushes the stored snapshot an hour out again, as a real one
    // does — otherwise the schedule re-fires immediately off a stale `exp`.
    renewSession.mockImplementation(renewsTo(HOUR));

    renderHook(() => useSessionRenewal());
    await vi.advanceTimersByTimeAsync(HOUR - RENEWAL_LEAD_MS);

    expect(renewSession).toHaveBeenCalledTimes(1);
  });
});
