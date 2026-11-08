/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import { RENEWAL_LEAD_MS, msUntilRenewal, retryDelayMs } from "./session-renewal";

/** A round `exp` in seconds, and the same instant in ms, for readable arithmetic. */
const EXP_S = 1_800_000_000;
const EXP_MS = EXP_S * 1000;

describe("msUntilRenewal", () => {
  it("fires one lead ahead of exp", () => {
    const now = EXP_MS - 60 * 60 * 1000; // a full hour before exp
    expect(msUntilRenewal(EXP_S, now)).toBe(60 * 60 * 1000 - RENEWAL_LEAD_MS);
  });

  it("fires immediately once the lead window is already open", () => {
    const now = EXP_MS - RENEWAL_LEAD_MS + 1;
    expect(msUntilRenewal(EXP_S, now)).toBe(0);
  });

  it("fires immediately when exp has already passed", () => {
    expect(msUntilRenewal(EXP_S, EXP_MS + 10 * 60 * 1000)).toBe(0);
  });

  it("treats a missing or unusable exp as 'renew now' rather than never", () => {
    // A session snapshot persisted before `exp` was stored, or a malformed one.
    // Scheduling `never` would silently restore the sign-out at sixty minutes;
    // renewing at once is both safe and self-correcting, since the fresh profile
    // carries a usable exp.
    expect(msUntilRenewal(undefined, EXP_MS)).toBe(0);
    expect(msUntilRenewal(Number.NaN, EXP_MS)).toBe(0);
  });
});

describe("retryDelayMs", () => {
  it("backs off across the allowed attempts", () => {
    const first = retryDelayMs(1) ?? 0;
    const second = retryDelayMs(2) ?? 0;
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(first);
  });

  it("gives up rather than retrying forever", () => {
    // The 401 path already signs out, and a renewal that keeps failing must not
    // spin: past the last attempt the caller stops and lets the session lapse
    // into the existing expiry handling.
    expect(retryDelayMs(3)).toBeNull();
    expect(retryDelayMs(99)).toBeNull();
  });
});
