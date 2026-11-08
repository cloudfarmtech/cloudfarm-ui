import * as React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DataTable } from "./data-table";

/**
 * A row draws two things on its background: the colour React owns (hover and
 * selection) and the arrival-tint LAYER motion animates. React refuses to let
 * one render write a `background` shorthand while a `background-image` longhand
 * sits beside it — it warns, because the shorthand silently resets the longhand
 * — and the only render that trips it is an UPDATE, so nothing that merely
 * mounts the table can catch it. Hovering and selecting are those updates.
 */

interface Row {
  id: string;
  name: string;
}

const ROWS: Row[] = [
  { id: "a", name: "alpha" },
  { id: "b", name: "beta" },
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe("DataTable — row background", () => {
  it("updates hover and selection without mixing a shorthand into the tint layer", async () => {
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });

    function Harness() {
      const [sel, setSel] = React.useState<Set<string | number>>(new Set());
      return (
        <DataTable<Row>
          columns={[{ key: "name", header: "Name", cell: (r) => r.name }]}
          data={ROWS}
          getRowId={(r) => r.id}
          selectable
          selected={sel}
          onSelectedChange={setSel}
          onRowClick={() => {}}
        />
      );
    }

    const user = userEvent.setup();
    render(<Harness />);

    // Hover repaints the row's background colour...
    await user.hover(screen.getByText("alpha"));
    // ...and so does selecting it.
    await user.click(screen.getAllByLabelText("Select row")[0]);

    expect(errors.filter((e) => e.includes("conflicting property"))).toEqual([]);
  });
});

/**
 * Row height is a property of the TABLE, not of which controls a row happens to
 * carry. Without a floor, height would be "the tallest cell + padding", and on
 * every list but one that tallest cell is the actions `<td>` holding a 30px
 * Dropdown trigger — so the single list with no row menu would render visibly
 * shorter rows.
 */
describe("DataTable — row height floor", () => {
  function heights(container: HTMLElement): string[] {
    return Array.from(container.querySelectorAll("tbody td")).map(
      (td) => (td as HTMLElement).style.height,
    );
  }

  it("floors every body cell at the density's row height, with and without row actions", () => {
    const cols = [{ key: "name", header: "Name", cell: (r: Row) => r.name }];

    const plain = render(
      <DataTable<Row> columns={cols} data={ROWS} getRowId={(r) => r.id} density="compact" />,
    );
    const withActions = render(
      <DataTable<Row>
        columns={cols}
        data={ROWS}
        getRowId={(r) => r.id}
        density="compact"
        rowActions={() => <button type="button">act</button>}
      />,
    );

    // Same floor on both — the actions column adds a cell, never a height.
    expect(new Set(heights(plain.container))).toEqual(new Set(["50px"]));
    expect(new Set(heights(withActions.container))).toEqual(new Set(["50px"]));
  });

  it("gives the comfortable density its own taller floor", () => {
    const { container } = render(
      <DataTable<Row>
        columns={[{ key: "name", header: "Name", cell: (r) => r.name }]}
        data={ROWS}
        getRowId={(r) => r.id}
      />,
    );
    expect(new Set(heights(container))).toEqual(new Set(["60px"]));
  });
});
