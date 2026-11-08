/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  BACKUP_STATUS,
  backupMeta,
  isBackupProgress,
  isBackupError,
  isBackupUnknown,
  backupActionGate,
  backupsConfig,
  type BackupRow,
} from "./backup-config";

/**
 * Volume Backups (Cinder) status bucketing, kebab action gate and column value getters.
 *
 * The expected buckets are transcribed from the Cinder 6-member backup status set, not derived
 * from the implementation, so these assertions validate the code against the contract rather
 * than restating it. Any unknown/future status must map to the PROGRESS tone so a new Cinder
 * release never renders an unhandled state.
 */

// The full 6-member Cinder backup status union.
const ALL_STATUSES = [
  "available",
  "creating",
  "restoring",
  "deleting",
  "error",
  "error_deleting",
] as const;

// Spec buckets (transcribed, independent of impl).
const SPEC_GOOD = ["available"];
const SPEC_PROGRESS = ["creating", "restoring", "deleting"];
const SPEC_ERROR = ["error", "error_deleting"];

describe("backup status buckets — 6 members partitioned 1 + 3 + 2", () => {
  it("the union is exactly 6 members, partitioned 1 + 3 + 2", () => {
    expect(ALL_STATUSES).toHaveLength(6);
    expect(SPEC_GOOD).toHaveLength(1);
    expect(SPEC_PROGRESS).toHaveLength(3);
    expect(SPEC_ERROR).toHaveLength(2);
    expect(SPEC_GOOD.length + SPEC_PROGRESS.length + SPEC_ERROR.length).toBe(6);
  });

  it("the BACKUP_STATUS map covers exactly the 6 known statuses", () => {
    expect(Object.keys(BACKUP_STATUS).sort()).toEqual([...ALL_STATUSES].sort());
  });

  it("every known status falls in exactly one bucket (no overlap, no gap)", () => {
    for (const s of ALL_STATUSES) {
      const inProgress = isBackupProgress(s);
      const inError = isBackupError(s);
      const inGood = !inProgress && !inError;
      expect([inProgress, inError, inGood].filter(Boolean)).toHaveLength(1);
    }
  });

  it("'available' is the lone terminal/good status (neither progress nor error)", () => {
    for (const s of SPEC_GOOD) {
      expect(backupMeta(s).bucket).toBe("good");
      expect(isBackupProgress(s)).toBe(false);
      expect(isBackupError(s)).toBe(false);
    }
  });

  it("creating/restoring/deleting are the 3 progress statuses", () => {
    for (const s of SPEC_PROGRESS) {
      expect(backupMeta(s).bucket).toBe("progress");
      expect(isBackupProgress(s)).toBe(true);
      expect(isBackupError(s)).toBe(false);
    }
  });

  it("error / error_deleting are the 2 error statuses (terminal for polling)", () => {
    for (const s of SPEC_ERROR) {
      expect(backupMeta(s).bucket).toBe("error");
      expect(isBackupError(s)).toBe(true);
      // error_* are NOT progress → the transition poll stops on them.
      expect(isBackupProgress(s)).toBe(false);
    }
  });

  it("maps each status to its human label", () => {
    expect(backupMeta("available").label).toBe("Available");
    expect(backupMeta("creating").label).toBe("Creating");
    expect(backupMeta("restoring").label).toBe("Restoring");
    expect(backupMeta("deleting").label).toBe("Deleting");
    expect(backupMeta("error_deleting").label).toBe("Error deleting");
  });
});

// An unrecognized status falls into the dedicated `unknown` bucket, so the chip renders a
// neutral grey dot (never a spinner). It is still treated as in-flight for the polling/gating
// gate (isBackupProgress stays true, so `anyBackupTransitioning` and `backupActionGate` keep
// their behavior until it resolves to a known terminal state); the neutral chip is routed via
// `isBackupUnknown`, which the cell checks first.
describe("unknown / future status → neutral chip bucket (never a spinner)", () => {
  it("backupMeta falls back to the `unknown` bucket for an unrecognized status", () => {
    const meta = backupMeta("frobnicating");
    expect(meta.bucket).toBe("unknown");
    // The label echoes the raw status verbatim (never blank, never Title-cased).
    expect(meta.label).toBe("frobnicating");
  });

  it("isBackupUnknown is true only for an unmapped status", () => {
    expect(isBackupUnknown("frobnicating")).toBe(true);
    expect(isBackupUnknown("")).toBe(true);
    for (const s of ALL_STATUSES) expect(isBackupUnknown(s)).toBe(false);
  });

  it("isBackupError is false for an unknown status (poll is not an error stop)", () => {
    expect(isBackupError("frobnicating")).toBe(false);
    expect(isBackupError("")).toBe(false);
  });

  it("an unknown status still counts as in-flight for the poll gate (isBackupProgress true)", () => {
    // Decoupled: the CHIP is neutral, but the poll keeps running because we
    // don't recognize the state — it may still be transitioning.
    expect(isBackupProgress("frobnicating")).toBe(true);
    expect(isBackupProgress("")).toBe(true);
  });
});

