/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  type VolumeActionKey,
  type VolumeFacts,
  ERROR_STATUSES,
  PROGRESS_STATUSES,
  dialogConfig,
  eligible,
  isError,
  isProgress,
  menuReason,
  primaryDisabled,
  reason,
  resolveToast,
} from "./volume-actions";
import { volumeStatusLabel } from "./volume-config";
import { VERBS, confirmTitle, confirmVerbLabel } from "@/lib/notifications";

/**
 * Volumes (Cinder) business logic.
 *
 * The expected matrices are transcribed from the intended `isProgress` /
 * `isError` / `eligible` / `reason` / `config` rules, NOT derived from the
 * implementation — so these assertions validate the code against the contract
 * rather than restating it.
 */

/* The full 20-member Cinder status union. */
const ALL_STATUSES = [
  "available",
  "in-use",
  "creating",
  "deleting",
  "attaching",
  "detaching",
  "backing-up",
  "restoring-backup",
  "downloading",
  "uploading",
  "retyping",
  "extending",
  "awaiting-transfer",
  "maintenance",
  "reserved",
  "error",
  "error_deleting",
  "error_backing-up",
  "error_restoring",
  "error_extending",
] as const;

// Expected buckets (transcribed, independent of the implementation).
const SPEC_GOOD = ["available", "in-use"];
const SPEC_PROGRESS = [
  "creating",
  "deleting",
  "attaching",
  "detaching",
  "backing-up",
  "restoring-backup",
  "downloading",
  "uploading",
  "retyping",
  "extending",
  "awaiting-transfer",
  "maintenance",
  "reserved",
];
const SPEC_ERROR = [
  "error",
  "error_deleting",
  "error_backing-up",
  "error_restoring",
  "error_extending",
];

function facts(over: Partial<VolumeFacts> = {}): VolumeFacts {
  return {
    name: "data-prod-01",
    size: 100,
    status: "available",
    attached: false,
    bootable: false,
    hasSnapshots: false,
    attachments: [],
    ...over,
  };
}

/* ===========================================================================
 * Status buckets — the 20-member union maps to good / progress / error.
 * ========================================================================= */

describe("status buckets", () => {
  it("the union is exactly 20 members, partitioned 2 + 13 + 5", () => {
    expect(ALL_STATUSES).toHaveLength(20);
    expect(SPEC_GOOD).toHaveLength(2);
    expect(SPEC_PROGRESS).toHaveLength(13);
    expect(SPEC_ERROR).toHaveLength(5);
    expect(SPEC_GOOD.length + SPEC_PROGRESS.length + SPEC_ERROR.length).toBe(20);
  });

  it("every status falls in exactly one bucket (no overlap, no gap)", () => {
    for (const s of ALL_STATUSES) {
      const inProgress = isProgress(s);
      const inError = isError(s);
      const inGood = !inProgress && !inError;
      // exactly one of the three is true
      expect([inProgress, inError, inGood].filter(Boolean)).toHaveLength(1);
    }
  });

  it("good statuses are neither progress nor error", () => {
    for (const s of SPEC_GOOD) {
      expect(isProgress(s)).toBe(false);
      expect(isError(s)).toBe(false);
    }
  });

  it("the 13 spinner statuses are progress (and drive auto-refresh)", () => {
    for (const s of SPEC_PROGRESS) expect(isProgress(s)).toBe(true);
    // Set membership matches the expected set exactly.
    expect([...PROGRESS_STATUSES].sort()).toEqual([...SPEC_PROGRESS].sort());
  });

  it("the 5 error_* statuses are error", () => {
    for (const s of SPEC_ERROR) expect(isError(s)).toBe(true);
    expect([...ERROR_STATUSES].sort()).toEqual([...SPEC_ERROR].sort());
  });

  it("'reserved' and 'awaiting-transfer' and 'maintenance' are spinner (poll) states", () => {
    expect(isProgress("reserved")).toBe(true);
    expect(isProgress("awaiting-transfer")).toBe(true);
    expect(isProgress("maintenance")).toBe(true);
  });

  it("error_restoring/error_extending are error, not progress", () => {
    expect(isProgress("error_restoring")).toBe(false);
    expect(isError("error_restoring")).toBe(true);
    expect(isProgress("error_extending")).toBe(false);
    expect(isError("error_extending")).toBe(true);
  });

  it("an unknown status is neither progress nor error (treated as good/neutral)", () => {
    expect(isProgress("frobnicating")).toBe(false);
    expect(isError("frobnicating")).toBe(false);
  });
});

