/**
 * backup-dialogs.test.tsx — unit tests for the Backup dialogs' VALIDATION /
 * payload-shaping logic, exercised through a render (the logic is inline in the
 * components, so it is asserted via the submit-button gate + the emitted payload
 * rather than restated). No network — these are pure-logic surfaces.
 *
 *  - CreateBackupDialog: auto-Force (force in the payload ONLY for an in-use
 *    source); incremental toggle gated until a base full backup exists (hasFull);
 *    the incremental flag rides through.
 *  - RestoreBackupDialog: existing-restore candidate filter (available AND
 *    size >= backup size; boundary == size included); New vs Existing payload
 *    mode mapping (mutually exclusive name / volume_id); overwrite acknowledgement
 *    gate.
 *
 * Delete backup goes through the shared `ConfirmDialog` pattern (see
 * `src/components/patterns/ConfirmDialog.tsx`) for its confirm-and-submit UI.
 * The Cinder dependent-backups 400 (and other error-path) behavior lives in the
 * hook/toast layer, not in ConfirmDialog (which has no error path) — see
 * `src/hooks/use-backup-actions.test.ts` (`dependentBackups400()` / `op.error`
 * verbatim assertions).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";

import { CreateBackupDialog } from "./CreateBackupDialog";
import { RestoreBackupDialog } from "./RestoreBackupDialog";
import type { BackupRow, VolumeCandidate } from "./backup-config";

beforeEach(() => {
  vi.clearAllMocks();
});

/* ===========================================================================
 * Shared fixtures
 * ========================================================================= */

const volumes: VolumeCandidate[] = [
  { id: "v-avail", name: "scratch", size: 50, status: "available" },
  { id: "v-inuse", name: "db-primary", size: 500, status: "in-use", attached: "db-host-01" },
  { id: "v-big", name: "backup-store", size: 1000, status: "available" },
];

// hasFull: only v-big already has a base full backup → incremental allowed there.
const hasFull: Record<string, boolean> = { "v-big": true };

function backup(over: Partial<BackupRow> = {}): BackupRow {
  return {
    id: "bk1-3a0e",
    name: "web-data-full-0628",
    status: "available",
    size: 200,
    volume_id: "b1c4-77a0",
    incremental: false,
    created: "28 Jan 2025",
    createdAt: "2025-01-28T02:00:00Z",
    data_ts: "28 Jan 2025 02:00",
    dataTsAt: "2025-01-28T02:00:00Z",
    updated: "28 Jan 2025",
    updatedAt: "2025-01-28T02:00:00Z",
    container: "cf-backups",
    has_dependent: false,
    object_count: 412,
    snapshot_id: null,
    fail_reason: "",
    az: "az-1",
    desc: "",
    meta: {},
    sourceName: "web-data",
    ...over,
  };
}

/* ===========================================================================
 * CreateBackupDialog — auto-Force + incremental gating
 * ========================================================================= */

// FormDialog generates the submit label from the verb — `create` → "Create";
// the resource is named by the dialog title ("Create Backup"), not restated on
// the button. Restore still passes an explicit `submit.label`, so its two
// helpers below keep asserting the full phrase.
function createBtn() {
  return screen.getByRole("button", { name: "Create" });
}
function pickSource(name: string) {
  const input = screen.getByPlaceholderText("Search volumes by name…");
  fireEvent.focus(input);
  const listbox = screen.getByRole("listbox");
  fireEvent.click(within(listbox).getByText(name));
}

describe("CreateBackupDialog — auto-Force per source status", () => {
  it("submit is disabled until a source volume is picked", () => {
    render(<CreateBackupDialog open volumes={volumes} hasFull={hasFull} onClose={() => {}} onCreate={() => {}} />);
    expect(createBtn()).toBeDisabled();
  });

  it("an AVAILABLE source emits force:false (no auto-Force)", () => {
    const onCreate = vi.fn();
    render(<CreateBackupDialog open volumes={volumes} hasFull={hasFull} onClose={() => {}} onCreate={onCreate} />);
    pickSource("scratch");
    expect(createBtn()).toBeEnabled();
    fireEvent.click(createBtn());
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({ volumeId: "v-avail", sourceName: "scratch", force: false }),
    );
  });

  it("an IN-USE source auto-sets force:true in the payload", () => {
    const onCreate = vi.fn();
    render(<CreateBackupDialog open volumes={volumes} hasFull={hasFull} onClose={() => {}} onCreate={onCreate} />);
    pickSource("db-primary");
    expect(createBtn()).toBeEnabled();
    fireEvent.click(createBtn());
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({ volumeId: "v-inuse", sourceName: "db-primary", force: true }),
    );
  });
});

describe("CreateBackupDialog — incremental requires a base full backup (hasFull)", () => {
  it("disables the incremental switch on a volume with NO base full, leaving submit enabled", () => {
    render(<CreateBackupDialog open volumes={volumes} hasFull={hasFull} onClose={() => {}} onCreate={() => {}} />);
    pickSource("scratch"); // v-avail — NOT in hasFull
    expect(createBtn()).toBeEnabled(); // full backup is fine
    expect(screen.getByRole("switch")).toBeDisabled(); // no base → can't even turn it on
    fireEvent.click(screen.getByRole("switch")); // no-op: switch is disabled
    expect(createBtn()).toBeEnabled(); // incremental never turned on → still gated safely
  });

  it("a volume WITH a base full backup allows incremental and rides the flag through", () => {
    const onCreate = vi.fn();
    render(<CreateBackupDialog open volumes={volumes} hasFull={hasFull} onClose={() => {}} onCreate={onCreate} />);
    pickSource("backup-store"); // v-big — IS in hasFull
    fireEvent.click(screen.getByRole("switch")); // incremental ON
    expect(createBtn()).toBeEnabled();
    fireEvent.click(createBtn());
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({ volumeId: "v-big", incremental: true }),
    );
  });

  it("a full (incremental OFF) backup is allowed on a volume with no base", () => {
    const onCreate = vi.fn();
    render(<CreateBackupDialog open volumes={volumes} hasFull={hasFull} onClose={() => {}} onCreate={onCreate} />);
    pickSource("scratch");
    fireEvent.click(createBtn());
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ incremental: false }));
  });
});

