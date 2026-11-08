/**
 * use-database-list-actions.test.ts — unit tests for the `/databases` bulk
 * delete fan-out + Retry + partial success.
 *
 * Trove is MOCKED (no real network). `trackBulkOperation` stays REAL so the
 * fan-out's outcome classification and terminal toast states can be read off
 * the operations store. `parseOpenStackError` stays REAL so the
 * verbatim-fault surfacing is genuinely exercised.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";

vi.mock("@/lib/openstack/trove", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/trove")>();
  return {
    ...actual, // keep the REAL Trove types
    deleteInstance: vi.fn(async () => undefined),
  };
});

import * as trove from "@/lib/openstack/trove";
import { useOperationsStore } from "@/lib/notifications";
import { useDatabaseListActions } from "./use-database-list-actions";

const mockDeleteInstance = vi.mocked(trove.deleteInstance);

/** Trove's single-key-by-fault-class envelope with a representative refusal —
 *  a replica source can't be deleted while replicas still point at it. */
const replicaSource403 = () =>
  new ApiError("forbidden", 403, "auth", JSON.stringify({
    forbidden: {
      message: "Delete of the replica source is not allowed while it has replicas: db-replica-1",
      code: 403,
    },
  }));

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");
  const Wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
  return { Wrapper, invalidateSpy };
}

/** Read the single live operation off the (real) store. */
function liveOp() {
  const ops = useOperationsStore.getState().operations;
  return ops[ops.length - 1];
}

describe("useDatabaseListActions — outcome classification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDeleteInstance.mockResolvedValue(undefined);
    useOperationsStore.getState().clear();
  });

  it("single success → DELETE called once, the op is ACCEPTED, list invalidated", async () => {
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useDatabaseListActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeDatabases([{ id: "db1", name: "prod-db" }]);
    });
    expect(mockDeleteInstance).toHaveBeenCalledTimes(1);
    expect(mockDeleteInstance).toHaveBeenCalledWith("db1");
    // 202 + a long SHUTDOWN/DELETING tail → accepted, never "deleted".
    expect(liveOp().status).toBe("accepted");
    expect(liveOp().title).toContain("prod-db");
    expect(liveOp().title).toContain("is being deleted");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["databases", "list"] });
  });

  it("single failure → op errors with Trove's VERBATIM fault, offers Retry, NO invalidate", async () => {
    mockDeleteInstance.mockRejectedValueOnce(replicaSource403());
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useDatabaseListActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeDatabases([{ id: "db1", name: "prod-db" }]);
    });
    const op = liveOp();
    expect(op.status).toBe("error");
    // VERBATIM fault message from Trove — no "(HTTP 403)" suffix
    expect(op.error).toBe(
      "Delete of the replica source is not allowed while it has replicas: db-replica-1",
    );
    expect(op.action?.label).toBe("Retry");
    // Nothing deleted → no list invalidation
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("bulk all-success → DELETE per id, the op is ACCEPTED", async () => {
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useDatabaseListActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeDatabases([
        { id: "db1", name: "a" },
        { id: "db2", name: "b" },
        { id: "db3", name: "c" },
      ]);
    });
    expect(mockDeleteInstance).toHaveBeenCalledTimes(3);
    expect(liveOp().status).toBe("accepted");
  });

  it("bulk PARTIAL → one refusal does NOT abort the batch; ACCEPTED w/ failed tally + Retry; invalidated (≥1 success)", async () => {
    mockDeleteInstance.mockImplementation(async (id: string) => {
      if (id === "db2") throw replicaSource403();
      return undefined;
    });
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useDatabaseListActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeDatabases([
        { id: "db1", name: "a" },
        { id: "db2", name: "b" },
        { id: "db3", name: "c" },
      ]);
    });
    // Every id was attempted (no abort on the first failure, no client-side
    // pre-gate on status/role).
    expect(mockDeleteInstance).toHaveBeenCalledTimes(3);
    const op = liveOp();
    expect(op.status).toBe("accepted");
    expect(op.description).toContain("1 failed");
    expect(op.description).toContain(
      "Delete of the replica source is not allowed while it has replicas: db-replica-1",
    );
    expect(op.action?.label).toBe("Retry");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["databases", "list"] });
  });

  it("never throws even when every delete rejects", async () => {
    mockDeleteInstance.mockRejectedValue(new Error("boom"));
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useDatabaseListActions(), { wrapper: Wrapper });
    await act(async () => {
      await expect(
        result.current.removeDatabases([{ id: "db1", name: "a" }]),
      ).resolves.toBeUndefined();
    });
  });
});

describe("useDatabaseListActions — Retry re-runs ONLY the failed ids", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDeleteInstance.mockImplementation(async (id: string) => {
      if (id === "db2") throw replicaSource403();
      return undefined;
    });
    useOperationsStore.getState().clear();
  });

  it("the Retry action deletes just the rows that previously failed", async () => {
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useDatabaseListActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeDatabases([
        { id: "db1", name: "a" },
        { id: "db2", name: "b" },
        { id: "db3", name: "c" },
      ]);
    });

    const op = liveOp();
    expect(op.action?.label).toBe("Retry");

    mockDeleteInstance.mockReset();
    mockDeleteInstance.mockResolvedValue(undefined);
    await act(async () => {
      op.action!.onClick();
      await waitFor(() => expect(mockDeleteInstance).toHaveBeenCalled());
    });
    expect(mockDeleteInstance).toHaveBeenCalledTimes(1);
    expect(mockDeleteInstance).toHaveBeenCalledWith("db2");
  });
});
