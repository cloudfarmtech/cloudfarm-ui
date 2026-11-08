"use client";

// The detail-page section table. Renders the header, typed cells, and the trailing action
// cell; owns EMPTY. Column sizing follows the unified table-layout contract
// (src/lib/table-layout): the grid-template-columns is built from each column's semantic
// meta (preset / widthMode / bounds) by buildAutoTemplate and applied to the `.scrollInner`
// wrapper; the header + every row inherit it via `grid-template-columns: subgrid`, so each
// track is sized once for the whole table and the rows stay aligned. A drag freezes the
// rendered widths into one px template on `.scrollInner`; widths persist per column id
// under `tableId` (double-click a resize handle to reset). loading + error are owned by
// SectionState.
import * as React from "react";

import { useColumnResizeDrag } from "@/hooks/use-column-resize-drag";
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect";

import { cn } from "@/lib/utils";
import {
  buildAutoTemplate,
  buildPxTemplate,
  readWidths,
  resetWidths,
  resolveColMeta,
  writeWidths,
  TABLE_RESIZED_COLUMN_MIN_WIDTH,
  type ColAlign,
  type ColumnLike,
  type ColumnPreset,
  type WidthMode,
} from "@/lib/table-layout";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

import { MissDash } from "./ValueCell";
import styles from "./SubResourceTable.module.css";

const MIN_COL_WIDTH = TABLE_RESIZED_COLUMN_MIN_WIDTH;
// A click or a stray pixel of drift on the 9px handle must not freeze the
// automatic template — only a movement past this threshold counts as a resize.
// (The threshold itself lives in `useColumnResizeDrag`'s default.)

export interface SubColumn<T> {
  key: string;
  header: string;
  /** Cell content — links / StatusIndicator / Badge / plain. */
  cell?: (row: T) => React.ReactNode;
  /** Cell font; default body/muted. */
  font?: "body" | "mono" | "strong" | "mono-strong";
  // ---- column-sizing meta (table-layout contract) ----
  /** Semantic preset — primaryName / id / cidr / ip / ipVersion / date / numeric / status / boolean / badge / text. */
  preset?: ColumnPreset;
  /** Override the preset's width mode. */
  widthMode?: WidthMode;
  /** Override the preset's FLOOR — the width below which this kind of value
   *  stops being readable. */
  minWidth?: number;
  /** Override the preset's SHARE — how much of the table's leftover width this
   *  kind of value deserves (the `fr` half of `minmax(floor, share fr)`). Use
   *  it when a column's content is not what its preset assumes: a short
   *  identity that can never spend the identity share, or a value that carries
   *  a control beside it. Semantic override only — never local CSS width. */
  share?: number;
  maxWidth?: number;
  /** Cell alignment; `end` right-aligns (numeric). */
  align?: ColAlign;
  truncate?: boolean;
  tooltip?: boolean;
  /** Mark this column the flexible identity track explicitly. */
  isPrimary?: boolean;
}

export interface SubResourceTableProps<T> {
  columns: SubColumn<T>[];
  rows: T[];
  /** Stable table id for width persistence, e.g. "networks:subnets". */
  tableId?: string;
  /** Action icons per row (0/1/2; >2 → use a dropdown). Sets the fixed action track (0/56/84). @default 2 when rowActions is set */
  actionCount?: number;
  /** Trailing action cell (IconButtons). Adds the right-justified "Actions" header. */
  rowActions?: (row: T) => React.ReactNode;
  /** The consequence-aware empty line; pair with `emptyAction` for the section's Add. */
  empty: string;
  /** Optional outline action beside the empty line — the section's Add (a child-resource create). */
  emptyAction?: React.ReactNode;
  align?: "center" | "start";
  /** @deprecated use `tableId`. Legacy "subtable:<id>" key; the id part is used as `tableId`. */
  storageKey?: string;
  /** @deprecated ignored; the template is built from column meta. */
  gridClass?: string;
  /**
   * Expose the grid to assistive tech as a table (role table/row/columnheader/
   * cell). OFF by default: these cards are a CSS grid of divs with no table
   * roles, and `e2e/table-mono-weight.spec.ts` depends on the `data-cell` hook.
   * Opting in is per-table — the Security Groups rules table does, because two
   * rules that differ only by remote are otherwise indistinguishable to a
   * screen reader.
   */
  ariaTable?: boolean;
}