/* "is transitioning" predicate used for polling. */
describe("transition predicate for polling", () => {
  it("returns true iff the status is in the progress bucket", () => {
    for (const s of ALL_STATUSES) {
      expect(isProgress(s)).toBe(SPEC_PROGRESS.includes(s));
    }
  });
});

/* Status presentation label mapping. */
describe("volumeStatusLabel", () => {
  it("maps every known status to a human label", () => {
    expect(volumeStatusLabel("available")).toBe("Available");
    expect(volumeStatusLabel("in-use")).toBe("In use");
    expect(volumeStatusLabel("backing-up")).toBe("Backing up");
    expect(volumeStatusLabel("awaiting-transfer")).toBe("Awaiting transfer");
    expect(volumeStatusLabel("error_deleting")).toBe("Error deleting");
    expect(volumeStatusLabel("error_backing-up")).toBe("Error backing up");
  });

  it("falls back to the raw status for an unknown value (never blank)", () => {
    expect(volumeStatusLabel("frobnicating")).toBe("frobnicating");
  });
});

/* ===========================================================================
 * Action state-gating — eligible() + reason() per representative state.
 * ========================================================================= */

describe("eligible() — nothing while transitioning", () => {
  const ALL_KEYS: VolumeActionKey[] = [
    "edit",
    "snapshot",
    "backup",
    "image",
    "clone",
    "revert",
    "attach",
    "detach",
    "extend",
    "retype",
    "bootable",
    "transfer",
    "delete",
    "resetstatus",
    "migrate",
    "forcedelete",
  ];

  it("disables every action for any spinner status", () => {
    for (const status of SPEC_PROGRESS) {
      for (const key of ALL_KEYS) {
        expect(eligible(key, facts({ status }))).toBe(false);
      }
    }
  });
});

describe("eligible() — delete", () => {
  it("is enabled when available", () => {
    expect(eligible("delete", facts({ status: "available" }))).toBe(true);
  });
  it("is enabled for every error_* status", () => {
    for (const status of SPEC_ERROR) {
      expect(eligible("delete", facts({ status }))).toBe(true);
    }
  });
  it("is blocked when in-use", () => {
    expect(eligible("delete", facts({ status: "in-use", attached: true }))).toBe(false);
  });
  it("reason for in-use is 'in use, detach the volume first', for other non-deletable is 'in use'", () => {
    expect(reason("delete", facts({ status: "in-use", attached: true }))).toBe("in use, detach the volume first");
    // any status that is not available/in-use/error → "in use" fallback branch
    expect(reason("delete", facts({ status: "available" }))).toBe("in use");
  });
});

describe("eligible() — detach", () => {
  it("only when in-use (or otherwise attached)", () => {
    expect(eligible("detach", facts({ status: "in-use", attached: true }))).toBe(true);
    expect(eligible("detach", facts({ status: "available", attached: false }))).toBe(false);
  });
  it("disabled reason is 'not attached'", () => {
    expect(reason("detach", facts({ status: "available", attached: false }))).toBe("not attached");
  });
});

describe("eligible() — attach", () => {
  it("only when available and not already attached", () => {
    expect(eligible("attach", facts({ status: "available", attached: false }))).toBe(true);
    expect(eligible("attach", facts({ status: "available", attached: true }))).toBe(false);
    expect(eligible("attach", facts({ status: "in-use", attached: true }))).toBe(false);
  });
  it("reason is 'already attached' vs 'available only'", () => {
    expect(reason("attach", facts({ status: "available", attached: true }))).toBe("already attached");
    expect(reason("attach", facts({ status: "in-use", attached: true }))).toBe("already attached");
    expect(reason("attach", facts({ status: "error", attached: false }))).toBe("available only");
  });
});

describe("eligible() — create snapshot/backup/image (available OR in-use+force)", () => {
  it("enabled when available", () => {
    expect(eligible("snapshot", facts({ status: "available" }))).toBe(true);
    expect(eligible("backup", facts({ status: "available" }))).toBe(true);
    expect(eligible("image", facts({ status: "available" }))).toBe(true);
  });
  it("enabled when in-use (force path)", () => {
    const inUse = facts({ status: "in-use", attached: true });
    expect(eligible("snapshot", inUse)).toBe(true);
    expect(eligible("backup", inUse)).toBe(true);
    expect(eligible("image", inUse)).toBe(true);
  });
  it("disabled in an error state", () => {
    expect(eligible("snapshot", facts({ status: "error" }))).toBe(false);
  });
  it("snapshot dialog adds a Force field only when the volume is in-use/attached", () => {
    const free = dialogConfig("snapshot", facts({ status: "available", attached: false }));
    const inUse = dialogConfig("snapshot", facts({ status: "in-use", attached: true }));
    expect(free?.fields?.some((f) => f.key === "force")).toBe(false);
    expect(inUse?.fields?.some((f) => f.key === "force")).toBe(true);
    // force default seeded from attached
    expect(inUse?.initial?.force).toBe(true);
  });
});

