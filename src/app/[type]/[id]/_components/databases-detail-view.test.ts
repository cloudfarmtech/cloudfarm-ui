/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  assembleDatabaseDetailView,
  configurationFitsInstance,
  datastoreFor,
  defaultBackupName,
  emptyDatabaseDetailView,
  upgradeBlock,
  upgradeRefusal,
  upgradeTargets,
  type DatabaseDetailView,
  type DetailReads,
} from "./databases-detail-view";
import type * as trove from "@/lib/openstack/trove";

function baseInstance(overrides: Partial<trove.TroveInstance> = {}): trove.TroveInstance {
  return {
    id: "7c2e19a4-6b03-4d18-91af-0e5c7b3d2a61",
    name: "db-primary-eu",
    status: "ACTIVE",
    operating_status: "HEALTHY",
    datastore: { type: "MariaDB", version: "11.4", version_number: "11.4.10" },
    flavor: { id: "flavor-str-id" },
    volume: { size: 100, used: 42 },
    addresses: [{ address: "10.20.4.31", type: "private" }],
    access: { is_public: false, allowed_cidrs: ["10.20.0.0/16"] },
    created: "2025-01-15T09:30:00Z",
    updated: "2025-01-20T16:45:00Z",
    ...overrides,
  };
}

function reads(overrides: Partial<DetailReads> = {}): DetailReads {
  return {
    instance: baseInstance(),
    flavor: { id: null, str_id: "flavor-str-id", name: "db.medium", ram: 8192, vcpus: 2 },
    databases: [],
    users: [],
    backups: [],
    // A single-instance project unless a test says otherwise.
    projectBackups: overrides.backups ?? [],
    replicaInstances: [],
    replicaOfInstance: null,
    ...overrides,
  };
}