function fontClass(f?: "body" | "mono" | "strong" | "mono-strong") {
  return f === "mono"
    ? styles.cMono
    : f === "strong"
      ? styles.cStrong
      : f === "mono-strong"
        ? styles.cMonoHeading
        : f === "body"
          ? styles.cBody
          : undefined;
}

// Map a SubColumn to the resolver's ColumnLike. A `strong`/`mono-strong` font
// defaults the column to the primary identity track (so the name column flexes)
// unless meta already says otherwise — keeps unannotated tables sensible.
function toColumnLike<T>(c: SubColumn<T>): ColumnLike {
  const strongFont = c.font === "strong" || c.font === "mono-strong";
  return {
    key: c.key,
    preset: c.preset,
    widthMode: c.widthMode,
    minWidth: c.minWidth,
    maxWidth: c.maxWidth,
    align: c.align,
    truncate: c.truncate,
    tooltip: c.tooltip,
    isPrimary: c.isPrimary != null ? c.isPrimary : strongFont || undefined,
  };
}

function ResizeHandle({
  onStart,
  onReset,
}: {
  onStart: (e: React.MouseEvent | React.TouchEvent) => void;
  onReset: () => void;
}) {
  return (
    <div
      // Decorative, not a splitter widget. Column resize (and the double-click
      // reset) is a pointer-only comfort gesture over a layout that already
      // sizes itself and truncates with tooltips, so announcing a separator the
      // keyboard cannot reach would describe a control that does not exist.
      aria-hidden="true"
      title="Drag to resize column"
      className={styles.resizeHandle}
      onMouseDown={onStart}
      onTouchStart={onStart}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onReset();
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <span className={styles.resizeLine} />
    </div>
  );
}

/**
 * One data cell. Substitutes the shared `MissDash` (dense — sub-table sized)
 * for a resolved-empty value, so no column needs its own em-dash literal.
 * Reveals a clipped value through the shared shadcn Tooltip — hover AND
 * keyboard focus — only when the column wants a tooltip (`resolveColMeta`)
 * AND the cell is ACTUALLY truncated; native `title` stays as the defensive
 * fallback otherwise. Mirrors DetailHeader's truncation-detection pattern
 * (ResizeObserver, checked on mount + resize) so both truncation surfaces in
 * the app behave identically.
 */
