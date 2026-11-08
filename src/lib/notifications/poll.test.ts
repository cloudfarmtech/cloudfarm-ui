/**
 * @vitest-environment node
 */
import { describe, expect, it, vi } from "vitest";

import { pollUntilReady, TerminalFailureError } from "./poll";

// Fast intervals so the real-timer loop runs in milliseconds.
const FAST = { fastIntervalMs: 1, slowIntervalMs: 1, fastPhaseMs: 5 };

describe("pollUntilReady", () => {
  it("resolves once the ready predicate is satisfied", async () => {
    let n = 0;
    const fetchFn = vi.fn(async () => ({ status: ++n < 3 ? "creating" : "available" }));

    await pollUntilReady({
      ...FAST,
      fetch: fetchFn,
      isReady: (v) => v.status === "available",
    });

    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it("rejects immediately on a terminal-failure read (no further polling)", async () => {
    const fetchFn = vi.fn(async () => ({ status: "error", fault: "No valid host" }));

    await expect(
      pollUntilReady({
        ...FAST,
        fetch: fetchFn,
        isReady: (v) => v.status === "available",
        isTerminalFailure: (v) => (v.status === "error" ? v.fault : false),
      }),
    ).rejects.toBeInstanceOf(TerminalFailureError);

    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("surfaces the terminal fault message", async () => {
    await expect(
      pollUntilReady({
        ...FAST,
        fetch: async () => ({ status: "error", fault: "No valid host was found" }),
        isReady: () => false,
        isTerminalFailure: (v) => (v.status === "error" ? v.fault : false),
      }),
    ).rejects.toThrow("No valid host was found");
  });

  it("tolerates transient fetch failures up to the cap, then rejects", async () => {
    const boom = new Error("network blip");
    const fetchFn = vi.fn(async () => {
      throw boom;
    });

    await expect(
      pollUntilReady({
        ...FAST,
        fetch: fetchFn,
        isReady: () => true,
        maxConsecutiveErrors: 3,
      }),
    ).rejects.toBe(boom);

    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it("recovers when a transient failure is followed by a ready read", async () => {
    let n = 0;
    const fetchFn = vi.fn(async () => {
      n += 1;
      if (n <= 2) throw new Error("blip");
      return { status: "available" };
    });

    await pollUntilReady({
      ...FAST,
      fetch: fetchFn,
      isReady: (v) => v.status === "available",
      maxConsecutiveErrors: 3,
    });

    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it("treats a 'gone' fetch error as success when isGoneSuccess matches (delete)", async () => {
    const notFound = Object.assign(new Error("gone"), { status: 404 });
    const fetchFn = vi.fn(async () => {
      throw notFound;
    });

    await pollUntilReady({
      ...FAST,
      fetch: fetchFn,
      isReady: () => false,
      isGoneSuccess: (err) => (err as { status?: number }).status === 404,
    });

    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("stops without fetching when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchFn = vi.fn(async () => ({ status: "available" }));

    await pollUntilReady({
      ...FAST,
      fetch: fetchFn,
      isReady: () => true,
      signal: controller.signal,
    });

    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("rejects with the generic timeout message when the resource never becomes ready", async () => {
    const fetchFn = vi.fn(async () => ({ status: "creating" }));

    await expect(
      pollUntilReady({
        fastIntervalMs: 1,
        slowIntervalMs: 1,
        fastPhaseMs: 1,
        timeoutMs: 10,
        fetch: fetchFn,
        isReady: (v) => v.status === "available",
      }),
    ).rejects.toThrow("Timed out waiting for the operation to complete.");
  });

  it("rejects with the caller-supplied timeoutMessage when provided", async () => {
    const fetchFn = vi.fn(async () => ({ status: "creating" }));

    await expect(
      pollUntilReady({
        fastIntervalMs: 1,
        slowIntervalMs: 1,
        fastPhaseMs: 1,
        timeoutMs: 10,
        fetch: fetchFn,
        isReady: (v) => v.status === "available",
        timeoutMessage: "Timed out waiting for the instance to settle (10 minutes).",
      }),
    ).rejects.toThrow("Timed out waiting for the instance to settle (10 minutes).");
  });
});