describe("eligible() — extend (available OR in-use)", () => {
  it("enabled available and in-use", () => {
    expect(eligible("extend", facts({ status: "available" }))).toBe(true);
    expect(eligible("extend", facts({ status: "in-use", attached: true }))).toBe(true);
  });
  it("disabled in error/transitioning", () => {
    expect(eligible("extend", facts({ status: "error" }))).toBe(false);
    expect(eligible("extend", facts({ status: "extending" }))).toBe(false);
  });
});

describe("eligible() — change bootable (available + detached)", () => {
  it("enabled only when available and detached", () => {
    expect(eligible("bootable", facts({ status: "available", attached: false }))).toBe(true);
    expect(eligible("bootable", facts({ status: "available", attached: true }))).toBe(false);
    expect(eligible("bootable", facts({ status: "in-use", attached: true }))).toBe(false);
  });
  it("reason is 'in use, detach the volume first' when attached, else 'available only'", () => {
    expect(reason("bootable", facts({ status: "available", attached: true }))).toBe("in use, detach the volume first");
    expect(reason("bootable", facts({ status: "error", attached: false }))).toBe("available only");
  });
});

describe("eligible() — create transfer (available + detached)", () => {
  it("enabled only when available and detached", () => {
    expect(eligible("transfer", facts({ status: "available", attached: false }))).toBe(true);
    expect(eligible("transfer", facts({ status: "available", attached: true }))).toBe(false);
    expect(eligible("transfer", facts({ status: "in-use", attached: true }))).toBe(false);
  });
});

describe("eligible() — clone (available + detached)", () => {
  it("enabled when available", () => {
    expect(eligible("clone", facts({ status: "available", attached: false }))).toBe(true);
  });
  it("disabled when in-use", () => {
    expect(eligible("clone", facts({ status: "in-use", attached: true }))).toBe(false);
  });
  it("reason is 'in use, detach the volume first' when attached, else 'available only'", () => {
    expect(reason("clone", facts({ status: "available", attached: true }))).toBe("in use, detach the volume first");
    expect(reason("clone", facts({ status: "error", attached: false }))).toBe("available only");
  });
});

describe("eligible() — revert to snapshot (available + hasSnapshots)", () => {
  it("enabled only when available AND the volume has snapshots", () => {
    expect(eligible("revert", facts({ status: "available", hasSnapshots: true }))).toBe(true);
    expect(eligible("revert", facts({ status: "available", hasSnapshots: false }))).toBe(false);
    expect(eligible("revert", facts({ status: "in-use", hasSnapshots: true, attached: true }))).toBe(false);
  });
  it("reason is 'in use, detach the volume first' off-available, 'no snapshots' when available but none", () => {
    expect(reason("revert", facts({ status: "in-use", attached: true }))).toBe("in use, detach the volume first");
    expect(reason("revert", facts({ status: "available", hasSnapshots: false }))).toBe("no snapshots");
  });

  // Size preflight. Cinder's revert-to-snapshot (mv 3.40+) targets the volume's
  // LATEST snapshot and 400s unless `snapshot.size === volume.size` (e.g. the
  // volume was extended after the snapshot was taken). `latestSnapshotSize` is
  // optional and FAILS OPEN when absent (mirrors the `ownerProjectId` idiom in
  // volume-edit-gate) so callers that don't carry per-snapshot size data (the
  // volumes list / bulk actions) are not blocked — only the detail screen, which
  // has the snapshot rows loaded, supplies it for the strict check.
  it("disabled when the latest snapshot's size differs from the volume's current size", () => {
    expect(
      eligible("revert", facts({ status: "available", hasSnapshots: true, size: 100, latestSnapshotSize: 80 })),
    ).toBe(false);
  });
  it("enabled when the latest snapshot's size equals the volume's current size", () => {
    expect(
      eligible("revert", facts({ status: "available", hasSnapshots: true, size: 100, latestSnapshotSize: 100 })),
    ).toBe(true);
  });
  it("fails open (enabled) when latestSnapshotSize is not supplied", () => {
    expect(
      eligible("revert", facts({ status: "available", hasSnapshots: true, size: 100 })),
    ).toBe(true);
  });
  it("reason is 'size mismatch' when sizes differ", () => {
    expect(
      reason("revert", facts({ status: "available", hasSnapshots: true, size: 100, latestSnapshotSize: 80 })),
    ).toBe("size mismatch");
  });
  it("menuReason keeps 'size mismatch' (non-obvious, actionable)", () => {
    expect(
      menuReason("revert", facts({ status: "available", hasSnapshots: true, size: 100, latestSnapshotSize: 80 })),
    ).toBe("size mismatch");
  });
});

