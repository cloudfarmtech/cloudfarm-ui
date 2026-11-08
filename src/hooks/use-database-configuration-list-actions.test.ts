/**
 * use-database-configuration-list-actions.test.ts — unit tests for the
 * Configuration Groups bulk delete fan-out + Retry + partial success.
 *
 * Trove is MOCKED (no real network). `trackBulkOperation` stays REAL
 * so the delete fan-out's outcome classification and terminal toast states can
 * be read off the operations store. `parseOpenStackError` stays REAL so the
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
    deleteConfiguration: vi.fn(async () => undefined),
  };
});

import * as trove from "@/lib/openstack/trove";
import { useOperationsStore } from "@/lib/notifications";
import { useDatabaseConfigurationListActions } from "./use-database-configuration-list-actions";

const mockDeleteConfiguration = vi.mocked(trove.deleteConfiguration);

/** Trove's single-key-by-fault-class envelope with the still-attached 400. */
const stillAttached400 = () =>
  new ApiError("bad request", 400, "validation", JSON.stringify({
    badRequest: {
      message: "Configuration group is still attached to databases: db-prod, db-staging",
      code: 400,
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

describe("useDatabaseConfigurationListActions — outcome classification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDeleteConfiguration.mockResolvedValue(undefined);
    useOperationsStore.getState().clear();
  });

  it("single success → DELETE called once, the op is ACCEPTED, list invalidated", async () => {
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useDatabaseConfigurationListActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeConfigurations([{ id: "cfg1", name: "prod-config" }]);
    });
    expect(mockDeleteConfiguration).toHaveBeenCalledTimes(1);
    expect(mockDeleteConfiguration).toHaveBeenCalledWith("cfg1");
    expect(liveOp().status).toBe("accepted");
    // Terminal state: "is being deleted"
    expect(liveOp().title).toContain("prod-config");
    expect(liveOp().title).toContain("is being deleted");
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["databases", "configurations"],
    });
  });

  it("single failure → op errors with Trove's VERBATIM 400, offers Retry, NO invalidate", async () => {
    mockDeleteConfiguration.mockRejectedValueOnce(stillAttached400());
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useDatabaseConfigurationListActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeConfigurations([{ id: "cfg1", name: "prod-config" }]);
    });
    const op = liveOp();
    expect(op.status).toBe("error");
    // VERBATIM fault message from Trove — no "(HTTP 400)" suffix
    expect(op.error).toBe("Configuration group is still attached to databases: db-prod, db-staging");
    expect(op.action?.label).toBe("Retry");
    // Nothing deleted → no list invalidation
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("bulk all-success → DELETE per id, the op is ACCEPTED", async () => {
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useDatabaseConfigurationListActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeConfigurations([
        { id: "cfg1", name: "a" },
        { id: "cfg2", name: "b" },
        { id: "cfg3", name: "c" },
      ]);
    });
    expect(mockDeleteConfiguration).toHaveBeenCalledTimes(3);
    expect(liveOp().status).toBe("accepted");
  });

  it("bulk PARTIAL → one failure does NOT abort the batch; the op is ACCEPTED w/ failed tally + Retry scoped to failed subset; invalidated (≥1 success)", async () => {
    mockDeleteConfiguration.mockImplementation(async (id: string) => {
      if (id === "cfg2") throw stillAttached400();
      return undefined;
    });
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useDatabaseConfigurationListActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeConfigurations([
        { id: "cfg1", name: "a" },
        { id: "cfg2", name: "b" },
        { id: "cfg3", name: "c" },
      ]);
    });
    // Every id was attempted (no abort on the first failure).
    expect(mockDeleteConfiguration).toHaveBeenCalledTimes(3);
    const op = liveOp();
    // Partial is reported as accepted-with-caveat (2 taken, 1 failed) + Retry.
    expect(op.status).toBe("accepted");
    expect(op.description).toContain("1 failed");
    // VERBATIM fault in the description — no HTTP status suffix
    expect(op.description).toContain("Configuration group is still attached to databases: db-prod, db-staging");
    expect(op.action?.label).toBe("Retry");
    // ≥1 success → the list IS invalidated so the deleted rows drop.
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["databases", "configurations"],
    });
  });

  it("never throws even when every delete rejects", async () => {
    mockDeleteConfiguration.mockRejectedValue(new Error("boom"));
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useDatabaseConfigurationListActions(), { wrapper: Wrapper });
    await act(async () => {
      await expect(
        result.current.removeConfigurations([{ id: "cfg1", name: "a" }]),
      ).resolves.toBeUndefined();
    });
  });
});

describe("useDatabaseConfigurationListActions — Retry re-runs ONLY the failed ids", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDeleteConfiguration.mockImplementation(async (id: string) => {
      if (id === "cfg2") throw stillAttached400();
      return undefined;
    });
    useOperationsStore.getState().clear();
  });

  it("the Retry action deletes just the rows that previously failed", async () => {
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useDatabaseConfigurationListActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeConfigurations([
        { id: "cfg1", name: "a" },
        { id: "cfg2", name: "b" },
        { id: "cfg3", name: "c" },
      ]);
    });

    const op = liveOp();
    expect(op.action?.label).toBe("Retry");

    // Now let the retry succeed and fire ONLY the previously-failed id.
    mockDeleteConfiguration.mockReset();
    mockDeleteConfiguration.mockResolvedValue(undefined);
    await act(async () => {
      op.action!.onClick();
      await waitFor(() => expect(mockDeleteConfiguration).toHaveBeenCalled());
    });
    expect(mockDeleteConfiguration).toHaveBeenCalledTimes(1);
    expect(mockDeleteConfiguration).toHaveBeenCalledWith("cfg2");
  });
});
