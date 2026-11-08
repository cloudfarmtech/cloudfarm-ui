/**
 * use-volume-actions.test.ts — unit tests for `submitVolumeAction`'s
 * Revert-to-snapshot mapping, plus `useVolumeActionRouter`'s post-delete
 * redirect + count invalidation.
 *
 * Cinder "revert to snapshot" (mv 3.40+) always targets the volume's LATEST
 * `available` snapshot and requires `snapshot.size === volume.size`, else a
 * 400. `submitVolumeAction` is the single call site that actually fires the
 * live request, so it carries its own size guard as a last-resort safety net
 * — belt-and-braces alongside the UI-level gate in `volume-action-gating.tsx`
 * (which the detail screen's Revert menu item already honors before the user
 * can even open the confirm dialog). Cinder is MOCKED (no real network).
 *
 * Cinder `DELETE /volumes/{id}` is a 202-accepted async op — the
 * volume transitions to `deleting` then disappears. `useTrackedVolumeAction`
 * already polls `GET /volumes/{id}` to a 404 ("gone") before its mutation
 * promise settles. `useVolumeActionRouter` takes an optional `onDeleteSettled`
 * callback fired exactly on THAT terminal success for `delete`/`forcedelete` —
 * the detail client wires it to `router.push("/volumes")` — so the operator is
 * never left on a dead `/volumes/{id}` render.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";

vi.mock("@/lib/openstack/cinder", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/cinder")>();
  return {
    ...actual,
    listSnapshots: vi.fn(),
    revertToSnapshot: vi.fn(async () => undefined),
    deleteVolume: vi.fn(async () => undefined),
    getVolume: vi.fn(),
    listVolumeTransfers: vi.fn(),
    deleteVolumeTransfer: vi.fn(async () => undefined),
    createSnapshot: vi.fn(),
    getSnapshot: vi.fn(),
  };
});

const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

import * as cinder from "@/lib/openstack/cinder";
import { submitVolumeAction, useVolumeActionRouter } from "./use-volume-actions";
import { qk } from "@/lib/query-keys";
import type { VolumeFacts } from "@/app/[type]/_components/volume-actions";

function facts(over: Partial<VolumeFacts> = {}): VolumeFacts {
  return {
    name: "data-prod-01",
    size: 100,
    status: "available",
    attached: false,
    bootable: false,
    hasSnapshots: true,
    attachments: [],
    ...over,
  };
}

function mkSnap(over: Partial<cinder.Snapshot> = {}): cinder.Snapshot {
  return {
    id: "snap-1",
    name: "snap-a",
    status: "available",
    size: 100,
    volume_id: "vol-1",
    description: null,
    created_at: "2026-07-01T00:00:00Z",
    updated_at: "2026-07-01T00:00:00Z",
    metadata: {},
    ...over,
  } as cinder.Snapshot;
}

describe("submitVolumeAction — revert", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reverts to the newest available snapshot when its size matches the volume's current size", async () => {
    vi.mocked(cinder.listSnapshots).mockResolvedValue({
      snapshots: [
        mkSnap({ id: "snap-old", created_at: "2026-06-01T00:00:00Z", size: 100 }),
        mkSnap({ id: "snap-newest", created_at: "2026-07-10T00:00:00Z", size: 100 }),
      ],
    });

    await submitVolumeAction({ key: "revert", volumeId: "vol-1", facts: facts({ size: 100 }), values: {} });

    expect(cinder.revertToSnapshot).toHaveBeenCalledWith("vol-1", "snap-newest");
  });

  it("throws BEFORE calling Cinder when the latest snapshot's size differs from the volume's current size", async () => {
    // e.g. a 100 GiB snapshot, volume since extended to 150 GiB.
    vi.mocked(cinder.listSnapshots).mockResolvedValue({
      snapshots: [mkSnap({ id: "snap-1", size: 100 })],
    });

    await expect(
      submitVolumeAction({ key: "revert", volumeId: "vol-1", facts: facts({ size: 150 }), values: {} }),
    ).rejects.toThrow();
    expect(cinder.revertToSnapshot).not.toHaveBeenCalled();
  });

  it("throws when there is no available snapshot to revert to", async () => {
    vi.mocked(cinder.listSnapshots).mockResolvedValue({
      snapshots: [mkSnap({ status: "creating" })],
    });

    await expect(
      submitVolumeAction({ key: "revert", volumeId: "vol-1", facts: facts(), values: {} }),
    ).rejects.toThrow("This volume has no available snapshot to revert to.");
    expect(cinder.revertToSnapshot).not.toHaveBeenCalled();
  });
});

/* ===========================================================================
 * useVolumeActionRouter — delete redirect + count invalidation
 * ========================================================================= */

function volInput(key: "delete" | "forcedelete" | "detach" = "delete") {
  return {
    key,
    volumeId: "vol-1",
    facts: facts({ name: "data-prod-01" }),
    values: {},
  } as const;
}

function wrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");
  const Wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
  return { Wrapper, invalidateSpy };
}

