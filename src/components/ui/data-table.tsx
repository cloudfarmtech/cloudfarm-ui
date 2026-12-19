"use client";

import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { Transition } from "motion/react";

import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { Checkbox } from "@/components/ui/checkbox";
import { useColumnResizeDrag } from "@/hooks/use-column-resize-drag";
import { useIsomorphicLayoutEffect } from "@/hooks/use-isomorphic-layout-effect";
import {
  TABLE_RESIZED_COLUMN_MIN_WIDTH,
  readRawWidths,
  writeRawWidths,
} from "@/lib/table-layout";
import { resolveRowMotion } from "@/lib/table-motion";

// DataTable — the resource table. Column config is TanStack-shaped
// (key / header / cell / sortable / sortAccessor). Supports controlled or
// internal sorting, row selection, drag-to-resize columns (persisted via
// `table-layout`'s raw storage helpers), a trailing row-action slot, a
// selection-bar slot (bulk actions, rendered above the header when ≥1 row is
// selected), a footer slot (pagination), sticky header, and an empty state.

export interface TableColumn<T = unknown> {
  key: string;
  header: React.ReactNode;
  cell?: (row: T) => React.ReactNode;
  sortable?: boolean;
  /**
   * `null` is a legitimate return, not an omission: it means "this row has no
   * value on this axis", and `orderRows` sinks it LAST in BOTH directions. That
   * is what a pending or unreported number deserves — a numeric sentinel like
   * `-1` sorts it to the top of an ascending sort and reads as a real, small
   * value.
   */
  sortAccessor?: (row: T) => string | number | null;
  /**
   * How to order rows the primary comparison cannot separate — equal values,
   * and the absent ones this column sinks to the bottom.
   *
   * Without it those rows land in whatever order the sort happened to leave
   * them: a comparator that answers "after" for BOTH directions of the same
   * pair is inconsistent, so the result is implementation-defined rather than
   * merely arbitrary.
   */
  sortTieBreak?: (a: T, b: T) => number;
  align?: "left" | "right";
  width?: number | string;
  wrap?: boolean;
  /** When the table is `resizable`, opt this column out of drag-to-resize. */
  resizable?: boolean;
}

export interface SortState {
  key: string | null;
  dir: "asc" | "desc";
}

export interface DataTableProps<T = unknown> {
  columns: TableColumn<T>[];
  data: T[];
  /**
   * The row's identity, and with it the React key and everything the animation
   * decides from it — which rows arrived, which left, which merely moved.
   *
   * It must be STABLE identity, not position. The index fallback below is a
   * convenience for a row shape with no `id`, and under it a removal is read as
   * "the last key disappeared": the bottom row fades while every other row's
   * text teleports up a place. Every table in the product passes a real id.
   */
  getRowId?: (row: T, index: number) => string | number;
  sort?: SortState | null;
  onSortChange?: (sort: SortState) => void;
  selectable?: boolean;
  /**
   * Keep the selection COLUMN but hold every control closed.
   *
   * Distinct from `selectable: false`, which removes the column entirely and
   * shifts every other one. Use this where selection is withheld for a reason
   * that belongs to the data rather than to the table — a read-only record set
   * — so the layout does not change between one and the next.
   */
  selectionDisabled?: boolean;
  /** Why selection is held closed, shown as a tooltip and exposed as the controls' description. */
  selectionDisabledReason?: string;
  /**
   * Per-row veto on selection. A row answering `false` renders no checkbox and
   * is excluded from select-all — it is not a selection target at all, as
   * opposed to one that is temporarily blocked.
   *
   * The case this exists for is a NAVIGATION ARTEFACT sitting in the data rows:
   * the object browser's ".." row leads up one level and has no object behind
   * it, so a bulk delete must not be able to reach it. Omit it and every row
   * stays selectable, unchanged.
   */
  isRowSelectable?: (row: T) => boolean;
  selected?: Set<string | number> | null;
  onSelectedChange?: (next: Set<string | number>) => void;
  onRowClick?: (row: T) => void;
  /**
   * Per-row veto on `onRowClick`, mirroring `isRowSelectable` above. Some
   * callers dispatch on the row's own shape and no-op for a subset (the
   * object browser's ".." and folder rows navigate; its object rows don't) —
   * without this, EVERY row still renders the clickable cursor, tabIndex and
   * focus ring, which is a lying affordance for the rows that do nothing:
   * a mouse click is silently inert, and a keyboard Enter would be too.
   * Omit it and every row stays clickable.
   */
  isRowClickable?: (row: T) => boolean;
  rowActions?: (row: T) => React.ReactNode;
  selectionBar?: (
    selected: Set<string | number>,
    clear: () => void,
  ) => React.ReactNode;
  footer?: React.ReactNode;
  resizable?: boolean;
  storageKey?: string | null;
  /** Minimum column width in px while resizing (shared sub-table/list floor). @default 64 */
  minColWidth?: number;
  emptyText?: React.ReactNode;
  density?: "comfortable" | "compact";
}

