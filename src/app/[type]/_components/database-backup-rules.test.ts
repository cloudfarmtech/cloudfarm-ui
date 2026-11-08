/**
 * database-backup-rules.test.ts — the create dialog's validators and source
 * gate, and the delete confirm's cascade copy, for `/database-backups`.
 */

import { describe, expect, test } from "vitest";

import {
  backupDescriptionError,
  backupNameError,
  backupSourceBlock,
  BACKUP_NAME_MAX,
} from "./CreateDatabaseBackupDialog";
import { cascadeCount, deleteConsequence } from "./database-backup-list-controller";
import { toDatabaseBackupRows } from "@/hooks/use-database-backups";
import type { TroveBackup } from "@/lib/openstack/trove";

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

describe("backupSourceBlock", () => {
  test("a settled database can be backed up, including one awaiting a restart", () => {
    for (const status of ["ACTIVE", "HEALTHY", "RESTART_REQUIRED"]) expect(backupSourceBlock({ status })).toBeNull();
  });

  test("a database already backing up names that", () => {
    expect(backupSourceBlock({ status: "BACKUP" })).toBe("a backup is already running");
  });

  test("any other state is refused with its label", () => {
    expect(backupSourceBlock({ status: "ERROR" })).toBe("unavailable while error");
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