describe("menuReason() — row-menu hint allowlist over reason()", () => {
  it("keeps the two actionable dependency blockers verbatim", () => {
    expect(menuReason("delete", facts({ status: "in-use", attached: true }))).toBe("in use, detach the volume first");
    expect(menuReason("revert", facts({ status: "available", hasSnapshots: false }))).toBe("no snapshots");
  });
  it("strips obvious transient / wrong-state reasons (label-only menu item)", () => {
    // operation in progress, in use, available only, already attached, not attached
    expect(menuReason("delete", facts({ status: "creating" }))).toBeUndefined();
    expect(menuReason("delete", facts({ status: "available" }))).toBeUndefined();
    expect(menuReason("clone", facts({ status: "error", attached: false }))).toBeUndefined();
    expect(menuReason("attach", facts({ status: "available", attached: true }))).toBeUndefined();
    expect(menuReason("detach", facts({ status: "available", attached: false }))).toBeUndefined();
  });
});

describe("eligible() — edit is always allowed off-transition", () => {
  it("enabled in available, in-use, and error states", () => {
    expect(eligible("edit", facts({ status: "available" }))).toBe(true);
    expect(eligible("edit", facts({ status: "in-use", attached: true }))).toBe(true);
    expect(eligible("edit", facts({ status: "error" }))).toBe(true);
  });
});

describe("eligible() — admin actions (resetstatus / migrate / forcedelete)", () => {
  it("are allowed in error and in-use (only blocked while transitioning)", () => {
    for (const key of ["resetstatus", "migrate", "forcedelete"] as VolumeActionKey[]) {
      expect(eligible(key, facts({ status: "error" }))).toBe(true);
      expect(eligible(key, facts({ status: "in-use", attached: true }))).toBe(true);
      expect(eligible(key, facts({ status: "deleting" }))).toBe(false);
    }
  });
});

/* ===========================================================================
 * Size-floor / grow-only validation — extend strictly greater.
 * ========================================================================= */

describe("extend size-floor (grow-only)", () => {
  const cfg = dialogConfig("extend", facts({ size: 100, status: "available" }))!;

  // No preset grow: a `size: v.size + 50` default would let an inattentive
  // confirm over-allocate 50 GiB of quota/capacity. The NumberStepper starts at
  // the CURRENT size as the floor: a concrete number it can display, but not
  // itself a valid (actionable) submission — `valid` still demands strictly
  // greater, so no accidental grow ships just by opening the dialog.
  it("seeds minSize AND the starting value to the current size (no +50 default)", () => {
    expect(cfg.minSize).toBe(100);
    expect(cfg.initial?.size).toBe(100);
  });

  it("empty value is invalid (submit stays disabled until a size is entered)", () => {
    expect(cfg.valid?.({ size: "" })).toBe(false);
  });

  it("equal to current size is INVALID (strictly greater) — the untouched floor blocks submit, not an inline error", () => {
    expect(cfg.valid?.({ size: 100 })).toBe(false);
    // No `fieldError` for this kind (see the code comment): the NumberStepper
    // clamps to `min`, so the only reachable "invalid" value is the untouched
    // floor itself, and an ever-present error under an untouched field is
    // naggy before input.
    expect(cfg.fieldError).toBeUndefined();
  });

  it("one less than current is invalid", () => {
    expect(cfg.valid?.({ size: 99 })).toBe(false);
  });

  it("one more than current is valid (boundary)", () => {
    expect(cfg.valid?.({ size: 101 })).toBe(true);
  });
});

/* ===========================================================================
 * Volume-scoped Create backup: no parent selector, and an Incremental that
 * Cinder would reject can never be submitted.
 * ========================================================================= */