const TH_BASE: React.CSSProperties = {
  textAlign: "left",
  padding: "12px 16px",
  fontFamily: "var(--font-heading)",
  fontWeight: "var(--fw-semibold)" as React.CSSProperties["fontWeight"],
  fontSize: "0.75rem",
  letterSpacing: "var(--ls-wide)",
  textTransform: "uppercase",
  color: "var(--text-muted)",
  background: "var(--color-surface-muted)",
  borderBottom: "1px solid var(--border-default)",
  position: "sticky",
  top: 0,
  zIndex: 1,
  whiteSpace: "nowrap",
};

const FADE = "linear-gradient(to right, #000 calc(100% - 22px), transparent)";

const VISUALLY_HIDDEN: React.CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
  border: 0,
};

function Caret({ dir, active }: { dir: "up" | "down"; active: boolean }) {
  return (
    <svg
      width="8"
      height="5"
      viewBox="0 0 8 5"
      style={{ display: "block", margin: dir === "up" ? "0 0 1px" : "1px 0 0" }}
    >
      <path
        d={dir === "up" ? "M4 0l4 5H0z" : "M4 5L0 0h8z"}
        fill={active ? "var(--text-heading)" : "currentColor"}
      />
    </svg>
  );
}

function ResizeHandle({
  onStart,
}: {
  onStart: (e: React.MouseEvent | React.TouchEvent) => void;
}) {
  const [hover, setHover] = React.useState(false);
  return (
    <div
      // Decorative, not a splitter widget. Column resize is a pointer-only
      // comfort gesture over a layout that already sizes itself and truncates
      // with tooltips, so announcing a separator the keyboard cannot reach
      // would describe a control that does not exist.
      aria-hidden="true"
      title="Drag to resize column"
      onMouseDown={onStart}
      onTouchStart={onStart}
      onClick={(e) => e.stopPropagation()}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        position: "absolute",
        top: 0,
        right: 0,
        height: "100%",
        width: 9,
        cursor: "col-resize",
        touchAction: "none",
        userSelect: "none",
        display: "flex",
        justifyContent: "flex-end",
      }}
    >
      <span
        style={{
          width: hover ? 2 : 1,
          height: "100%",
          background: hover ? "var(--border-strong)" : "var(--border-subtle)",
          transition:
            "background var(--dur-fast) var(--ease-standard), width var(--dur-fast) var(--ease-standard)",
        }}
      />
    </div>
  );
}

/* --------------------------------- row motion ------------------------------
 *
 * The table moves for three things and nothing else: a sort the user asked
 * for, a row that arrived, a row that left. `resolveRowMotion`
 * (`lib/table-motion`) decides which of those a render is; this is only how
 * each one looks.
 *
 * No scale and no spring. A row is a line of text against a hairline grid —
 * scaling it stretches the text, and a spring would leave the whole table
 * settling after the eye had already read it.
 */

/** Decelerating: the row covers most of the distance at once, then eases to rest. */
const EASE_TABLE = [0.22, 1, 0.36, 1] as const;

/** A row that has just arrived: a short fade under a tint that takes its time leaving. */
const ROW_ENTER: Transition = {
  opacity: { type: "tween", duration: 0.14, ease: EASE_TABLE },
  "--cf-row-flash": { type: "tween", duration: 0.7, ease: EASE_TABLE },
};
/** A row on its way out. The gap it leaves is closed by the rows below it. */
const ROW_EXIT: Transition = { type: "tween", duration: 0.12, ease: EASE_TABLE };
/** Reduced motion: still a fade, short enough to read as a cut, and no tint. */
const ROW_ENTER_REDUCED: Transition = {
  opacity: { type: "tween", duration: 0.08 },
  "--cf-row-flash": { duration: 0 },
};
const ROW_EXIT_REDUCED: Transition = { type: "tween", duration: 0.08 };

