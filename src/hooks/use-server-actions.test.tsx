/**
 * use-server-actions.test.tsx — unit tests for the action→poll→settle logic
 * behind the Instance detail action bar, plus orchestration coverage of the
 * lifecycle `useMutation` itself.
 *
 * Two layers, same split as the sibling `use-server-param-actions.test.tsx`:
 *  1. PURE pieces — the per-action terminal-status map (SPECS), the
 *     delete-as-404 success predicate (isGone), and the poll-until-settle loop
 *     (pollUntil) with a mocked Nova GET. No React, no renderHook.
 *  2. ORCHESTRATION (renderHook + mocked nova.shelveServer) — the lifecycle
 *     mutation's poll-time invalidation and its exactly-once-per-outcome
 *     invalidation count. The file is `.tsx` and runs in the project's default
 *     jsdom environment; the pure tests do not depend on the environment.
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";

// Replace the Nova GET used by the poll loop, and shelveServer (the one
// lifecycle call the orchestration tests below dispatch); keep the rest of the
// module real so SPECS keeps its concrete call references.
vi.mock("@/lib/openstack/nova", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/nova")>();
  return {
    ...actual,
    getServer: vi.fn(),
    shelveServer: vi.fn(() => Promise.resolve(undefined)),
    lockServer: vi.fn(() => Promise.resolve(undefined)),
    deleteServer: vi.fn(() => Promise.resolve(undefined)),
  };
});

import * as nova from "@/lib/openstack/nova";
import {
  SPECS,
  isGone,
  pollUntil,
  useServerActions,
  TerminalFailureError,
  type Terminal,
} from "./use-server-actions";
import { useOperationsStore } from "@/lib/notifications";

const mockGetServer = vi.mocked(nova.getServer);

const server = (status: string, taskState: string | null = null, fault?: { message: string }) =>
  ({
    server: {
      id: "srv-1",
      name: "web-1",
      status,
      "OS-EXT-STS:task_state": taskState,
      "OS-EXT-STS:vm_state": "active",
      fault,
    },
  }) as Awaited<ReturnType<typeof nova.getServer>>;

/* ======================================================================== *
 * Per-action terminal-status map
 * ======================================================================== */

describe("SPECS — per-action terminal status", () => {
  const statusOf = (a: keyof typeof SPECS) => {
    const t = SPECS[a].terminal;
    return t.kind === "status" ? t.states : t.kind;
  };

  it("maps each lifecycle action to its settle status", () => {
    expect(statusOf("stop")).toEqual(["SHUTOFF"]);
    expect(statusOf("start")).toEqual(["ACTIVE"]);
    expect(statusOf("reboot")).toEqual(["ACTIVE"]);
    expect(statusOf("hardReboot")).toEqual(["ACTIVE"]);
    expect(statusOf("unpause")).toEqual(["ACTIVE"]);
    expect(statusOf("resume")).toEqual(["ACTIVE"]);
    expect(statusOf("unshelve")).toEqual(["ACTIVE"]);
    expect(statusOf("pause")).toEqual(["PAUSED"]);
    expect(statusOf("suspend")).toEqual(["SUSPENDED"]);
    expect(statusOf("shelve")).toEqual(["SHELVED", "SHELVED_OFFLOADED"]);
  });

  it("lock / unlock are synchronous (no transition to poll)", () => {
    expect(SPECS.lock.terminal.kind).toBe("sync");
    expect(SPECS.unlock.terminal.kind).toBe("sync");
  });

  it("delete settles on the resource going away (404), not a status", () => {
    expect(SPECS.delete.terminal.kind).toBe("gone");
  });

  it("exposes a busy label for every action", () => {
    for (const a of Object.keys(SPECS) as Array<keyof typeof SPECS>) {
      expect(SPECS[a].busyLabel).toBeTruthy();
    }
  });
});

/* ======================================================================== *
 * isGone — delete-as-404 success predicate
 * ======================================================================== */