describe("assembleDatabaseDetailView", () => {
  // The NAME alone reaches the slot; the specs are the flavor dialog's business
  // and ride the link's title.
  it("resolves the flavor by the join it was fetched with, never a raw id", () => {
    const view = assembleDatabaseDetailView(reads());
    expect(view.flavorName).toBe("db.medium");
    expect(view.flavorSpecs).toBe("2 vCPU · 8 GB");
    expect(view.flavorStrId).toBe("flavor-str-id");
  });

  it("falls back to the raw flavor id when the flavor read failed, and claims no specs", () => {
    const view = assembleDatabaseDetailView(reads({ flavor: null }));
    expect(view.flavorName).toBe("flavor-str-id");
    expect(view.flavorSpecs).toBe("");
  });

  it("omits the second status chip's value when operating_status is blank", () => {
    const view = assembleDatabaseDetailView(
      reads({ instance: baseInstance({ status: "RESIZE", operating_status: "" }) }),
    );
    expect(view.operatingStatus).toBe("");
  });

  it("defaults operatingStatus to empty when the field is entirely absent", () => {
    const instance = baseInstance();
    delete instance.operating_status;
    const view = assembleDatabaseDetailView(reads({ instance }));
    expect(view.operatingStatus).toBe("");
  });

  it("derives role standalone/primary/replica from replica_of and replicas[]", () => {
    expect(assembleDatabaseDetailView(reads()).role).toBe("standalone");

    const primary = assembleDatabaseDetailView(
      reads({ instance: baseInstance({ replicas: [{ id: "r1" }, { id: "r2" }] }) }),
    );
    expect(primary.role).toBe("primary");

    const replica = assembleDatabaseDetailView(
      reads({
        instance: baseInstance({ replica_of: { id: "primary-id" } }),
        replicaOfInstance: baseInstance({ id: "primary-id", name: "db-primary-eu" }),
      }),
    );
    expect(replica.role).toBe("replica");
    expect(replica.replicaOfName).toBe("db-primary-eu");
  });

  it("never surfaces an address slot that Trove didn't return", () => {
    const instance = baseInstance();
    delete instance.addresses;
    const view = assembleDatabaseDetailView(reads({ instance }));
    expect(view.publicAddress).toBeNull();
    expect(view.privateAddresses).toEqual([]);
    expect(view.networkId).toBeNull();
  });

  // Trove appends every private fixed IP of a port FIRST and only then that
  // port's floating IP (trove/instance/models.py:165-178), so `addresses[0]` is
  // ALWAYS private — including on a public instance. Reading the connection
  // address off index 0 showed the one address an outside client cannot reach.
  it("takes the connection address from the PUBLIC entry, not the first one", () => {
    const instance = baseInstance({
      addresses: [
        { address: "10.20.4.31", type: "private", network: "net-a" },
        { address: "203.0.113.40", type: "public" },
      ],
    });
    const view = assembleDatabaseDetailView(reads({ instance }));
    expect(view.publicAddress).toBe("203.0.113.40");
    expect(view.privateAddresses).toEqual(["10.20.4.31"]);
  });

  it("keeps every private address, not just the first — an instance can hold several ports", () => {
    const instance = baseInstance({
      addresses: [
        { address: "10.20.4.31", type: "private", network: "net-a" },
        { address: "10.30.9.7", type: "private", network: "net-b" },
      ],
    });
    const view = assembleDatabaseDetailView(reads({ instance }));
    expect(view.privateAddresses).toEqual(["10.20.4.31", "10.30.9.7"]);
    // The network id still comes off the FIRST private entry that carries one.
    expect(view.networkId).toBe("net-a");
  });

  it("has no public address on a private instance", () => {
    const instance = baseInstance({
      addresses: [{ address: "10.20.4.31", type: "private", network: "net-a" }],
    });
    expect(assembleDatabaseDetailView(reads({ instance })).publicAddress).toBeNull();
  });

  // `addresses[].network` is the Neutron NETWORK ID, and it is the only read
  // that tells us which network a database lives on — the Create Replica
  // dialog defaults its network picker from it.
  it("reads the network id off the private address entry", () => {
    const instance = baseInstance({
      addresses: [{ address: "10.20.4.31", type: "private", network: "net-a" }],
    });
    expect(assembleDatabaseDetailView(reads({ instance })).networkId).toBe("net-a");
  });

  it("ignores a public address entry, which carries no network", () => {
    const instance = baseInstance({
      addresses: [
        { address: "203.0.113.9", type: "public" },
        { address: "10.20.4.31", type: "private", network: "net-a" },
      ],
    });
    expect(assembleDatabaseDetailView(reads({ instance })).networkId).toBe("net-a");
  });

  it("has no network id while the instance is still building", () => {
    const instance = baseInstance({ status: "BUILD", addresses: [] });
    expect(assembleDatabaseDetailView(reads({ instance })).networkId).toBeNull();
  });

  it("surfaces the fault block only in the ERROR state", () => {
    const withFault = assembleDatabaseDetailView(
      reads({ instance: baseInstance({ status: "ERROR", fault: { message: "guest agent timed out", details: "…" } }) }),
    );
    expect(withFault.fault).toEqual({ message: "guest agent timed out", details: "…" });

    const noFault = assembleDatabaseDetailView(reads());
    expect(noFault.fault).toBeNull();
  });

  it("maps sub-resource reads through verbatim", () => {
    const view = assembleDatabaseDetailView(
      reads({
        databases: [{ name: "app_prod" }],
        users: [{ name: "app_rw", host: "%", databases: [{ name: "app_prod" }] }],
        backups: [{ id: "b1", name: "nightly", status: "COMPLETED", size: 3.1, created: "2026-08-04T02:00:00Z", instance_id: "x" }],
        replicaInstances: [baseInstance({ id: "rep-1", name: "db-replica-eu-1", status: "ACTIVE" })],
      }),
    );
    expect(view.databases).toEqual([{ name: "app_prod" }]);
    expect(view.users).toEqual([{ name: "app_rw", host: "%", databases: ["app_prod"] }]);
    expect(view.backups[0]).toMatchObject({ id: "b1", name: "nightly", status: "COMPLETED" });
    expect(view.replicas[0]).toEqual({ id: "rep-1", name: "db-replica-eu-1", status: "ACTIVE", version: "11.4", versionNumber: "11.4.10" });
  });
});

