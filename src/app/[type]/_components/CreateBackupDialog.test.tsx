import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CreateBackupDialog } from "./CreateBackupDialog";

const VOLUMES = [
  { id: "v1", name: "vol-with-base", size: 10, status: "available" as const, attached: "" },
  { id: "v2", name: "vol-no-base", size: 10, status: "available" as const, attached: "" },
];

function setup(hasFull: Record<string, boolean>) {
  return render(
    <CreateBackupDialog
      open
      onClose={() => {}}
      volumes={VOLUMES}
      hasFull={hasFull}
      onCreate={() => {}}
    />,
  );
}

describe("CreateBackupDialog — incremental toggle", () => {
  it("disables the Incremental switch when the selected volume has no prior full backup", async () => {
    const user = userEvent.setup();
    setup({ v1: true, v2: false });
    await user.click(screen.getByRole("combobox", { name: /source volume/i }));
    await user.click(await screen.findByText("vol-no-base"));
    expect(screen.getByRole("switch", { name: "Incremental backup" })).toBeDisabled();
  });

  it("enables the Incremental switch when the selected volume has a prior full backup", async () => {
    const user = userEvent.setup();
    setup({ v1: true, v2: false });
    await user.click(screen.getByRole("combobox", { name: /source volume/i }));
    await user.click(await screen.findByText("vol-with-base"));
    expect(screen.getByRole("switch", { name: "Incremental backup" })).toBeEnabled();
  });

  it("resets incremental to false when switching to a volume with no base", async () => {
    const user = userEvent.setup();
    setup({ v1: true, v2: false });
    await user.click(screen.getByRole("combobox", { name: /source volume/i }));
    await user.click(await screen.findByText("vol-with-base"));
    await user.click(screen.getByRole("switch", { name: "Incremental backup" }));
    expect(screen.getByRole("switch", { name: "Incremental backup" })).toBeChecked();

    // The picker's own 300ms re-open cooldown (the Combobox's)
    // ignores a focus/click that lands right after a commit — that is what stops a
    // commit's own trailing focus from re-opening the panel it just closed. A real
    // re-pick past the cooldown is a deliberate second interaction, so this test
    // waits it out rather than racing it.
    await new Promise((resolve) => setTimeout(resolve, 320));

    await user.click(screen.getByRole("combobox", { name: /source volume/i }));
    await user.click(await screen.findByText("vol-no-base"));
    expect(screen.getByRole("switch", { name: "Incremental backup" })).not.toBeChecked();
  });

  // The 'Create backup' primary submit draws the archive entity glyph.
  it("the Create submit button carries the archive entity glyph", () => {
    setup({ v1: true, v2: false });
    const submit = screen.getByRole("button", { name: "Create" });
    expect(submit.querySelector("svg")).not.toBeNull();
  });
});

/* ===========================================================================
 * Size preflight: an extended volume can't take an incremental against a stale
 * (smaller) base backup, even though a base exists. The base is the volume's
 * latest `available` backup (any incrementalness) — see the hook.
 * ========================================================================= */

describe("CreateBackupDialog — incremental size preflight", () => {
  const GROWN_VOLUMES = [
    // Grew from 10 GiB (its latest available backup) to 20 GiB — has a base, but
    // the size no longer matches → Cinder would reject the incremental.
    { id: "v1", name: "grown-vol", size: 20, status: "available" as const, attached: "" },
    // Never resized since its latest backup — size still matches.
    { id: "v2", name: "steady-vol", size: 10, status: "available" as const, attached: "" },
  ];
  const hasFull = { v1: true, v2: true };
  const fullBackupSize = { v1: 10, v2: 10 };

  function setupGrown() {
    return render(
      <CreateBackupDialog
        open
        onClose={() => {}}
        volumes={GROWN_VOLUMES}
        hasFull={hasFull}
        fullBackupSize={fullBackupSize}
        onCreate={() => {}}
      />,
    );
  }

  it("disables Incremental with a size reason when the volume outgrew its latest full backup", async () => {
    const user = userEvent.setup();
    setupGrown();
    await user.click(screen.getByRole("combobox", { name: /source volume/i }));
    await user.click(await screen.findByText("grown-vol"));

    const toggle = screen.getByRole("switch", { name: "Incremental backup" });
    expect(toggle).toBeDisabled();
    expect(screen.getByText(/grew since its last backup, from 10 GiB to 20 GiB/i)).toBeInTheDocument();
    // A full (incremental OFF) backup remains allowed on the grown volume.
    // FormDialog generates the submit label from the verb — `create` → "Create";
    // the resource is named by the dialog title ("Create Backup").
    expect(screen.getByRole("button", { name: "Create" })).toBeEnabled();
  });

  it("enables Incremental when the volume size still matches its latest full backup", async () => {
    const user = userEvent.setup();
    setupGrown();
    await user.click(screen.getByRole("combobox", { name: /source volume/i }));
    await user.click(await screen.findByText("steady-vol"));

    expect(screen.getByRole("switch", { name: "Incremental backup" })).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
