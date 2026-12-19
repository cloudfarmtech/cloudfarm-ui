/**
 * k8s-detail-dialogs.test.tsx — reset-on-open coverage for the Kubernetes detail dialogs.
 * It pins AddNodegroupDialog's fresh-seed behavior on a second open, since its flavor-id
 * initializer is the trickiest of the dialogs (it derives from `flavors`/`seedFlavors`
 * rather than a plain default), and the UpgradeDialog's rendering.
 */
import { describe, it, expect, vi } from "vitest";
import * as React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { AddNodegroupDialog, UpgradeDialog, type FlavorOption } from "./k8s-detail-dialogs";

const FLAVORS_A: FlavorOption[] = [{ id: "f-a", name: "m1.small", vcpus: 2, ram: 4096 }];
const FLAVORS_B: FlavorOption[] = [{ id: "f-b", name: "m1.large", vcpus: 8, ram: 16384 }];

/** The three eligible flavors of the e2e fixture, in the order the picker offers them. */
const FLAVORS_MIXED: FlavorOption[] = [
  { id: "f-control", name: "mem.4vcpu.16gb", vcpus: 4, ram: 16384 },
  { id: "f-worker", name: "std.2vcpu.4gb", vcpus: 2, ram: 4096 },
  { id: "f-gpu", name: "acc.8vcpu.32gb", vcpus: 8, ram: 32768 },
];

function Harness({
  flavors,
  seedFlavors,
}: {
  flavors: FlavorOption[];
  seedFlavors?: (string | undefined)[];
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Add node group
      </button>
      <AddNodegroupDialog
        open={open}
        onClose={() => setOpen(false)}
        flavors={flavors}
        seedFlavors={seedFlavors}
        onSubmit={() => setOpen(false)}
      />
    </>
  );
}

describe("AddNodegroupDialog — reset on open", () => {
  it("shows fresh defaults on a second open, not the first open's stale name", async () => {
    const user = userEvent.setup();
    render(<Harness flavors={FLAVORS_A} />);

    await user.click(screen.getByRole("button", { name: "Add node group" }));
    const nameField = await screen.findByLabelText(/Name/);
    await user.type(nameField, "gpu-pool");
    expect(nameField).toHaveValue("gpu-pool");

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Add node group" }));

    const reopenedNameField = await screen.findByLabelText(/Name/);
    expect(reopenedNameField).toHaveValue("");
  });

  it("re-seeds the flavor selection from the flavor list current at the open it mounted with", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Harness flavors={FLAVORS_A} />);

    await user.click(screen.getByRole("button", { name: "Add node group" }));
    expect(screen.getByLabelText(/Worker flavor/)).toHaveValue("f-a");
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    rerender(<Harness flavors={FLAVORS_B} />);
    await user.click(screen.getByRole("button", { name: "Add node group" }));
    expect(await screen.findByLabelText(/Worker flavor/)).toHaveValue("f-b");
  });
});

describe("AddNodegroupDialog — a flavor list that arrives after the dialog is open", () => {
  it("seeds from the cluster once the list lands, rather than reporting the first option", async () => {
    // The flavor list is its own query. If opening the dialog before it settles decided the
    // flavor for good, the seed would resolve against an empty option list, and a native
    // <select> with a value matching no option DISPLAYS AND REPORTS its first one. Here that
    // first one is the control-plane flavor, so an operator who opened this dialog early and
    // pressed Add would put a worker node group on a control-plane-sized flavor without ever
    // choosing it.
    const user = userEvent.setup();
    const { rerender } = render(<Harness flavors={[]} seedFlavors={["f-worker"]} />);
    await user.click(screen.getByRole("button", { name: "Add node group" }));

    rerender(<Harness flavors={FLAVORS_MIXED} seedFlavors={["f-worker"]} />);

    expect(await screen.findByLabelText(/Worker flavor/)).toHaveValue("f-worker");
  });

  it("keeps a choice the operator has already made when the list changes underneath", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Harness flavors={FLAVORS_MIXED} seedFlavors={["f-worker"]} />);
    await user.click(screen.getByRole("button", { name: "Add node group" }));

    await user.selectOptions(screen.getByLabelText(/Worker flavor/), "f-gpu");
    rerender(<Harness flavors={FLAVORS_MIXED} seedFlavors={["f-worker"]} />);

    expect(screen.getByLabelText(/Worker flavor/)).toHaveValue("f-gpu");
  });
});