/* ===========================================================================
 * backupActionGate — kebab Restore / Edit / Delete availability per status
 * + has_dependent_backups delete gating
 * ========================================================================= */

function gateRow(over: Partial<Pick<BackupRow, "status" | "has_dependent">>) {
  return backupActionGate({ status: "available", has_dependent: false, ...over });
}

describe("backupActionGate — Restore is offered ONLY at available", () => {
  it("Restore enabled at available, disabled in every other status", () => {
    expect(gateRow({ status: "available" }).canRestore).toBe(true);
    for (const s of ["creating", "restoring", "deleting", "error", "error_deleting"]) {
      expect(gateRow({ status: s }).canRestore).toBe(false);
    }
  });
});

describe("backupActionGate — Edit/Delete at terminal states; progress gates off", () => {
  it("Edit + Delete enabled at available / error / error_deleting (no dependents)", () => {
    for (const s of ["available", "error", "error_deleting"]) {
      const g = gateRow({ status: s, has_dependent: false });
      expect(g.canEdit).toBe(true);
      expect(g.canDelete).toBe(true);
      expect(g.transient).toBe(false);
    }
  });

  it("a progress status (creating/restoring/deleting) is transient → Edit + Delete off", () => {
    for (const s of ["creating", "restoring", "deleting"]) {
      const g = gateRow({ status: s });
      expect(g.transient).toBe(true);
      expect(g.canEdit).toBe(false);
      expect(g.canDelete).toBe(false);
    }
  });

  it("an unknown status is treated as progress (transient) → Edit + Delete off", () => {
    const g = gateRow({ status: "frobnicating" });
    expect(g.transient).toBe(true);
    expect(g.canEdit).toBe(false);
    expect(g.canDelete).toBe(false);
  });
});

describe("backupActionGate — has_dependent_backups gates Delete OFF (keep-the-row)", () => {
  it("an available backup WITH a dependent chain is delete-disabled (Cinder would 400)", () => {
    const g = gateRow({ status: "available", has_dependent: true });
    expect(g.chainBlocked).toBe(true);
    expect(g.canDelete).toBe(false);
    // Edit + Restore are unaffected by the chain — only Delete is blocked.
    expect(g.canEdit).toBe(true);
    expect(g.canRestore).toBe(true);
  });

  it("the SAME available backup WITHOUT dependents IS deletable", () => {
    const g = gateRow({ status: "available", has_dependent: false });
    expect(g.chainBlocked).toBe(false);
    expect(g.canDelete).toBe(true);
  });

  it("a dependent chain on a NON-terminal status stays blocked (both gates off)", () => {
    const g = gateRow({ status: "creating", has_dependent: true });
    expect(g.canDelete).toBe(false);
  });
});

/* ===========================================================================
 * Column value getters (sortAccessor) — source-volume join + incremental
 * ========================================================================= */

function row(over: Partial<BackupRow> = {}): BackupRow {
  return {
    id: "bk1",
    name: "web-data-full",
    status: "available",
    size: 200,
    volume_id: "v1",
    incremental: false,
    created: "28 Jan 2025",
    createdAt: "2025-01-28T02:00:00Z",
    data_ts: "28 Jan 2025 02:00",
    dataTsAt: "2025-01-28T02:00:00Z",
    updated: "28 Jan 2025",
    updatedAt: "2025-01-28T02:00:00Z",
    container: "cf-backups",
    has_dependent: false,
    object_count: 0,
    snapshot_id: null,
    fail_reason: "",
    az: "az-1",
    desc: "",
    meta: {},
    sourceName: "web-data",
    ...over,
  };
}

function col(key: string) {
  const c = backupsConfig.columns.find((x) => x.key === key);
  if (!c) throw new Error(`no column ${key}`);
  return c;
}

describe("source-volume column sortAccessor — resolved name, else raw id", () => {
  it("sorts by the resolved sourceName when present", () => {
    expect(col("source").sortAccessor!(row({ sourceName: "web-data" }))).toBe("web-data");
  });

  it("falls back to the raw volume_id when the join missed (sourceName null) — never fabricated", () => {
    expect(col("source").sortAccessor!(row({ sourceName: null, volume_id: "f9z9-orphan" }))).toBe(
      "f9z9-orphan",
    );
  });
});

describe("incremental column sortAccessor — Incremental sorts after Full", () => {
  it("Full → 0, Incremental → 1", () => {
    expect(col("incremental").sortAccessor!(row({ incremental: false }))).toBe(0);
    expect(col("incremental").sortAccessor!(row({ incremental: true }))).toBe(1);
  });
});

describe("status column sortAccessor — sorts by the human label", () => {
  it("uses the mapped label, not the raw status", () => {
    expect(col("status").sortAccessor!(row({ status: "error_deleting" }))).toBe("Error deleting");
  });
});
