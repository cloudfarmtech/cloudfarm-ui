/**
 * snapshot-dialogs.test.tsx — unit tests for the Snapshot dialogs' VALIDATION
 * logic, exercised through a render (the validation is inline in the component,
 * so it is asserted via the submit-button gate + the onCreate payload rather than
 * restated). No network — these are pure-logic surfaces.
 *
 *  - CreateVolumeFromSnapshotDialog: size FLOOR = default = snapshot.size. The
 *    floor is STRUCTURAL — the canonical `NumberStepper` clamps to `min`, so a
 *    sub-floor (or empty) size cannot be entered at all and there is no
 *    "sub-floor disables submit" gate.
 *  - CreateSnapshotDialog: Force is required ONLY for an in-use source — submit
 *    is gated until Force is enabled, and the emitted payload carries force only
 *    then.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";

import { CreateVolumeFromSnapshotDialog } from "./CreateVolumeFromSnapshotDialog";
import { CreateSnapshotDialog } from "./CreateSnapshotDialog";
import type { SnapshotRow } from "./snapshot-config";
import type { VolumeCandidate } from "./snapshot-config";

const snapshot: SnapshotRow = {
  id: "s1a2",
  name: "web-data-snap",
  status: "available",
  size: 200,
  volume_id: "v1",
  created: "28 Jun 2026",
  createdAt: "2026-06-28T09:14:00Z",
  updated: "28 Jun 2026",
  updatedAt: "2026-06-28T09:14:00Z",
  progress: 100,
  desc: "",
  meta: {},
  sourceName: "web-data",
};

beforeEach(() => {
  vi.clearAllMocks();
});

/* ===========================================================================
 * CreateVolumeFromSnapshotDialog — size-floor validation
 * ========================================================================= */

// The submit label is generated from the verb — `create` → "Create" — and the
// resource is named by the generated title ("Create Volume").
function createBtn() {
  return screen.getByRole("button", { name: "Create" });
}
function stepUp() {
  return screen.getByRole("button", { name: "Increase" });
}
function stepDown() {
  return screen.getByRole("button", { name: "Decrease" });
}
function sizeValue() {
  // The stepper's value is a typed input between its two buttons, so read it as
  // a value rather than as text.
  return (document.getElementById("cf-snap-vol-size") as HTMLInputElement | null)?.value;
}

describe("CreateVolumeFromSnapshotDialog — size floor = default = snapshot.size", () => {
  it("opens with size defaulted to the snapshot's size and submit enabled", () => {
    render(
      <CreateVolumeFromSnapshotDialog open snapshot={snapshot} onClose={() => {}} onCreate={() => {}} />,
    );
    expect(sizeValue()).toBe("200");
    expect(createBtn()).toBeEnabled();
  });

  it("keeps the lede about what a restore does as the footer note, not a body line", () => {
    render(
      <CreateVolumeFromSnapshotDialog open snapshot={snapshot} onClose={() => {}} onCreate={() => {}} />,
    );
    expect(
      screen.getByText(
        "Provisions a new, independent volume from this snapshot. The snapshot is unchanged.",
      ),
    ).toBeInTheDocument();
    // The snapshot it restores is named in the read-only block.
    expect(screen.getByText("web-data-snap")).toBeInTheDocument();
  });

  it("the floor is structural: at snapshot.size the Decrease control is disabled", () => {
    render(
      <CreateVolumeFromSnapshotDialog open snapshot={snapshot} onClose={() => {}} onCreate={() => {}} />,
    );
    expect(stepDown()).toBeDisabled();
    expect(sizeValue()).toBe("200");
    // Submit stays enabled — the boundary (== snapshot.size) is a valid size.
    expect(createBtn()).toBeEnabled();
  });

  it("a value ABOVE the floor (can grow) is valid, and can step back down to it", () => {
    render(
      <CreateVolumeFromSnapshotDialog open snapshot={snapshot} onClose={() => {}} onCreate={() => {}} />,
    );
    fireEvent.click(stepUp());
    expect(sizeValue()).toBe("210");
    expect(stepDown()).toBeEnabled();
    expect(createBtn()).toBeEnabled();
    fireEvent.click(stepDown());
    expect(sizeValue()).toBe("200");
    expect(stepDown()).toBeDisabled();
  });

  it("submits the snapshot id, trimmed name, and the chosen size", () => {
    const onCreate = vi.fn();
    render(
      <CreateVolumeFromSnapshotDialog open snapshot={snapshot} onClose={() => {}} onCreate={onCreate} />,
    );
    for (let i = 0; i < 10; i += 1) fireEvent.click(stepUp()); // 200 → 300 in 10 GiB steps
    fireEvent.click(createBtn());
    expect(onCreate).toHaveBeenCalledWith({
      snapshotId: "s1a2",
      name: "web-data-snap-restore",
      size: 300,
    });
  });

  it("a blank name disables submit (name required)", () => {
    render(
      <CreateVolumeFromSnapshotDialog open snapshot={snapshot} onClose={() => {}} onCreate={() => {}} />,
    );
    const name = document.getElementById("cf-snap-vol-name") as HTMLInputElement;
    fireEvent.change(name, { target: { value: "   " } });
    expect(createBtn()).toBeDisabled();
  });
});

