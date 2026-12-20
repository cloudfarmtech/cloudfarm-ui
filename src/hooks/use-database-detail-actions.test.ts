/**
 * use-database-detail-actions.test.ts — which query keys a backup write
 * invalidates.
 *
 * The detail page reads its delete cascade off the project-wide backup list,
 * which sits outside the `database-detail` prefix. A backup created or deleted
 * here must refresh that list too, or the new backup's Delete would stay
 * blocked on "checking incremental backups…" until something else refetched it.
 *
 * `useTrackedMutation` is replaced by a recorder so the config each action
 * runs with can be read directly.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider, type QueryKey } from "@tanstack/react-query";

interface Recorded {
  mutationFn: (v: never) => unknown;
  invalidateKeys?: QueryKey[];
  terminal?: string;
  messages: { success?: unknown };
}
const recorded: Recorded[] = [];
let invoked: Recorded | null = null;
/** The promise the last `mutate` started, so a test can await the sequence. */
let lastRun: Promise<unknown> = Promise.resolve();

vi.mock("@/lib/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/notifications")>();
  return {
    ...actual,
    useTrackedMutation: (cfg: Recorded) => {
      recorded.push(cfg);
      return {
        isPending: false,
        mutate: (v: never, opts?: { onSuccess?: () => void; onSettled?: () => void }) => {
          invoked = cfg;
          lastRun = (async () => {
            try {
              await cfg.mutationFn(v);
              opts?.onSuccess?.();
            } finally {
              opts?.onSettled?.();
            }
          })();
          lastRun.catch(() => {});
        },
      };
    },
  };
});

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

vi.mock("@/lib/openstack/trove", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/trove")>();
  return {
    ...actual,
    createBackup: vi.fn(async () => ({ backup: { id: "b" } })),
    deleteBackup: vi.fn(async () => undefined),
    instanceAction: vi.fn(async () => undefined),
    updateUser: vi.fn(async () => undefined),
    grantUserAccess: vi.fn(async () => undefined),
    revokeUserAccess: vi.fn(async () => undefined),
    upgradeDatastoreVersion: vi.fn(async () => undefined),
    getInstance: vi.fn(),
    listDatastores: vi.fn(),
  };
});

import * as trove from "@/lib/openstack/trove";
import { qk } from "@/lib/query-keys";
import { emptyDatabaseDetailView } from "@/app/[type]/[id]/_components/databases-detail-view";
import { useDatabaseDetailActions } from "./use-database-detail-actions";

describe("useDatabaseDetailActions — backup writes refresh the project-wide list", () => {
  beforeEach(() => {
    recorded.length = 0;
    invoked = null;
    vi.clearAllMocks();
  });

  function run() {
    const { result } = renderHook(() => useDatabaseDetailActions({ ...emptyDatabaseDetailView("db-1"), name: "appdb" }), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: new QueryClient() }, children),
    });
    return result.current;
  }

  it("invalidates the project backup list when a backup is created", () => {
    run().backupNow("nightly");
    expect(trove.createBackup).toHaveBeenCalledWith({ name: "nightly", instance: "db-1" });
    expect(invoked?.invalidateKeys).toContainEqual(qk.databaseBackups.all);
    expect(invoked?.invalidateKeys).toContainEqual(qk.databaseDetail.all);
  });

  it("invalidates the project backup list when a backup is deleted", () => {
    run().deleteBackup("bk1", "nightly");
    expect(trove.deleteBackup).toHaveBeenCalledWith("bk1");
    expect(invoked?.invalidateKeys).toContainEqual(qk.databaseBackups.all);
    expect(invoked?.invalidateKeys).toContainEqual(qk.databaseDetail.all);
  });

  it("reports a backup's id once its delete is accepted, and not when it is refused", async () => {
    const onAccepted = vi.fn();
    const { result } = renderHook(
      () => useDatabaseDetailActions({ ...emptyDatabaseDetailView("db-1"), name: "appdb" }, onAccepted),
      { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: new QueryClient() }, children) },
    );
    result.current.deleteBackup("bk1", "nightly");
    await lastRun;
    expect(onAccepted).toHaveBeenCalledExactlyOnceWith("bk1");

    onAccepted.mockClear();
    vi.mocked(trove.deleteBackup).mockRejectedValueOnce(new Error("409"));
    result.current.deleteBackup("bk2", "weekly");
    await lastRun.catch(() => {});
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it("leaves other writes on the detail prefix alone", () => {
    run().restart();
    expect(invoked?.invalidateKeys).not.toContainEqual(qk.databaseBackups.all);
  });
});

