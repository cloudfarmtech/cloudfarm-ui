/**
 * database-backup-rules.test.ts — row mapping, the incremental-chain walk, the
 * delete and restore gates, the cascade copy and the naming validators behind
 * the database backup surfaces.
 */

import { describe, expect, test } from "vitest";

import type { TroveBackup } from "@/lib/openstack/trove";
import {
  backupDeleteBlock,
  backupDescriptionError,
  backupNameError,
  backupRestoreBlock,
  BACKUP_NAME_MAX,
  cascadeCount,
  deleteConsequence,
  pruneCascaded,
  restoreMinVolumeGb,
  RUNNING_BACKUP_EXPIRY_MS,
  toDatabaseBackupRows,
  type DatabaseBackupRow,
} from "./database-backup-rules";

function backup(over: Partial<TroveBackup> & { id: string }): TroveBackup {
  return {
    name: over.id,
    status: "COMPLETED",
    created: "2026-09-20T03:00:00",
    instance_id: "i-1",
    ...over,
  };
}

function byId(rows: DatabaseBackupRow[]): Record<string, DatabaseBackupRow> {
  return Object.fromEntries(rows.map((r) => [r.id, r]));
}

describe("toDatabaseBackupRows", () => {
  test("maps the wire fields, fusing the datastore and deriving the type from parent_id", () => {
    const [full, incr] = toDatabaseBackupRows([
      backup({ id: "a", size: 1.5, datastore: { type: "MariaDB", version: "11.4" } }),
      backup({ id: "b", parent_id: "a", size: null, description: null }),
    ]);
    expect(full).toMatchObject({ sizeGb: 1.5, incremental: false, datastoreLabel: "MariaDB 11.4" });
    expect(incr).toMatchObject({ sizeGb: null, incremental: true, parentId: "a", description: "", datastoreLabel: "" });
  });

  test("resolves the database name, and leaves it null when the database is gone or the read failed", () => {
    const names = new Map([["i-1", "appdb"]]);
    const [known, deleted, imported] = toDatabaseBackupRows(
      [backup({ id: "a" }), backup({ id: "b", instance_id: "i-gone" }), backup({ id: "c", instance_id: null, status: "RESTORED" })],
      names,
    );
    expect(known.instanceName).toBe("appdb");
    expect(deleted).toMatchObject({ instanceId: "i-gone", instanceName: null });
    expect(imported).toMatchObject({ instanceId: null, instanceName: null });

    const [unjoined] = toDatabaseBackupRows([backup({ id: "a" })], null);
    expect(unjoined).toMatchObject({ instanceId: "i-1", instanceName: null });
  });

  test("sets the restore block from the backup alone", () => {
    const [ok, failed, bare] = toDatabaseBackupRows([
      backup({ id: "a", datastore: { type: "MariaDB", version: "11.4" } }),
      backup({ id: "b", status: "FAILED", datastore: { type: "MariaDB", version: "11.4" } }),
      backup({ id: "c" }),
    ]);
    expect(ok.restoreBlock).toBeNull();
    expect(failed.restoreBlock).toBe("the backup failed");
    expect(bare.restoreBlock).toBe("its datastore is unknown");
  });

  test("collects every incremental descendant recursively, and flags a running one", () => {
    const rows = toDatabaseBackupRows([
      backup({ id: "a" }),
      backup({ id: "b", parent_id: "a" }),
      backup({ id: "c", parent_id: "b", status: "BUILDING" }),
      backup({ id: "d" }),
    ]);
    const m = byId(rows);
    expect(m.a.descendantIds.sort()).toEqual(["b", "c"]);
    expect(m.a.runningDescendantsCreated).toEqual(["2026-09-20T03:00:00"]);
    expect(m.b.descendantIds).toEqual(["c"]);
    expect(m.c.descendantIds).toEqual([]);
    expect(m.d.runningDescendantsCreated).toEqual([]);
  });

  test("a malformed parent cycle terminates", () => {
    const rows = toDatabaseBackupRows([backup({ id: "a", parent_id: "b" }), backup({ id: "b", parent_id: "a" })]);
    expect(byId(rows).a.descendantIds).toEqual(["b"]);
  });
});

describe("backupDeleteBlock", () => {
  const now = Date.parse("2026-09-25T12:00:00Z");
  const row = (over: Partial<TroveBackup>) => toDatabaseBackupRows([backup({ id: "a", ...over })])[0];

  test("a settled backup can be deleted", () => {
    expect(backupDeleteBlock(row({ status: "COMPLETED" }), now)).toBeNull();
    expect(backupDeleteBlock(row({ status: "FAILED" }), now)).toBeNull();
  });

  test("a running backup younger than three days is refused", () => {
    for (const status of ["NEW", "BUILDING", "SAVING"]) {
      expect(backupDeleteBlock(row({ status, created: "2026-09-25T11:00:00" }), now)).toBe("still running");
    }
  });

  test("a running backup stuck past the expiry can be deleted", () => {
    const created = new Date(now - RUNNING_BACKUP_EXPIRY_MS - 60_000).toISOString().replace(/\.\d+Z$/, "");
    expect(backupDeleteBlock(row({ status: "BUILDING", created }), now)).toBeNull();
  });

  test("a backup with a running incremental descendant is refused", () => {
    const [parent] = toDatabaseBackupRows([
      backup({ id: "a" }),
      backup({ id: "b", parent_id: "a", status: "NEW", created: "2026-09-25T11:00:00" }),
    ]);
    expect(backupDeleteBlock(parent, now)).toBe("an incremental backup of it is still running");
  });

  test("a descendant stuck past the expiry does not block — Trove exempts it too", () => {
    const [parent] = toDatabaseBackupRows([
      backup({ id: "a" }),
      backup({ id: "b", parent_id: "a", status: "BUILDING", created: "2026-09-01T00:00:00" }),
    ]);
    expect(backupDeleteBlock(parent, now)).toBeNull();
  });
});

