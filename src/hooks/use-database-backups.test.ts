/**
 * use-database-backups.test.ts — row mapping, the incremental-chain walk, the
 * delete gate and the cascade pruning behind `/database-backups`.
 */

import { describe, expect, test } from "vitest";

import type { TroveBackup } from "@/lib/openstack/trove";
import {
  shouldPollBackups,
  backupDeleteBlock,
  pruneCascaded,
  RUNNING_BACKUP_EXPIRY_MS,
  toDatabaseBackupRows,
  type DatabaseBackupRow,
} from "./use-database-backups";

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

describe("shouldPollBackups", () => {
  const settled = [backup({ id: "a" }), backup({ id: "b" })];

  test("polls while a backup runs", () => {
    expect(shouldPollBackups([...settled, backup({ id: "c", status: "NEW" })], new Set())).toBe(true);
  });

  test("polls while an accepted delete is still listed, and stops once it is gone", () => {
    expect(shouldPollBackups(settled, new Set(["a"]))).toBe(true);
    expect(shouldPollBackups([backup({ id: "b" })], new Set(["a"]))).toBe(false);
  });

  test("does not poll a settled list", () => {
    expect(shouldPollBackups(settled, new Set())).toBe(false);
    expect(shouldPollBackups(undefined, new Set(["a"]))).toBe(false);
  });
});
