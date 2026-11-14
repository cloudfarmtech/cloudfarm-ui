/**
 * use-instance-snapshot-actions.test.ts — how a failed compound delete reads.
 *
 * The compound helper is MOCKED; the operations store and the shared error
 * formatter stay REAL, so the failure text is the genuine one an operator sees.
 * A Cinder 5xx or a Glance fault arrives as a raw `ApiError` and must read as
 * that service's own words with its code — never as another service's error.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";

vi.mock("@/lib/openstack/instance-snapshot", () => ({
  deleteInstanceSnapshotCompound: vi.fn(),
}));

import { deleteInstanceSnapshotCompound } from "@/lib/openstack/instance-snapshot";
import { useOperationsStore } from "@/lib/notifications";
import type { InstanceSnapshotRow } from "@/app/[type]/_components/instance-snapshot-config";
import { useInstanceSnapshotActions } from "./use-instance-snapshot-actions";

const mockCompound = vi.mocked(deleteInstanceSnapshotCompound);

function wrapper({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return React.createElement(QueryClientProvider, { client: qc }, children);
}

const row = {
  id: "img-1",
  name: "snap-1",
  backing: [{ id: "vs-1", missing: false }],
} as unknown as InstanceSnapshotRow;

async function deleteOneRow() {
  const { result } = renderHook(() => useInstanceSnapshotActions(), { wrapper });
  let results: Awaited<ReturnType<typeof result.current.runDelete>> = [];
  await act(async () => {
    results = await result.current.runDelete([row]);
  });
  const ops = useOperationsStore.getState().operations;
  return { result: results[0], op: ops[ops.length - 1] };
}

beforeEach(() => {
  vi.clearAllMocks();
  useOperationsStore.getState().clear();
});

describe("runDelete — failure text", () => {
  it("shows a Cinder 5xx in Cinder's own words with its code", async () => {
    mockCompound.mockRejectedValueOnce(
      new ApiError(
        "Request failed (500).",
        500,
        "unknown",
        JSON.stringify({ computeFault: { message: "The server has either erred or is incapable.", code: 500 } }),
      ),
    );
    const { result, op } = await deleteOneRow();
    expect(result.outcome).toBe("failed");
    expect(result.detail).toBe("The server has either erred or is incapable. (HTTP 500)");
    expect(op.error).toBe("The server has either erred or is incapable. (HTTP 500)");
    expect(op.error).not.toMatch(/image service/i);
  });

  // A webob page already opens with its status, so the code is not repeated.
  it("shows a Glance 409 HTML page verbatim, its status once", async () => {
    mockCompound.mockRejectedValueOnce(
      new ApiError(
        "Request failed (409).",
        409,
        "unknown",
        "<html><head><title>409 Conflict</title></head><body><h1>409 Conflict</h1>Image img-1 is in use.</body></html>",
      ),
    );
    const { result } = await deleteOneRow();
    expect(result.detail).toBe("409 Conflict Image img-1 is in use.");
  });

  it("shows a Glance flat JSON fault with its code", async () => {
    mockCompound.mockRejectedValueOnce(
      new ApiError("Request failed (409).", 409, "unknown", JSON.stringify({ message: "Image img-1 is in use." })),
    );
    const { result } = await deleteOneRow();
    expect(result.detail).toBe("Image img-1 is in use. (HTTP 409)");
  });

  it("passes a pre-formatted Cinder abort through untouched", async () => {
    mockCompound.mockRejectedValueOnce(new Error("Snapshot is busy. (HTTP 400)"));
    const { result } = await deleteOneRow();
    expect(result.detail).toBe("Snapshot is busy. (HTTP 400)");
  });
});
