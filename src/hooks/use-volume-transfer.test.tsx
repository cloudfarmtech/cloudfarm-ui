/**
 * use-volume-transfer.test.tsx — unit tests for `useVolumeTransfer`.
 * `GET /volume-transfers/detail` carries no server-side `volume_id` filter, so
 * the hook matches `volume_id === <this volume>` client-side (expect at most
 * one), and it is gated on `awaiting-transfer` so it never fires for a volume
 * with no transfer pending. Cinder + scope are MOCKED.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as React from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// A resolved, non-null scope so the query's `enabled` gate can pass.
vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: "proj-1", region: "reg-1" }),
}));

vi.mock("@/lib/openstack/cinder", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/cinder")>();
  return { ...actual, listVolumeTransfers: vi.fn() };
});

import * as cinder from "@/lib/openstack/cinder";
import { useVolumeTransfer } from "./use-volume-actions";

function mkTransfer(over: Partial<cinder.Transfer> = {}): cinder.Transfer {
  return {
    id: "xfer-1",
    name: "data-disk-transfer",
    volume_id: "vol-1",
    created_at: "2026-07-21T16:02:00Z",
    ...over,
  };
}

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function QueryWrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client }, children);
  }
  return QueryWrapper;
}

beforeEach(() => vi.clearAllMocks());

describe("useVolumeTransfer", () => {
  it("matches the transfer for THIS volume client-side, ignoring transfers for other volumes", async () => {
    vi.mocked(cinder.listVolumeTransfers).mockResolvedValue({
      transfers: [
        mkTransfer({ id: "xfer-other", volume_id: "vol-999" }),
        mkTransfer({ id: "xfer-mine", volume_id: "vol-1", name: "mine" }),
      ],
    });

    const { result } = renderHook(() => useVolumeTransfer("vol-1", "awaiting-transfer"), {
      wrapper: wrapper(),
    });

    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current.transfer?.id).toBe("xfer-mine");
    expect(result.current.transfer?.name).toBe("mine");
  });

  it("resolves to a null transfer + ready when the list has no entry for this volume (race → resolved/empty)", async () => {
    vi.mocked(cinder.listVolumeTransfers).mockResolvedValue({
      transfers: [mkTransfer({ id: "xfer-other", volume_id: "vol-999" })],
    });

    const { result } = renderHook(() => useVolumeTransfer("vol-1", "awaiting-transfer"), {
      wrapper: wrapper(),
    });

    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current.transfer).toBeNull();
  });

  it("does NOT fire the list read when the volume is not awaiting-transfer (gated)", async () => {
    const { result } = renderHook(() => useVolumeTransfer("vol-1", "available"), {
      wrapper: wrapper(),
    });

    // Give any (wrongly-)enabled query a tick to fire.
    await new Promise((r) => setTimeout(r, 0));

    expect(cinder.listVolumeTransfers).not.toHaveBeenCalled();
    expect(result.current.state).toBe("ready");
    expect(result.current.transfer).toBeNull();
  });

  it("surfaces an error state when the transfer list read fails (drives the section's friendly retry)", async () => {
    vi.mocked(cinder.listVolumeTransfers).mockRejectedValue(new Error("boom"));

    const { result } = renderHook(() => useVolumeTransfer("vol-1", "awaiting-transfer"), {
      wrapper: wrapper(),
    });

    await waitFor(() => expect(result.current.state).toBe("error"));
    expect(result.current.transfer).toBeNull();
  });
});
