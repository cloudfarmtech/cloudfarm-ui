/**
 * use-snapshot-actions.test.ts — unit tests for the Snapshots WRITE
 * actions (create force-gating · partial-bulk delete fan-out + Retry · the
 * ready/terminal predicates).
 *
 * Cinder is MOCKED (no real network). `trackOperation` is replaced with
 * a capture so the create-body shaping can be exercised without the real
 * poll/toast machinery, while the operations store stays REAL so the delete
 * fan-out's outcome classification can be read off the store state. `formatCinderError`
 * stays REAL so the verbatim-fault surfacing is genuinely exercised.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";

vi.mock("@/lib/openstack/cinder", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/cinder")>();
  return {
    ...actual, // keep the REAL formatCinderError / cinderErrorMessage
    createSnapshot: vi.fn(async () => ({ snapshot: { id: "new-snap" } })),
    getSnapshot: vi.fn(),
    getVolume: vi.fn(),
    createVolumeFromSnapshot: vi.fn(async () => ({ volume: { id: "new-vol" } })),
    deleteSnapshot: vi.fn(async () => undefined),
  };
});

vi.mock("@/lib/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/notifications")>();
  return {
    ...actual, // keep the REAL operations store + copy grammar
    trackOperation: vi.fn(() => ({ id: "op-x", result: Promise.resolve("ok") })),
  };
});

const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

import * as cinder from "@/lib/openstack/cinder";
import { trackOperation, useOperationsStore, type TrackOperationConfig } from "@/lib/notifications";
import { getQueryClient } from "@/lib/query-client";
import { qk } from "@/lib/query-keys";
import {
  startSnapshotCreate,
  useSnapshotActions,
} from "./use-snapshot-actions";

const mockCreateSnapshot = vi.mocked(cinder.createSnapshot);
const mockDeleteSnapshot = vi.mocked(cinder.deleteSnapshot);
const mockTrack = vi.mocked(trackOperation);

/** The dependent-volumes Cinder 400 — surfaced VERBATIM by formatCinderError. */
const dependentVolumes400 = () =>
  new ApiError("bad request", 400, "validation", JSON.stringify({
    badRequest: { message: "Snapshot has dependent volumes.", code: 400 },
  }));

beforeEach(() => {
  vi.clearAllMocks();
  mockCreateSnapshot.mockResolvedValue({ snapshot: { id: "new-snap" } } as never);
  mockDeleteSnapshot.mockResolvedValue(undefined);
  mockTrack.mockReturnValue({ id: "op-x", result: Promise.resolve("ok") } as never);
  useOperationsStore.getState().clear();
});

const fakeRouter = { push: vi.fn() };

/* ===========================================================================
 * startSnapshotCreate — force-only-for-in-use body shaping
 * ========================================================================= */