describe("volume-scoped Create backup dialog", () => {
  it("has NO 'Full backup' / baseBackup parent selector", () => {
    // Cinder's POST /backups accepts no parent id; the base is implicit.
    const cfg = dialogConfig("backup", facts({ status: "available" }))!;
    expect(cfg.fields?.some((f) => f.key === "baseBackup")).toBe(false);
    expect(cfg.initial?.baseBackup).toBeUndefined();
    // Only name / desc / backupType (+ force when attached) remain.
    expect(cfg.fields?.map((f) => f.key)).toEqual(["name", "desc", "backupType"]);
  });

  it("keeps the Full/Incremental Type select, defaulting to Full", () => {
    const cfg = dialogConfig("backup", facts({ status: "available" }))!;
    const type = cfg.fields?.find((f) => f.key === "backupType");
    expect(type?.options).toEqual(["Full", "Incremental"]);
    expect(cfg.initial?.backupType).toBe("Full");
  });

  it("Full is ALWAYS submittable — even with no base and even if the volume grew", () => {
    const noBase = dialogConfig("backup", facts({ status: "available", size: 200 }))!;
    expect(noBase.valid?.({ backupType: "Full" })).toBe(true);
    expect(noBase.fieldError?.("backupType", { backupType: "Full" })).toBeNull();

    const grown = dialogConfig(
      "backup",
      facts({ status: "available", size: 200, backupBase: { hasBase: true, baseSize: 100 } }),
    )!;
    expect(grown.valid?.({ backupType: "Full" })).toBe(true);
  });

  it("Incremental is BLOCKED when the volume has no prior backup (safe default when base facts absent)", () => {
    const cfg = dialogConfig("backup", facts({ status: "available", size: 100 }))!;
    expect(cfg.valid?.({ backupType: "Incremental" })).toBe(false);
    expect(cfg.fieldError?.("backupType", { backupType: "Incremental" })).toMatch(
      /has no prior full backup\. Take a full backup first/,
    );
  });

  it("Incremental is BLOCKED when the volume grew past its latest available backup", () => {
    const cfg = dialogConfig(
      "backup",
      facts({ status: "available", size: 150, backupBase: { hasBase: true, baseSize: 100 } }),
    )!;
    expect(cfg.valid?.({ backupType: "Incremental" })).toBe(false);
    // Copy names the sizes so the user knows what to do (100 GiB → 150 GiB).
    expect(cfg.fieldError?.("backupType", { backupType: "Incremental" })).toMatch(
      /has grown since its last backup \(100 GiB → 150 GiB\)\. Take a new full backup first/,
    );
  });

  it("Incremental is ALLOWED when the volume size still matches the latest available backup", () => {
    const cfg = dialogConfig(
      "backup",
      facts({ status: "available", size: 100, backupBase: { hasBase: true, baseSize: 100 } }),
    )!;
    expect(cfg.valid?.({ backupType: "Incremental" })).toBe(true);
    expect(cfg.fieldError?.("backupType", { backupType: "Incremental" })).toBeNull();
  });

  it("the block error is scoped to the Type field only (name field never carries it)", () => {
    const cfg = dialogConfig("backup", facts({ status: "available", size: 100 }))!;
    expect(cfg.fieldError?.("name", { backupType: "Incremental" })).toBeNull();
  });

  it("explicit { hasBase: false } blocks Incremental (never an ungated submit from the list path)", () => {
    const cfg = dialogConfig(
      "backup",
      facts({ status: "available", size: 100, backupBase: { hasBase: false } }),
    )!;
    expect(cfg.valid?.({ backupType: "Incremental" })).toBe(false);
  });
});

/* ===========================================================================
 * Attachment name-join in the detach dialog.
 * ========================================================================= */

describe("detach dialog — attachment join", () => {
  it("single attachment → a confirm dialog naming the instance + device", () => {
    const cfg = dialogConfig(
      "detach",
      facts({
        status: "in-use",
        attached: true,
        attachments: [{ server_id: "a3f9", serverName: "web-prod-01", device: "/dev/vdb" }],
      }),
    )!;
    expect(cfg.kind).toBe("confirm");
    expect(cfg.body).toContain("web-prod-01");
    expect(cfg.body).toContain("/dev/vdb");
  });

  it("no attachments → confirm body falls back to 'its instance' (never blank)", () => {
    const cfg = dialogConfig("detach", facts({ status: "in-use", attached: true, attachments: [] }))!;
    expect(cfg.kind).toBe("confirm");
    expect(cfg.body).toContain("its instance");
  });
});

/* Delete confirm — destructive type-to-confirm + cascade semantics. */
describe("delete dialog — destructive confirmation + cascade", () => {
  it("requires typing the exact volume name to confirm and offers cascade when the volume has snapshots", () => {
    const cfg = dialogConfig(
      "delete",
      facts({ name: "legacy-data", status: "available", hasSnapshots: true }),
    )!;
    expect(cfg.kind).toBe("confirm");
    expect(cfg.name).toBe("legacy-data");
    expect(cfg.requireType).toBe("legacy-data");
    expect(cfg.cascade).toBe(true);
  });
});

