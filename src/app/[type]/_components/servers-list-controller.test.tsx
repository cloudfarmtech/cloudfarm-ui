/**
 * servers-list-controller.test.tsx — the controller's own behaviour. The
 * selection bar is local chrome and keeps its `resource-list.module.css`
 * identity check; the dialogs are not — they are the shared `ConfirmDialog`
 * (bulk delete) and `FormDialog` (add tags), whose title, counted confirm label
 * and gate string are GENERATED. So the dialog assertions below check what
 * those dialogs produce, never a hand-written string.
 */

import { useState } from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { useServersListController } from "./servers-list-controller";
import type { VmRow } from "./resource-config";
import { SERVER_ACTION_CONSEQUENCE } from "./_lib/server-action-consequences";
import type { BulkActionRunner } from "./vm-actions";
import styles from "../resource-list.module.css";

function row(over: Partial<VmRow> & { id: string; name: string }): VmRow {
  return {
    image_name: "Ubuntu 24.04 LTS",
    image_id: null,
    az: "fra1-a",
    flavor: "m1.small",
    status: "running",
    rawStatus: "ACTIVE",
    taskState: null,
    fixedIps: ["10.0.0.1"],
    floatingIps: [],
    locked: false,
    createdAt: "2026-06-01T00:00:00Z",
    keypair: null,
    ...over,
  };
}

/** Minimal host component: mounts the controller as a real hook (so its
 *  internal state drives re-renders) and renders the selection bar + dialogs
 *  in the same slots `ResourceListClient` renders them in. */
function Harness({
  rows,
  onBulkAction,
}: {
  rows: VmRow[];
  onBulkAction?: BulkActionRunner;
}) {
  const byId: Record<string, VmRow> = {};
  for (const r of rows) byId[r.id] = r;
  const ctrl = useServersListController({
    rows,
    byId,
    onBulkAction,
    session: { projectId: "proj-a", isAdmin: false },
  });
  const [selected, setSelected] = useState<Set<string | number>>(
    () => new Set(rows.map((r) => r.id)),
  );
  return (
    <>
      {selected.size > 0
        ? ctrl.renderSelectionBar?.(selected, () => setSelected(new Set()))
        : null}
      {ctrl.renderDialogs?.()}
    </>
  );
}

/** Row-menu host: the ⋯ menu for a single row, plus the dialog slot. */
function RowHarness({
  rows,
  onBulkAction,
}: {
  rows: VmRow[];
  onBulkAction?: BulkActionRunner;
}) {
  const byId: Record<string, VmRow> = {};
  for (const r of rows) byId[r.id] = r;
  const ctrl = useServersListController({
    rows,
    byId,
    onBulkAction,
    session: { projectId: "proj-a", isAdmin: false },
  });
  return (
    <>
      {ctrl.renderRowActions?.(rows[0])}
      {ctrl.renderDialogs?.()}
    </>
  );
}