describe("startSnapshotCreate — force is sent ONLY for an in-use source", () => {
  it("sends `force:true` when the picked volume was in-use (force flag set)", async () => {
    startSnapshotCreate({
      volumeId: "v-inuse",
      sourceName: "db-primary",
      name: "nightly",
      description: "",
      force: true,
    }, fakeRouter);
    const cfg = mockTrack.mock.calls[0][0] as TrackOperationConfig<string>;
    await cfg.run();
    const body = mockCreateSnapshot.mock.calls[0][0] as cinder.CreateSnapshotBody;
    expect(body.snapshot.force).toBe(true);
    expect(body.snapshot.volume_id).toBe("v-inuse");
  });

  it("omits force (no `force:true`) for an available source (force flag false)", async () => {
    startSnapshotCreate({
      volumeId: "v-avail",
      sourceName: "scratch",
      name: "checkpoint",
      description: "why",
      force: false,
    }, fakeRouter);
    const cfg = mockTrack.mock.calls[0][0] as TrackOperationConfig<string>;
    await cfg.run();
    const body = mockCreateSnapshot.mock.calls[0][0] as cinder.CreateSnapshotBody;
    expect(body.snapshot.force).toBeUndefined();
    expect(body.snapshot.name).toBe("checkpoint");
    expect(body.snapshot.description).toBe("why");
  });

  it("trims the name and collapses a blank name/description to undefined", async () => {
    startSnapshotCreate({
      volumeId: "v1",
      sourceName: "web-data",
      name: "  spaced  ",
      description: "   ",
      force: false,
    }, fakeRouter);
    const cfg = mockTrack.mock.calls[0][0] as TrackOperationConfig<string>;
    await cfg.run();
    const body = mockCreateSnapshot.mock.calls[0][0] as cinder.CreateSnapshotBody;
    expect(body.snapshot.name).toBe("spaced");
    expect(body.snapshot.description).toBeUndefined();
  });

  // The toast announces `<source>-snap`; the payload must carry the SAME string,
  // or the user is told a name and then finds an unnamed row in the list.
  it("sends the derived `<source>-snap` name when the field is blank, matching the toast", async () => {
    startSnapshotCreate({
      volumeId: "v1",
      sourceName: "web-data",
      name: "   ",
      description: "",
      force: false,
    }, fakeRouter);
    const cfg = mockTrack.mock.calls[0][0] as TrackOperationConfig<string>;
    await cfg.run();
    const body = mockCreateSnapshot.mock.calls[0][0] as cinder.CreateSnapshotBody;
    expect(body.snapshot.name).toBe("web-data-snap");
    expect(cfg.resource?.name).toBe("web-data-snap");
  });

  it("carries a collection deep-link action (list-only resource — no per-id snapshot route)", () => {
    startSnapshotCreate({
      volumeId: "v1", sourceName: "web-data", name: "nightly", description: "", force: false,
    }, fakeRouter);
    const cfg = mockTrack.mock.calls[0][0] as TrackOperationConfig<string>;
    expect(cfg.successAction).toEqual({ label: "Open snapshots", onClick: expect.any(Function) });
    (cfg.successAction as { onClick: () => void }).onClick();
    expect(fakeRouter.push).toHaveBeenCalledWith("/volume-snapshots");
  });

  it("wraps the create-error fault in the standard create-error framing (curly apostrophe)", async () => {
    startSnapshotCreate({
      volumeId: "v1", sourceName: "web-data", name: "nightly", description: "", force: false,
    }, fakeRouter);
    const cfg = mockTrack.mock.calls[0][0] as TrackOperationConfig<string>;
    const msg = typeof cfg.errorMessage === "function" ? cfg.errorMessage(new Error("Quota exceeded.")) : cfg.errorMessage;
    expect(msg).toBe("We couldn’t create the volume snapshot. Quota exceeded.");
  });
});

/* ===========================================================================
 * startSnapshotCreate — onSuccess invalidates both the list AND the picker
 * ========================================================================= */

describe("startSnapshotCreate — onSuccess invalidation", () => {
  it("invalidates the snapshots list AND the Volume-create snapshot picker cache", async () => {
    const client = getQueryClient();
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");
    startSnapshotCreate({
      volumeId: "v1",
      sourceName: "web-data",
      name: "checkpoint",
      description: "",
      force: false,
    }, fakeRouter);
    const cfg = mockTrack.mock.calls[0][0] as TrackOperationConfig<string>;
    await cfg.run();
    cfg.onSuccess?.("new-snap");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: qk.snapshots.lists });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: qk.volumePicker.all });
  });
});

/* ===========================================================================
 * removeSnapshots — partial-bulk delete fan-out + Retry
 * ========================================================================= */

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