/* ===========================================================================
 * An unchecked "Force" (backup / snapshot on an in-use volume) or unchecked
 * cascade (delete with snapshots) blocks submit with an inline explanation,
 * like the extend-then-incremental gate above — the user never submits into a
 * guaranteed Cinder 400.
 * ========================================================================= */

describe("snapshot dialog blocks submit when Force is required but unchecked", () => {
  it("in-use volume, Force pre-checked by default → submit enabled", () => {
    const cfg = dialogConfig("snapshot", facts({ status: "in-use", attached: true }))!;
    expect(cfg.initial?.force).toBe(true);
    expect(primaryDisabled(cfg, { ...cfg.initial })).toBe(false);
  });

  it("in-use volume, Force manually unchecked → submit BLOCKED (not left to a Cinder 400)", () => {
    const cfg = dialogConfig("snapshot", facts({ status: "in-use", attached: true }))!;
    const vals = { ...cfg.initial, force: false };
    expect(primaryDisabled(cfg, vals)).toBe(true);
    expect(cfg.valid?.(vals)).toBe(false);
    expect(cfg.fieldError?.("force", vals)).toMatch(/is in use\. Select Force/);
  });

  it("available (not attached) volume never needs Force → submit enabled either way", () => {
    const cfg = dialogConfig("snapshot", facts({ status: "available", attached: false }))!;
    expect(cfg.fields?.some((f) => f.key === "force")).toBe(false);
    expect(primaryDisabled(cfg, { ...cfg.initial })).toBe(false);
  });
});

describe("backup dialog blocks submit when Force is required but unchecked", () => {
  it("in-use volume, Force manually unchecked → submit BLOCKED", () => {
    const cfg = dialogConfig("backup", facts({ status: "in-use", attached: true, size: 100 }))!;
    const vals = { ...cfg.initial, backupType: "Full", force: false };
    expect(primaryDisabled(cfg, vals)).toBe(true);
    expect(cfg.fieldError?.("force", vals)).toMatch(/is in use\. Select Force/);
  });

  it("in-use volume, Force checked, Full type → submit enabled", () => {
    const cfg = dialogConfig("backup", facts({ status: "in-use", attached: true, size: 100 }))!;
    const vals = { ...cfg.initial, backupType: "Full", force: true };
    expect(primaryDisabled(cfg, vals)).toBe(false);
  });

  it("still blocks Incremental with no base even when Force is satisfied (both gates independent)", () => {
    const cfg = dialogConfig("backup", facts({ status: "in-use", attached: true, size: 100 }))!;
    const vals = { ...cfg.initial, backupType: "Incremental", force: true };
    expect(primaryDisabled(cfg, vals)).toBe(true);
    expect(cfg.fieldError?.("backupType", vals)).toMatch(/has no prior full backup/);
  });
});

describe("delete dialog blocks submit when the volume has snapshots and cascade is unchecked", () => {
  it("volume with snapshots, name typed correctly, cascade left unchecked → submit BLOCKED", () => {
    const cfg = dialogConfig("delete", facts({ name: "legacy-data", status: "available", hasSnapshots: true }))!;
    expect(cfg.cascadeRequired).toBe(true);
    const vals = { __confirmText: "legacy-data", __cascade: false };
    expect(primaryDisabled(cfg, vals)).toBe(true);
    expect(cfg.valid?.(vals)).toBe(false);
  });

  it("volume with snapshots, name typed correctly, cascade checked → submit enabled", () => {
    const cfg = dialogConfig("delete", facts({ name: "legacy-data", status: "available", hasSnapshots: true }))!;
    const vals = { __confirmText: "legacy-data", __cascade: true };
    expect(primaryDisabled(cfg, vals)).toBe(false);
  });

  it("volume without snapshots → cascade not required, submit enabled on name match alone", () => {
    const cfg = dialogConfig("delete", facts({ name: "legacy-data", status: "available", hasSnapshots: false }))!;
    expect(cfg.cascadeRequired).toBe(false);
    const vals = { __confirmText: "legacy-data", __cascade: false };
    expect(primaryDisabled(cfg, vals)).toBe(false);
  });

  it("volume without snapshots → cascade checkbox itself is not offered (nothing to cascade)", () => {
    const cfg = dialogConfig("delete", facts({ name: "legacy-data", status: "available", hasSnapshots: false }))!;
    expect(cfg.cascade).toBeFalsy();
  });

  it("requireType still gates submit until the name matches, even with cascade satisfied", () => {
    const cfg = dialogConfig("delete", facts({ name: "legacy-data", status: "available", hasSnapshots: true }))!;
    const vals = { __confirmText: "wrong-name", __cascade: true };
    expect(primaryDisabled(cfg, vals)).toBe(true);
  });

  it("forcedelete (requireType, no valid/cascade) is gated by the typed name alone", () => {
    const cfg = dialogConfig("forcedelete", facts({ name: "legacy-data", status: "error" }))!;
    expect(primaryDisabled(cfg, { __confirmText: "legacy-data" })).toBe(false);
    expect(primaryDisabled(cfg, { __confirmText: "wrong" })).toBe(true);
  });
});

