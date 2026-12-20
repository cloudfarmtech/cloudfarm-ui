/**
 * CreateDatabaseBackupDialog.test.ts — the source gate for the create dialog's
 * database picker.
 */

import { describe, expect, test } from "vitest";

import { backupSourceBlock } from "./CreateDatabaseBackupDialog";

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
