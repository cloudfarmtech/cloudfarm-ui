/**
 * @vitest-environment node
 */
/**
 * use-load-balancer-detail.poll.test.ts — the detail screen's poll cadence.
 *
 * The screen keeps reading after provisioning settles, because
 * `operating_status` moves on its own (a health monitor marking a member down
 * flips pool and load balancer to DEGRADED/ERROR with provisioning ACTIVE
 * throughout). With `refetchOnWindowFocus: false` set globally and no manual
 * refresh on this screen, a page that stopped polling would stay stale until a
 * reload.
 */

import { describe, it, expect } from "vitest";

import { isProgress, pollInterval, POLL_TRANSITION_MS, POLL_SETTLED_MS } from "./use-load-balancer-detail";

describe("pollInterval", () => {
  it("uses the tight cadence while a transition is in flight", () => {
    for (const s of ["PENDING_CREATE", "PENDING_UPDATE", "PENDING_DELETE"]) {
      expect(pollInterval(s)).toBe(POLL_TRANSITION_MS);
    }
  });

  it("keeps reading after provisioning settles, so operating status stays live", () => {
    expect(pollInterval("ACTIVE")).toBe(POLL_SETTLED_MS);
  });

  it("never returns false — a settled load balancer is still polled", () => {
    for (const s of ["ACTIVE", "ERROR", "DELETED", undefined]) {
      expect(pollInterval(s)).toBeGreaterThan(0);
    }
  });

  it("polls a failed load balancer too — Fail over settles it without a reload", () => {
    expect(pollInterval("ERROR")).toBe(POLL_SETTLED_MS);
  });

  it("is slower when settled than in transition", () => {
    expect(POLL_SETTLED_MS).toBeGreaterThan(POLL_TRANSITION_MS);
  });
});

describe("isProgress still means provisioning only", () => {
  it("does not treat a settled state as in-flight", () => {
    expect(isProgress("ACTIVE")).toBe(false);
    expect(isProgress("ERROR")).toBe(false);
    expect(isProgress(undefined)).toBe(false);
  });
});