/* Live dialog option overrides (attach instances, retype types). */
describe("dialogConfig live overrides", () => {
  it("attach uses live instances when provided, placeholders otherwise", () => {
    const live = dialogConfig("attach", facts({ status: "available" }), {
      instances: [{ value: "srv-1", label: "real-instance" }],
    })!;
    const field = live.fields?.find((f) => f.key === "instance");
    expect(field?.options).toEqual([{ value: "srv-1", label: "real-instance" }]);
    // The instance is NOT preselected — see "Attach dialog — the target
    // instance must be chosen". Attaching to whichever instance happened to
    // sort first is not a default worth having.
    expect(live.initial?.instance).toBe("");

    const fallback = dialogConfig("attach", facts({ status: "available" }))!;
    const fb = fallback.fields?.find((f) => f.key === "instance");
    expect((fb?.options?.length ?? 0)).toBeGreaterThan(0);
  });

  it("retype uses live volume types when provided", () => {
    const live = dialogConfig("retype", facts({ status: "available" }), {
      volumeTypes: ["gold", "silver", "bronze"],
    })!;
    const field = live.fields?.find((f) => f.key === "vtype");
    expect(field?.options).toEqual(["gold", "silver", "bronze"]);
  });
});

/* bootable confirm body flips with the current flag — the button itself is
 * generated ("Change", bare) and does not carry the direction. */
describe("change-bootable dialog body", () => {
  it("describes clearing the flag when set, marking it when not", () => {
    expect(dialogConfig("bootable", facts({ bootable: true, status: "available" }))?.body).toContain(
      "Clears the bootable flag",
    );
    expect(dialogConfig("bootable", facts({ bootable: false, status: "available" }))?.body).toContain(
      "Marks the volume bootable",
    );
  });
});

/* ---- the volume is TOP-LEVEL in this slot → Title Case title ------------- */
/*
 * The title and the confirm button are both GENERATED from `VERBS.delete` +
 * resourceType "volume" — `confirmTitle` Title-Cases a top-level resource,
 * `confirmVerbLabel` stays the bare verb. This test pins the GENERATOR's
 * output directly, since `VolumeDialogConfig` carries neither string.
 *
 * The counterpart pins are in VolumesDetailClient.test.tsx, where the Snapshots
 * and Backups ROW deletes are sentence case because those nouns sit in a
 * sub-resource slot. One rule — casing follows the slot — two visible outcomes.
 */
describe("Delete volume — confirm-title casing", () => {
  it("titles the dialog 'Delete Volume' while the confirm button stays the bare verb 'Delete'", () => {
    expect(confirmTitle(VERBS.delete, "volume", 1)).toBe("Delete Volume");
    expect(confirmVerbLabel(VERBS.delete)).toBe("Delete");
  });
});

describe("Change volume type dialog — opens on the volume's OWN type", () => {
  const TYPES = ["Premium", "Fast", "Standard", "__DEFAULT__"];

  // A fixed position in the type list is unrelated to this volume: seeding one
  // would misreport the current type, and a confirm that touched nothing would
  // retype the volume to whatever sat at that index.
  it("preselects the volume's current type, not a fixed slot in the list", () => {
    const cfg = dialogConfig("retype", facts({ volumeType: "Fast" }), { volumeTypes: TYPES })!;
    expect(cfg.initial?.vtype).toBe("Fast");
  });

  it("names the current type in the dialog note", () => {
    const cfg = dialogConfig("retype", facts({ volumeType: "Fast" }), { volumeTypes: TYPES })!;
    expect(cfg.note).toContain("Fast");
  });

  it("blocks submitting the type the volume already has", () => {
    const cfg = dialogConfig("retype", facts({ volumeType: "Fast" }), { volumeTypes: TYPES })!;
    expect(cfg.valid?.({ vtype: "Fast" })).toBe(false);
    expect(cfg.fieldError?.("vtype", { vtype: "Fast" })).toContain("already Fast");
  });

  it("allows a genuinely different type", () => {
    const cfg = dialogConfig("retype", facts({ volumeType: "Fast" }), { volumeTypes: TYPES })!;
    expect(cfg.valid?.({ vtype: "Premium" })).toBe(true);
    expect(cfg.fieldError?.("vtype", { vtype: "Premium" })).toBeNull();
  });

  // Fails open: a caller with no type data (the bulk/list paths) must keep a
  // usable dialog rather than get a wrong preselect or an unsatisfiable guard.
  it("falls back to no same-type guard when the current type is unknown", () => {
    const cfg = dialogConfig("retype", facts({}), { volumeTypes: TYPES })!;
    expect(cfg.valid?.({ vtype: "Premium" })).toBe(true);
    expect(cfg.valid?.({ vtype: TYPES[0] })).toBe(true);
  });

  // A display string that is not one of the offered types (Cinder reported
  // none → DASH, or a placeholder label) must not be preselected.
  it("ignores a current type that is not in the offered list", () => {
    const cfg = dialogConfig("retype", facts({ volumeType: "—" }), { volumeTypes: TYPES })!;
    expect(cfg.initial?.vtype).toBe("Premium");
    expect(cfg.valid?.({ vtype: "Premium" })).toBe(true);
  });
});

