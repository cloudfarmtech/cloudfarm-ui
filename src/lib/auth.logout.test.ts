/**
 * The logout call's transport contract. Split from the session-lifecycle tests
 * on purpose: those mock `logout`, so they can say nothing about how it is sent.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const apiFetch = vi.hoisted(() => vi.fn<(path: string, opts?: unknown) => Promise<unknown>>());
vi.mock("./api", () => ({
  apiFetch,
  ApiError: class ApiError extends Error {},
}));

import { logout } from "./auth";

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue(undefined);
  window.localStorage.setItem("cloudfarm.keystone_token", "token-value");
});

describe("logout", () => {
  it("POSTs to /api/auth/logout", async () => {
    await logout();
    expect(apiFetch).toHaveBeenCalledWith("/api/auth/logout", expect.objectContaining({ method: "POST" }));
  });

  it("opts out of the global 401 sign-out, because a 401 here means success", async () => {
    await logout();
    expect(apiFetch).toHaveBeenCalledWith(
      "/api/auth/logout",
      expect.objectContaining({ suppressAuthRedirect: true }),
    );
  });

  it("sends keepalive, so the expiry path's logout outlives the hard navigation", async () => {
    // The expiry path calls `logout()` without awaiting and then hard-navigates
    // immediately (session-expiry.ts). Without `keepalive` the browser cancels
    // the request on unload and the server session simply survives — silently,
    // because the rejection is absorbed there.
    await logout();
    expect(apiFetch).toHaveBeenCalledWith(
      "/api/auth/logout",
      expect.objectContaining({ keepalive: true }),
    );
  });

  it("evicts a stale localStorage token even when the server call throws", async () => {
    // The browser holds no live token, but `clearSession()` still
    // unconditionally evicts a raw token left in localStorage by a previous build
    // format — see the eviction comment on `clearSession()`.
    apiFetch.mockRejectedValue(new Error("boom"));
    await expect(logout()).rejects.toThrow("boom");
    expect(window.localStorage.getItem("cloudfarm.keystone_token")).toBeNull();
  });
});
