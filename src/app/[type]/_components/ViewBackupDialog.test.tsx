import { describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

import { ViewBackupDialog } from "./ViewBackupDialog";
import type { BackupRow } from "./backup-config";

function errorBackup(): BackupRow {
  return {
    id: "bk-scratch-err",
    name: "scratch-adhoc",
    status: "error",
    size: 50,
    volume_id: "vol-scratch",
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
    fail_reason: "object store returned 503 mid-transfer; backup aborted.",
    az: "az-1",
    desc: "",
    meta: {},
    sourceName: "scratch",
  };
}

describe("ViewBackupDialog — error backup", () => {
  it("closes on the first Escape: the status chip opens no tooltip to take it", () => {
    const onClose = vi.fn();
    render(<ViewBackupDialog open onClose={onClose} backup={errorBackup()} onRestore={vi.fn()} />);

    // Focus lands on the first control in the body when the dialog opens. A
    // tooltip trigger there would open on that focus and answer the first
    // Escape by closing itself, leaving the dialog open.
    expect(screen.queryByRole("tooltip")).toBeNull();

    act(() => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("still states the fault verbatim, in the notice", () => {
    render(<ViewBackupDialog open onClose={vi.fn()} backup={errorBackup()} onRestore={vi.fn()} />);
    expect(
      screen.getByText("The service reported: object store returned 503 mid-transfer; backup aborted."),
    ).toBeTruthy();
  });
});
