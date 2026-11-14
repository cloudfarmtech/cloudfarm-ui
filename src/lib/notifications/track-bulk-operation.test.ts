/**
 * @vitest-environment node
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import type { TrackStore } from "./track-operation";
import { trackBulkOperation } from "./track-bulk-operation";
import { useOperationsStore } from "./operations-store";

function makeStore() {
  const calls: string[] = [];
  let n = 0;
  const store: TrackStore & {
    calls: string[];
    succeeded: { patch?: Record<string, unknown> }[];
    accepted: { patch?: Record<string, unknown> }[];
    failed: { message: string; patch?: Record<string, unknown> }[];
  } = {
    calls, succeeded: [], accepted: [], failed: [],
    start: vi.fn(() => (calls.push("start"), `op-${++n}`)),
    setProcessing: vi.fn(() => void calls.push("setProcessing")),
    setProgress: () => {},
    succeed: vi.fn((_id, patch) => void (calls.push("succeed"), store.succeeded.push({ patch }))),
    accept: vi.fn((_id, patch) => void (calls.push("accept"), store.accepted.push({ patch }))),
    warn: vi.fn(() => void calls.push("warn")),
    fail: vi.fn((_id, message, patch) => void (calls.push("fail"), store.failed.push({ message, patch }))),
  };
  return store;
}

describe("trackBulkOperation", () => {
  it("start → setProcessing → afterRun → succeed, resolving with the run result", async () => {
    const store = makeStore();
    const afterRun = vi.fn();
    const out = await trackBulkOperation(
      {
        title: "Deleting 2 Volumes",
        run: async () => [{ ok: true }, { ok: true }],
        afterRun,
        resolve: (rs) => ({ status: "success", title: `Deleted ${rs.length} Volumes` }),
      },
      store,
    );
    expect(out).toEqual([{ ok: true }, { ok: true }]);
    expect(store.calls).toEqual(["start", "setProcessing", "succeed"]);
    expect(afterRun).toHaveBeenCalledWith([{ ok: true }, { ok: true }]);
    expect(store.succeeded[0].patch).toMatchObject({ title: "Deleted 2 Volumes" });
  });

  it("resolve → error routes to fail with message + title", async () => {
    const store = makeStore();
    await trackBulkOperation(
      {
        title: "Deleting 2 Volumes",
        run: async () => [{ ok: false }],
        resolve: () => ({ status: "error", message: "None could be deleted.", title: "Failed to delete 2 Volumes" }),
      },
      store,
    );
    expect(store.calls).toEqual(["start", "setProcessing", "fail"]);
    expect(store.failed[0].message).toBe("None could be deleted.");
    expect(store.failed[0].patch).toMatchObject({ title: "Failed to delete 2 Volumes" });
  });

  it("a thrown run() fails the op via the parsed fault and rethrows", async () => {
    const store = makeStore();
    await expect(
      trackBulkOperation(
        { title: "x", run: async () => { throw new Error("boom"); }, resolve: () => ({ status: "success" }) },
        store,
      ),
    ).rejects.toThrow("boom");
    expect(store.calls).toEqual(["start", "setProcessing", "fail"]);
    expect(store.failed[0].message).toBe("boom");
  });

  it("a thrown run() carries the fault code and the caller's error title", async () => {
    const store = makeStore();
    const body = JSON.stringify({ error: { message: "Container is locked." } });
    await expect(
      trackBulkOperation(
        {
          title: "Deleting 500 Objects",
          errorTitle: "Failed to delete 500 Objects",
          run: async () => {
            throw new ApiError("Request failed (409).", 409, "unknown", body);
          },
          resolve: () => ({ status: "success" }),
        },
        store,
      ),
    ).rejects.toThrow();
    expect(store.failed[0].patch).toEqual({ title: "Failed to delete 500 Objects", errorCode: 409 });
  });

  it("a throwing afterRun is swallowed: the batch still settles", async () => {
    const store = makeStore();
    await trackBulkOperation(
      {
        title: "Deleting 2 Volumes",
        run: async () => 2,
        afterRun: () => {
          throw new Error("refresh failed");
        },
        resolve: () => ({ status: "success", title: "Deleted 2 Volumes" }),
      },
      store,
    );
    expect(store.calls).toEqual(["start", "setProcessing", "succeed"]);
  });

  it("a throwing resolve fails the op instead of leaving it in flight, and rethrows", async () => {
    const store = makeStore();
    await expect(
      trackBulkOperation(
        {
          title: "Deleting 2 Volumes",
          run: async () => 2,
          resolve: () => {
            throw new Error("bad result shape");
          },
        },
        store,
      ),
    ).rejects.toThrow("bad result shape");
    expect(store.calls).toEqual(["start", "setProcessing", "fail"]);
    expect(store.failed[0].message).toBe("bad result shape");
  });

  it("resolve → error with an action forwards it onto the fail patch (Retry, mirroring snapshot/backup all-fail)", async () => {
    const store = makeStore();
    const retry = { label: "Retry", onClick: vi.fn() };
    await trackBulkOperation(
      {
        title: "Deleting 2 Snapshots",
        run: async () => [{ ok: false }, { ok: false }],
        resolve: () => ({
          status: "error",
          message: "None could be deleted.",
          title: "Failed to delete 2 Snapshots",
          action: retry,
        }),
      },
      store,
    );
    expect(store.calls).toEqual(["start", "setProcessing", "fail"]);
    expect(store.failed[0].patch).toMatchObject({
      title: "Failed to delete 2 Snapshots",
      action: retry,
    });
  });
});

describe("trackBulkOperation — real useOperationsStore", () => {
  afterEach(() => {
    useOperationsStore.getState().clear();
  });

  it("a resolved error terminal lands as a real Operation with status, title, and action", async () => {
    const retry = { label: "Retry", onClick: vi.fn() };
    await trackBulkOperation({
      title: "Deleting 2 Volumes",
      run: async () => [{ ok: false }, { ok: false }],
      resolve: () => ({
        status: "error",
        message: "None could be deleted.",
        title: "Failed to delete 2 Volumes",
        action: retry,
      }),
    });

    const ops = useOperationsStore.getState().operations;
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      status: "error",
      title: "Failed to delete 2 Volumes",
      error: "None could be deleted.",
      action: retry,
    });
  });

  it("a resolved success terminal lands as a real Operation with status, title, and action", async () => {
    const viewLink = { label: "View", onClick: vi.fn() };
    const out = await trackBulkOperation({
      title: "Deleting 2 Volumes",
      run: async () => [{ ok: true }, { ok: true }],
      resolve: (rs) => ({
        status: "success",
        title: `Deleted ${rs.length} Volumes`,
        action: viewLink,
      }),
    });

    expect(out).toEqual([{ ok: true }, { ok: true }]);
    const ops = useOperationsStore.getState().operations;
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      status: "success",
      title: "Deleted 2 Volumes",
      action: viewLink,
    });
  });
});