describe("assembleDatabaseDetailView — backup delete rules", () => {
  const backup = (over: Partial<trove.TroveBackup>): trove.TroveBackup => ({
    id: "b1",
    name: "nightly",
    status: "COMPLETED",
    created: "2026-08-04T02:00:00",
    instance_id: "x",
    ...over,
  });

  it("blocks the delete of a backup that is still running", () => {
    const created = new Date().toISOString().replace(/Z$/, "");
    const view = assembleDatabaseDetailView(reads({ backups: [backup({ status: "BUILDING", created })] }));
    expect(view.backups[0].deleteBlock).toBe("still running");
  });

  it("blocks Restore and Delete, as already being deleted, on a backup whose delete was accepted", () => {
    const view = assembleDatabaseDetailView(
      reads({
        backups: [backup({ id: "b1" }), backup({ id: "b2", name: "weekly" })],
        pendingBackupDeletes: new Set(["b1"]),
      }),
    );
    expect(view.backups[0]).toMatchObject({ deleteBlock: "already being deleted", restoreBlock: "already being deleted" });
    expect(view.backups[1].deleteBlock).toBeNull();
    expect(view.backups[1].restoreBlock).not.toBe("already being deleted");
  });

  it("leaves a completed backup deletable", () => {
    const view = assembleDatabaseDetailView(reads({ backups: [backup({})] }));
    expect(view.backups[0].deleteBlock).toBeNull();
    expect(view.backups[0].cascadeCount).toBe(0);
  });

  it("counts the incremental backups built on a parent", () => {
    const view = assembleDatabaseDetailView(
      reads({ backups: [backup({ id: "p" }), backup({ id: "c", name: "inc", parent_id: "p" })] }),
    );
    expect(view.backups.find((b) => b.id === "p")?.cascadeCount).toBe(1);
    expect(view.backups.find((b) => b.id === "c")?.cascadeCount).toBe(0);
  });
});

describe("assembleDatabaseDetailView — backup restore rules", () => {
  const backup = (over: Partial<trove.TroveBackup>): trove.TroveBackup => ({
    id: "b1",
    name: "nightly",
    status: "COMPLETED",
    created: "2026-08-04T02:00:00",
    instance_id: "x",
    size: 1.2,
    datastore: { type: "MariaDB", version: "11.4" },
    ...over,
  });

  it("reads the backup alone, so it never waits on the incremental-backup check", () => {
    for (const projectBackups of ["loading" as const, "error" as const, [], [backup({})]]) {
      const view = assembleDatabaseDetailView(reads({ backups: [backup({})], projectBackups }));
      expect(view.backups[0].restoreBlock).toBeNull();
    }
    const failed = assembleDatabaseDetailView(
      reads({ backups: [backup({ status: "FAILED" })], projectBackups: "loading" }),
    );
    expect(failed.backups[0]).toMatchObject({ restoreBlock: "the backup failed", deleteBlock: "checking incremental backups…" });
  });

  it("refuses a backup with no datastore", () => {
    const view = assembleDatabaseDetailView(reads({ backups: [backup({ datastore: undefined })] }));
    expect(view.backups[0].restoreBlock).toBe("its datastore is unknown");
  });
});