describe("removeSnapshots — outcome classification", () => {
  it("empty target list is a no-op (never starts an op, never calls Cinder)", async () => {
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useSnapshotActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeSnapshots([]);
    });
    expect(mockDeleteSnapshot).not.toHaveBeenCalled();
    expect(useOperationsStore.getState().operations).toHaveLength(0);
  });

  it("single success → DELETE called once, the op is ACCEPTED, list invalidated", async () => {
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useSnapshotActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeSnapshots([{ id: "s1", name: "snap-1" }]);
    });
    expect(mockDeleteSnapshot).toHaveBeenCalledTimes(1);
    expect(mockDeleteSnapshot).toHaveBeenCalledWith("s1");
    expect(liveOp().status).toBe("accepted");
    // Cinder accepts the DELETE while the snapshot is still `deleting`, so the
    // terminal toast reports acceptance and carries no past-tense body.
    expect(liveOp().title).toBe("Volume Snapshot “snap-1” is being deleted");
    expect(liveOp().description).toBeUndefined();
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["snapshots", "list"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: qk.volumePicker.all });
  });

  it("single failure → op errors with Cinder's VERBATIM 400, offers Retry, NO invalidate", async () => {
    mockDeleteSnapshot.mockRejectedValueOnce(dependentVolumes400());
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useSnapshotActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeSnapshots([{ id: "s1", name: "snap-1" }]);
    });
    const op = liveOp();
    expect(op.status).toBe("error");
    expect(op.error).toBe("Snapshot has dependent volumes. (HTTP 400)");
    expect(op.action?.label).toBe("Retry");
    // Nothing deleted → no list invalidation.
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("bulk all-success → DELETE per id, the op is ACCEPTED", async () => {
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useSnapshotActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeSnapshots([
        { id: "s1", name: "a" },
        { id: "s2", name: "b" },
        { id: "s3", name: "c" },
      ]);
    });
    expect(mockDeleteSnapshot).toHaveBeenCalledTimes(3);
    expect(liveOp().status).toBe("accepted");
  });

  it("bulk all-fail → op errors, Retry offered, NO invalidate", async () => {
    mockDeleteSnapshot.mockRejectedValue(dependentVolumes400());
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useSnapshotActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeSnapshots([
        { id: "s1", name: "a" },
        { id: "s2", name: "b" },
      ]);
    });
    const op = liveOp();
    expect(op.status).toBe("error");
    expect(op.action?.label).toBe("Retry");
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("bulk PARTIAL → one failure does NOT abort the batch; the op is ACCEPTED with the failed tally; invalidated (≥1 success)", async () => {
    // s2 fails, s1 + s3 succeed — the failure must not short-circuit the rest.
    mockDeleteSnapshot.mockImplementation(async (id: string) => {
      if (id === "s2") throw dependentVolumes400();
      return undefined;
    });
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useSnapshotActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeSnapshots([
        { id: "s1", name: "a" },
        { id: "s2", name: "b" },
        { id: "s3", name: "c" },
      ]);
    });
    // Every id was attempted (no abort on the first failure).
    expect(mockDeleteSnapshot).toHaveBeenCalledTimes(3);
    const op = liveOp();
    // Partial is reported as accepted-with-caveat (some taken) + Retry.
    expect(op.status).toBe("accepted");
    expect(op.description).toContain("1 failed");
    expect(op.description).toContain("Snapshot has dependent volumes. (HTTP 400)");
    expect(op.action?.label).toBe("Retry");
    // ≥1 success → the list IS invalidated so the deleted rows drop.
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["snapshots", "list"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: qk.volumePicker.all });
  });

  it("never throws even when every delete rejects", async () => {
    mockDeleteSnapshot.mockRejectedValue(new Error("boom"));
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useSnapshotActions(), { wrapper: Wrapper });
    await act(async () => {
      await expect(
        result.current.removeSnapshots([{ id: "s1", name: "a" }]),
      ).resolves.toBeUndefined();
    });
  });
});

describe("removeSnapshots — Retry re-runs ONLY the failed ids", () => {
  it("the Retry action deletes just the rows that previously failed", async () => {
    mockDeleteSnapshot.mockImplementation(async (id: string) => {
      if (id === "s2") throw dependentVolumes400();
      return undefined;
    });
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useSnapshotActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeSnapshots([
        { id: "s1", name: "a" },
        { id: "s2", name: "b" },
        { id: "s3", name: "c" },
      ]);
    });

    const op = liveOp();
    expect(op.action?.label).toBe("Retry");

    // Now let the retry succeed and fire ONLY the previously-failed id.
    mockDeleteSnapshot.mockReset();
    mockDeleteSnapshot.mockResolvedValue(undefined);
    await act(async () => {
      op.action!.onClick();
      await waitFor(() => expect(mockDeleteSnapshot).toHaveBeenCalled());
    });
    expect(mockDeleteSnapshot).toHaveBeenCalledTimes(1);
    expect(mockDeleteSnapshot).toHaveBeenCalledWith("s2");
  });
});
