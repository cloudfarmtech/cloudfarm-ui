/**
 * use-backup-actions.test.ts — unit tests for the Volume Backups WRITE
 * actions (create auto-Force + incremental body shaping · restore new/existing
 * mode mapping · partial-bulk delete fan-out + Retry · the ready/terminal
 * predicates).
 *
 * Cinder is MOCKED (no real network). `trackOperation` is replaced with a
 * capture so the create/restore body shaping can be exercised without the real
 * poll/toast machinery, while the operations store stays REAL so the delete
 * fan-out's outcome classification can be read off the store state. `formatCinderError`
 * stays REAL so the verbatim-fault surfacing is genuinely exercised. Mirrors
 * `use-snapshot-actions.test.ts`.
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
    createBackup: vi.fn(async () => ({ backup: { id: "new-bk" } })),
    getBackup: vi.fn(),
    getVolume: vi.fn(),
    restoreBackup: vi.fn(async () => ({ restore: { backup_id: "bk1", volume_id: "new-vol" } })),
    updateBackup: vi.fn(async () => ({ backup: { id: "bk1" } })),
    deleteBackup: vi.fn(async () => undefined),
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
import {
  startBackupCreate,
  startBackupRestore,
  useBackupActions,
} from "./use-backup-actions";

const mockCreateBackup = vi.mocked(cinder.createBackup);
const mockRestoreBackup = vi.mocked(cinder.restoreBackup);
const mockDeleteBackup = vi.mocked(cinder.deleteBackup);
const mockTrack = vi.mocked(trackOperation);

/** The dependent-backups Cinder 400 — surfaced VERBATIM by formatCinderError. */
const dependentBackups400 = () =>
  new ApiError("bad request", 400, "validation", JSON.stringify({
    badRequest: { message: "Invalid backup: Incremental backups exist for this backup.", code: 400 },
  }));

beforeEach(() => {
  vi.clearAllMocks();
  mockCreateBackup.mockResolvedValue({ backup: { id: "new-bk" } } as never);
  mockRestoreBackup.mockResolvedValue({ restore: { backup_id: "bk1", volume_id: "new-vol" } } as never);
  mockDeleteBackup.mockResolvedValue(undefined);
  mockTrack.mockReturnValue({ id: "op-x", result: Promise.resolve("ok") } as never);
  useOperationsStore.getState().clear();
});

const fakeRouter = { push: vi.fn() };

/* ===========================================================================
 * startBackupCreate — auto-Force (in-use only) + incremental body shaping
 * ========================================================================= */