describe("useServersListController — selection bar, bulk delete, add tags", () => {
  it("renderSelectionBar emits the exact resource-list.module.css selection-bar classes", () => {
    const rows = [row({ id: "a", name: "web-01" }), row({ id: "b", name: "web-02" })];
    render(<Harness rows={rows} />);

    const bar = document.querySelector(`.${CSS.escape(styles.selBar)}`);
    expect(bar).not.toBeNull();

    const count = document.querySelector(`.${CSS.escape(styles.selCount)}`);
    expect(count).toHaveTextContent("2 selected");

    // start / stop / soft-reboot bar buttons + the "More" dropdown trigger +
    // the delete button + Clear — all present.
    // "Soft reboot", not "Reboot": a bulk action must say which reboot runs.
    expect(screen.getByRole("button", { name: /^Start/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Stop/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Soft reboot/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^More/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Delete/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear" })).toBeInTheDocument();
  });

  it("the bulk delete confirm counts the deletable instances and gates on DELETE", () => {
    const rows = [row({ id: "a", name: "web-01" }), row({ id: "b", name: "web-02" })];
    render(<Harness rows={rows} />);

    fireEvent.click(screen.getByRole("button", { name: /^Delete/ }));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Delete Instances");
    expect(dialog).toHaveTextContent("Delete 2 instances?");
    expect(dialog).toHaveTextContent("web-01, web-02");
    expect(dialog).toHaveTextContent("This action cannot be undone.");

    const confirmBtn = screen.getByRole("button", { name: /^Delete 2 instances$/ });
    expect(confirmBtn).toBeDisabled();

    // More than one target, so the gate is the literal DELETE.
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), {
      target: { value: "DELETE" },
    });
    expect(confirmBtn).toBeEnabled();
  });

  it("a locked instance is named in the skipped box and left out of the count", () => {
    const rows = [
      row({ id: "a", name: "web-01" }),
      row({ id: "b", name: "web-02", locked: true }),
    ];
    render(<Harness rows={rows} />);

    fireEvent.click(screen.getByRole("button", { name: /^Delete/ }));

    const dialog = screen.getByRole("dialog");
    // The user selected both, so both are named…
    expect(dialog).toHaveTextContent("Delete 2 instances?");
    expect(dialog).toHaveTextContent("web-01, web-02");
    expect(screen.getByText("1 instance will be skipped")).toBeInTheDocument();
    expect(screen.getByText("web-02")).toBeInTheDocument();
    expect(screen.getByText("locked")).toBeInTheDocument();
    // …while the confirm counts only the runnable one (the count drops at 1).
    expect(screen.getByRole("button", { name: /^Delete$/ })).toBeInTheDocument();
    // Two targets, so the gate is the literal DELETE.
    expect(screen.getByLabelText("Type DELETE to confirm")).toBeInTheDocument();
  });

  it("the add-tags flow is a form: a queued chip enables the submit", async () => {
    const user = userEvent.setup();
    const rows = [row({ id: "a", name: "web-01" })];
    render(<Harness rows={rows} />);

    await user.click(screen.getByRole("button", { name: /^More/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add tag" }));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Add tags");
    expect(dialog).toHaveTextContent("Added to web-01. Existing tags are left unchanged.");

    const submit = screen.getByRole("button", { name: "Add" });
    expect(submit).toBeDisabled();

    const input = screen.getByPlaceholderText("e.g. team-payments");
    fireEvent.change(input, { target: { value: "team-payments" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByText("team-payments")).toBeInTheDocument();
    expect(submit).toBeEnabled();
  });

  // A comma is a COMMIT key, not a refused character. The draft rules are
  // TagField's and are proved once in
  // src/components/ui/tag-field.test.tsx; what this dialog still owns is the
  // wiring — that the committed chips reach the fan-out, and that `reserved`
  // carries the sole target's existing tag count into the field's cap.
  it("a comma commits: \"a,b\" queues two chips", async () => {
    const user = userEvent.setup();
    const rows = [row({ id: "a", name: "web-01" })];
    render(<Harness rows={rows} />);

    await user.click(screen.getByRole("button", { name: /^More/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add tag" }));

    const input = screen.getByPlaceholderText("e.g. team-payments");
    fireEvent.change(input, { target: { value: "a,b" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Remove a" })).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "Remove b" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add" })).toBeEnabled();
  });

  it("the sole target's existing tags are RESERVED, so the field itself refuses the 51st", async () => {
    // There is no submit-time over-cap error: under `reserved` the cap is
    // reached inside the field.
    const user = userEvent.setup();
    const rows = [
      row({ id: "a", name: "web-01", tags: Array.from({ length: 50 }, (_, i) => `t${i}`) }),
    ];
    render(<Harness rows={rows} />);

    await user.click(screen.getByRole("button", { name: /^More/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add tag" }));

    const input = screen.getByPlaceholderText("Limit reached");
    expect(input).toBeDisabled();
    expect(screen.getByText(/web-01 already has 50\./)).toBeInTheDocument();
  });

  it("Stop asks first, with its warning clause and no gate — it is reversible", () => {
    const rows = [row({ id: "a", name: "web-01" }), row({ id: "b", name: "web-02" })];
    const run = vi.fn<BulkActionRunner>(() => []);
    render(<Harness rows={rows} onBulkAction={run} />);

    fireEvent.click(screen.getByRole("button", { name: /^Stop/ }));

    // Nothing has run yet — the confirm stands between the click and Nova.
    expect(run).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Stop Instances");
    expect(dialog).toHaveTextContent("Stop 2 instances?");
    expect(dialog).toHaveTextContent("web-01, web-02");
    expect(dialog).toHaveTextContent(SERVER_ACTION_CONSEQUENCE.stop);
    // No type-to-confirm: the gate is for the flows that cannot be undone.
    expect(screen.queryByLabelText(/to confirm$/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Stop 2 instances$/ }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toBe("stop");
    expect(run.mock.calls[0][1]).toEqual(rows);
  });

  it("dismissing the Stop confirm leaves every instance untouched", async () => {
    const rows = [row({ id: "a", name: "web-01" })];
    const run = vi.fn<BulkActionRunner>(() => []);
    render(<Harness rows={rows} onBulkAction={run} />);

    fireEvent.click(screen.getByRole("button", { name: /^Stop/ }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(run).not.toHaveBeenCalled();
    // Dismissal is immediate; the panel's departure is not — dialogs animate
    // out (ui/dialog.tsx), so the confirm outlives the click that dismissed it
    // by the length of the close animation.
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("the Soft reboot confirm names the instances it will pass over, and why", () => {
    const rows = [
      row({ id: "a", name: "web-01" }),
      row({ id: "b", name: "web-02", status: "off", rawStatus: "SHUTOFF" }),
    ];
    render(<Harness rows={rows} onBulkAction={() => []} />);

    fireEvent.click(screen.getByRole("button", { name: /^Soft reboot/ }));

    const dialog = screen.getByRole("dialog");
    // The title comes from the shared verb lexicon, which spells the SOFT
    // reboot "Reboot"; the clause is what says which of the two runs.
    expect(dialog).toHaveTextContent("Reboot Instances");
    expect(screen.getByText("1 instance will be skipped")).toBeInTheDocument();
    expect(screen.getByText("web-02")).toBeInTheDocument();
    expect(screen.getByText("off")).toBeInTheDocument();
    // Only the runnable one is counted on the commit.
    expect(screen.getByRole("button", { name: /^Reboot$/ })).toBeInTheDocument();
  });

  it("Start brings an instance back, so it runs the moment it is picked", () => {
    const rows = [row({ id: "a", name: "web-01", status: "off", rawStatus: "SHUTOFF" })];
    const run = vi.fn<BulkActionRunner>(() => []);
    render(<Harness rows={rows} onBulkAction={run} />);

    fireEvent.click(screen.getByRole("button", { name: /^Start/ }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toBe("start");
  });

  it("the row menu's own Suspend asks first — the same confirm the bulk bar opens", async () => {
    const user = userEvent.setup();
    const rows = [row({ id: "a", name: "web-01" })];
    const run = vi.fn<BulkActionRunner>(() => []);
    render(<RowHarness rows={rows} onBulkAction={run} />);

    await user.click(screen.getByRole("button", { name: "Actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Suspend" }));

    expect(run).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Suspend Instance");
    expect(dialog).toHaveTextContent("Suspend instance web-01?");
    expect(dialog).toHaveTextContent(SERVER_ACTION_CONSEQUENCE.suspend);

    fireEvent.click(screen.getByRole("button", { name: /^Suspend$/ }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toBe("suspend");
    expect(run.mock.calls[0][1]).toEqual(rows);
  });

  it("clearing the selection via the bar's Clear button empties the selection count", () => {
    const rows = [row({ id: "a", name: "web-01" })];
    render(<Harness rows={rows} />);

    expect(screen.getByText("1 selected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    // Selection bar only renders while non-empty (matches DataTable's own
    // `sel.size > 0` gate) — once cleared, the bar (and its "1 selected"
    // text) is gone from the DOM.
    expect(screen.queryByText("1 selected")).not.toBeInTheDocument();
  });
});