describe("Attach dialog — the target instance must be chosen", () => {
  const INSTANCES = [
    { value: "srv-1", label: "app-2" },
    { value: "srv-2", label: "app-1" },
  ];

  // Defaulting to `instances[0]` would let a confirm that touched nothing attach
  // the volume to whichever instance happens to sort first.
  it("starts with no instance selected", () => {
    const cfg = dialogConfig("attach", facts({ status: "available" }), { instances: INSTANCES })!;
    expect(cfg.initial?.instance).toBe("");
  });

  it("keeps submit disabled until one is picked", () => {
    const cfg = dialogConfig("attach", facts({ status: "available" }), { instances: INSTANCES })!;
    expect(primaryDisabled(cfg, { instance: "", device: "" })).toBe(true);
    expect(primaryDisabled(cfg, { instance: "srv-2", device: "" })).toBe(false);
  });
});

describe("Change bootable confirm — says which property moves, and where to", () => {
  it("spells out Disabled → Enabled for a non-bootable volume", () => {
    const cfg = dialogConfig("bootable", facts({ bootable: false }))!;
    expect(cfg.facts).toEqual([{ label: "Bootable", value: "Disabled → Enabled" }]);
  });

  it("spells out Enabled → Disabled for a bootable volume", () => {
    const cfg = dialogConfig("bootable", facts({ bootable: true }))!;
    expect(cfg.facts).toEqual([{ label: "Bootable", value: "Enabled → Disabled" }]);
  });

  it("keeps raw HTTP status codes out of the confirmation copy", () => {
    const cfg = dialogConfig("bootable", facts({ bootable: false }))!;
    expect(resolveToast(cfg, {})?.[1]).not.toMatch(/\(\d{3}\)/);
  });
});

describe("Revert confirm — names the restore point", () => {
  it("names the snapshot and when it was taken", () => {
    const cfg = dialogConfig(
      "revert",
      facts({ hasSnapshots: true, latestSnapshotName: "nightly-2", latestSnapshotCreated: "03 Sept 2026, 08:36" }),
    )!;
    expect(cfg.body).toContain("nightly-2");
    expect(cfg.facts).toEqual([
      { label: "Restore point", value: "nightly-2" },
      { label: "Taken", value: "03 Sept 2026, 08:36" },
    ]);
  });

  it("falls back to the generic wording when no snapshot name is carried", () => {
    const cfg = dialogConfig("revert", facts({ hasSnapshots: true }))!;
    expect(cfg.facts).toBeUndefined();
    expect(cfg.body).toContain("most recent snapshot");
  });
});

describe("Edit toast — reports the name the volume has AFTER the edit", () => {
  it("names the new name after a rename", () => {
    const cfg = dialogConfig("edit", facts({ name: "data-vol" }))!;
    const [title, body] = resolveToast(cfg, { name: "data-vol-edited", desc: "" })!;
    expect(title).toContain("data-vol-edited");
    expect(body).toContain("data-vol is now data-vol-edited");
  });

  it("stays simple when only the description changed", () => {
    const cfg = dialogConfig("edit", facts({ name: "data-vol" }))!;
    const [, body] = resolveToast(cfg, { name: "data-vol", desc: "new" })!;
    expect(body).toBe("data-vol — name & description saved.");
  });
});

describe("Extend dialog copy", () => {
  it("does not leak a Cinder microversion into user copy", () => {
    const cfg = dialogConfig("extend", facts({ size: 100 }))!;
    expect(cfg.note).not.toMatch(/3\.\d+/);
    expect(cfg.note).toContain("Grow only");
  });
});