describe("startBackupCreate — force is sent ONLY for an in-use source", () => {
  it("sends `force:true` when the dialog flagged an in-use source", async () => {
    startBackupCreate({
      volumeId: "v-inuse",
      sourceName: "db-primary",
      name: "nightly",
      description: "",
      force: true,
      incremental: false,
    }, fakeRouter);
    const cfg = mockTrack.mock.calls[0][0] as TrackOperationConfig<string>;
    await cfg.run();
    const body = mockCreateBackup.mock.calls[0][0] as cinder.CreateBackupBody;
    expect(body.backup.force).toBe(true);
    expect(body.backup.volume_id).toBe("v-inuse");
  });

  it("omits force (undefined) for an available source", async () => {
    startBackupCreate({
      volumeId: "v-avail",
      sourceName: "scratch",
      name: "checkpoint",
      description: "why",
      force: false,
      incremental: false,
    }, fakeRouter);
    const cfg = mockTrack.mock.calls[0][0] as TrackOperationConfig<string>;
    await cfg.run();
    const body = mockCreateBackup.mock.calls[0][0] as cinder.CreateBackupBody;
    expect(body.backup.force).toBeUndefined();
    expect(body.backup.description).toBe("why");
  });

  it("passes `incremental:true` through from the toggle; omits it when off", async () => {
    startBackupCreate({
      volumeId: "v1", sourceName: "web-data", name: "inc", description: "", force: false, incremental: true,
    }, fakeRouter);
    let cfg = mockTrack.mock.calls[0][0] as TrackOperationConfig<string>;
    await cfg.run();
    expect((mockCreateBackup.mock.calls[0][0] as cinder.CreateBackupBody).backup.incremental).toBe(true);

    mockCreateBackup.mockClear();
    startBackupCreate({
      volumeId: "v1", sourceName: "web-data", name: "full", description: "", force: false, incremental: false,
    }, fakeRouter);
    cfg = mockTrack.mock.calls[1][0] as TrackOperationConfig<string>;
    await cfg.run();
    expect((mockCreateBackup.mock.calls[0][0] as cinder.CreateBackupBody).backup.incremental).toBeUndefined();
  });

  it("trims the name and collapses a blank name/description to undefined", async () => {
    startBackupCreate({
      volumeId: "v1", sourceName: "web-data", name: "  spaced  ", description: "   ", force: false, incremental: false,
    }, fakeRouter);
    const cfg = mockTrack.mock.calls[0][0] as TrackOperationConfig<string>;
    await cfg.run();
    const body = mockCreateBackup.mock.calls[0][0] as cinder.CreateBackupBody;
    expect(body.backup.name).toBe("spaced");
    expect(body.backup.description).toBeUndefined();
  });

  // The toast announces `<source>-bk`, so the payload must send that name too
  // rather than `undefined`, which would leave an unnamed row in the list.
  it("sends the derived `<source>-bk` name when the field is blank, matching the toast", async () => {
    startBackupCreate({
      volumeId: "v1", sourceName: "web-data", name: "   ", description: "", force: false, incremental: false,
    }, fakeRouter);
    const cfg = mockTrack.mock.calls[0][0] as TrackOperationConfig<string>;
    await cfg.run();
    const body = mockCreateBackup.mock.calls[0][0] as cinder.CreateBackupBody;
    expect(body.backup.name).toBe("web-data-bk");
    expect(cfg.resource?.name).toBe("web-data-bk");
  });

  it("carries a collection deep-link action (list-only resource — no per-id backup route)", () => {
    startBackupCreate({
      volumeId: "v1", sourceName: "web-data", name: "nightly", description: "", force: false, incremental: false,
    }, fakeRouter);
    const cfg = mockTrack.mock.calls[0][0] as TrackOperationConfig<string>;
    expect(cfg.successAction).toEqual({ label: "Open backups", onClick: expect.any(Function) });
    (cfg.successAction as { onClick: () => void }).onClick();
    expect(fakeRouter.push).toHaveBeenCalledWith("/backups");
  });

  it("wraps the create-error fault in the create-error framing (curly apostrophe)", async () => {
    startBackupCreate({
      volumeId: "v1", sourceName: "web-data", name: "nightly", description: "", force: false, incremental: false,
    }, fakeRouter);
    const cfg = mockTrack.mock.calls[0][0] as TrackOperationConfig<string>;
    const msg = typeof cfg.errorMessage === "function" ? cfg.errorMessage(new Error("Quota exceeded.")) : cfg.errorMessage;
    expect(msg).toBe("We couldn’t create the volume backup. Quota exceeded.");
  });
});

/* ===========================================================================
 * startBackupRestore — new/existing mode → mutually exclusive request body
 * ========================================================================= */

describe("startBackupRestore — restore mode mapping (mutually exclusive)", () => {
  it("NEW mode → restoreBackup called with { name } only (never volume_id)", async () => {
    startBackupRestore(
      { backupId: "bk1", backupName: "web-data-full", backupSize: 200, mode: "new", name: "restored-vol" },
      fakeRouter,
    );
    const cfg = mockTrack.mock.calls[0][0] as TrackOperationConfig<string>;
    await cfg.run();
    expect(mockRestoreBackup).toHaveBeenCalledWith("bk1", { name: "restored-vol" });
    const arg = mockRestoreBackup.mock.calls[0][1];
    expect("volume_id" in arg).toBe(false);
  });

  it("EXISTING mode → restoreBackup called with { volume_id } only (never name)", async () => {
    startBackupRestore(
      {
        backupId: "bk1", backupName: "web-data-full", backupSize: 200,
        mode: "existing", volumeId: "target-vol", targetName: "restore-target-lg",
      },
      fakeRouter,
    );
    const cfg = mockTrack.mock.calls[0][0] as TrackOperationConfig<string>;
    await cfg.run();
    expect(mockRestoreBackup).toHaveBeenCalledWith("bk1", { volume_id: "target-vol" });
    const arg = mockRestoreBackup.mock.calls[0][1];
    expect("name" in arg).toBe(false);
  });

  it("returns the created/target volume_id so the poll targets THAT volume", async () => {
    startBackupRestore(
      { backupId: "bk1", backupName: "n", backupSize: 10, mode: "new", name: "x" },
      fakeRouter,
    );
    const cfg = mockTrack.mock.calls[0][0] as TrackOperationConfig<string>;
    await expect(cfg.run()).resolves.toBe("new-vol");
  });
});