describe("useDatabaseDetailActions — database users", () => {
  const user = { name: "reporting_ro", host: "10.20.%" };
  let invalidate: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    recorded.length = 0;
    invoked = null;
    lastRun = Promise.resolve();
    vi.clearAllMocks();
  });

  function runWithClient() {
    const client = new QueryClient();
    invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useDatabaseDetailActions({ ...emptyDatabaseDetailView("db-1"), name: "appdb" }), {
      wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children),
    });
    return result.current;
  }

  it("editUser invalidates the detail prefix on acceptance", async () => {
    runWithClient().editUser({ user, changes: { name: "reporting_rw" } });
    await lastRun;
    expect(trove.updateUser).toHaveBeenCalledWith("db-1", user, { name: "reporting_rw" });
    expect(invoked?.terminal).toBe("accepted");
    expect(invoked?.invalidateKeys).toContainEqual(qk.databaseDetail.all);
  });

  it("manageAccess grants before it revokes, one DELETE per removal", async () => {
    const order: string[] = [];
    vi.mocked(trove.grantUserAccess).mockImplementation(async (_i, _n, _h, dbs) => { order.push(`grant:${dbs.join(",")}`); });
    vi.mocked(trove.revokeUserAccess).mockImplementation(async (_i, _n, _h, db) => { order.push(`revoke:${db}`); });
    runWithClient().manageAccess({ user, grant: ["app_prod", "sessions"], revoke: ["app_reporting", "legacy"] });
    await lastRun;
    expect(order).toEqual(["grant:app_prod,sessions", "revoke:app_reporting", "revoke:legacy"]);
    expect(trove.grantUserAccess).toHaveBeenCalledTimes(1);
    expect(trove.revokeUserAccess).toHaveBeenCalledTimes(2);
    expect(invoked?.terminal).toBeUndefined();
  });

  it("manageAccess sends no grant when nothing is added", async () => {
    runWithClient().manageAccess({ user, grant: [], revoke: ["legacy"] });
    await lastRun;
    expect(trove.grantUserAccess).not.toHaveBeenCalled();
    expect(trove.revokeUserAccess).toHaveBeenCalledWith("db-1", "reporting_ro", "10.20.%", "legacy");
  });

  it("a failed revoke after a successful grant still invalidates users", async () => {
    vi.mocked(trove.grantUserAccess).mockResolvedValue(undefined);
    vi.mocked(trove.revokeUserAccess)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("422"));
    runWithClient().manageAccess({ user, grant: ["app_prod"], revoke: ["a", "b", "c"] });
    await lastRun.catch(() => {});
    // The sequence stops at the first failure: "c" is never attempted.
    expect(trove.revokeUserAccess).toHaveBeenCalledTimes(2);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.databaseDetail.all });
  });
});