describe("isGone", () => {
  it("treats an ApiError 404 as gone", () => {
    expect(isGone(new ApiError("nope", 404))).toBe(true);
  });

  it("does NOT treat other ApiError statuses or plain errors as gone", () => {
    expect(isGone(new ApiError("server error", 500))).toBe(false);
    expect(isGone(new ApiError("forbidden", 403))).toBe(false);
    expect(isGone(new Error("network"))).toBe(false);
    expect(isGone(undefined)).toBe(false);
  });
});

/* ======================================================================== *
 * pollUntil — settle requires the target status AND task_state === null
 * ======================================================================== */

const ACTIVE: Terminal = { kind: "status", states: ["ACTIVE"] };

describe("pollUntil", () => {
  beforeEach(() => mockGetServer.mockReset());
  afterEach(() => vi.useRealTimers());

  it("a 'sync' terminal returns immediately without polling", async () => {
    await expect(pollUntil("srv-1", { kind: "sync" })).resolves.toBeUndefined();
    expect(mockGetServer).not.toHaveBeenCalled();
  });

  it("settles as soon as the target status is reached with task_state null", async () => {
    mockGetServer.mockResolvedValueOnce(server("ACTIVE", null));
    await expect(pollUntil("srv-1", ACTIVE)).resolves.toBeUndefined();
    expect(mockGetServer).toHaveBeenCalledTimes(1);
  });

  it("does NOT settle while task_state is still set, then settles once it clears", async () => {
    vi.useFakeTimers();
    mockGetServer
      .mockResolvedValueOnce(server("ACTIVE", "rebooting")) // right status, still transitioning
      .mockResolvedValueOnce(server("ACTIVE", null)); // cleared → settle
    const p = pollUntil("srv-1", ACTIVE);
    await vi.advanceTimersByTimeAsync(3_000); // first poll interval
    await expect(p).resolves.toBeUndefined();
    expect(mockGetServer).toHaveBeenCalledTimes(2);
  });

  it("a 'gone' terminal settles (success) when the GET 404s — delete path", async () => {
    mockGetServer.mockRejectedValueOnce(new ApiError("deleted", 404));
    await expect(pollUntil("srv-1", { kind: "gone" })).resolves.toBeUndefined();
  });

  it("ERROR status is a terminal failure: rejects at once with the Nova fault, NOT a 10-min timeout", async () => {
    // ERROR is a terminal FAILURE for every action. The loop must
    // reject the instant a successful GET reports status ERROR, surfacing the
    // Nova fault message — it must NOT spin until the 10-minute timeout.
    vi.useFakeTimers();
    mockGetServer.mockResolvedValue(server("ERROR", null, { message: "No valid host was found." }));

    const p = pollUntil("srv-1", ACTIVE);
    let outcome: "pending" | "resolved" | "rejected" = "pending";
    let message = "";
    let errorType = "";
    p.then(
      () => {
        outcome = "resolved";
      },
      (e: Error) => {
        outcome = "rejected";
        message = e.message;
        errorType = e.constructor.name;
      },
    );

    // The very first GET resolves ERROR → reject before any sleep elapses.
    await vi.advanceTimersByTimeAsync(0);

    expect(outcome).toBe("rejected");
    expect(message).toContain("No valid host");
    expect(errorType).toBe("TerminalFailureError");
    // Failed fast: a single GET, no further polling.
    expect(mockGetServer).toHaveBeenCalledTimes(1);
  });

  it("UNKNOWN status is also terminal-failure with the default fault message when no fault is attached", async () => {
    vi.useFakeTimers();
    mockGetServer.mockResolvedValue(server("UNKNOWN", null)); // no fault.message

    const p = pollUntil("srv-1", ACTIVE);
    let outcome: "pending" | "resolved" | "rejected" = "pending";
    let err: Error | null = null;
    p.then(
      () => {
        outcome = "resolved";
      },
      (e: Error) => {
        outcome = "rejected";
        err = e;
      },
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(outcome).toBe("rejected");
    expect(err).toBeInstanceOf(TerminalFailureError);
    expect((err as unknown as Error).message).toMatch(/error state/i);
    expect(mockGetServer).toHaveBeenCalledTimes(1);
  });

  it("a TerminalFailureError bypasses the transient-error tolerance entirely (never retried)", async () => {
    // Even interleaved with transient blips, the first ERROR read must abort —
    // it is rethrown PAST the transient catch, so consecutiveErrors is irrelevant.
    vi.useFakeTimers();
    mockGetServer
      .mockRejectedValueOnce(new ApiError("502 bad gateway", 502)) // one transient blip, tolerated
      .mockResolvedValueOnce(server("ERROR", null, { message: "Block Device Mapping failed." }));

    const p = pollUntil("srv-1", ACTIVE);
    let outcome: "pending" | "resolved" | "rejected" = "pending";
    let message = "";
    p.then(
      () => {
        outcome = "resolved";
      },
      (e: Error) => {
        outcome = "rejected";
        message = e.message;
      },
    );
    // First cycle: transient throw → tolerated, sleeps 3s. Second cycle: ERROR → reject.
    await vi.advanceTimersByTimeAsync(3_000);

    expect(outcome).toBe("rejected");
    expect(message).toContain("Block Device Mapping");
    expect(mockGetServer).toHaveBeenCalledTimes(2);
  });

  it("REJECTS (never resolves) once the 10-minute cap elapses without settling, with the instance timeout copy — unlike pollUntilGone", async () => {
    // pollUntil rejects on timeout (unlike pollUntilGone, which resolves
    // quietly on its cap), and the message reaches the toast verbatim
    // (catch → `fail(opId, err.message)`), so it must not drift to
    // pollUntilReady's generic default.
    vi.useFakeTimers();
    mockGetServer.mockResolvedValue(server("BUILD", "spawning")); // never reaches ACTIVE

    const p = pollUntil("srv-1", ACTIVE);
    let outcome: "pending" | "resolved" | "rejected" = "pending";
    let message = "";
    p.then(
      () => {
        outcome = "resolved";
      },
      (e: Error) => {
        outcome = "rejected";
        message = e.message;
      },
    );
    await vi.advanceTimersByTimeAsync(10 * 60 * 1_000 + 1_000);

    expect(outcome).toBe("rejected");
    expect(message).toBe("Timed out waiting for the instance to settle (10 minutes).");
  });
});

/* ======================================================================== *
 * pollUntil — transient GET failures are tolerated up to the cap
 * ======================================================================== */

describe("pollUntil — transient-error tolerance", () => {
  // Mirrors MAX_CONSECUTIVE_ERRORS in use-server-actions.ts (kept private there).
  const MAX_CONSECUTIVE_ERRORS_EXPECTED = 5;

  beforeEach(() => mockGetServer.mockReset());
  afterEach(() => vi.useRealTimers());

  it("tolerates transient GET failures BELOW the cap, then settles when the read recovers", async () => {
    vi.useFakeTimers();
    // 4 consecutive transient failures (cap is 5) then a clean ACTIVE read.
    mockGetServer
      .mockRejectedValueOnce(new ApiError("blip 1", 503))
      .mockRejectedValueOnce(new ApiError("blip 2", 503))
      .mockRejectedValueOnce(new ApiError("blip 3", 503))
      .mockRejectedValueOnce(new Error("network blip 4"))
      .mockResolvedValueOnce(server("ACTIVE", null));

    const p = pollUntil("srv-1", ACTIVE);
    let outcome: "pending" | "resolved" | "rejected" = "pending";
    p.then(
      () => {
        outcome = "resolved";
      },
      () => {
        outcome = "rejected";
      },
    );
    // 4 sleeps between the 5 GETs (all in the 3s fast phase).
    await vi.advanceTimersByTimeAsync(4 * 3_000);

    expect(outcome).toBe("resolved");
    expect(mockGetServer).toHaveBeenCalledTimes(5);
  });

  it("rejects with the underlying error once transient failures hit the cap (5)", async () => {
    vi.useFakeTimers();
    // An unbroken run of transient failures with no successful read to reset the
    // counter: the 5th (== cap) must reject with that error. Each *Once supplies a
    // fresh rejected promise (matching the leak-free style of the "below cap" test).
    mockGetServer
      .mockRejectedValueOnce(new ApiError("blip 1", 503))
      .mockRejectedValueOnce(new ApiError("blip 2", 503))
      .mockRejectedValueOnce(new ApiError("blip 3", 503))
      .mockRejectedValueOnce(new ApiError("blip 4", 503))
      .mockRejectedValueOnce(new ApiError("cap reached 503", 503));

    let caught: Error | undefined;
    const run = (async () => {
      try {
        await pollUntil("srv-1", ACTIVE);
      } catch (e) {
        caught = e as Error;
      }
    })();
    // 5th consecutive failure throws; 4 sleeps precede it.
    await vi.advanceTimersByTimeAsync(4 * 3_000);
    await run;

    expect(caught).toBeInstanceOf(ApiError);
    expect(caught?.message).toContain("cap reached 503");
    expect(mockGetServer).toHaveBeenCalledTimes(MAX_CONSECUTIVE_ERRORS_EXPECTED);
  });

  it("a successful read in between RESETS the transient counter (a lone blip never aborts)", async () => {
    vi.useFakeTimers();
    // blip, blip, blip, blip (4 — below cap), good (resets), blip ×4, settle.
    mockGetServer
      .mockRejectedValueOnce(new ApiError("a", 503))
      .mockRejectedValueOnce(new ApiError("b", 503))
      .mockRejectedValueOnce(new ApiError("c", 503))
      .mockRejectedValueOnce(new ApiError("d", 503))
      .mockResolvedValueOnce(server("ACTIVE", "spawning")) // good read, but task still set → keep polling; resets counter
      .mockRejectedValueOnce(new ApiError("e", 503))
      .mockRejectedValueOnce(new ApiError("f", 503))
      .mockRejectedValueOnce(new ApiError("g", 503))
      .mockRejectedValueOnce(new ApiError("h", 503))
      .mockResolvedValueOnce(server("ACTIVE", null)); // settle

    const p = pollUntil("srv-1", ACTIVE);
    let outcome: "pending" | "resolved" | "rejected" = "pending";
    p.then(
      () => {
        outcome = "resolved";
      },
      () => {
        outcome = "rejected";
      },
    );
    await vi.advanceTimersByTimeAsync(9 * 3_000);

    expect(outcome).toBe("resolved");
    expect(mockGetServer).toHaveBeenCalledTimes(10);
  });
});

/* ========================================================================== *
 * ORCHESTRATION — renderHook
 *
 * The lifecycle mutation (which backs Shelve) invalidates the server-detail
 * tree at poll time, before the success toast, so the badge never reads one
 * poll behind the toast. The exactly-once assertions pin that a successful
 * transition invalidates once — not on both `onSuccess` and `onSettled`, which
 * would double every server-detail sub-query's network request.
 * ========================================================================== */

// Every test below spies on `invalidateQueries`, so each makes its own
// `QueryClient` + wrapper rather than sharing one (unlike the sibling
// `use-server-param-actions.test.tsx`, which reuses one wrapper across tests
// that don't need to spy on the client itself).
describe("useServerActions — lifecycle mutation orchestration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetServer.mockReset();
    vi.mocked(nova.shelveServer).mockResolvedValue(undefined);
    useOperationsStore.getState().clear();
  });

  it("Shelve invalidates the server-detail query before the success toast lands, not after", async () => {
    mockGetServer.mockResolvedValue(server("SHELVED", null));

    const qc = new QueryClient({
      defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
    });
    const events: string[] = [];
    vi.spyOn(qc, "invalidateQueries").mockImplementation(() => {
      events.push("invalidate-detail");
      return Promise.resolve();
    });
    const unsubscribe = useOperationsStore.subscribe((state) => {
      const op = state.operations[state.operations.length - 1];
      if (op?.status === "success" && !events.includes("success-toast")) {
        events.push("success-toast");
      }
    });

    function localWrapper({ children }: { children: React.ReactNode }) {
      return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    }
    const { result } = renderHook(() => useServerActions("srv-1", "web-vm"), {
      wrapper: localWrapper,
    });

    act(() => {
      result.current.run("shelve");
    });
    await waitFor(() =>
      expect(useOperationsStore.getState().operations.some((o) => o.status === "success")).toBe(
        true,
      ),
    );
    unsubscribe();

    expect(events).toContain("invalidate-detail");
    expect(events).toContain("success-toast");
    expect(events.indexOf("invalidate-detail")).toBeLessThan(events.indexOf("success-toast"));
  });

  it("invalidates the server-detail query exactly ONCE on a successful transition (no doubled network request)", async () => {
    mockGetServer.mockResolvedValue(server("SHELVED", null));
    const qc = new QueryClient({
      defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries").mockResolvedValue(undefined);
    function localWrapper({ children }: { children: React.ReactNode }) {
      return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    }
    const { result } = renderHook(() => useServerActions("srv-1", "web-vm"), {
      wrapper: localWrapper,
    });

    act(() => {
      result.current.run("shelve");
    });
    await waitFor(() =>
      expect(useOperationsStore.getState().operations.some((o) => o.status === "success")).toBe(
        true,
      ),
    );

    expect(invalidateSpy).toHaveBeenCalledTimes(1);
  });

  it("invalidates the server-detail query on a failed transition (the poll-time invalidation never runs on that path)", async () => {
    vi.mocked(nova.shelveServer).mockRejectedValueOnce(new ApiError("Cannot shelve a locked instance.", 409));
    const qc = new QueryClient({
      defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries").mockResolvedValue(undefined);
    function localWrapper({ children }: { children: React.ReactNode }) {
      return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    }
    const { result } = renderHook(() => useServerActions("srv-1", "web-vm"), {
      wrapper: localWrapper,
    });

    act(() => {
      result.current.run("shelve");
    });
    await waitFor(() =>
      expect(useOperationsStore.getState().operations.some((o) => o.status === "error")).toBe(
        true,
      ),
    );

    expect(invalidateSpy).toHaveBeenCalledTimes(1);
  });

  it("a settled delete invalidates the instance-name directory before navigating away", async () => {
    mockGetServer.mockRejectedValue(new ApiError("deleted", 404));
    const qc = new QueryClient({
      defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries").mockResolvedValue(undefined);
    const onDeleted = vi.fn();
    function localWrapper({ children }: { children: React.ReactNode }) {
      return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    }
    const { result } = renderHook(() => useServerActions("srv-1", "web-vm", onDeleted), {
      wrapper: localWrapper,
    });

    act(() => {
      result.current.run("delete");
    });
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["server-directory"] });
  });

  it("lock (a sync action with no poll) invalidates the server-detail query exactly once", async () => {
    const qc = new QueryClient({
      defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries").mockResolvedValue(undefined);
    function localWrapper({ children }: { children: React.ReactNode }) {
      return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    }
    const { result } = renderHook(() => useServerActions("srv-1", "web-vm"), {
      wrapper: localWrapper,
    });

    act(() => {
      result.current.run("lock");
    });
    await waitFor(() =>
      expect(useOperationsStore.getState().operations.some((o) => o.status === "success")).toBe(
        true,
      ),
    );

    expect(mockGetServer).not.toHaveBeenCalled();
    expect(invalidateSpy).toHaveBeenCalledTimes(1);
  });
});
