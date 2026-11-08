/**
 * EditBackupDialog.test.tsx — the Name-length check composes the shared
 * `maxLengthError` from field-rules.ts, whose message carries no trailing
 * period.
 *
 * RestoreBackupDialog, EditSnapshotDialog, CreateVolumeFromSnapshotDialog and
 * instance-snapshot-list-controller's edit dialog use the same rule — this
 * file is the representative case, not one test per consumer.
 *
 * The trim boundary matters, not just the message: `maxLengthError` counts
 * the TRIMMED value (every surface trims before sending), not the raw string.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { EditBackupDialog } from "./EditBackupDialog";
import type { BackupRow } from "./backup-config";

function backup(): BackupRow {
  return {
    id: "bk-1",
    name: "demo-backup",
    status: "available",
    size: 20,
    volume_id: "vol-1",
    incremental: false,
    created: "01 Jan 2026",
    createdAt: "2026-01-01T00:00:00Z",
    data_ts: "01 Jan 2026, 00:00",
    dataTsAt: "2026-01-01T00:00:00Z",
    updated: "01 Jan 2026",
    updatedAt: "2026-01-01T00:00:00Z",
    container: "backups",
    has_dependent: false,
    object_count: 3,
    snapshot_id: null,
    fail_reason: "",
    az: "nova",
    desc: "",
    meta: {},
  };
}

describe("EditBackupDialog — Name length", () => {
  it("shows the shared rule's message, with no trailing period, over the limit", async () => {
    const user = userEvent.setup();
    render(<EditBackupDialog open backup={backup()} onClose={() => {}} />);

    const nameField = screen.getByLabelText(/^Name/);
    await user.clear(nameField);
    // Paste rather than type: 256 keystrokes re-render this controlled field
    // 256 times, which put the test within a loaded run's reach of vitest's
    // 5000ms default. One input event travels the same change path.
    await user.click(nameField);
    await user.paste("a".repeat(256));

    expect(screen.getByText("Name must be 255 characters or fewer")).toBeInTheDocument();
    expect(screen.queryByText("Name must be 255 characters or fewer.")).not.toBeInTheDocument();
  });

  it("accepts a name padded with trailing spaces past 255 raw characters, since the trimmed value fits", async () => {
    const user = userEvent.setup();
    render(<EditBackupDialog open backup={backup()} onClose={() => {}} />);

    const nameField = screen.getByLabelText(/^Name/);
    await user.clear(nameField);
    await user.click(nameField);
    await user.paste(`${"a".repeat(250)}      `); // 250 + 6 spaces = 256 raw chars, 250 trimmed

    expect(screen.queryByText(/Name must be 255 characters or fewer/)).not.toBeInTheDocument();
  });
});
