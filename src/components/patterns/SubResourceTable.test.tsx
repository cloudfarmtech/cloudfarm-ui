import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { render, screen, fireEvent, act } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, it, expect, beforeEach } from "vitest";

import { SubResourceTable, type SubColumn } from "./SubResourceTable";
import styles from "./SubResourceTable.module.css";
import valueCellStyles from "./ValueCell.module.css";
import { ResourceLink, MonoLink } from "./cells";
import { buildAutoTemplate } from "@/lib/table-layout";

/**
 * The empty-row container is exactly ONE definition, here — never a second
 * (left-aligned) copy elsewhere. jsdom doesn't apply CSS Module rules (see the
 * reuse tests on VolumesDetailClient/PortSecurityGroups for the component-level
 * proof), so the property-level assertion reads the source text directly.
 */
describe("SubResourceTable.module.css — .emptyRow is the one empty-row container", () => {
  const css = readFileSync(resolve(__dirname, "./SubResourceTable.module.css"), "utf8");
  const rule = css.match(/\.emptyRow\s*\{[^}]*\}/)?.[0] ?? "";

  it("centers text and allows the line + trailing action to wrap", () => {
    expect(rule).toMatch(/text-align:\s*center/);
    expect(rule).toMatch(/flex-wrap:\s*wrap/);
  });

  it("has no second, left-aligned .emptyRow in resource-detail.module.css and no bespoke .sgEmpty in ports-detail.module.css", () => {
    const resourceDetailCss = readFileSync(
      resolve(__dirname, "../../app/[type]/[id]/resource-detail.module.css"),
      "utf8",
    );
    const portsDetailCss = readFileSync(
      resolve(__dirname, "../../app/[type]/[id]/_components/ports-detail.module.css"),
      "utf8",
    );
    expect(resourceDetailCss).not.toMatch(/\.emptyRow\s*\{/);
    expect(portsDetailCss).not.toMatch(/\.sgEmpty\s*\{/);
  });
});

interface Row { id: string; name: string; cidr: string }
const COLS: SubColumn<Row>[] = [
  { key: "name", header: "Name", cell: (r) => r.name, font: "strong" },
  { key: "cidr", header: "CIDR", cell: (r) => r.cidr, font: "mono" },
];
const ROWS: Row[] = [{ id: "1", name: "private-a", cidr: "10.0.10.0/24" }];

/**
 * The stored-width hydration guard. The first render — server and client alike
 * — must emit the automatic template even with a populated store, and adopt the
 * stored widths only after mount. Reading storage during render would make the
 * server markup differ from the client's first commit. `renderToString` runs the
 * render phase against jsdom's real `localStorage`, so a populated store that
 * leaks into it shows up directly in the HTML.
 */
describe("SubResourceTable — stored-width hydration", () => {
  beforeEach(() => localStorage.clear());

  it("the FIRST render carries no persisted width, even with a populated store", () => {
    localStorage.setItem(
      "subtable:hydration-probe:v2",
      JSON.stringify({ version: 2, columns: { name: 310, cidr: 140 } }),
    );
    const html = renderToString(
      <SubResourceTable columns={COLS} rows={ROWS} tableId="hydration-probe" empty="none" />,
    );
    expect(html).not.toContain("310px");
    expect(html).toContain("minmax(");
  });
});

describe("SubResourceTable", () => {
  it("renders column headers", () => {
    render(<SubResourceTable columns={COLS} rows={ROWS} empty="none" />);
    expect(screen.getByText("Name")).toBeInTheDocument();
    expect(screen.getByText("CIDR")).toBeInTheDocument();
  });
  it("renders each row's cells", () => {
    render(<SubResourceTable columns={COLS} rows={ROWS} empty="none" />);
    expect(screen.getByText("private-a")).toBeInTheDocument();
    expect(screen.getByText("10.0.10.0/24")).toBeInTheDocument();
  });
  it("adds the Actions header only when rowActions is given", () => {
    const { rerender } = render(<SubResourceTable columns={COLS} rows={ROWS} empty="none" />);
    expect(screen.queryByText("Actions")).not.toBeInTheDocument();
    rerender(<SubResourceTable columns={COLS} rows={ROWS} empty="none" rowActions={() => <button>x</button>} />);
    expect(screen.getByText("Actions")).toBeInTheDocument();
  });
  it("shows the centered empty line when rows is empty (no headers)", () => {
    render(<SubResourceTable columns={COLS} rows={[]} empty="No subnets yet — instances can't get IPs." />);
    expect(screen.getByText("No subnets yet — instances can't get IPs.")).toBeInTheDocument();
    expect(screen.queryByText("Name")).not.toBeInTheDocument();
  });
  it("renders emptyAction beside the empty line when rows is empty", () => {
    render(<SubResourceTable columns={COLS} rows={[]} empty="No subnets yet." emptyAction={<button>Add subnet</button>} />);
    expect(screen.getByText("No subnets yet.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add subnet" })).toBeInTheDocument();
  });
  it("omits the action when emptyAction is not given", () => {
    render(<SubResourceTable columns={COLS} rows={[]} empty="No subnets yet." />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
  it("renders only the centered empty row (no populated grid classes) when rows is empty", () => {
    const { container } = render(<SubResourceTable columns={COLS} rows={[]} empty="No rows yet." />);
    const emptyRow = container.querySelector('[class*="emptyRow"]');
    expect(emptyRow).not.toBeNull();
    // The empty state is a standalone row — never wrapped in the populated grid.
    expect(container.getElementsByClassName(styles.scrollInner)).toHaveLength(0);
  });
  it("right-aligns a column from its resolved meta (a `numeric` preset), not just an explicit align prop", () => {
    const cols: SubColumn<{ id: string; size: string }>[] = [
      { key: "name", header: "Name", cell: (r) => r.id, preset: "primaryName" },
      { key: "size", header: "Size", cell: (r) => r.size, preset: "numeric" }, // no explicit align
    ];
    const { container } = render(
      <SubResourceTable columns={cols} rows={[{ id: "vol-1", size: "40 GiB" }]} empty="none" />,
    );
    const heads = Array.from(container.getElementsByClassName(styles.colHead)) as HTMLElement[];
    // the numeric header (Size) right-aligns; the name header does not
    expect(heads[1].className).toMatch(/colHeadEnd/);
    expect(heads[0].className).not.toMatch(/colHeadEnd/);
    const cells = Array.from(container.getElementsByClassName(styles.cell)) as HTMLElement[];
    expect(cells[1].className).toMatch(/cellEnd/);
    expect(cells[0].className).not.toMatch(/cellEnd/);
  });
});

function fixedRect(width: number): () => DOMRect {
  return () =>
    ({ width, height: 16, top: 0, left: 0, bottom: 16, right: width, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
}

/** Header cells (data columns + Actions), in DOM order. */
function headerCells(container: HTMLElement): HTMLElement[] {
  return Array.from(container.getElementsByClassName(styles.colHead)) as HTMLElement[];
}

describe("SubResourceTable — horizontal scroll", () => {
  it("wraps the populated table in an overflow-x auto scroll container", () => {
    const { container } = render(<SubResourceTable columns={COLS} rows={ROWS} empty="none" />);
    const scroller = container.firstElementChild as HTMLElement;
    expect(scroller).toHaveClass(styles.scroll);
  });
  it("does not wrap the empty state in a scroll container", () => {
    const { container } = render(<SubResourceTable columns={COLS} rows={[]} empty="No rows." />);
    expect(container.getElementsByClassName(styles.scroll)).toHaveLength(0);
  });
});

describe("SubResourceTable — drag-to-resize", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  // The template lives on the shared .scrollInner grid; header + rows inherit it
  // via subgrid, so it is applied once — here — not per row.
  const scrollInnerOf = (container: HTMLElement) =>
    headerCells(container)[0].parentElement?.parentElement as HTMLElement;

  it("honours a column's explicit share and floor overrides, exactly as the skeleton resolver does", () => {
    const cols: SubColumn<Row>[] = [
      { key: "name", header: "Name", cell: (r) => r.name, preset: "primaryName", share: 1.3 },
      { key: "cidr", header: "CIDR", cell: (r) => r.cidr, preset: "ip", minWidth: 150, share: 1.5 },
    ];
    const { container } = render(<SubResourceTable columns={cols} rows={ROWS} empty="none" />);
    expect(scrollInnerOf(container).style.gridTemplateColumns).toBe(
      buildAutoTemplate(
        [
          { key: "name", preset: "primaryName", share: 1.3 },
          { key: "cidr", preset: "ip", minWidth: 150, share: 1.5 },
        ],
        0,
      ),
    );
  });

  it("renders a handle on every data column; only a trailing action track is exempt; none in the empty state", () => {
    // No actions track: BOTH data columns are resizable — 2 columns → 2 handles
    // (the last data column carries a handle too).
    const { rerender } = render(<SubResourceTable columns={COLS} rows={ROWS} tableId="t" empty="none" />);
    const handles = screen.getAllByTitle("Drag to resize column");
    expect(handles).toHaveLength(2);
    expect(handles[0]).toHaveAttribute("title", "Drag to resize column");
    // Decorative: resize is a pointer-only gesture, so the handle must not
    // advertise a widget to assistive tech.
    expect(handles[0]).toHaveAttribute("aria-hidden", "true");
    // Actions track present: every data column gets a handle, the actions track none.
    rerender(
      <SubResourceTable columns={COLS} rows={ROWS} tableId="t" empty="none" rowActions={() => <button>x</button>} />,
    );
    expect(screen.getAllByTitle("Drag to resize column")).toHaveLength(2);
    // Empty state: no handles at all.
    rerender(<SubResourceTable columns={COLS} rows={[]} tableId="t" empty="none" />);
    expect(screen.queryAllByTitle("Drag to resize column")).toHaveLength(0);
  });

  it("renders no handle at all when there is a single data column", () => {
    // The handle's line is the only thing drawing a right border on the header,
    // and a lone column has no sibling to trade width with, so the border would
    // mark a boundary that cannot move.
    const oneCol = [COLS[0]];
    const { rerender } = render(
      <SubResourceTable columns={oneCol} rows={ROWS} tableId="t1" empty="none" />,
    );
    expect(screen.queryAllByTitle("Drag to resize column")).toHaveLength(0);

    // Still none with an actions track: it is a fixed 56/84px and never flexes,
    // so dragging the single data column against it would do nothing.
    rerender(
      <SubResourceTable
        columns={oneCol}
        rows={ROWS}
        tableId="t1"
        empty="none"
        rowActions={() => <button>x</button>}
      />,
    );
    expect(screen.queryAllByTitle("Drag to resize column")).toHaveLength(0);

    // Two columns are unaffected — the exemption is single-column only.
    rerender(<SubResourceTable columns={COLS} rows={ROWS} tableId="t1" empty="none" />);
    expect(screen.getAllByTitle("Drag to resize column")).toHaveLength(2);
  });

  // Every data track is minmax(floor, share fr). These
  // fixture columns declare no preset on purpose — this is the legacy fallback
  // path, so both take the default 130px floor, and COLS[0]'s font:strong earns
  // it the identity share (1.8) against the default 1.3.
  it("builds the automatic share template from column meta (strong name → identity share)", () => {
    const { container } = render(<SubResourceTable columns={COLS} rows={ROWS} tableId="t" empty="none" />);
    expect(scrollInnerOf(container).style.gridTemplateColumns).toBe(
      "minmax(130px, 1.8fr) minmax(130px, 1.3fr)",
    );
  });

  it("freezes a per-column-id px template onto the shared grid on drag, floored at 64px", () => {
    const { container } = render(<SubResourceTable columns={COLS} rows={ROWS} tableId="t" empty="none" />);
    const heads = headerCells(container);
    heads[0].getBoundingClientRect = fixedRect(200);
    heads[1].getBoundingClientRect = fixedRect(120);
    const scrollInner = scrollInnerOf(container);

    fireEvent.mouseDown(screen.getAllByTitle("Drag to resize column")[0], { clientX: 300 });
    fireEvent.mouseMove(document, { clientX: 340 });
    expect(scrollInner.style.gridTemplateColumns).toBe("240px 120px");

    // Dragging far left floors the column at 64px.
    fireEvent.mouseMove(document, { clientX: 0 });
    expect(scrollInner.style.gridTemplateColumns).toBe("64px 120px");
    fireEvent.mouseUp(document);
  });

  it("a click or sub-threshold pixel drift leaves the automatic template intact and writes nothing to storage", () => {
    const { container } = render(
      <SubResourceTable columns={COLS} rows={ROWS} tableId="click-t" empty="none" />,
    );
    const heads = headerCells(container);
    heads[0].getBoundingClientRect = fixedRect(200);
    heads[1].getBoundingClientRect = fixedRect(120);
    const scrollInner = scrollInnerOf(container);

    fireEvent.mouseDown(screen.getAllByTitle("Drag to resize column")[0], { clientX: 300 });
    fireEvent.mouseMove(document, { clientX: 301 }); // 1px of drift under the handle
    fireEvent.mouseUp(document);

    expect(scrollInner.style.gridTemplateColumns).toBe("minmax(130px, 1.8fr) minmax(130px, 1.3fr)");
    expect(localStorage.getItem("subtable:click-t:v2")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reset column widths" })).not.toBeInTheDocument();
  });

  it("still resizes once movement crosses the threshold", () => {
    const { container } = render(
      <SubResourceTable columns={COLS} rows={ROWS} tableId="drag-t" empty="none" />,
    );
    const heads = headerCells(container);
    heads[0].getBoundingClientRect = fixedRect(200);
    heads[1].getBoundingClientRect = fixedRect(120);
    const scrollInner = scrollInnerOf(container);

    fireEvent.mouseDown(screen.getAllByTitle("Drag to resize column")[0], { clientX: 300 });
    fireEvent.mouseMove(document, { clientX: 340 });
    fireEvent.mouseUp(document);

    expect(scrollInner.style.gridTemplateColumns).toBe("240px 120px");
    expect(JSON.parse(localStorage.getItem("subtable:drag-t:v2") || "null")).toEqual({
      version: 2,
      columns: { name: 240, cidr: 120 },
    });
  });

  it("persists widths by column id (v2) under tableId and re-applies them on remount", () => {
    const first = render(<SubResourceTable columns={COLS} rows={ROWS} tableId="test:widths" empty="none" />);
    const heads = headerCells(first.container);
    heads[0].getBoundingClientRect = fixedRect(200);
    heads[1].getBoundingClientRect = fixedRect(120);
    fireEvent.mouseDown(screen.getAllByTitle("Drag to resize column")[0], { clientX: 300 });
    fireEvent.mouseMove(document, { clientX: 340 });
    fireEvent.mouseUp(document);
    expect(JSON.parse(localStorage.getItem("subtable:test:widths:v2") || "null")).toEqual({
      version: 2,
      columns: { name: 240, cidr: 120 },
    });
    first.unmount();

    const second = render(<SubResourceTable columns={COLS} rows={ROWS} tableId="test:widths" empty="none" />);
    expect(scrollInnerOf(second.container).style.gridTemplateColumns).toBe("240px 120px");
  });

  // Widths stored under an earlier key generation would force an operator to press
  // "Reset column widths" on every visit — the table must open in automatic mode instead.
  it.each([
    ["v1", "subtable:retired:tbl:v1", JSON.stringify({ version: 1, columns: { name: 180, cidr: 140 } })],
    ["pre-v1 positional", "subtable:retired:tbl", JSON.stringify([180, 140])],
  ])("opens in automatic mode, with no reset control, over a retired %s entry", (_label, key, payload) => {
    localStorage.setItem(key, payload);
    const { container } = render(
      <SubResourceTable columns={COLS} rows={ROWS} tableId="retired:tbl" empty="none" />,
    );
    expect(scrollInnerOf(container).style.gridTemplateColumns).toBe("minmax(130px, 1.8fr) minmax(130px, 1.3fr)");
    expect(screen.queryByRole("button", { name: "Reset column widths" })).not.toBeInTheDocument();
  });

  it("falls back to the automatic template when a stored width is missing a current column", () => {
    localStorage.setItem("subtable:t:v2", JSON.stringify({ version: 2, columns: { name: 100 } })); // cidr missing
    const { container } = render(<SubResourceTable columns={COLS} rows={ROWS} tableId="t" empty="none" />);
    expect(scrollInnerOf(container).style.gridTemplateColumns).toBe("minmax(130px, 1.8fr) minmax(130px, 1.3fr)");
  });

  it("ignores a stored width that is not a finite number instead of emitting an invalid track", () => {
    localStorage.setItem("subtable:t:v2", JSON.stringify({ version: 2, columns: { name: "abc", cidr: 140 } }));
    const { container } = render(<SubResourceTable columns={COLS} rows={ROWS} tableId="t" empty="none" />);
    expect(scrollInnerOf(container).style.gridTemplateColumns).toBe("minmax(130px, 1.8fr) minmax(130px, 1.3fr)");
    expect(screen.queryByRole("button", { name: "Reset column widths" })).not.toBeInTheDocument();
  });

  it("double-clicking a resize handle resets the stored widths", () => {
    const { container } = render(<SubResourceTable columns={COLS} rows={ROWS} tableId="t" empty="none" />);
    const heads = headerCells(container);
    heads[0].getBoundingClientRect = fixedRect(200);
    heads[1].getBoundingClientRect = fixedRect(120);
    fireEvent.mouseDown(screen.getAllByTitle("Drag to resize column")[0], { clientX: 300 });
    fireEvent.mouseMove(document, { clientX: 340 });
    fireEvent.mouseUp(document);
    expect(scrollInnerOf(container).style.gridTemplateColumns).toBe("240px 120px");

    fireEvent.doubleClick(screen.getAllByTitle("Drag to resize column")[0]);
    expect(localStorage.getItem("subtable:t:v2")).toBeNull();
    expect(scrollInnerOf(container).style.gridTemplateColumns).toBe("minmax(130px, 1.8fr) minmax(130px, 1.3fr)");
  });
});

describe("ResourceLink / MonoLink (ID-driven)", () => {
  it("ResourceLink renders an untitled anchor on the shared link treatment when href is present", () => {
    render(<ResourceLink href="/subnets/9" name="private-a" />);
    const a = screen.getByRole("link", { name: "private-a" });
    expect(a).toHaveAttribute("href", "/subnets/9");
    expect(a).not.toHaveAttribute("title");
    expect(a.className).toContain("cf-resource-link");
  });
  it("ResourceLink renders plain text (no anchor) when href is absent", () => {
    render(<ResourceLink name="private-a" />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("private-a")).toBeInTheDocument();
  });
  it("ResourceLink renders the no-href value in the strong-heading (unlinkable) tone, not muted body", () => {
    // A present-but-unroutable value is NOT an absent one — it renders strong
    // heading text; muted "—" is reserved for absent values.
    render(<ResourceLink name="appliance-x" />);
    expect(screen.getByText("appliance-x")).toHaveClass(styles.unlinkedStrong);
  });
  // Titling EVERY clip-prone cell, clipped or not, would put a browser tooltip
  // on values that fit perfectly well. The reveal is the shared clip tooltip,
  // shown only on real clipping — so nothing is titled at rest, on either branch.
  it("ResourceLink leaves the plain (no-href) text untitled", () => {
    render(<ResourceLink name="a-very-long-subnet-name-that-clips" />);
    expect(screen.getByText("a-very-long-subnet-name-that-clips")).not.toHaveAttribute("title");
  });
  it("MonoLink renders an anchor with href, or plain text without", () => {
    const { rerender } = render(<MonoLink href="/fip/2">203.0.113.10</MonoLink>);
    expect(screen.getByRole("link")).toHaveAttribute("href", "/fip/2");
    rerender(<MonoLink>203.0.113.10</MonoLink>);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("203.0.113.10")).toBeInTheDocument();
  });
  it("MonoLink leaves the plain (no-href) text untitled", () => {
    render(<MonoLink>203.0.113.10</MonoLink>);
    expect(screen.getByText("203.0.113.10")).not.toHaveAttribute("title");
  });
});

describe("SubResourceTable — reset-column-widths affordance", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("renders no reset control while sizing is automatic", () => {
    render(<SubResourceTable columns={COLS} rows={ROWS} tableId="reset-t" empty="none" />);
    expect(screen.queryByRole("button", { name: "Reset column widths" })).not.toBeInTheDocument();
  });

  it("shows a discoverable 'Reset column widths' button once a column is dragged, and it clears the custom sizing", () => {
    const { container } = render(<SubResourceTable columns={COLS} rows={ROWS} tableId="reset-t" empty="none" />);
    const heads = Array.from(container.getElementsByClassName(styles.colHead)) as HTMLElement[];
    heads[0].getBoundingClientRect = fixedRect(200);
    heads[1].getBoundingClientRect = fixedRect(120);
    fireEvent.mouseDown(screen.getAllByTitle("Drag to resize column")[0], { clientX: 300 });
    fireEvent.mouseMove(document, { clientX: 340 });
    fireEvent.mouseUp(document);

    const resetBtn = screen.getByRole("button", { name: "Reset column widths" });
    expect(resetBtn).toBeInTheDocument();

    fireEvent.click(resetBtn);
    expect(localStorage.getItem("subtable:reset-t:v2")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reset column widths" })).not.toBeInTheDocument();
  });
});

describe("SubResourceTable — absent-value em dash (shared MissDash)", () => {
  it("renders the shared dense MissDash — not a blank cell — when a cell resolves empty", () => {
    const cols: SubColumn<{ id: string; value: string | null }>[] = [
      { key: "value", header: "Value", font: "mono", cell: (r) => r.value },
    ];
    const { container } = render(
      <SubResourceTable columns={cols} rows={[{ id: "1", value: "" }, { id: "2", value: null }]} empty="none" />,
    );
    const dashes = container.getElementsByClassName(valueCellStyles.missDense);
    expect(dashes).toHaveLength(2);
    expect(dashes[0]).toHaveTextContent("—");
    expect(dashes[0]).toHaveAttribute("title", "No value");
    // never mono/heading-colored: MissDash always carries the plain-muted class,
    // regardless of the column's own font.
    expect(dashes[0]).toHaveClass(valueCellStyles.miss);
  });

  it("still renders a present zero/empty-looking-but-real value verbatim (only null/undefined/'' are empty)", () => {
    const cols: SubColumn<{ id: string; value: string }>[] = [
      { key: "value", header: "Value", cell: (r) => r.value },
    ];
    const { container } = render(
      <SubResourceTable columns={cols} rows={[{ id: "1", value: "0" }]} empty="none" />,
    );
    expect(container.getElementsByClassName(valueCellStyles.missDense)).toHaveLength(0);
    expect(screen.getByText("0")).toBeInTheDocument();
  });
});

describe("SubResourceTable — truncated-cell reveal (shared Tooltip vs native title)", () => {
  let roCallback: (() => void) | null = null;

  beforeEach(() => {
    roCallback = null;
    class StubResizeObserver {
      constructor(cb: () => void) {
        roCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    // @ts-expect-error test stub — jsdom has no ResizeObserver
    global.ResizeObserver = StubResizeObserver;
  });

  it("keeps the native title (no tooltip trigger, not keyboard-focusable) while the cell is NOT actually truncated", () => {
    const cols: SubColumn<{ id: string; name: string }>[] = [
      { key: "name", header: "Name", cell: (r) => r.name, preset: "primaryName" },
    ];
    const { container } = render(
      <SubResourceTable columns={cols} rows={[{ id: "1", name: "short" }]} empty="none" />,
    );
    const cell = container.getElementsByClassName(styles.cell)[0] as HTMLElement;
    expect(cell).toHaveAttribute("title", "short");
    expect(cell).not.toHaveAttribute("tabindex");
  });

  it("reveals the full value through the shared Tooltip, reachable by keyboard focus, once actually truncated", () => {
    const cols: SubColumn<{ id: string; name: string }>[] = [
      { key: "name", header: "Name", cell: (r) => r.name, preset: "primaryName" },
    ];
    const longValue = "a-very-long-value-that-clips-the-column";
    const { container } = render(
      <SubResourceTable columns={cols} rows={[{ id: "1", name: longValue }]} empty="none" />,
    );
    const cell = container.getElementsByClassName(styles.cell)[0] as HTMLElement;
    Object.defineProperty(cell, "scrollWidth", { value: 300, configurable: true });
    Object.defineProperty(cell, "clientWidth", { value: 100, configurable: true });
    act(() => {
      roCallback?.();
    });
    // Native title steps aside once the shared Tooltip owns the reveal (two
    // competing tooltips on one value is a defect); the trigger is keyboard-focusable.
    expect(cell).not.toHaveAttribute("title");
    expect(cell).toHaveAttribute("tabindex", "0");
  });

  it("never applies the tooltip treatment to a column that opts out (tooltip:false)", () => {
    const cols: SubColumn<{ id: string; name: string }>[] = [
      { key: "name", header: "Name", cell: (r) => r.name, preset: "primaryName", tooltip: false },
    ];
    const longValue = "a-very-long-value-that-clips-the-column";
    const { container } = render(
      <SubResourceTable columns={cols} rows={[{ id: "1", name: longValue }]} empty="none" />,
    );
    const cell = container.getElementsByClassName(styles.cell)[0] as HTMLElement;
    Object.defineProperty(cell, "scrollWidth", { value: 300, configurable: true });
    Object.defineProperty(cell, "clientWidth", { value: 100, configurable: true });
    act(() => {
      roCallback?.();
    });
    // No ResizeObserver is even wired up for an opted-out column — the native
    // title stays the only reveal mechanism.
    expect(cell).toHaveAttribute("title", longValue);
    expect(cell).not.toHaveAttribute("tabindex");
  });

  it("never opens an empty tooltip bubble for a truncated JSX cell (e.g. a Security Groups links list) with no plain-text fallback", () => {
    const cols: SubColumn<{ id: string; name: string }>[] = [
      {
        key: "sg",
        header: "Security Groups",
        preset: "text",
        cell: (r) => (
          <span>
            <ResourceLink name={r.name} />
          </span>
        ),
      },
    ];
    const { container } = render(
      <SubResourceTable columns={cols} rows={[{ id: "1", name: "sg-1" }]} empty="none" />,
    );
    const cell = container.getElementsByClassName(styles.cell)[0] as HTMLElement;
    Object.defineProperty(cell, "scrollWidth", { value: 300, configurable: true });
    Object.defineProperty(cell, "clientWidth", { value: 100, configurable: true });
    act(() => {
      roCallback?.();
    });
    // A JSX cell has no plain-text fallback (`fullText` stays undefined), so
    // the shared Tooltip must never claim it revealed the value — hovering
    // must not open a content-less bubble.
    expect(cell).not.toHaveAttribute("tabindex", "0");
    fireEvent.focus(cell);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });
});

describe("ariaTable — opt-in table semantics", () => {
  const columns = [
    { key: "a", header: "Direction", cell: (r: { a: string }) => r.a },
    { key: "b", header: "Remote", cell: (r: { b: string }) => r.b },
  ];
  const rows = [{ a: "Ingress", b: "0.0.0.0/0" }];

  it("exposes table, row, columnheader and cell roles when asked", () => {
    render(<SubResourceTable columns={columns} rows={rows} empty="none" ariaTable />);
    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.getAllByRole("row")).toHaveLength(2); // header + one data row
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Direction",
      "Remote",
    ]);
    expect(screen.getAllByRole("cell")).toHaveLength(2);
  });

  it("names the action column when row actions are present", () => {
    render(
      <SubResourceTable
        columns={columns}
        rows={rows}
        empty="none"
        ariaTable
        actionCount={1}
        rowActions={() => <button type="button">Delete</button>}
      />,
    );
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Direction",
      "Remote",
      "Actions",
    ]);
    expect(screen.getAllByRole("cell")).toHaveLength(3);
  });

  it("keeps the roleless grid by default", () => {
    render(<SubResourceTable columns={columns} rows={rows} empty="none" />);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryAllByRole("row")).toHaveLength(0);
  });
});