describe("assembleDatabaseDetailView — project-wide backup chain", () => {
  const backup = (over: Partial<trove.TroveBackup>): trove.TroveBackup => ({
    id: "b1",
    name: "nightly",
    status: "COMPLETED",
    created: "2026-08-04T02:00:00",
    instance_id: "x",
    ...over,
  });
  const nowNaive = () => new Date().toISOString().replace(/Z$/, "");

  it("counts an incremental that belongs to another database", () => {
    const parent = backup({ id: "p" });
    const child = backup({ id: "c", name: "other-db-inc", parent_id: "p", instance_id: "other" });
    const view = assembleDatabaseDetailView(reads({ backups: [parent], projectBackups: [parent, child] }));
    expect(view.backups).toHaveLength(1);
    expect(view.backups[0].cascadeCount).toBe(1);
  });

  it("blocks a completed parent while an incremental of it is running", () => {
    const parent = backup({ id: "p" });
    const child = backup({ id: "c", status: "BUILDING", parent_id: "p", created: nowNaive(), instance_id: "other" });
    const view = assembleDatabaseDetailView(reads({ backups: [parent], projectBackups: [parent, child] }));
    expect(view.backups[0].deleteBlock).toBe("an incremental backup of it is still running");
  });

  it("blocks every delete while the project-wide read is pending", () => {
    const view = assembleDatabaseDetailView(reads({ backups: [backup({})], projectBackups: "loading" }));
    expect(view.backups[0].deleteBlock).toBe("checking incremental backups…");
  });

  it("blocks every delete when the project-wide read failed", () => {
    const view = assembleDatabaseDetailView(reads({ backups: [backup({})], projectBackups: "error" }));
    expect(view.backups[0].deleteBlock).toBe("couldn’t check incremental backups");
  });

  it("flags a failed incremental check only when a row is blocked by it", () => {
    expect(assembleDatabaseDetailView(reads({ backups: [backup({})], projectBackups: "error" })).backupsCheckFailed).toBe(true);
    expect(assembleDatabaseDetailView(reads({ backups: [backup({})], projectBackups: "loading" })).backupsCheckFailed).toBe(false);
    expect(assembleDatabaseDetailView(reads({ backups: [backup({})], projectBackups: [backup({})] })).backupsCheckFailed).toBe(false);
    expect(assembleDatabaseDetailView(reads({ backups: [], projectBackups: "error" })).backupsCheckFailed).toBe(false);
  });

  it("blocks a backup the project-wide list does not hold yet, until a refetch for it settles", () => {
    const view = assembleDatabaseDetailView(reads({ backups: [backup({})], projectBackups: [] }));
    expect(view.backups[0].deleteBlock).toBe("checking incremental backups…");
  });

  it("falls back to this instance's own backups once a refetch confirms the project list lacks the row", () => {
    const parent = backup({ id: "p" });
    const child = backup({ id: "c", name: "inc", parent_id: "p" });
    const view = assembleDatabaseDetailView(
      reads({ backups: [parent, child], projectBackups: [], missingFromProject: "absent" }),
    );
    expect(view.backups.find((b) => b.id === "p")).toMatchObject({ deleteBlock: null, cascadeCount: 1 });
    expect(view.backups.find((b) => b.id === "c")).toMatchObject({ deleteBlock: null, cascadeCount: 0 });
  });

  it("still blocks a fallback row whose own incremental is running", () => {
    const parent = backup({ id: "p" });
    const child = backup({ id: "c", status: "BUILDING", parent_id: "p", created: nowNaive() });
    const view = assembleDatabaseDetailView(
      reads({ backups: [parent, child], projectBackups: [], missingFromProject: "absent" }),
    );
    expect(view.backups.find((b) => b.id === "p")?.deleteBlock).toBe("an incremental backup of it is still running");
  });

  it("counts a project-list incremental on a fallback row too", () => {
    const parent = backup({ id: "p" });
    const child = backup({ id: "c", parent_id: "p", instance_id: "other" });
    const view = assembleDatabaseDetailView(
      reads({ backups: [parent], projectBackups: [child], missingFromProject: "absent" }),
    );
    expect(view.backups[0]).toMatchObject({ deleteBlock: null, cascadeCount: 1 });
  });

  it("blocks a listed parent whose running incremental only this instance's list holds yet", () => {
    const parent = backup({ id: "p" });
    const child = backup({ id: "c", status: "BUILDING", parent_id: "p", created: nowNaive() });
    for (const missingFromProject of [undefined, "absent"] as const) {
      const view = assembleDatabaseDetailView(
        reads({ backups: [parent, child], projectBackups: [parent], missingFromProject }),
      );
      expect(view.backups.find((b) => b.id === "p")).toMatchObject({
        deleteBlock: "an incremental backup of it is still running",
        cascadeCount: 1,
      });
    }
  });

  it("blocks a missing row when the refetch for it failed", () => {
    const view = assembleDatabaseDetailView(
      reads({ backups: [backup({})], projectBackups: [], missingFromProject: "error" }),
    );
    expect(view.backups[0].deleteBlock).toBe("couldn’t check incremental backups");
  });

  it("keeps the project list's rules for the rows it does hold", () => {
    const listed = backup({ id: "listed" });
    const running = backup({ id: "run", status: "BUILDING", parent_id: "listed", created: nowNaive(), instance_id: "other" });
    const view = assembleDatabaseDetailView(
      reads({ backups: [listed, backup({ id: "new" })], projectBackups: [listed, running], missingFromProject: "absent" }),
    );
    expect(view.backups.find((b) => b.id === "listed")?.deleteBlock).toBe("an incremental backup of it is still running");
    expect(view.backups.find((b) => b.id === "new")?.deleteBlock).toBeNull();
  });
});