/**
 * The arrival tint, as a background LAYER rather than a background colour.
 *
 * The row's background colour already belongs to React — it is how selection
 * and hover are drawn — and two writers on one property is how an animation
 * ends up fighting a re-render. A background-image paints over the colour and
 * is nobody else's, so the tint can fade out under a selected row without
 * touching what makes it look selected.
 *
 * Motion animates `--cf-row-flash` from 1 to 0; at 0 the layer mixes to
 * transparent and the token is the only colour named anywhere.
 */
const ROW_FLASH_TINT =
  "color-mix(in srgb, var(--color-neutral-tint) calc(var(--cf-row-flash, 0) * 100%), transparent)";
const ROW_FLASH_LAYER = `linear-gradient(${ROW_FLASH_TINT}, ${ROW_FLASH_TINT})`;

function Row({
  children,
  selected,
  onClick,
  move,
  layoutEnabled,
  reduced,
}: {
  children: React.ReactNode;
  selected: boolean;
  /** The row's click action; its absence is what makes the row non-clickable. */
  onClick?: () => void;
  /** Seconds this row takes to reach a new position; 0 means no movement. */
  move: number;
  /** Off while a column is being dragged — a resize never wants an animation. */
  layoutEnabled: boolean;
  reduced: boolean;
}) {
  const [hover, setHover] = React.useState(false);
  const clickable = onClick != null;
  return (
    <motion.tr
      // `layout` stays ON whether or not this render may move, and the
      // DURATION is what decides. Motion can only animate between two measured
      // positions and it measures where layout is enabled, so a table that
      // switched layout on at the moment its rows changed would have no
      // "before" to animate from, and both the sort and the delete would simply
      // jump. `layoutDependency` does not save it either — for a
      // removal the layout changes at the commit the row UNMOUNTS, a render
      // after the one that knew about it, by which point the dependency is
      // stale and motion skips the projection.
      //
      // What `duration: 0` costs is one frame: motion starts every layout
      // animation from the old position, so an unasked-for reorder draws the
      // rows where they were for a single frame before landing. At 8-16ms that
      // is under the threshold of a flicker, and it buys the thing that matters:
      // a table that only moves when the user moved it.
      // Under a reduced-motion preference the row does not carry a transform at
      // all — not even the single frame a zero-duration layout animation would
      // spend at its old position before completing.
      layout={layoutEnabled && !reduced ? "position" : false}
      transition={{ layout: { type: "tween", duration: move, ease: EASE_TABLE } }}
      // A row mounted with `AnimatePresence initial={false}` — every row of a
      // first load, and every row of a page turn — skips this and is simply
      // there. Only a row that arrives while the table is already on screen
      // fades in and carries the tint.
      initial={{ opacity: 0, "--cf-row-flash": 1 }}
      animate={{
        opacity: 1,
        "--cf-row-flash": 0,
        transition: reduced ? ROW_ENTER_REDUCED : ROW_ENTER,
      }}
      exit={{ opacity: 0, transition: reduced ? ROW_EXIT_REDUCED : ROW_EXIT }}
      onClick={onClick}
      // A clickable row stays a real `<tr>` (its implicit `role="row"` is what
      // keeps it a legal `rowgroup` child — overriding it to `role="button"`
      // would strip that and trip axe's `aria-required-children`), but it must
      // still be reachable and operable without a mouse: tabbable, and
      // Enter/Space fire the same action a click does.
      tabIndex={clickable ? 0 : undefined}
      onKeyDown={
        onClick
          ? (e: React.KeyboardEvent<HTMLTableRowElement>) => {
              // A nested control (a row-action button, a checkbox) has its own
              // Enter/Space handling, and that keydown bubbles up through this
              // row on its way out — only act on the key when the ROW itself,
              // not one of its cells' controls, is what's focused.
              if (e.target !== e.currentTarget) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onClick();
              }
            }
          : undefined
      }
      // Tailwind-only for the focus ring: the rest of this component is
      // inline-styled, but `:focus-visible` (keyboard focus only, never a
      // mouse click) has no inline-style equivalent. Inset so the ring stays
      // inside the row's own bounds instead of bleeding into its neighbours.
      className={
        clickable
          ? "focus-visible:outline-2 focus-visible:outline-[var(--border-focus)] focus-visible:-outline-offset-2"
          : undefined
      }
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        cursor: clickable ? "pointer" : "default",
        outline: "none",
        // `backgroundColor`, not the `background` shorthand: the shorthand
        // also owns `background-image`, and React warns — rightly — when one
        // render writes a shorthand while a longhand for the same value is set
        // beside it. The tint layer below is that longhand.
        backgroundColor: selected
          ? "var(--color-neutral-tint)"
          : hover && clickable
            ? "var(--color-surface-muted)"
            : "transparent",
        backgroundImage: ROW_FLASH_LAYER,
        transition: "background-color var(--dur-fast) var(--ease-standard)",
      }}
    >
      {children}
    </motion.tr>
  );
}