/* ===========================================================================
 * RestoreBackupDialog — existing-candidate filter + mode mapping
 * ========================================================================= */

// floor = backup.size = 200. Candidates must be available AND size >= 200.
const restoreVolumes: VolumeCandidate[] = [
  { id: "too-small", name: "tiny-vol", size: 100, status: "available" }, // < floor → excluded
  { id: "exact", name: "exact-vol", size: 200, status: "available" }, // == floor → INCLUDED (boundary)
  { id: "big-avail", name: "roomy-vol", size: 600, status: "available" }, // > floor → included
  { id: "inuse-big", name: "busy-vol", size: 800, status: "in-use", attached: "host-x" }, // not available → excluded
];

function restoreBtnNew() {
  return screen.getByRole("button", { name: /restore to new volume/i });
}
function restoreBtnExisting() {
  return screen.getByRole("button", { name: /overwrite & restore/i });
}
function pickTarget(name: string) {
  const input = screen.getByPlaceholderText("Search volumes…");
  fireEvent.focus(input);
  const listbox = screen.getByRole("listbox");
  fireEvent.click(within(listbox).getByText(name));
}
function chooseExistingMode() {
  fireEvent.click(screen.getByRole("radio", { name: /existing volume/i }));
}

describe("RestoreBackupDialog — NEW mode payload (mutually exclusive name)", () => {
  it("defaults the name to '<backup>-restore' and emits mode:new with name only", () => {
    const onRestore = vi.fn();
    render(
      <RestoreBackupDialog open backup={backup()} volumes={restoreVolumes} onClose={() => {}} onRestore={onRestore} />,
    );
    fireEvent.click(restoreBtnNew());
    expect(onRestore).toHaveBeenCalledTimes(1);
    const payload = onRestore.mock.calls[0][0];
    expect(payload.mode).toBe("new");
    expect(payload.name).toBe("web-data-full-0628-restore");
    expect("volume_id" in payload).toBe(false);
    expect(payload.volumeId).toBeUndefined();
  });

  it("a blank name disables the New submit (name required)", () => {
    render(
      <RestoreBackupDialog open backup={backup()} volumes={restoreVolumes} onClose={() => {}} onRestore={() => {}} />,
    );
    const name = document.getElementById("cf-restore-name") as HTMLInputElement;
    fireEvent.change(name, { target: { value: "   " } });
    expect(restoreBtnNew()).toBeDisabled();
  });
});

describe("RestoreBackupDialog — existing-candidate filter (available AND size >= backup size)", () => {
  it("offers only available volumes at least the backup's size (boundary == size included)", () => {
    render(
      <RestoreBackupDialog open backup={backup({ size: 200 })} volumes={restoreVolumes} onClose={() => {}} onRestore={() => {}} />,
    );
    chooseExistingMode();
    const input = screen.getByPlaceholderText("Search volumes…");
    fireEvent.focus(input);
    const listbox = screen.getByRole("listbox");
    // Included: the == floor boundary and the larger available volume.
    expect(within(listbox).getByText("exact-vol")).toBeInTheDocument();
    expect(within(listbox).getByText("roomy-vol")).toBeInTheDocument();
    // Excluded: too small, and the in-use (not available) one.
    expect(within(listbox).queryByText("tiny-vol")).toBeNull();
    expect(within(listbox).queryByText("busy-vol")).toBeNull();
  });

  it("shows the no-eligible-volume notice when nothing is large enough", () => {
    render(
      <RestoreBackupDialog
        open
        backup={backup({ size: 5000 })}
        volumes={restoreVolumes}
        onClose={() => {}}
        onRestore={() => {}}
      />,
    );
    chooseExistingMode();
    expect(screen.getByText(/No available volume is at least/i)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Search volumes…")).toBeNull();
  });
});

describe("RestoreBackupDialog — EXISTING mode payload + overwrite gate", () => {
  it("requires picking a target AND acknowledging the overwrite before submit", () => {
    render(
      <RestoreBackupDialog open backup={backup()} volumes={restoreVolumes} onClose={() => {}} onRestore={() => {}} />,
    );
    chooseExistingMode();
    expect(restoreBtnExisting()).toBeDisabled(); // no target yet
    pickTarget("roomy-vol");
    expect(restoreBtnExisting()).toBeDisabled(); // target but not acknowledged
    fireEvent.click(screen.getByRole("checkbox"));
    expect(restoreBtnExisting()).toBeEnabled();
  });

  it("emits mode:existing with volume_id + targetName only (mutually exclusive, no name)", () => {
    const onRestore = vi.fn();
    render(
      <RestoreBackupDialog open backup={backup()} volumes={restoreVolumes} onClose={() => {}} onRestore={onRestore} />,
    );
    chooseExistingMode();
    pickTarget("roomy-vol");
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(restoreBtnExisting());
    const payload = onRestore.mock.calls[0][0];
    expect(payload.mode).toBe("existing");
    expect(payload.volumeId).toBe("big-avail");
    expect(payload.targetName).toBe("roomy-vol");
    expect(payload.name).toBeUndefined();
  });
});
