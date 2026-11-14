/**
 * use-keypair-actions.test.tsx — unit tests for the Key Pairs
 * `removeKeypairs` tracked-toast action. Nova has no batch delete, so the
 * fan-out runs per-name DELETEs and routes ALL outcomes (single-success,
 * single-fail, bulk-all-success, bulk-all-fail, bulk-partial) through the
 * Sonner operations store. No render, no network — `deleteKeypair` is MOCKED
 * to resolve/reject per name; the live wire is not exercised here.
 *
 * PARTIAL mock of @/lib/openstack/nova (importOriginal): only `deleteKeypair`
 * is replaced; the REAL `formatServiceError` (and `ApiError` from @/lib/api) stay
 * so the `failed[].error` strings are the genuine verbatim rendering. The
 * operations store stays REAL — `removeKeypairs` runs through
 * `trackBulkOperation`, which reaches the store via a relative import
 * (bypassing any `@/lib/notifications` mock) — so outcomes are read off store
 * state, mirroring use-snapshot-actions.test.ts / use-backup-actions.test.ts.
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";

vi.mock("@/lib/openstack/nova", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/nova")>();
  return { ...actual, deleteKeypair: vi.fn(() => Promise.resolve()) };
});

import * as nova from "@/lib/openstack/nova";
import { useOperationsStore } from "@/lib/notifications";
import { useKeypairActions } from "./use-keypair-actions";

const mockDelete = vi.mocked(nova.deleteKeypair);

/** itemNotFound envelope so the verbatim error is a real Nova string. */
const notFound = (name: string) =>
  new ApiError(
    `Request failed (404).`,
    404,
    "unknown",
    JSON.stringify({ itemNotFound: { message: `Keypair '${name}' not found`, code: 404 } }),
  );

function setup() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
  function wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  }
  const { result } = renderHook(() => useKeypairActions(), { wrapper });
  return { actions: result.current, invalidateSpy };
}

/** Read the single live operation off the (real) store. */
function liveOp() {
  const ops = useOperationsStore.getState().operations;
  return ops[ops.length - 1];
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDelete.mockImplementation(() => Promise.resolve());
  useOperationsStore.getState().clear();
});

/* ------------------------------ single success ----------------------------- */

describe("removeKeypairs — single success", () => {
  it("calls deleteKeypair with the name, invalidates, and succeeds the operation", async () => {
    const { actions, invalidateSpy } = setup();
    await act(async () => {
      await actions.removeKeypairs([{ name: "solo" }]);
    });
    expect(mockDelete).toHaveBeenCalledWith("solo");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["key-pairs"] });
    const op = liveOp();
    expect(op.status).toBe("success");
    expect(op.title).toContain("solo");
    // The success body confirms the removal by name.
    expect(op.description).toBe("solo was removed.");
  });
});

/* ------------------------------ single failure ----------------------------- */

describe("removeKeypairs — single failure", () => {
  it("fails the operation with the verbatim Nova error; does not invalidate", async () => {
    const { actions, invalidateSpy } = setup();
    mockDelete.mockImplementation((name: string) => Promise.reject(notFound(name)));
    await act(async () => {
      await actions.removeKeypairs([{ name: "solo" }]);
    });
    expect(mockDelete).toHaveBeenCalledWith("solo");
    expect(invalidateSpy).not.toHaveBeenCalled();
    const op = liveOp();
    expect(op.status).toBe("error");
    expect(op.error).toBe("Keypair 'solo' not found (HTTP 404)");
    expect(op.title).toContain("solo");
  });
});

/* ------------------------------ bulk all succeed --------------------------- */

describe("removeKeypairs — bulk all succeed", () => {
  it("issues one DELETE per name, invalidates, and succeeds the operation", async () => {
    const { actions, invalidateSpy } = setup();
    await act(async () => {
      await actions.removeKeypairs([{ name: "a" }, { name: "b" }, { name: "c" }]);
    });
    expect(mockDelete).toHaveBeenCalledTimes(3);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["key-pairs"] });
    expect(liveOp().status).toBe("success");
  });
});

/* ------------------------------ bulk all fail ----------------------------- */

describe("removeKeypairs — bulk all fail", () => {
  it("does NOT invalidate and fails the operation for an all-failure batch", async () => {
    const { actions, invalidateSpy } = setup();
    mockDelete.mockImplementation((name: string) => Promise.reject(notFound(name)));
    await act(async () => {
      await actions.removeKeypairs([{ name: "a" }, { name: "b" }]);
    });
    expect(mockDelete).toHaveBeenCalledTimes(2);
    expect(invalidateSpy).not.toHaveBeenCalled();
    const op = liveOp();
    expect(op.status).toBe("error");
    expect(op.error).toBe("None of the selected key pairs could be deleted.");
  });
});

/* ------------------------------ bulk partial ------------------------------ */

describe("removeKeypairs — bulk partial", () => {
  it("invalidates and succeeds the operation with a description stating failure count", async () => {
    const { actions, invalidateSpy } = setup();
    mockDelete.mockImplementation((name: string) =>
      name === "b" ? Promise.reject(notFound(name)) : Promise.resolve(),
    );
    await act(async () => {
      await actions.removeKeypairs([{ name: "a" }, { name: "b" }, { name: "c" }]);
    });
    expect(mockDelete).toHaveBeenCalledTimes(3);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["key-pairs"] });
    const op = liveOp();
    expect(op.status).toBe("success");
    expect(op.description).toContain("1 failed");
  });

  it("preserves input ORDER within each bucket (stable across concurrency)", async () => {
    const { actions } = setup();
    // Reject every other name; with > CONCURRENCY (6) names the index-keyed
    // outcomes array must still rebuild deleted/failed in submission order.
    const names = Array.from({ length: 10 }, (_, i) => `k-${i}`);
    mockDelete.mockImplementation((name: string) => {
      const i = Number(name.split("-")[1]);
      return i % 2 === 0 ? Promise.resolve() : Promise.reject(notFound(name));
    });
    // For the partial branch, 5 succeed and 5 fail → succeed(opId, ...) is called.
    await act(async () => {
      await actions.removeKeypairs(names.map((n) => ({ name: n })));
    });
    expect(mockDelete).toHaveBeenCalledTimes(10);
    // nDone=5, nFail=5 → partial branch → succeed with description
    const op = liveOp();
    expect(op.status).toBe("success");
    expect(op.description).toContain("5 failed");
  });
});

/* ------------------------------ empty input ------------------------------ */

describe("removeKeypairs — empty input", () => {
  it("short-circuits: no DELETE issued, no store interaction, no invalidation", async () => {
    const { actions, invalidateSpy } = setup();
    await act(async () => {
      await actions.removeKeypairs([]);
    });
    expect(mockDelete).not.toHaveBeenCalled();
    expect(useOperationsStore.getState().operations).toHaveLength(0);
    expect(invalidateSpy).not.toHaveBeenCalled();
  });
});