describe("emptyDatabaseDetailView", () => {
  it("carries the requested id with every other field at a safe empty default", () => {
    const view = emptyDatabaseDetailView("some-id");
    expect(view.id).toBe("some-id");
    expect(view.databases).toEqual([]);
    expect(view.fault).toBeNull();
  });
});

describe("defaultBackupName", () => {
  it("stamps the instance name with the local date and minute", () => {
    // 08:27:41 local: the seconds are dropped, so the name stays at minute
    // resolution.
    const at = new Date(2026, 8, 3, 8, 27, 41);
    expect(defaultBackupName("appdb", at)).toBe("appdb-20260903-0827");
  });

  it("zero-pads every component so names sort chronologically as text", () => {
    expect(defaultBackupName("db", new Date(2026, 0, 7, 4, 5))).toBe("db-20260107-0405");
  });

  it("gives two backups of the same instance different names a minute apart", () => {
    const first = defaultBackupName("appdb", new Date(2026, 8, 3, 8, 27));
    const second = defaultBackupName("appdb", new Date(2026, 8, 3, 8, 28));
    expect(first).not.toBe(second);
  });
});

describe("configurationFitsInstance", () => {
  const instance = { datastoreType: "MariaDB", datastoreVersion: "11.8" };

  it("accepts a group registered for the instance's own datastore version", () => {
    expect(
      configurationFitsInstance({ datastore_name: "MariaDB", datastore_version_name: "11.8" }, instance),
    ).toEqual({ fits: true });
  });

  it("refuses the version drift Trove refuses, and says which version the group is for", () => {
    // A group registered for MariaDB 11.4 can sit on an 11.8 instance, and
    // detaching it could not be undone.
    const verdict = configurationFitsInstance(
      { datastore_name: "MariaDB", datastore_version_name: "11.4" },
      instance,
    );
    expect(verdict.fits).toBe(false);
    expect(verdict.reason).toBe("For MariaDB 11.4 — this database runs MariaDB 11.8");
  });

  it("refuses a matching version name under a different datastore", () => {
    expect(
      configurationFitsInstance({ datastore_name: "MySQL", datastore_version_name: "11.8" }, instance).fits,
    ).toBe(false);
  });

  it("offers a group that declares no datastore at all — Trove is the authority, not the picker", () => {
    expect(configurationFitsInstance({}, instance)).toEqual({ fits: true });
  });
});