describe("pruneCascaded", () => {
  test("drops a selected backup that another selected backup's cascade already deletes", () => {
    const m = byId(
      toDatabaseBackupRows([
        backup({ id: "a" }),
        backup({ id: "b", parent_id: "a" }),
        backup({ id: "c", parent_id: "b" }),
        backup({ id: "d" }),
      ]),
    );
    const targets = ["c", "a", "d"].map((id) => ({ id, name: id }));
    expect(pruneCascaded(targets, m).map((t) => t.id)).toEqual(["a", "d"]);
  });

  test("keeps a child whose parent is not selected", () => {
    const m = byId(toDatabaseBackupRows([backup({ id: "a" }), backup({ id: "b", parent_id: "a" })]));
    expect(pruneCascaded([{ id: "b", name: "b" }], m)).toEqual([{ id: "b", name: "b" }]);
  });
});

describe("backupNameError", () => {
  test("accepts a name with a letter or digit", () => {
    expect(backupNameError("appdb-20250115-0300")).toBeUndefined();
  });

  test("refuses a name with no letter or digit (Trove's non_empty_string)", () => {
    expect(backupNameError("---")).toBe("Name must contain a letter or a number");
  });

  test("leaves the empty case to the required rule", () => {
    expect(backupNameError("")).toBeUndefined();
  });

  test("caps the length at 255", () => {
    expect(backupNameError("a".repeat(BACKUP_NAME_MAX))).toBeUndefined();
    expect(backupNameError("a".repeat(BACKUP_NAME_MAX + 1))).toBeDefined();
  });
});

describe("backupDescriptionError", () => {
  test("an empty description is fine — it is omitted from the body", () => {
    expect(backupDescriptionError("")).toBeUndefined();
  });

  test("a symbols-only description is refused like a name", () => {
    expect(backupDescriptionError("***")).toBe("Description must contain a letter or a number");
  });
});

describe("delete cascade copy", () => {
  const rows = toDatabaseBackupRows(
    [
      { id: "a" },
      { id: "b", parent_id: "a" },
      { id: "c", parent_id: "b" },
    ].map((b) => ({ name: b.id, status: "COMPLETED", created: "2025-01-15T03:00:00", instance_id: "i-1", ...b }) as TroveBackup),
  );
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));

  test("counts only the descendants not already selected", () => {
    expect(cascadeCount([{ id: "a", name: "a" }], byId)).toBe(2);
    expect(cascadeCount([{ id: "a", name: "a" }, { id: "b", name: "b" }], byId)).toBe(1);
    expect(cascadeCount([{ id: "c", name: "c" }], byId)).toBe(0);
  });

  test("states the cascade before the standing consequence", () => {
    expect(deleteConsequence(0)).not.toMatch(/Also deletes/);
    expect(deleteConsequence(1)).toMatch(/^Also deletes 1 incremental backup built on it\./);
    expect(deleteConsequence(2)).toMatch(/^Also deletes 2 incremental backups built on it\./);
  });
});

describe("backupRestoreBlock", () => {
  const ds = { type: "MariaDB", version: "11.4" };
  const block = (over: Partial<Pick<TroveBackup, "status" | "size" | "datastore">>) =>
    backupRestoreBlock({ status: "COMPLETED", size: 1.42, datastore: ds, ...over });

  test("a completed or imported backup with a datastore can be restored", () => {
    expect(block({ status: "COMPLETED" })).toBeNull();
    expect(block({ status: "RESTORED" })).toBeNull();
  });

  test("a running backup is refused", () => {
    for (const status of ["NEW", "BUILDING", "SAVING"]) expect(block({ status })).toBe("still running");
  });

  test("a failed backup says so", () => {
    expect(block({ status: "FAILED" })).toBe("the backup failed");
  });

  test("any other status is not completed", () => {
    expect(block({ status: "DELETE_FAILED" })).toBe("not completed");
  });

  test("a backup with no datastore type is refused rather than guessed at", () => {
    expect(block({ datastore: undefined })).toBe("its datastore is unknown");
  });

  test("a backup too large for the volume limit is refused, one that exactly fits is not", () => {
    expect(block({ size: 100.2 })).toBe("too large for the 100 GB volume limit");
    expect(block({ size: 100 })).toBeNull();
  });

  test("the status is checked before the datastore and the size", () => {
    expect(block({ status: "FAILED", datastore: undefined, size: 500 })).toBe("the backup failed");
  });
});

describe("restoreMinVolumeGb", () => {
  test("rounds the backup's data up to a whole gigabyte, with a floor of one", () => {
    expect(restoreMinVolumeGb(1.42)).toBe(2);
    expect(restoreMinVolumeGb(2)).toBe(2);
    expect(restoreMinVolumeGb(null)).toBe(1);
    expect(restoreMinVolumeGb(undefined)).toBe(1);
  });
});