/* ===========================================================================
 * CreateSnapshotDialog — Force required only for an in-use source
 * ========================================================================= */

const volumes: VolumeCandidate[] = [
  { id: "v-avail", name: "scratch", size: 50, status: "available" },
  { id: "v-inuse", name: "db-primary", size: 500, status: "in-use", attached: "db-host-01" },
];

// CreateSnapshotDialog is a FormDialog: the submit label is generated from the
// verb — `create` → "Create" — and the resource is named by the dialog title
// ("Create Snapshot").
function snapBtn() {
  return screen.getByRole("button", { name: "Create" });
}
function pickVolume(name: string) {
  // The combobox trigger is a text input; focusing opens the option list.
  const input = screen.getByPlaceholderText("Search volumes by name…");
  fireEvent.click(input);
  const listbox = screen.getByRole("listbox");
  fireEvent.click(within(listbox).getByText(name));
}

describe("CreateSnapshotDialog — Force gating per source status", () => {
  it("submit is disabled until a source volume is picked", () => {
    render(<CreateSnapshotDialog open volumes={volumes} onClose={() => {}} onCreate={() => {}} />);
    expect(snapBtn()).toBeDisabled();
  });

  it("an AVAILABLE source needs no Force — submit enabled, payload carries force:false", () => {
    const onCreate = vi.fn();
    render(<CreateSnapshotDialog open volumes={volumes} onClose={() => {}} onCreate={onCreate} />);
    pickVolume("scratch");
    // No Force control for an available volume.
    expect(screen.queryByRole("switch")).toBeNull();
    expect(snapBtn()).toBeEnabled();
    fireEvent.click(snapBtn());
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({ volumeId: "v-avail", sourceName: "scratch", force: false }),
    );
  });

  it("an IN-USE source reveals a required Force toggle — submit gated until it is on", () => {
    render(<CreateSnapshotDialog open volumes={volumes} onClose={() => {}} onCreate={() => {}} />);
    pickVolume("db-primary");
    // Force control appears and submit is blocked until it is enabled.
    const sw = screen.getByRole("switch");
    expect(snapBtn()).toBeDisabled();
    fireEvent.click(sw);
    expect(snapBtn()).toBeEnabled();
  });

  it("an IN-USE source emits force:true once Force is enabled", () => {
    const onCreate = vi.fn();
    render(<CreateSnapshotDialog open volumes={volumes} onClose={() => {}} onCreate={onCreate} />);
    pickVolume("db-primary");
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(snapBtn());
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({ volumeId: "v-inuse", sourceName: "db-primary", force: true }),
    );
  });
});