describe("upgradeTargets", () => {
  const maria: trove.TroveDatastoreEntry = {
    id: "ds-maria",
    name: "MariaDB",
    versions: [
      { id: "v118", name: "11.8", version: "11.8.2", active: true },
      { id: "v106", name: "10.6", version: "10.6.21", active: true },
      { id: "v114", name: "11.4", version: "11.4.10", active: true },
      { id: "v119", name: "11.9", version: "11.9.0", active: false },
    ],
  };
  const standalone = { datastoreVersion: "10.6", versionNumber: "10.6.21", role: "standalone" as const, replicas: [] };

  it("drops the current and inactive versions", () => {
    const ids = upgradeTargets(maria, standalone).map((v) => v.id);
    expect(ids).not.toContain("v106");
    expect(ids).not.toContain("v119");
    expect(ids).toEqual(["v114", "v118"]);
  });

  it("orders 10.6 < 11.4 < 11.8 numerically", () => {
    const wide = { ...maria, versions: [...maria.versions, { id: "v96", name: "9.6", version: "9.6.1", active: true }] };
    const from = { ...standalone, datastoreVersion: "9.6", versionNumber: null };
    expect(upgradeTargets(wide, from).map((v) => v.name)).toEqual(["10.6", "11.4", "11.8"]);
  });

  it("returns [] for an unknown datastore", () => {
    expect(upgradeTargets(undefined, standalone)).toEqual([]);
    expect(datastoreFor([maria], { datastoreType: "MySQL" })).toBeUndefined();
  });

  it("treats a version with no `active` flag as active", () => {
    const entry = { ...maria, versions: [{ id: "v114", name: "11.4" }] };
    expect(upgradeTargets(entry, standalone).map((v) => v.id)).toEqual(["v114"]);
  });

  it("offers only newer versions: an older one is a downgrade, which ends in ERROR", () => {
    const from = { ...standalone, datastoreVersion: "11.4", versionNumber: "11.4.10" };
    expect(upgradeTargets(maria, from).map((v) => v.name)).toEqual(["11.8"]);
  });

  it("offers nothing on the newest version", () => {
    const from = { ...standalone, datastoreVersion: "11.8", versionNumber: "11.8.2" };
    expect(upgradeTargets(maria, from)).toEqual([]);
  });

  it("excludes the same version by name even when its number differs", () => {
    const from = { ...standalone, datastoreVersion: "11.4", versionNumber: "11.4.2" };
    expect(upgradeTargets(maria, from).map((v) => v.name)).toEqual(["11.8"]);
  });

  it("on a primary keeps only targets no newer than the oldest replica", () => {
    const primary = {
      ...standalone,
      role: "primary" as const,
      replicas: [
        { id: "r1", name: "r1", status: "ACTIVE", version: "11.8", versionNumber: "11.8.2" },
        { id: "r2", name: "r2", status: "ACTIVE", version: "11.4", versionNumber: "11.4.10" },
      ],
    };
    expect(upgradeTargets(maria, primary).map((v) => v.name)).toEqual(["11.4"]);
  });

  it("excludes a version with no digits: its direction is unknown", () => {
    const entry = { ...maria, versions: [...maria.versions, { id: "vlatest", name: "latest", active: true }, { id: "vstable", name: "stable", version: "stable", active: true }] };
    const ids = upgradeTargets(entry, standalone).map((v) => v.id);
    expect(ids).toEqual(["v114", "v118"]);
  });

  it("offers no targets when the current version has no digits", () => {
    const from = { ...standalone, datastoreVersion: "latest", versionNumber: null };
    expect(upgradeTargets(maria, from)).toEqual([]);
  });

  it("compares 8.0.36 above 8.0.4 numerically", () => {
    const mysql: trove.TroveDatastoreEntry = {
      id: "ds-mysql", name: "MySQL",
      versions: [{ id: "a", name: "8.0.36", active: true }, { id: "b", name: "8.0.4", active: true }],
    };
    const from = { ...standalone, datastoreVersion: "8.0.4", versionNumber: null };
    expect(upgradeTargets(mysql, from).map((v) => v.id)).toEqual(["a"]);
  });

  it("compares a replica and a target like with like, so a replica known only by name is not read as older", () => {
    const primary = { ...standalone, role: "primary" as const, replicas: [{ id: "r1", name: "r1", status: "ACTIVE", version: "11.8", versionNumber: null }] };
    expect(upgradeTargets(maria, primary).map((v) => v.name)).toEqual(["11.4", "11.8"]);
  });

  it("drops every target on a primary when a replica's version cannot be ordered", () => {
    const primary = { ...standalone, role: "primary" as const, replicas: [{ id: "r1", name: "r1", status: "ACTIVE", version: "", versionNumber: null }] };
    expect(upgradeTargets(maria, primary)).toEqual([]);
  });

  it("on a replica applies no replica ceiling", () => {
    const replica = { ...standalone, role: "replica" as const };
    expect(upgradeTargets(maria, replica).map((v) => v.name)).toEqual(["11.4", "11.8"]);
  });
});