describe("AddNodegroupDialog — a count that is not a whole number", () => {
  it("states the shared rule for `abc` and `1.5` and adds nothing, instead of reading 1.5 as 1", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<AddNodegroupDialog open onClose={() => {}} flavors={FLAVORS_A} onSubmit={onSubmit} />);

    await user.type(screen.getByLabelText(/Name/), "gpu-pool");
    const count = screen.getByRole("textbox", { name: /Desired node count/ });
    for (const raw of ["abc", "1.5"]) {
      await user.clear(count);
      await user.type(count, raw);
      expect(count).toHaveValue(raw);
      expect(screen.getByText("Node count must be an integer")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    }
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- *
 * UpgradeDialog                                                              *
 * -------------------------------------------------------------------------- */

// The cluster upgrade ACTION is not enabled, so the menu row that opens this dialog is
// inactive and no e2e journey can reach it. The dialog itself stays built and parked behind
// one flag, so its own rendering is pinned here — the tier that can still reach it. The
// candidate FILTER (newer-than-current, !hidden) is `upgradeCandidates` and lives in
// k8s-detail-view.test.ts; the mutation and its toast grammar live in
// use-k8s-detail-actions.test.tsx.
describe("UpgradeDialog", () => {
  const CANDIDATES = [
    { id: "t-1362", version: "1.36.2" },
    { id: "t-1356", version: "1.35.6" },
  ];

  it("offers one option per candidate, in the order given, and submits the selected template id", async () => {
    const onSubmit = vi.fn();
    render(
      <UpgradeDialog open onClose={() => {}} candidates={CANDIDATES} onSubmit={onSubmit} />,
    );
    const select = screen.getByRole("combobox", { name: /Target version/ });
    expect(
      Array.from(select.querySelectorAll("option")).map((o) => o.textContent),
    ).toEqual(["Kubernetes 1.36.2", "Kubernetes 1.35.6"]);

    // Newest first is the picker's opening selection — no click needed to take
    // the ordinary upgrade.
    await userEvent.click(screen.getByRole("button", { name: "Upgrade" }));
    expect(onSubmit).toHaveBeenCalledWith("t-1362");
  });

  it("submits the SECOND candidate when it is chosen", async () => {
    const onSubmit = vi.fn();
    render(
      <UpgradeDialog open onClose={() => {}} candidates={CANDIDATES} onSubmit={onSubmit} />,
    );
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: /Target version/ }),
      "t-1356",
    );
    await userEvent.click(screen.getByRole("button", { name: "Upgrade" }));
    expect(onSubmit).toHaveBeenCalledWith("t-1356");
  });

  // A cluster already on the newest template has nothing to pick. There is no
  // control to label, so the field renders the picker's EMPTY state and submit
  // closes — never a live button that would swallow the click.
  it("renders the empty picker state with no select and a closed submit when there are no candidates", () => {
    render(<UpgradeDialog open onClose={() => {}} candidates={[]} onSubmit={() => {}} />);
    expect(screen.queryByRole("combobox", { name: /Target version/ })).toBeNull();
    expect(screen.getByText("No newer template available")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upgrade" })).toBeDisabled();
  });

  // The empty state prints the sentence once: in the field slot, where the missing control
  // is. The footer note drops out rather than restating it.
  it("says 'No newer template available' exactly once", () => {
    render(<UpgradeDialog open onClose={() => {}} candidates={[]} onSubmit={() => {}} />);
    expect(screen.getAllByText("No newer template available")).toHaveLength(1);
  });
});