/* ===========================================================================
 * removeBackups — partial-bulk delete fan-out + Retry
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

describe("removeBackups — outcome classification", () => {
  it("empty target list is a no-op (never starts an op, never calls Cinder)", async () => {
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useBackupActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeBackups([]);
    });
    expect(mockDeleteBackup).not.toHaveBeenCalled();
    expect(useOperationsStore.getState().operations).toHaveLength(0);
  });

  it("single success → DELETE called once, the op is ACCEPTED, list invalidated", async () => {
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useBackupActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeBackups([{ id: "bk1", name: "backup-1" }]);
    });
    expect(mockDeleteBackup).toHaveBeenCalledTimes(1);
    expect(mockDeleteBackup).toHaveBeenCalledWith("bk1");
    expect(liveOp().status).toBe("accepted");
    // Cinder accepts the DELETE while the backup is still `deleting`, so the
    // terminal toast reports acceptance and carries no past-tense body.
    expect(liveOp().title).toBe("Volume Backup “backup-1” is being deleted");
    // No past-tense "backup-1 was removed." body: the pending "Removing the
    // backup…" line is not cleared by a terminal that sets no description, and
    // reads consistently with the title.
    expect(liveOp().description).toBe("Removing the backup…");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["backups", "list"] });
  });

  it("single failure → op errors with Cinder's VERBATIM 400, offers Retry, NO invalidate (row kept)", async () => {
    mockDeleteBackup.mockRejectedValueOnce(dependentBackups400());
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useBackupActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeBackups([{ id: "bk1", name: "backup-1" }]);
    });
    const op = liveOp();
    expect(op.status).toBe("error");
    expect(op.error).toBe("Invalid backup: Incremental backups exist for this backup. (HTTP 400)");
    expect(op.action?.label).toBe("Retry");
    // Nothing deleted → no list invalidation (the row stays).
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("bulk all-success → DELETE per id, the op is ACCEPTED", async () => {
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useBackupActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeBackups([
        { id: "bk1", name: "a" },
        { id: "bk2", name: "b" },
        { id: "bk3", name: "c" },
      ]);
    });
    expect(mockDeleteBackup).toHaveBeenCalledTimes(3);
    expect(liveOp().status).toBe("accepted");
  });

  it("bulk all-fail → op errors, Retry offered, NO invalidate", async () => {
    mockDeleteBackup.mockRejectedValue(dependentBackups400());
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useBackupActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeBackups([
        { id: "bk1", name: "a" },
        { id: "bk2", name: "b" },
      ]);
    });
    const op = liveOp();
    expect(op.status).toBe("error");
    expect(op.action?.label).toBe("Retry");
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("bulk PARTIAL → one failure does NOT abort the batch; the op is ACCEPTED w/ failed tally; invalidated (≥1 success)", async () => {
    mockDeleteBackup.mockImplementation(async (id: string) => {
      if (id === "bk2") throw dependentBackups400();
      return undefined;
    });
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useBackupActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeBackups([
        { id: "bk1", name: "a" },
        { id: "bk2", name: "b" },
        { id: "bk3", name: "c" },
      ]);
    });
    // Every id was attempted (no abort on the first failure).
    expect(mockDeleteBackup).toHaveBeenCalledTimes(3);
    const op = liveOp();
    // Partial is reported as accepted-with-caveat (some taken) + Retry.
    expect(op.status).toBe("accepted");
    expect(op.description).toContain("1 failed");
    expect(op.description).toContain("Invalid backup: Incremental backups exist for this backup. (HTTP 400)");
    expect(op.action?.label).toBe("Retry");
    // ≥1 success → the list IS invalidated so the deleted rows drop.
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["backups", "list"] });
  });

  it("never throws even when every delete rejects", async () => {
    mockDeleteBackup.mockRejectedValue(new Error("boom"));
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useBackupActions(), { wrapper: Wrapper });
    await act(async () => {
      await expect(
        result.current.removeBackups([{ id: "bk1", name: "a" }]),
      ).resolves.toBeUndefined();
    });
  });
});

describe("removeBackups — Retry re-runs ONLY the failed ids", () => {
  it("the Retry action deletes just the rows that previously failed", async () => {
    mockDeleteBackup.mockImplementation(async (id: string) => {
      if (id === "bk2") throw dependentBackups400();
      return undefined;
    });
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useBackupActions(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.removeBackups([
        { id: "bk1", name: "a" },
        { id: "bk2", name: "b" },
        { id: "bk3", name: "c" },
      ]);
    });

    const op = liveOp();
    expect(op.action?.label).toBe("Retry");

    // Now let the retry succeed and fire ONLY the previously-failed id.
    mockDeleteBackup.mockReset();
    mockDeleteBackup.mockResolvedValue(undefined);
    await act(async () => {
      op.action!.onClick();
      await waitFor(() => expect(mockDeleteBackup).toHaveBeenCalled());
    });
    expect(mockDeleteBackup).toHaveBeenCalledTimes(1);
    expect(mockDeleteBackup).toHaveBeenCalledWith("bk2");
  });
});