/**
 * The select column's cell wrapper. A checkbox alone in a table cell would sit
 * in that cell's LINE BOX, positioned against a text baseline that no text
 * actually occupies — so the control drifts with its own state, and even pinned
 * with `align-middle` it lands ~2px below the cell's centre. A flex box takes
 * the line box out of the answer: the control is centred against the cell,
 * geometrically, in every state.
 */
const SELECT_CELL: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
};

/** Shared empty defaults, so an omitted `columns`/`data` prop is the SAME array
 *  every render rather than a new one the memos below have to re-run for. */
const NO_COLUMNS: never[] = [];
const NO_ROWS: never[] = [];

/** The sort an uncontrolled table starts from, and a controlled one without a `sort`. */
const NO_SORT: SortState = { key: null, dir: "asc" };

/** Resize start width for a column with no numeric width of its own. */
const RESIZE_FALLBACK_WIDTH = 160;

const CELL_BORDER = "1px solid var(--border-subtle)";

const DENSITY = {
  comfortable: { rowPad: "15px 16px", rowMinHeight: 60 },
  compact: { rowPad: "10px 16px", rowMinHeight: 50 },
} as const;

function defaultRowId(row: unknown, i: number): string | number {
  return (row as { id?: string | number } | null)?.id ?? i;
}