describe("upgradeBlock", () => {
  const maria: trove.TroveDatastoreEntry = {
    id: "ds-maria",
    name: "MariaDB",
    versions: [
      { id: "v114", name: "11.4", version: "11.4.10", active: true },
      { id: "v118", name: "11.8", version: "11.8.2", active: true },
    ],
  };
  const ok: DatabaseDetailView = {
    ...emptyDatabaseDetailView("db-1"),
    status: "ACTIVE",
    datastoreType: "MariaDB",
    datastoreVersion: "11.4",
    versionNumber: "11.4.10",
  };
  const replica = (number: string) => ({
    id: number,
    name: `r-${number}`,
    status: "ACTIVE",
    version: number.split(".").slice(0, 2).join("."),
    versionNumber: number as string | null,
  });

  it("is open on an active standalone database", () => {
    expect(upgradeBlock(ok)).toBeNull();
    expect(upgradeBlock(ok, [maria])).toBeNull();
  });

  it("says locked while the database is transitional", () => {
    expect(upgradeBlock({ ...ok, status: "RESIZE" })).toBe("locked");
  });

  it("says restart first on RESTART_REQUIRED", () => {
    expect(upgradeBlock({ ...ok, status: "RESTART_REQUIRED" })).toBe("restart first");
  });

  it("says not active on any other non-ACTIVE status", () => {
    for (const status of ["ERROR", "SHUTDOWN", "UNKNOWN"]) {
      expect(upgradeBlock({ ...ok, status })).toBe("not active");
    }
  });

  it("is disabled on PostgreSQL, whatever its status", () => {
    expect(upgradeBlock({ ...ok, datastoreType: "postgresql" })).toBe("not supported for PostgreSQL");
    expect(upgradeBlock({ ...ok, datastoreType: "PostgreSQL", status: "ERROR" })).toBe("not supported for PostgreSQL");
  });

  it("blocks a primary whose replicas run no newer version than it does", () => {
    const primary = { ...ok, role: "primary" as const, replicaCount: 2, replicas: [replica("11.4.10"), replica("11.4.10")] };
    expect(upgradeBlock(primary)).toBe("upgrade replicas first");
    expect(upgradeBlock(primary, [maria])).toBe("upgrade replicas first");
  });

  it("opens a primary once a newer target is no newer than every replica", () => {
    const primary = { ...ok, role: "primary" as const, replicaCount: 1, replicas: [replica("11.8.2")] };
    expect(upgradeBlock(primary, [maria])).toBeNull();
  });

  it("blocks a primary when newer versions exist but the oldest replica is below all of them", () => {
    const wide: trove.TroveDatastoreEntry = {
      ...maria,
      versions: [{ id: "v116", name: "11.6", version: "11.6.0", active: true }, ...maria.versions],
    };
    const primary = { ...ok, role: "primary" as const, replicaCount: 2, replicas: [replica("11.5.0"), replica("11.8.2")] };
    expect(upgradeBlock(primary, [wide])).toBe("upgrade replicas first");
  });

  it("leaves a primary open when there is simply no newer version, for the dialog to say so", () => {
    const newest = { ...ok, datastoreVersion: "11.8", versionNumber: "11.8.2", role: "primary" as const, replicaCount: 1, replicas: [replica("11.8.2")] };
    expect(upgradeBlock(newest, [maria])).toBeNull();
  });

  it("blocks a primary whose replicas have not all been read", () => {
    const primary = { ...ok, role: "primary" as const, replicaCount: 2, replicas: [replica("11.8.2")] };
    expect(upgradeBlock(primary, [maria])).toBe("replica versions unknown");
  });

  it("says version order unknown when the current version has no digits", () => {
    expect(upgradeBlock({ ...ok, datastoreVersion: "latest", versionNumber: null }, [maria])).toBe("version order unknown");
    expect(upgradeBlock({ ...ok, datastoreVersion: "latest", versionNumber: null })).toBe("version order unknown");
  });

  it("blocks a primary with a replica whose version has no digits", () => {
    const odd = { id: "r1", name: "r1", status: "ACTIVE", version: "latest", versionNumber: null };
    const primary = { ...ok, role: "primary" as const, replicaCount: 1, replicas: [odd] };
    expect(upgradeBlock(primary, [maria])).toBe("replica versions unknown");
  });

  it("allows Upgrade on a replica itself", () => {
    expect(upgradeBlock({ ...ok, role: "replica" }, [maria])).toBeNull();
  });
});