function Cell({
  content,
  font,
  alignEnd,
  wantsTooltip,
  asCell,
}: {
  content: React.ReactNode;
  font?: "body" | "mono" | "strong" | "mono-strong";
  alignEnd: boolean;
  wantsTooltip: boolean;
  asCell: boolean;
}) {
  const ref = React.useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = React.useState(false);
  const [open, setOpen] = React.useState(false);

  React.useEffect(() => {
    if (!wantsTooltip) return;
    const el = ref.current;
    if (!el) return;
    if (typeof ResizeObserver === "undefined") return;
    const check = () => setTruncated(el.scrollWidth > el.clientWidth);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [wantsTooltip, content]);

  const isEmpty = content == null || content === "";
  const display = isEmpty ? <MissDash dense /> : content;
  // A clip-prone cell carries a native title equal to its full value (tables
  // end-truncate). Cells that render an element (links, pills) own their own
  // title; an empty cell's MissDash carries its own "No value" title. Once the
  // shared Tooltip is showing (actually truncated), the native title steps
  // aside — two competing tooltips on one value is a defect.
  const fullText =
    typeof content === "string" || typeof content === "number" ? String(content) : undefined;
  const revealedByTooltip = wantsTooltip && truncated && fullText != null;

  const span = (
    <span
      ref={ref}
      // A stable selector hook for the cross-screen table-mono-weight spec
      // (e2e/table-mono-weight.spec.ts). These cards are a CSS grid of divs with
      // table ARIA roles OFF by default and opt-in per table via `ariaTable`,
      // so a test needs a way to find a detail-tier cell that
      // does not depend on whether the table it happens to be in opted in;
      // matching a hashed CSS-module class would not survive a production
      // build. Presence only — the value is never read.
      data-cell=""
      role={asCell ? "cell" : undefined}
      title={revealedByTooltip ? undefined : fullText}
      tabIndex={revealedByTooltip ? 0 : undefined}
      className={cn(styles.cell, fontClass(font), alignEnd && styles.cellEnd)}
    >
      {display}
    </span>
  );

  // `wantsTooltip` is static per column (never flips at runtime), so the tree
  // shape below stays constant for the cell's whole lifetime — only `open`
  // toggles with `truncated`. Swapping the root element type in and out on
  // every truncation change would remount the span (losing focus/ref/attrs
  // mid-interaction); this keeps one stable DOM node throughout.
  //
  // The Tooltip is fully controlled from first render (an explicit boolean,
  // never `undefined`): a column can go from not-truncated to truncated after
  // mount (the user drags a column narrower), and flipping the `open` prop
  // between an explicit `false` and `undefined` mid-life would switch Radix's
  // internal state between controlled and uncontrolled — the risky half of
  // that transition is untested and best avoided outright.
  // The 500ms tooltip open delay does NOT apply here, and that is intended,
  // not an oversight: this Tooltip is fully controlled, so Radix never runs its
  // provider delay timers for it. Revealing a truncated cell's full value is a
  // value-reveal the operator asked for by pointing at it, not an explanation
  // that should make them wait — do not "fix" it by making this uncontrolled.
  if (!wantsTooltip) return span;
  return (
    <TooltipProvider>
      <Tooltip open={revealedByTooltip && open} onOpenChange={(next) => setOpen(next)}>
        <TooltipTrigger asChild>{span}</TooltipTrigger>
        <TooltipContent side="top">{fullText}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export function SubResourceTable<T>({
  columns,
  rows,
  tableId: tableIdProp,
  actionCount,
  rowActions,
  empty,
  emptyAction,
  align = "center",
  storageKey,
  ariaTable = false,
}: SubResourceTableProps<T>) {
  // Back-compat: derive the tableId from a legacy "subtable:<id>" storageKey.
  const tableId = tableIdProp ?? storageKey?.replace(/^subtable:/, "");
  const colIds = React.useMemo(() => columns.map((c) => c.key), [columns]);
  const resolverCols = React.useMemo(() => columns.map(toColumnLike), [columns]);
  // Right-align (align:end) is resolved from the column's meta (a `numeric`
  // preset sets it), not the raw prop — so the preset stays authoritative.
  const alignEnds = React.useMemo(() => resolverCols.map((c) => resolveColMeta(c).align === "end"), [resolverCols]);
  // Whether each column wants the truncation-tooltip treatment (defaults from
  // the preset's `truncate`, per table-layout's resolver).
  const wantsTooltips = React.useMemo(() => resolverCols.map((c) => resolveColMeta(c).tooltip), [resolverCols]);
  const acts = actionCount ?? (rowActions ? 2 : 0);

  const headRefs = React.useRef<(HTMLSpanElement | null)[]>([]);
  const [widthById, setWidthById] = React.useState<Record<string, number> | null>(null);
  const startDrag = useColumnResizeDrag();

  // Stored widths live in localStorage, which the server cannot read. Seeding
  // them during render would make the server and the hydrating client emit
  // different grid templates. They are adopted in a layout effect instead —
  // after hydration but before paint, so the stored template is still the first
  // one the user sees. Read once per `tableId`: a later resize owns the state
  // from then on.
  const hydratedFor = React.useRef<string | null>(null);
  useIsomorphicLayoutEffect(() => {
    if (!tableId || hydratedFor.current === tableId) return;
    hydratedFor.current = tableId;
    const stored = readWidths(tableId, colIds);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time client-only mount hydration from localStorage
    if (stored) setWidthById(stored);
  }, [tableId, colIds]);

  React.useEffect(() => {
    if (!tableId || !widthById) return;
    writeWidths(tableId, widthById);
  }, [tableId, widthById]);

  // Only apply a stored/dragged template while it covers every current column
  // (a column-set swap — e.g. an admin-only column — safely falls back to the
  // automatic template).
  const applied = widthById && colIds.every((id) => widthById[id] != null) ? widthById : null;
  const templateStyle: React.CSSProperties = {
    gridTemplateColumns: applied
      ? buildPxTemplate(resolverCols, applied, acts)
      : buildAutoTemplate(resolverCols, acts),
  };

  const resetWidthsFor = () => {
    if (tableId) resetWidths(tableId);
    setWidthById(null);
  };

  const startResize = (ci: number) => (e: React.MouseEvent | React.TouchEvent) => {
    // First drag: freeze the rendered widths into a per-column-id px map.
    const base: Record<string, number> = {};
    columns.forEach((c, i) => {
      const measured = headRefs.current[i]?.getBoundingClientRect().width;
      base[c.key] = applied?.[c.key] ?? Math.round(measured ?? MIN_COL_WIDTH);
    });
    const key = columns[ci].key;
    const startW = base[key];
    startDrag(e, {
      onDelta: (dx) => {
        const w = Math.max(MIN_COL_WIDTH, Math.round(startW + dx));
        setWidthById((prev) => {
          if (prev && prev[key] === w && colIds.every((id) => prev[id] != null)) return prev;
          return { ...base, [key]: w };
        });
      },
    });
  };

  if (rows.length === 0) {
    return (
      <div className={styles.emptyRow}>
        {empty}
        {emptyAction}
      </div>
    );
  }
  return (
    <div className={styles.scroll}>
      {/* Discoverable shared "Reset column widths" action — visible only while
          a custom (dragged/persisted) sizing is active; double-click a handle
          stays the shortcut, not the only path. */}
      {applied ? (
        <div className={styles.resetRow}>
          <button type="button" className={styles.resetBtn} onClick={resetWidthsFor}>
            Reset column widths
          </button>
        </div>
      ) : null}
      <div className={styles.scrollInner} style={templateStyle} role={ariaTable ? "table" : undefined}>
        <div className={styles.headRow} role={ariaTable ? "row" : undefined}>
          {columns.map((c, ci) => (
            <span
              key={c.key}
              role={ariaTable ? "columnheader" : undefined}
              ref={(el) => {
                headRefs.current[ci] = el;
              }}
              className={cn(styles.colHead, alignEnds[ci] && styles.colHeadEnd)}
            >
              {c.header}
              {/* Handle on EVERY data column; only a trailing action track is
                  exempt. A SINGLE data column is exempt too: the handle's line is
                  the only thing that draws a right border on the header, and
                  with one column there is no sibling to trade width with — the
                  action track, when present, is a fixed 56/84px and does not
                  flex — so the line marks a boundary that cannot move. */}
              {columns.length > 1 ? (
                <ResizeHandle onStart={startResize(ci)} onReset={resetWidthsFor} />
              ) : null}
            </span>
          ))}
          {acts > 0 ? (
            <span role={ariaTable ? "columnheader" : undefined} className={cn(styles.colHead, styles.colHeadEnd)}>
              Actions
            </span>
          ) : null}
        </div>
        {rows.map((row, ri) => (
          <div
            key={ri}
            role={ariaTable ? "row" : undefined}
            className={cn(styles.row, align === "start" && styles.rowStart)}
          >
            {columns.map((c, ci) => (
              <Cell
                key={c.key}
                content={c.cell ? c.cell(row) : null}
                font={c.font}
                alignEnd={alignEnds[ci]}
                wantsTooltip={wantsTooltips[ci]}
                asCell={ariaTable}
              />
            ))}
            {acts > 0 ? (
              <span role={ariaTable ? "cell" : undefined} className={styles.actionCell}>
                {rowActions?.(row)}
              </span>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