export function DataTable<T = unknown>({
  columns = NO_COLUMNS,
  data = NO_ROWS,
  getRowId = defaultRowId,
  sort: sortProp = null,
  onSortChange,
  selectable = false,
  selectionDisabled = false,
  selectionDisabledReason,
  isRowSelectable,
  selected = null,
  onSelectedChange,
  onRowClick,
  isRowClickable,
  rowActions,
  selectionBar,
  footer,
  resizable = false,
  storageKey = null,
  minColWidth = TABLE_RESIZED_COLUMN_MIN_WIDTH,
  emptyText = "No resources yet",
  density = "comfortable",
}: DataTableProps<T>) {
  const sortControlled = !!onSortChange;
  const [internalSort, setInternalSort] = React.useState<SortState>(NO_SORT);
  const sort = sortControlled ? (sortProp ?? NO_SORT) : internalSort;
  // Set by a header click, read by the row-motion bookkeeping below.
  const sortClickRef = React.useRef(false);

  const [internalSel, setInternalSel] = React.useState<Set<string | number>>(
    () => new Set(),
  );
  const sel = selected ?? internalSel;
  const setSel = (next: Set<string | number>) => {
    if (onSelectedChange) onSelectedChange(next);
    else setInternalSel(next);
  };

  // Stored widths live in the browser's own storage, which the server cannot
  // read. Seeding them during render would make the server and the hydrating
  // client emit different `width` styles on the header cells. They are
  // adopted in a layout effect instead — after hydration but before paint —
  // mirroring `SubResourceTable`'s hydration guard (`table-layout`'s scope
  // note). Read once per `storageKey`; a later resize owns the state from
  // then on.
  const [colW, setColW] = React.useState<Record<string, number> | null>(null);
  const hydratedFor = React.useRef<string | null>(null);
  useIsomorphicLayoutEffect(() => {
    if (!storageKey || hydratedFor.current === storageKey) return;
    hydratedFor.current = storageKey;
    const stored = readRawWidths(storageKey);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time client-only mount hydration from the browser's own storage
    if (Object.keys(stored).length) setColW(stored);
  }, [storageKey]);

  React.useEffect(() => {
    // `!colW` is load-bearing: it stops the pre-hydration render (and every
    // render before a real resize) from writing an empty map over whatever
    // is already stored.
    if (!storageKey || !colW) return;
    writeRawWidths(storageKey, colW);
  }, [colW, storageKey]);

  const resizedRef = React.useRef(false);
  const startDrag = useColumnResizeDrag();
  const startResize =
    (key: string, startW: number) =>
    (e: React.MouseEvent | React.TouchEvent) => {
      resizedRef.current = true;
      // `startW` is this render's stored width when there is one.
      const base = startW || RESIZE_FALLBACK_WIDTH;
      startDrag(e, {
        onDelta: (dx) => {
          const w = Math.max(minColWidth, Math.round(base + dx));
          setColW((prev) =>
            prev?.[key] === w ? prev : { ...(prev ?? {}), [key]: w },
          );
        },
        onEnd: () => {
          setTimeout(() => {
            resizedRef.current = false;
          }, 0);
        },
      });
    };

  const { rowPad, rowMinHeight } = DENSITY[density];
  // Every list row is the same height, whether or not the resource has a row
  // menu. Without a floor, height would simply be "the tallest cell + padding" —
  // and on every list but one that tallest cell is the actions `<td>`, holding
  // a 30px Dropdown trigger. The one list with no row menu (`/databases`) would
  // therefore render ~10px shorter rows than its siblings, for a reason no
  // reader could see. The floor states that height once, so it does not depend
  // on which controls a row happens to carry. `height` on a `<td>` is a MINIMUM in table
  // layout, so a genuinely taller cell still grows the row.

  const sorted = React.useMemo(() => {
    if (sortControlled || !sort.key) return data;
    const col = columns.find((c) => c.key === sort.key);
    const accessor =
      col?.sortAccessor ??
      ((row: T) => (row as Record<string, unknown>)[sort.key as string]);
    const copy = [...data];
    copy.sort((a, b) => {
      const av = accessor(a) as string | number | null;
      const bv = accessor(b) as string | number | null;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === "number" && typeof bv === "number")
        return sort.dir === "asc" ? av - bv : bv - av;
      return sort.dir === "asc"
        ? String(av).localeCompare(String(bv))
        : String(bv).localeCompare(String(av));
    });
    return copy;
  }, [data, sort, columns, sortControlled]);

  const toggleSort = (col: TableColumn<T>) => {
    if (!col.sortable || resizedRef.current) return;
    // The one order change the table can know is deliberate, because it is the
    // one it was asked for. Everything else arrives as new data with no note
    // saying who caused it.
    sortClickRef.current = true;
    const next: SortState =
      sort.key === col.key
        ? { key: col.key, dir: sort.dir === "asc" ? "desc" : "asc" }
        : { key: col.key, dir: "asc" };
    if (onSortChange) onSortChange(next);
    else setInternalSort(next);
  };

  // Only rows the caller admits are selectable take part in selection at all —
  // select-all included. Without this, a navigation artefact like the object
  // browser's ".." row would be swept into a bulk delete by one header click.
  const rowIds = sorted.map((row, i) => getRowId(row, i));
  const selectableIds: (string | number)[] = !selectable
    ? NO_ROWS
    : isRowSelectable
      ? rowIds.filter((_, i) => isRowSelectable(sorted[i]))
      : rowIds;

  const allSelected =
    selectable && selectableIds.length > 0 && selectableIds.every((id) => sel.has(id));
  const someSelected =
    selectable && !allSelected && selectableIds.some((id) => sel.has(id));
  const selectionReason = selectionDisabled ? selectionDisabledReason : undefined;

  const toggleAll = () => {
    const next = new Set(sel);
    if (allSelected) selectableIds.forEach((id) => next.delete(id));
    else selectableIds.forEach((id) => next.add(id));
    setSel(next);
  };
  const toggleOne = (id: string | number) => {
    const next = new Set(sel);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSel(next);
  };

  /* ------------------------------ row motion -------------------------------
   *
   * Which of the three things this render is — a sort, a change, or a refetch
   * that should look like nothing at all — is decided from the ids, HERE,
   * during the render that carries them. It cannot be decided in an effect: by
   * then motion has already applied the new positions.
   *
   * `generation` keys the `AnimatePresence` below. Bumping it replaces the
   * whole group rather than transitioning it, which is what makes a page turn
   * or a filter instant: the outgoing rows are dropped without an exit, and the
   * incoming ones are "already there" as far as `initial={false}` is concerned,
   * so a full page of rows never fades in one over another.
   */
  const reduced = !!useReducedMotion();
  const idsKey = rowIds.join("\u0000");
  const [rowMotion, setRowMotion] = React.useState(() => ({
    ids: rowIds,
    key: idsKey,
    generation: 0,
    move: 0,
  }));
  if (idsKey !== rowMotion.key) {
    const { swap, move } = resolveRowMotion({
      prev: rowMotion.ids,
      next: rowIds,
      sortClicked: sortClickRef.current,
      reduced,
    });
    setRowMotion({
      ids: rowIds,
      key: idsKey,
      generation: rowMotion.generation + (swap ? 1 : 0),
      move,
    });
  }
  // Consumed by the render above, and gone by the next one — a sort that did
  // not reorder anything (clicking a header the table is already sorted by)
  // must not arm the change after it.
  React.useEffect(() => {
    sortClickRef.current = false;
  });

  const colSpan = columns.length + (selectable ? 1 : 0) + (rowActions ? 1 : 0);

  // A dragged or stored width wins over the column's declared one; a cell of a
  // resized, left-aligned, non-wrapping column clips and fades at that width.
  const colLayout = columns.map((col) => {
    const stored = colW?.[col.key];
    return {
      w: stored ?? col.width,
      sized: stored != null && col.align !== "right" && !col.wrap,
    };
  });

  return (
    <div
      style={{
        border: "1px solid var(--border-default)",
        borderRadius: "var(--radius-lg)",
        overflow: "hidden",
        background: "var(--color-surface)",
        boxShadow: "var(--shadow-card)",
      }}
    >
      {selectable && selectionBar && sel.size > 0 ? (
        <div
          style={{
            borderBottom: "1px solid var(--border-default)",
            background: "var(--color-surface-muted)",
          }}
        >
          {selectionBar(sel, () => setSel(new Set()))}
        </div>
      ) : null}
      <div style={{ overflowX: "auto" }}>
        <table
          style={{
            width: "100%",
            // NOT `collapse`. Under a collapsed border model the hairlines
            // belong to the TABLE, not to the rows, so a row that moves leaves
            // its own border behind — every reorder would flash a borderless
            // table for the length of the animation. Separate borders belong to
            // the cells and travel with the row.
            //
            // Nothing at rest differs: no column or row declares a top border,
            // so `collapse` would have nothing to merge.
            borderCollapse: "separate",
            borderSpacing: 0,
            fontFamily: "var(--font-body)",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          <thead>
            <tr>
              {selectable && (
                <th style={{ ...TH_BASE, width: 44, paddingRight: 0 }}>
                  <ReasonTooltip reason={selectionReason}>
                    <span style={SELECT_CELL}>
                      <Checkbox
                        // A table row is a dense line of 13px text; the control's
                        // own 20 box would outweigh it. Tables take the 16 —
                        // everywhere else keeps the default.
                        size="sm"
                        aria-label="Select all rows"
                        checked={allSelected}
                        indeterminate={someSelected}
                        // Nothing on this page can be selected (every row vetoed,
                        // the page is empty, or the caller holds selection closed)
                        // — the control would do nothing.
                        disabled={selectionDisabled || selectableIds.length === 0}
                        onCheckedChange={toggleAll}
                      />
                    </span>
                  </ReasonTooltip>
                </th>
              )}
              {columns.map((col, ci) => {
                const activeSort = sort.key === col.key;
                const { w } = colLayout[ci];
                const canResize =
                  resizable &&
                  col.resizable !== false &&
                  ci < columns.length - 1;
                const ariaSort: React.AriaAttributes["aria-sort"] | undefined =
                  col.sortable
                    ? activeSort
                      ? sort.dir === "asc"
                        ? "ascending"
                        : "descending"
                      : "none"
                    : undefined;
                return (
                  <th
                    key={col.key}
                    aria-sort={ariaSort}
                    style={{
                      ...TH_BASE,
                      position: "sticky",
                      textAlign: col.align || "left",
                      width: w,
                      cursor: col.sortable ? "pointer" : "default",
                    }}
                    onClick={() => toggleSort(col)}
                  >
                    <span
                      role={col.sortable ? "button" : undefined}
                      tabIndex={col.sortable ? 0 : undefined}
                      onKeyDown={
                        col.sortable
                          ? (e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                toggleSort(col);
                              }
                            }
                          : undefined
                      }
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        justifyContent:
                          col.align === "right" ? "flex-end" : "flex-start",
                      }}
                    >
                      {col.header}
                      {col.sortable && (
                        <span
                          style={{
                            display: "inline-flex",
                            flexDirection: "column",
                            lineHeight: 0,
                            color: activeSort
                              ? "var(--text-heading)"
                              : "var(--color-disabled)",
                          }}
                        >
                          <Caret dir="up" active={activeSort && sort.dir === "asc"} />
                          <Caret
                            dir="down"
                            active={activeSort && sort.dir === "desc"}
                          />
                        </span>
                      )}
                    </span>
                    {canResize && (
                      <ResizeHandle
                        onStart={startResize(
                          col.key,
                          typeof w === "number" ? w : RESIZE_FALLBACK_WIDTH,
                        )}
                      />
                    )}
                  </th>
                );
              })}
              {rowActions && (
                <th style={{ ...TH_BASE, width: 56 }}>
                  <span style={VISUALLY_HIDDEN}>Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 ? (
              <tr>
                <td
                  colSpan={colSpan}
                  style={{
                    padding: "56px 16px",
                    textAlign: "center",
                    color: "var(--text-muted)",
                    fontSize: "var(--fs-sm)",
                  }}
                >
                  {emptyText}
                </td>
              </tr>
            ) : (
              <AnimatePresence key={rowMotion.generation} initial={false}>
              {sorted.map((row, i) => {
                const id = rowIds[i];
                const isSel = sel.has(id);
                const onClick =
                  onRowClick && (!isRowClickable || isRowClickable(row))
                    ? () => onRowClick(row)
                    : undefined;
                return (
                  <Row
                    key={id}
                    selected={isSel}
                    onClick={onClick}
                    move={rowMotion.move}
                    // A column drag re-renders the table on every pointer move
                    // and never wants an animation out of it.
                    layoutEnabled={!resizedRef.current}
                    reduced={reduced}
                  >
                    {selectable && (
                      <td
                        style={{
                          padding: rowPad,
                          paddingRight: 0,
                          borderBottom: CELL_BORDER,
                        }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {/* An unselectable row keeps the cell (so every column
                            stays aligned) but renders no control — a disabled
                            checkbox would imply the row is merely blocked
                            rather than not a selection target at all.

                            The reason therefore rides the control, not the
                            cell: wrapping an empty cell would hand the
                            keyboard a focusable stop that explains why a
                            checkbox this row never had is unavailable. */}
                        {isRowSelectable && !isRowSelectable(row) ? (
                          <span style={SELECT_CELL} />
                        ) : (
                          <ReasonTooltip reason={selectionReason}>
                            <span style={SELECT_CELL}>
                              <Checkbox
                                size="sm"
                                aria-label="Select row"
                                checked={isSel}
                                disabled={selectionDisabled}
                                onCheckedChange={() => toggleOne(id)}
                              />
                            </span>
                          </ReasonTooltip>
                        )}
                      </td>
                    )}
                    {columns.map((col, ci) => {
                      const { w, sized } = colLayout[ci];
                      return (
                        <td
                          key={col.key}
                          style={{
                            padding: rowPad,
                            height: rowMinHeight,
                            borderBottom: CELL_BORDER,
                            textAlign: col.align || "left",
                            fontSize: "var(--fs-sm)",
                            color: "var(--text-body)",
                            verticalAlign: "middle",
                            whiteSpace: col.wrap ? "normal" : "nowrap",
                            width: w,
                            maxWidth: w,
                            overflow: sized ? "hidden" : undefined,
                            maskImage: sized ? FADE : undefined,
                            WebkitMaskImage: sized ? FADE : undefined,
                          }}
                        >
                          {col.cell
                            ? col.cell(row)
                            : (row as Record<string, React.ReactNode>)[col.key]}
                        </td>
                      );
                    })}
                    {rowActions && (
                      <td
                        style={{
                          padding: rowPad,
                          height: rowMinHeight,
                          borderBottom: CELL_BORDER,
                          textAlign: "right",
                        }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {rowActions(row)}
                      </td>
                    )}
                  </Row>
                );
              })}
              </AnimatePresence>
            )}
          </tbody>
        </table>
      </div>
      {footer ? (
        <div
          style={{
            borderTop: "1px solid var(--border-default)",
            background: "var(--color-surface)",
          }}
        >
          {footer}
        </div>
      ) : null}
    </div>
  );
}
