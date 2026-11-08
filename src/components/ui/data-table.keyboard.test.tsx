import * as React from "react";
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import axe from "axe-core";

import { DataTable } from "./data-table";

/**
 * A clickable row (`onRowClick`) must be reachable and operable without a
 * mouse — CONTRIBUTING.md, "Accessibility baseline" ("every path works from
 * the keyboard").
 */

interface Row {
  id: string;
  name: string;
}

const ROWS: Row[] = [
  { id: "a", name: "alpha" },
  { id: "b", name: "beta" },
];

describe("DataTable — clickable row keyboard access", () => {
  it("makes a row with onRowClick tabbable", () => {
    render(
      <DataTable<Row>
        columns={[{ key: "name", header: "Name", cell: (r) => r.name }]}
        data={ROWS}
        getRowId={(r) => r.id}
        onRowClick={() => {}}
      />,
    );
    const row = screen.getByText("alpha").closest("tr") as HTMLTableRowElement;
    expect(row).toHaveAttribute("tabIndex", "0");
  });

  it("leaves a row with no onRowClick out of the tab order", () => {
    render(
      <DataTable<Row>
        columns={[{ key: "name", header: "Name", cell: (r) => r.name }]}
        data={ROWS}
        getRowId={(r) => r.id}
      />,
    );
    const row = screen.getByText("alpha").closest("tr") as HTMLTableRowElement;
    expect(row).not.toHaveAttribute("tabIndex");
  });

  it("fires the row's click action on Enter and on Space", () => {
    const onRowClick = vi.fn();
    render(
      <DataTable<Row>
        columns={[{ key: "name", header: "Name", cell: (r) => r.name }]}
        data={ROWS}
        getRowId={(r) => r.id}
        onRowClick={onRowClick}
      />,
    );
    const row = screen.getByText("alpha").closest("tr") as HTMLTableRowElement;
    row.focus();
    fireEvent.keyDown(row, { key: "Enter" });
    expect(onRowClick).toHaveBeenCalledWith(ROWS[0]);

    fireEvent.keyDown(row, { key: " " });
    expect(onRowClick).toHaveBeenCalledTimes(2);
  });

  it("does not fire the row's action for a keydown that bubbled up from one of its own controls", () => {
    // A row-action button inside the row has its own Enter/Space handling.
    // That keydown bubbles through the row on its way out of the DOM — the
    // row must not treat it as its own activation, or every in-row control
    // would double-fire the row's action alongside its own.
    const onRowClick = vi.fn();
    render(
      <DataTable<Row>
        columns={[{ key: "name", header: "Name", cell: (r) => r.name }]}
        data={ROWS}
        getRowId={(r) => r.id}
        onRowClick={onRowClick}
        rowActions={() => <button type="button">Open menu</button>}
      />,
    );
    const button = screen.getAllByRole("button", { name: "Open menu" })[0];
    button.focus();
    fireEvent.keyDown(button, { key: "Enter", bubbles: true });
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("keeps a row that isRowClickable vetoes out of the tab order and off the click handler entirely", () => {
    // onRowClick alone is a TABLE-level prop: without a per-row veto, a row
    // whose callback silently no-ops (e.g. the object rows in a bucket
    // browser, where only folders navigate) still renders the clickable
    // cursor, tabIndex and focus ring — a lying affordance twice over, once
    // for the mouse and once for the keyboard.
    const onRowClick = vi.fn();
    render(
      <DataTable<Row>
        columns={[{ key: "name", header: "Name", cell: (r) => r.name }]}
        data={ROWS}
        getRowId={(r) => r.id}
        onRowClick={onRowClick}
        isRowClickable={(r) => r.id !== "a"}
      />,
    );
    const vetoedRow = screen.getByText("alpha").closest("tr") as HTMLTableRowElement;
    const clickableRow = screen.getByText("beta").closest("tr") as HTMLTableRowElement;

    expect(vetoedRow).not.toHaveAttribute("tabIndex");
    expect(clickableRow).toHaveAttribute("tabIndex", "0");

    fireEvent.click(vetoedRow);
    expect(onRowClick).not.toHaveBeenCalled();
    fireEvent.click(clickableRow);
    expect(onRowClick).toHaveBeenCalledWith(ROWS[1]);
  });
});

describe("DataTable — clickable row axe structure", () => {
  async function structuralViolations() {
    const results = await axe.run(document.body, {
      runOnly: {
        type: "rule",
        values: [
          "aria-required-children",
          "aria-required-parent",
          "aria-required-attr",
          "aria-allowed-attr",
          "aria-allowed-role",
          "nested-interactive",
        ],
      },
    });
    return results.violations.map((v) => v.id + ": " + v.nodes.map((n) => n.html).join(" | "));
  }

  it("has no structural ARIA violation with a clickable, tabbable row that also carries row actions", async () => {
    render(
      <DataTable<Row>
        columns={[{ key: "name", header: "Name", cell: (r) => r.name }]}
        data={ROWS}
        getRowId={(r) => r.id}
        onRowClick={() => {}}
        rowActions={() => <button type="button">Open menu</button>}
      />,
    );
    expect(await structuralViolations()).toEqual([]);
  });
});
