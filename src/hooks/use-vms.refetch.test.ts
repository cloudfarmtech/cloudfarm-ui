/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  anyServerTransitioning,
  POLL_INTERVAL_MS,
  resolveRefetchInterval,
  type SkylineServerListItem,
} from "./use-vms";

/**
 * Auto-refresh interval composition for the `/servers` list.
 *
 * Tests the PURE helpers behind the `useVmList` query's `refetchInterval`:
 *   - anyServerTransitioning(servers) — the transition-poll trigger
 *   - resolveRefetchInterval(anyTransitioning, autoRefreshMs) — the cadence
 *
 * SPEC:
 *   - transition-poll is the always-on SAFETY NET: any transitioning row forces
 *     a 5 s interval REGARDLESS of the Auto setting (it wins, even Off).
 *   - otherwise the chosen fixed Auto cadence (10000 / 30000 / 60000) applies,
 *     or `false` (no fixed refetch) when Off (autoRefreshMs == null).
 */

function srv(over: Partial<SkylineServerListItem> = {}): SkylineServerListItem {
  return { id: "s1", status: "ACTIVE", task_state: "", ...over };
}

describe("POLL_INTERVAL_MS", () => {
  it("the transition-poll cadence is 5 s", () => {
    expect(POLL_INTERVAL_MS).toBe(5000);
  });
});

describe("resolveRefetchInterval — pure (anyTransitioning, autoRefreshMs)", () => {
  it("Off + nothing transitioning → false (no fixed refetch)", () => {
    expect(resolveRefetchInterval(false, null)).toBe(false);
  });

  it("Off + something transitioning → 5 s (transition-poll only)", () => {
    expect(resolveRefetchInterval(true, null)).toBe(5000);
  });

  it("30 s Auto + nothing transitioning → 30000 (fixed cadence)", () => {
    expect(resolveRefetchInterval(false, 30000)).toBe(30000);
  });

  it("10 s / 60 s Auto + nothing transitioning → that cadence", () => {
    expect(resolveRefetchInterval(false, 10000)).toBe(10000);
    expect(resolveRefetchInterval(false, 60000)).toBe(60000);
  });

  it("transitioning ALWAYS forces 5 s, regardless of the Auto setting (poll wins)", () => {
    expect(resolveRefetchInterval(true, 10000)).toBe(5000);
    expect(resolveRefetchInterval(true, 30000)).toBe(5000);
    expect(resolveRefetchInterval(true, 60000)).toBe(5000);
    expect(resolveRefetchInterval(true, null)).toBe(5000);
  });
});

describe("anyServerTransitioning — transition-poll trigger", () => {
  it("false for an empty / undefined list", () => {
    expect(anyServerTransitioning(undefined)).toBe(false);
    expect(anyServerTransitioning([])).toBe(false);
  });

  it("false when all rows are stable (ACTIVE, idle task)", () => {
    expect(
      anyServerTransitioning([srv({ status: "ACTIVE" }), srv({ status: "SHUTOFF" })]),
    ).toBe(false);
  });

  it("true when any row has a transitioning status bucket (e.g. BUILD)", () => {
    expect(
      anyServerTransitioning([srv({ status: "ACTIVE" }), srv({ status: "BUILD" })]),
    ).toBe(true);
  });

  it("true when any row has a non-empty Nova task_state", () => {
    expect(
      anyServerTransitioning([srv({ status: "ACTIVE", task_state: "rebooting" })]),
    ).toBe(true);
  });

  it("treats skyline's empty-string task_state as idle (NOT transitioning)", () => {
    // skyline sends "" — never null — for an idle task. A naive `!= null`
    // would poll forever; the helper must read "" as idle.
    expect(anyServerTransitioning([srv({ status: "ACTIVE", task_state: "" })])).toBe(
      false,
    );
    expect(
      anyServerTransitioning([srv({ status: "ACTIVE", task_state: "   " })]),
    ).toBe(false);
  });

  it("treats null task_state on a stable status as idle", () => {
    expect(
      anyServerTransitioning([srv({ status: "ACTIVE", task_state: null })]),
    ).toBe(false);
  });
});

describe("resolveRefetchInterval ∘ anyServerTransitioning — end-to-end composition", () => {
  it("Off + a building row → 5 s", () => {
    const active = anyServerTransitioning([srv({ status: "BUILD" })]);
    expect(resolveRefetchInterval(active, null)).toBe(5000);
  });
  it("60 s Auto + all stable → 60000", () => {
    const active = anyServerTransitioning([srv({ status: "ACTIVE" })]);
    expect(resolveRefetchInterval(active, 60000)).toBe(60000);
  });
  it("30 s Auto + a row mid-task → 5 s (poll overrides the slower fixed cadence)", () => {
    const active = anyServerTransitioning([srv({ task_state: "deleting" })]);
    expect(resolveRefetchInterval(active, 30000)).toBe(5000);
  });
});
