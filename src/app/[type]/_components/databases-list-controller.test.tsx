/**
 * databases-list-controller.test.tsx — the `/databases` selection-bar delete
 * flow: select → "Delete N" → gated confirm → fan-out, and the selection is
 * cleared once the delete is handed off.
 *
 * The fan-out itself (partial success, verbatim fault, Retry) is covered in
 * `use-database-list-actions.test.ts`; here `onDelete` is a spy so the flow
 * through the chrome is what gets asserted.
 */

import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { DatabaseRow } from "@/hooks/use-databases";
import type { ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { useDatabasesListController } from "./databases-list-controller";

function row(id: string, name: string): DatabaseRow {
  return {
    id,
    name,
    status: "ACTIVE",
    operatingStatus: "",
    datastoreLabel: "MySQL 8.0",
    flavorName: "db.small",
    volumeSize: 20,
    address: "10.0.0.7",
    isPublic: false,
  } as DatabaseRow;
}

const ROWS = [row("db1", "prod-db"), row("db2", "staging-db")];
const BY_ID = Object.fromEntries(ROWS.map((r) => [r.id, r]));

function Harness({
  selected,
  onDelete,
  clear,
}: {
  selected: string[];
  onDelete: (t: ConfirmTarget[]) => Promise<void>;
  clear: () => void;
}) {
  const ctrl = useDatabasesListController(
    { rows: ROWS, byId: BY_ID, session: { projectId: "p1", isAdmin: false } },
    { onDelete },
  );
  return (
    <>
      {ctrl.renderSelectionBar?.(new Set<string | number>(selected), clear)}
      {ctrl.renderDialogs?.()}
    </>
  );
}

describe("databases-list-controller — selection-bar delete", () => {
  it("one selected row → gated confirm → onDelete gets that row, selection cleared", async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn().mockResolvedValue(undefined);
    const clear = vi.fn();
    render(<Harness selected={["db1"]} onDelete={onDelete} clear={clear} />);

    expect(screen.getByText("1 selected")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /delete 1/i }));

    // Gate: a single target types its own name.
    await user.type(screen.getByLabelText("Type prod-db to confirm"), "prod-db");
    await user.click(screen.getByRole("button", { name: /^delete/i, hidden: false }));

    expect(onDelete).toHaveBeenCalledWith([{ id: "db1", name: "prod-db" }]);
    expect(clear).toHaveBeenCalled();
  });

  it("two selected rows → both are handed to the fan-out (no client-side eligibility split)", async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn().mockResolvedValue(undefined);
    render(<Harness selected={["db1", "db2"]} onDelete={onDelete} clear={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: /delete 2/i }));
    await user.type(screen.getByLabelText("Type DELETE to confirm"), "DELETE");
    await user.click(screen.getByRole("button", { name: /^delete 2 databases$|^delete 2$/i }));

    expect(onDelete).toHaveBeenCalledWith([
      { id: "db1", name: "prod-db" },
      { id: "db2", name: "staging-db" },
    ]);
  });

  it("with nothing selected the Delete button is disabled and says why", async () => {
    render(<Harness selected={[]} onDelete={vi.fn()} clear={vi.fn()} />);
    const btn = screen.getByRole("button", { name: /delete 0/i });
    expect(btn).toBeDisabled();
    // The reason lives in an accessible ReasonTooltip, not a native title=
    // (invisible to keyboard users).
    expect(btn).not.toHaveAttribute("title");
    const trigger = btn.closest("[tabindex]") as HTMLElement;
    fireEvent.focus(trigger);
    expect(await screen.findByText("Select a database to delete")).toBeInTheDocument();
  });
});
