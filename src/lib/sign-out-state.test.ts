import { afterEach, describe, expect, it } from "vitest";
import { abortOnSignOut, clearSigningOut, isSigningOut, markSigningOut } from "./sign-out-state";

afterEach(() => clearSigningOut());

describe("abortOnSignOut", () => {
  it("aborts a registered controller when sign-out starts", () => {
    const c = new AbortController();
    abortOnSignOut(c);
    expect(c.signal.aborted).toBe(false);
    markSigningOut();
    expect(c.signal.aborted).toBe(true);
  });

  it("aborts IMMEDIATELY when sign-out has already started", () => {
    // The race this whole mechanism exists for: a renewal that begins in the
    // window after markSigningOut() must not reach the wire either.
    markSigningOut();
    const c = new AbortController();
    abortOnSignOut(c);
    expect(c.signal.aborted).toBe(true);
  });

  it("leaves an unregistered controller alone", () => {
    const c = new AbortController();
    abortOnSignOut(c)();
    markSigningOut();
    expect(c.signal.aborted).toBe(false);
  });

  it("does not abort a controller registered for a NEW session", () => {
    markSigningOut();
    clearSigningOut();
    const c = new AbortController();
    abortOnSignOut(c);
    expect(isSigningOut()).toBe(false);
    expect(c.signal.aborted).toBe(false);
  });
});