describe("assembleDatabaseDetailView — replicas for the upgrade rules", () => {
  it("carries each replica's version, and how many the record lists", () => {
    const view = assembleDatabaseDetailView(
      reads({
        instance: baseInstance({ replicas: [{ id: "r1" }, { id: "r2" }] }),
        replicaInstances: [baseInstance({ id: "r1", name: "r-1", datastore: { type: "MariaDB", version: "11.8", version_number: "11.8.2" } })],
      }),
    );
    expect(view.replicas.map((r) => [r.version, r.versionNumber])).toEqual([["11.8", "11.8.2"]]);
    expect(view.replicaCount).toBe(2);
  });
});

describe("upgradeRefusal", () => {
  const maria: trove.TroveDatastoreEntry = {
    id: "ds-maria",
    name: "MariaDB",
    versions: [
      { id: "v114", name: "11.4", version: "11.4.10", active: true },
      { id: "v118", name: "11.8", version: "11.8.2", active: true },
    ],
  };
  const ok: DatabaseDetailView = {
    ...emptyDatabaseDetailView("db-1"),
    status: "ACTIVE",
    datastoreType: "MariaDB",
    datastoreVersion: "11.4",
    versionNumber: "11.4.10",
  };

  it("lets a chosen target through", () => {
    expect(upgradeRefusal(ok, [maria], "v118")).toBeNull();
  });

  it("refuses with the database's own block once it has changed", () => {
    expect(upgradeRefusal({ ...ok, status: "BACKUP" }, [maria], "v118")).toBe("locked");
  });

  it("refuses a version that is no longer a target", () => {
    expect(upgradeRefusal(ok, [maria], "v114")).toBe("version no longer available");
    expect(upgradeRefusal(ok, [{ ...maria, versions: [{ ...maria.versions[1], active: false }] }], "v118")).toBe("version no longer available");
  });

  it("refuses while the version list is not loaded", () => {
    expect(upgradeRefusal(ok, undefined, "v118")).toBe("version list not loaded");
  });
});
