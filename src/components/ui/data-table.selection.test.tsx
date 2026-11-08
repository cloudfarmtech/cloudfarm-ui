import * as React from "react";
import { describe, it, expect } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DataTable } from "./data-table";

/**
 * Contract test for `isRowSelectable` — the per-row selection veto.
 *
 * This is a SAFETY contract, not a cosmetic one. It exists so a navigation
 * artefact sitting among the data rows (the object browser's ".." row, which
 * leads up one level and has no object behind it) cannot be swept into a bulk
 * delete by one click on the header checkbox.
 */

interface Row {
  id: string;
  name: string;
  /** True for the ".."-style navigation artefact. */
  nav?: boolean;
}

const ROWS: Row[] = [
  { id: "up", name: "..", nav: true },
  { id: "a", name: "alpha" },
  { id: "b", name: "beta" },
];

/** Controlled harness: `onSelectedChange` is the controlled path, so the table
 *  does not keep its own state once it is supplied. The latest set is exposed
 *  so a test can assert exactly which ids selection reached. */
function renderTable(props: Partial<React.ComponentProps<typeof DataTable<Row>>> = {}) {
  const seen: { current: Set<string | number> } = { current: new Set() };

  function Harness() {
    const [sel, setSel] = React.useState<Set<string | number>>(new Set());
    seen.current = sel;
    return (
      <DataTable<Row>
        columns={[{ key: "name", header: "Name", cell: (r) => r.name }]}
        data={ROWS}
        getRowId={(r) => r.id}
        selectable
        selected={sel}
        onSelectedChange={setSel}
        {...props}
      />
    );
  }

  render(<Harness />);
  return { seen };
}

describe("DataTable — isRowSelectable", () => {
  it("renders a checkbox for every row when no veto is supplied", () => {
    renderTable();
    expect(screen.getAllByLabelText("Select row")).toHaveLength(3);
  });

  // Not a DISABLED checkbox: a disabled control says "blocked for now", and
  // this row is not a selection target at all.
  it("renders no checkbox at all for a vetoed row", () => {
    renderTable({ isRowSelectable: (r) => !r.nav });
    expect(screen.getAllByLabelText("Select row")).toHaveLength(2);
  });

  // The whole point: select-all must not reach the navigation artefact.
  it("excludes a vetoed row from select-all", async () => {
    const { seen } = renderTable({ isRowSelectable: (r) => !r.nav });

    await userEvent.click(screen.getByLabelText("Select all rows"));

    expect([...seen.current].sort()).toEqual(["a", "b"]);
    expect(seen.current.has("up")).toBe(false);
  });

  it("reports all-selected once every SELECTABLE row is selected", async () => {
    renderTable({ isRowSelectable: (r) => !r.nav });

    const boxes = screen.getAllByLabelText("Select row");
    await userEvent.click(boxes[0]);
    await userEvent.click(boxes[1]);

    // The vetoed row does not hold the header back from "all selected".
    expect(screen.getByLabelText("Select all rows")).toBeChecked();
  });

  it("disables select-all when every row is vetoed", () => {
    renderTable({ isRowSelectable: () => false });
    expect(screen.getByLabelText("Select all rows")).toBeDisabled();
    expect(screen.queryByLabelText("Select row")).toBeNull();
  });

  it("clears only the selectable rows when toggling select-all off", async () => {
    const { seen } = renderTable({ isRowSelectable: (r) => !r.nav });
    const header = screen.getByLabelText("Select all rows");

    await userEvent.click(header);
    await userEvent.click(header);

    expect(seen.current.size).toBe(0);
  });
});

/**
 * Contract test for `selectionDisabledReason` — why selection is closed.
 *
 * A native `title=` on the cell's span is unreachable from the keyboard and
 * not announced reliably by screen readers, so the reason is carried as an
 * accessible description instead. It is the only explanation the operator
 * gets: the Buckets object browser closes selection on a system bucket and
 * passes the reason here.
 */
describe("DataTable — selectionDisabledReason", () => {
  const REASON = "System buckets cannot be modified.";

  it("carries the reason on the select-all control accessibly, not as a title", async () => {
    renderTable({ selectionDisabled: true, selectionDisabledReason: REASON });

    const trigger = screen.getByLabelText("Select all rows").closest("[tabindex]") as HTMLElement;
    expect(trigger).toBeTruthy();
    fireEvent.focus(trigger);

    // The link a screen reader actually follows — a visible node holding the
    // text is not by itself proof of anything.
    const describedBy = trigger.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toContain(REASON);
  });

  it("carries the reason on a row control too", async () => {
    renderTable({ selectionDisabled: true, selectionDisabledReason: REASON });

    const trigger = screen.getAllByLabelText("Select row")[0].closest("[tabindex]") as HTMLElement;
    fireEvent.focus(trigger);
    const describedBy = trigger.getAttribute("aria-describedby");
    expect(document.getElementById(describedBy!)?.textContent).toContain(REASON);
  });

  it("leaves a vetoed row's empty cell alone rather than making it a tab stop", () => {
    // The ".." row renders NO control at all, on purpose. Wrapping that empty
    // cell would hand the keyboard a focusable stop that explains why a
    // checkbox the row never had is unavailable.
    renderTable({
      isRowSelectable: (r) => !r.nav,
      selectionDisabled: true,
      selectionDisabledReason: REASON,
    });

    const navCell = screen.getByText("..").closest("tr")!.querySelector("td")!;
    expect(navCell.querySelector("[tabindex]")).toBeNull();
  });

  it("adds nothing at all when selection is closed with no reason given", () => {
    renderTable({ selectionDisabled: true });
    expect(screen.getByLabelText("Select all rows").closest("[tabindex]")).toBeNull();
  });
});
