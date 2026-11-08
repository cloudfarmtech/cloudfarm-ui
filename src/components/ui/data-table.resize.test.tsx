import * as React from "react";
import { renderToString } from "react-dom/server";
import { describe, it, expect, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { DataTable } from "./data-table";
import { TABLE_RESIZED_COLUMN_MIN_WIDTH } from "@/lib/table-layout";

/**
 * Column resize + width persistence for the list `DataTable`. Mirrors the
 * hydration-safety and drag-threshold guarantees of `SubResourceTable`; both
 * draw from the same `useColumnResizeDrag` engine and the `table-layout`
 * storage helpers.
 */

interface Row {
  id: string;
  name: string;
}

const ROWS: Row[] = [
  { id: "a", name: "alpha" },
  { id: "b", name: "beta" },
];

const STORAGE_KEY = "cf-resize-test-cols";

// A resize handle only renders on a column that ISN'T the trailing one
// (`data-table.tsx`'s `canResize`: `ci < columns.length - 1`), so every case
// here needs a second column purely to give "name" a right-hand boundary.
const COLUMNS: React.ComponentProps<typeof DataTable<Row>>["columns"] = [
  { key: "name", header: "Name", cell: (r) => r.name, width: 220 },
  { key: "id", header: "ID", cell: (r) => r.id },
];

function renderTable(extraProps: Partial<React.ComponentProps<typeof DataTable<Row>>> = {}) {
  return render(
    <DataTable<Row>
      columns={COLUMNS}
      data={ROWS}
      getRowId={(r) => r.id}
      resizable
      storageKey={STORAGE_KEY}
      {...extraProps}
    />,
  );
}

function nameHeader() {
  return screen.getByText("Name").closest("th") as HTMLTableCellElement;
}

describe("DataTable — resize hydration safety", () => {
  beforeEach(() => localStorage.clear());

  it("the FIRST render carries no persisted width, even with a populated store — the assertion a lazy initializer fails", () => {
    // A lazy `useState(() => readRawWidths(...))` initializer reads storage
    // unconditionally whenever `window` exists — which it always does under
    // `renderToString` in this jsdom-backed suite, the same as it always does
    // in a real browser's first client render during hydration. The one thing
    // that ever kept a lazy initializer's read out of a render was never
    // "no window" — it's "not seeded until after mount". This proves that
    // property directly, without needing a real no-window server process.
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ name: 310 }));
    const html = renderToString(
      <DataTable<Row>
        columns={COLUMNS}
        data={ROWS}
        getRowId={(r) => r.id}
        resizable
        storageKey={STORAGE_KEY}
      />,
    );
    expect(html).toContain("220px"); // the declared column width, untouched
    expect(html).not.toContain("310px"); // the stored width must NOT leak into the first render
  });

  it("adopts the stored width after client mount", () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ name: 310 }));
    renderTable();
    expect(nameHeader().style.width).toBe("310px");
  });

  it("does not write to localStorage on mount when nothing has been dragged", () => {
    renderTable();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});

describe("DataTable — resize drag threshold", () => {
  beforeEach(() => localStorage.clear());

  function handle() {
    return screen.getAllByTitle("Drag to resize column")[0];
  }

  it("a 1px drift writes nothing to localStorage and leaves the header width untouched", () => {
    renderTable();
    fireEvent.mouseDown(handle(), { clientX: 300 });
    fireEvent.mouseMove(document, { clientX: 301 });
    fireEvent.mouseUp(document);

    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(nameHeader().style.width).toBe("220px");
  });

  it("a drag past the threshold sets and persists the resulting width, floored at the shared minimum", () => {
    renderTable();
    fireEvent.mouseDown(handle(), { clientX: 300 });
    // A large leftward drag would compute a negative/near-zero width; the
    // shared 64px floor (`TABLE_RESIZED_COLUMN_MIN_WIDTH`) clamps it.
    fireEvent.mouseMove(document, { clientX: 0 });
    fireEvent.mouseUp(document);

    expect(nameHeader().style.width).toBe(`${TABLE_RESIZED_COLUMN_MIN_WIDTH}px`);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) || "null")).toEqual({
      name: TABLE_RESIZED_COLUMN_MIN_WIDTH,
    });
  });

  it("a normal drag sets the width to the declared start plus the delta", () => {
    renderTable();
    fireEvent.mouseDown(handle(), { clientX: 300 });
    fireEvent.mouseMove(document, { clientX: 350 });
    fireEvent.mouseUp(document);

    expect(nameHeader().style.width).toBe("270px"); // 220 (declared) + 50
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) || "null")).toEqual({ name: 270 });
  });
});