describe("useVolumeActionRouter — delete redirect + invalidate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pushMock.mockClear();
  });

  it("navigates to /volumes AND invalidates the list + count queries once Cinder confirms the volume is GONE (poll → 404)", async () => {
    vi.mocked(cinder.deleteVolume).mockResolvedValue(undefined);
    vi.mocked(cinder.getVolume).mockRejectedValue(new ApiError("not found", 404, "unknown"));

    const onDeleteSettled = vi.fn();
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useVolumeActionRouter(onDeleteSettled), { wrapper: Wrapper });

    await result.current(volInput("delete"));

    await waitFor(() => expect(onDeleteSettled).toHaveBeenCalledTimes(1));

    expect(cinder.deleteVolume).toHaveBeenCalledWith("vol-1", false);
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: qk.volumes.lists }),
    );
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: qk.overview.sub("volumes", null, null) }),
    );
  });

  it("does NOT redirect when the delete ERRORS (Cinder rejects the accept, or the volume never confirms gone)", async () => {
    vi.mocked(cinder.deleteVolume).mockRejectedValue(new ApiError("volume is busy", 409));

    const onDeleteSettled = vi.fn();
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useVolumeActionRouter(onDeleteSettled), { wrapper: Wrapper });

    await result.current(volInput("delete"));

    // Give the fire-and-forget tracked mutation a tick to settle.
    await waitFor(() => expect(cinder.deleteVolume).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));

    expect(onDeleteSettled).not.toHaveBeenCalled();
    expect(pushMock).not.toHaveBeenCalled();
  });

  it("never fires the delete callback for an unrelated tracked action (e.g. detach)", async () => {
    vi.mocked(cinder.getVolume).mockResolvedValue({
      volume: {
        id: "vol-1",
        status: "available",
        size: 100,
        attachments: [],
      } as unknown as cinder.Volume,
    });

    const onDeleteSettled = vi.fn();
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useVolumeActionRouter(onDeleteSettled), { wrapper: Wrapper });

    await result.current(volInput("detach"));
    await new Promise((r) => setTimeout(r, 0));

    expect(onDeleteSettled).not.toHaveBeenCalled();
  });
});

/* ===========================================================================
 * cancel-transfer — submit mapping + tracked routing
 * ========================================================================= */

describe("submitVolumeAction — cancel-transfer", () => {
  beforeEach(() => vi.clearAllMocks());

  it("cancels via DELETE /volume-transfers/{id} using the transfer id carried on `values`", async () => {
    vi.mocked(cinder.deleteVolumeTransfer).mockResolvedValue(undefined);

    await submitVolumeAction({
      key: "cancel-transfer",
      volumeId: "vol-1",
      facts: facts({ status: "awaiting-transfer" }),
      values: { transferId: "xfer-9" },
    });

    expect(cinder.deleteVolumeTransfer).toHaveBeenCalledWith("xfer-9");
  });

  it("throws (never calls Cinder) when no transfer id is present", async () => {
    await expect(
      submitVolumeAction({
        key: "cancel-transfer",
        volumeId: "vol-1",
        facts: facts({ status: "awaiting-transfer" }),
        values: {},
      }),
    ).rejects.toThrow("No pending transfer to cancel.");
    expect(cinder.deleteVolumeTransfer).not.toHaveBeenCalled();
  });

  it("propagates the Cinder DELETE fault VERBATIM on a 404 (already accepted / gone) — the tracked toast surfaces it", async () => {
    const fault = new ApiError("Volume transfer could not be found.", 404, "unknown");
    vi.mocked(cinder.deleteVolumeTransfer).mockRejectedValue(fault);

    await expect(
      submitVolumeAction({
        key: "cancel-transfer",
        volumeId: "vol-1",
        facts: facts({ status: "awaiting-transfer" }),
        values: { transferId: "xfer-9" },
      }),
    ).rejects.toBe(fault);
  });
});

describe("useVolumeActionRouter — snapshot create invalidates the snapshots list AND the picker", () => {
  beforeEach(() => vi.clearAllMocks());

  it("polls the child snapshot to available, then invalidates volumes + snapshots + the picker", async () => {
    vi.mocked(cinder.createSnapshot).mockResolvedValue({
      snapshot: mkSnap({ id: "snap-new", status: "creating" }),
    });
    vi.mocked(cinder.getSnapshot).mockResolvedValue({
      snapshot: mkSnap({ id: "snap-new", status: "available" }),
    });

    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useVolumeActionRouter(), { wrapper: Wrapper });

    const outcome = await result.current({
      key: "snapshot",
      volumeId: "vol-1",
      facts: facts(),
      values: { name: "nightly" },
    });
    expect(outcome).toEqual({ tracked: true });

    await waitFor(() => expect(cinder.createSnapshot).toHaveBeenCalled());
    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: qk.snapshots.lists }),
      ),
    );
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: qk.volumePicker.all }),
    );
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: qk.volumes.lists }),
    );
  });
});

describe("useVolumeActionRouter — cancel-transfer routes through the TRACKED pipeline", () => {
  beforeEach(() => vi.clearAllMocks());

  it("cancels the transfer, polls the volume back to available, then invalidates the list + detail trees", async () => {
    vi.mocked(cinder.deleteVolumeTransfer).mockResolvedValue(undefined);
    // Poll target: the volume returns from awaiting-transfer → available.
    vi.mocked(cinder.getVolume).mockResolvedValue({
      volume: { id: "vol-1", status: "available", size: 100, attachments: [] } as unknown as cinder.Volume,
    });

    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useVolumeActionRouter(), { wrapper: Wrapper });

    const outcome = await result.current({
      key: "cancel-transfer",
      volumeId: "vol-1",
      facts: facts({ status: "awaiting-transfer" }),
      values: { transferId: "xfer-9" },
    });
    // Tracked actions return `{ tracked: true }` so the confirm closes without
    // its own one-shot toast.
    expect(outcome).toEqual({ tracked: true });

    await waitFor(() => expect(cinder.deleteVolumeTransfer).toHaveBeenCalledWith("xfer-9"));
    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: qk.volumes.lists }),
      ),
    );
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: qk.volumeDetail.all }),
    );
  });
});
