/**
 * use-database-backups.test.ts — the poll rule behind `/database-backups`.
 */

import { describe, expect, test } from "vitest";

import type { TroveBackup } from "@/lib/openstack/trove";
import { shouldPollBackups } from "./use-database-backups";

function backup(over: Partial<TroveBackup> & { id: string }): TroveBackup {
  return {
    name: over.id,
    status: "COMPLETED",
    created: "2026-09-20T03:00:00",
    instance_id: "i-1",
    ...over,
  };
}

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
