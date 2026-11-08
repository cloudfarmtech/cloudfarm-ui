/**
 * use-k8s-list-actions.test.ts — unit tests for the Kubernetes
 * clusters BULK DELETE action (partial success fan-out + Retry · the
 * terminal predicates).
 *
 * Magnum is MOCKED (no real network). `trackBulkOperation` is left
 * REAL so the delete fan-out's outcome classification can be read off the
 * operations store state. `parseOpenStackError` stays REAL so the verbatim-fault
 * surfacing is genuinely exercised. Mirrors `use-backup-actions.test.ts`.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";

vi.mock("@/lib/openstack/magnum", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/magnum")>();
  return {
    ...actual,
    deleteCluster: vi.fn(async () => undefined),
  };
});

import * as magnum from "@/lib/openstack/magnum";
import { useOperationsStore } from "@/lib/notifications";
import { useK8sListActions } from "./use-k8s-list-actions";

const mockDeleteCluster = vi.mocked(magnum.deleteCluster);

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");
  const Wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
  return { Wrapper, invalidateSpy };
}

/** A realistic Magnum error with the Pecan envelope. */
const magnumConflict409 = () =>
  new ApiError("Cluster is already being deleted.", 409, "unknown", JSON.stringify({
    errors: [
      {
        title: "Conflict",
        detail: "Cluster is already being deleted.",
        status: 409,
        code: "client",
        request_id: "req-123",
        links: [],
      },
    ],
  }));

/** Read the single live operation off the (real) store. */
function liveOp() {
  const ops = useOperationsStore.getState().operations;
  return ops[ops.length - 1];
}

describe("useK8sListActions — removeClusters", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDeleteCluster.mockResolvedValue(undefined);
    useOperationsStore.getState().clear();
  });

  it("bulk all-success → DELETE per id, the op is ACCEPTED with bulk title", async () => {
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useK8sListActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeClusters([
        { id: "c1", name: "prod" },
        { id: "c2", name: "staging" },
        { id: "c3", name: "dev" },
      ]);
    });
    expect(mockDeleteCluster).toHaveBeenCalledTimes(3);
    const op = liveOp();
    expect(op.status).toBe("accepted");
    expect(op.title).toContain("3 Kubernetes Clusters");
  });

  it("bulk PARTIAL → one failure does NOT abort the batch; the op is ACCEPTED w/ failed tally; invalidated (≥1 success)", async () => {
    mockDeleteCluster.mockImplementation(async (id: string) => {
      if (id === "c2") throw magnumConflict409();
      return undefined;
    });
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useK8sListActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeClusters([
        { id: "c1", name: "prod" },
        { id: "c2", name: "staging" },
        { id: "c3", name: "dev" },
      ]);
    });
    // Every id was attempted (no abort on the first failure).
    expect(mockDeleteCluster).toHaveBeenCalledTimes(3);
    const op = liveOp();
    // Partial is reported as accepted-with-caveat (some taken) + Retry.
    expect(op.status).toBe("accepted");
    expect(op.description).toContain("1 failed");
    expect(op.description).toContain("Cluster is already being deleted.");
    expect(op.action?.label).toBe("Retry");
    // ≥1 success → the list IS invalidated so the deleted rows drop.
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["k8s", "list"] });
  });

  it("single target, success → terminal title equals beingDeletedTitle('k8s', name)", async () => {
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useK8sListActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeClusters([{ id: "c1", name: "prod" }]);
    });
    expect(mockDeleteCluster).toHaveBeenCalledTimes(1);
    expect(mockDeleteCluster).toHaveBeenCalledWith("c1");
    const op = liveOp();
    expect(op.status).toBe("accepted");
    expect(op.title).toContain("prod");
    expect(op.title).toContain("is being deleted");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["k8s", "list"] });
  });

  it("single target, failure → terminal is status: 'error', message equals verbatim parsed fault", async () => {
    mockDeleteCluster.mockRejectedValueOnce(magnumConflict409());
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useK8sListActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeClusters([{ id: "c1", name: "prod" }]);
    });
    const op = liveOp();
    expect(op.status).toBe("error");
    expect(op.error).toBe("Cluster is already being deleted.");
    expect(op.action?.label).toBe("Retry");
    // Nothing deleted → no list invalidation (the row stays).
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("bulk PARTIAL — Retry re-runs ONLY the failed ids", async () => {
    mockDeleteCluster.mockImplementation(async (id: string) => {
      if (id === "c2") throw magnumConflict409();
      return undefined;
    });
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useK8sListActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeClusters([
        { id: "c1", name: "prod" },
        { id: "c2", name: "staging" },
        { id: "c3", name: "dev" },
      ]);
    });

    const op = liveOp();
    expect(op.action?.label).toBe("Retry");

    // Now let the retry succeed and fire ONLY the previously-failed id.
    mockDeleteCluster.mockReset();
    mockDeleteCluster.mockResolvedValue(undefined);
    await act(async () => {
      op.action!.onClick();
      await waitFor(() => expect(mockDeleteCluster).toHaveBeenCalled());
    });
    expect(mockDeleteCluster).toHaveBeenCalledTimes(1);
    expect(mockDeleteCluster).toHaveBeenCalledWith("c2");
  });
});