describe("useDatabaseDetailActions — upgrade", () => {
  const instance = (over: Partial<trove.TroveInstance> = {}): trove.TroveInstance => ({
    id: "db-1",
    name: "appdb",
    status: "ACTIVE",
    datastore: { type: "MariaDB", version: "11.4", version_number: "11.4.10" },
    flavor: { id: "f" },
    created: "2026-01-01T00:00:00Z",
    ...over,
  });
  const DATASTORES = {
    datastores: [{
      id: "ds",
      name: "MariaDB",
      versions: [
        { id: "ver-114", name: "11.4", version: "11.4.10", active: true },
        { id: "ver-118", name: "11.8", version: "11.8.2", active: true },
      ],
    }],
  };
  /** What a fresh read returns, by instance id. */
  let reads: Record<string, trove.TroveInstance | Error>;

  beforeEach(() => {
    recorded.length = 0;
    invoked = null;
    lastRun = Promise.resolve();
    vi.clearAllMocks();
    reads = { "db-1": instance() };
    vi.mocked(trove.getInstance).mockImplementation(async (rid: string) => {
      const r = reads[rid];
      if (r instanceof Error) throw r;
      return { instance: r };
    });
    vi.mocked(trove.listDatastores).mockResolvedValue(DATASTORES);
  });

  function run() {
    const { result } = renderHook(() => useDatabaseDetailActions({ ...emptyDatabaseDetailView("db-1"), name: "appdb" }), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: new QueryClient() }, children),
    });
    return result.current;
  }

  it("sends one upgrade write with the version id, accepted, refreshing the detail prefix", async () => {
    const onSettled = vi.fn();
    run().upgrade("ver-118", { onSettled });
    await lastRun;
    expect(trove.upgradeDatastoreVersion).toHaveBeenCalledExactlyOnceWith("db-1", "ver-118");
    expect(invoked?.terminal).toBe("accepted");
    expect(invoked?.invalidateKeys).toContainEqual(qk.databaseDetail.all);
    expect(onSettled).toHaveBeenCalledOnce();
  });

  it("sends nothing when the instance turned busy since the confirm opened", async () => {
    reads["db-1"] = instance({ status: "BACKUP" });
    const onSettled = vi.fn();
    run().upgrade("ver-118", { onSettled });
    await lastRun.catch(() => {});
    expect(trove.upgradeDatastoreVersion).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledOnce();
  });

  it("sends nothing when a replica's version no longer allows the target", async () => {
    reads["db-1"] = instance({ replicas: [{ id: "r1" }] });
    reads.r1 = instance({ id: "r1", replica_of: { id: "db-1" }, datastore: { type: "MariaDB", version: "11.4", version_number: "11.4.10" } });
    run().upgrade("ver-118");
    await lastRun.catch(() => {});
    expect(trove.upgradeDatastoreVersion).not.toHaveBeenCalled();
  });

  it("sends the write once the replicas run the target", async () => {
    reads["db-1"] = instance({ replicas: [{ id: "r1" }] });
    reads.r1 = instance({ id: "r1", replica_of: { id: "db-1" }, datastore: { type: "MariaDB", version: "11.8", version_number: "11.8.2" } });
    run().upgrade("ver-118");
    await lastRun;
    expect(trove.upgradeDatastoreVersion).toHaveBeenCalledExactlyOnceWith("db-1", "ver-118");
  });

  it("sends nothing when the target stopped being offered", async () => {
    vi.mocked(trove.listDatastores).mockResolvedValue({
      datastores: [{ ...DATASTORES.datastores[0], versions: [{ id: "ver-118", name: "11.8", version: "11.8.2", active: false }] }],
    });
    run().upgrade("ver-118");
    await lastRun.catch(() => {});
    expect(trove.upgradeDatastoreVersion).not.toHaveBeenCalled();
  });

  it("sends nothing when the fresh instance read fails", async () => {
    reads["db-1"] = new Error("503");
    const onSettled = vi.fn();
    run().upgrade("ver-118", { onSettled });
    await lastRun.catch(() => {});
    expect(trove.upgradeDatastoreVersion).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledOnce();
  });

  it("sends nothing when a replica read or the version list fails", async () => {
    reads["db-1"] = instance({ replicas: [{ id: "r1" }] });
    reads.r1 = new Error("503");
    run().upgrade("ver-118");
    await lastRun.catch(() => {});
    vi.mocked(trove.listDatastores).mockRejectedValueOnce(new Error("503"));
    reads["db-1"] = instance();
    run().upgrade("ver-118");
    await lastRun.catch(() => {});
    expect(trove.upgradeDatastoreVersion).not.toHaveBeenCalled();
  });

  it("a double click sends exactly one write", async () => {
    const actions = run();
    actions.upgrade("ver-118");
    actions.upgrade("ver-118");
    await lastRun;
    expect(trove.upgradeDatastoreVersion).toHaveBeenCalledTimes(1);
  });

  it("settles a failed write without a second send, and allows a new call afterwards", async () => {
    vi.mocked(trove.upgradeDatastoreVersion).mockRejectedValueOnce(new Error("422"));
    const onSettled = vi.fn();
    const actions = run();
    actions.upgrade("ver-118", { onSettled });
    actions.upgrade("ver-118", { onSettled });
    await lastRun.catch(() => {});
    expect(trove.upgradeDatastoreVersion).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledTimes(1);

    actions.upgrade("ver-118");
    await lastRun;
    expect(trove.upgradeDatastoreVersion).toHaveBeenCalledTimes(2);
  });
});
