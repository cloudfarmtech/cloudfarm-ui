/**
 * CloudFarm — canonical table column-sizing contract: one resolver, one set of
 * presets and bounds for every table that sizes through it.
 *
 * SCOPE: the floor + share resolver below drives every detail `SubResourceTable` and the
 * table-shaped `SectionState` skeleton. The list-page `data-table` does NOT consume it — it sizes
 * through native table auto-layout plus an optional per-column `width`. What the list table DOES
 * take from this module: `TABLE_RESIZED_COLUMN_MIN_WIDTH` and the storage helpers below. Both
 * tables drag and persist through one owner, `useColumnWidths` in `src/hooks` (which wraps the
 * `useColumnResizeDrag` engine and its 3px threshold); each hands it a `ColumnWidthStorage`
 * adapter from this module. The list table's adapter, `rawColumnWidthStorage`, is a raw
 * unversioned `{ colKey: px }` map under a caller-supplied key; `SubResourceTable`'s,
 * `versionedColumnWidthStorage`, is the versioned `readWidths`/`writeWidths` envelope. The wire
 * shape and the track model stay separate. Consistency within the floor+share scope comes from a
 * single algorithm + presets + bounds, never from fixed per-type widths.
 *
 * Sizing model — PROPORTIONAL SHARE:
 *  - Automatic: EVERY data track is `minmax(<floor>px, <share>fr)` — a semantic
 *    floor it never drops below, plus a semantic share of whatever width is
 *    left over. The action track stays fixed (56 / 84px).
 *  - Why not a content-hug hybrid: with one `1fr` identity track and every other
 *    track `fit-content()`, ALL slack would land in a single column, because
 *    `fit-content()` tracks do not take free space. A three-column section
 *    (name · status · actions) would render ~80 / 10 / 10 — a several-hundred-px
 *    void inside Name while Status stayed a stripe. Slack is divided by share,
 *    so the same table renders ~64 / 36 and every table divides its width by
 *    the same rule at any column count.
 *  - Crowded tables: once the floors exceed the container there is no slack to
 *    divide, every track sits at its floor, cells end-truncate with the tooltip
 *    carrying the full value, and the wrapper scrolls. `min-content` is the sum
 *    of the floors plus gaps.
 *  - The trade: content does not size a track. A column is as wide as what it
 *    MEANS, so `Status` is the same fraction of every table instead of a
 *    different width per fixture. Per-fixture hugging is what the consistency
 *    costs.
 *  - Manual: the first drag freezes the rendered widths into one px template on
 *    `.t`; absolute floor 64px (list-page AND sub-table — single contract).
 *
 * Two standing rules:
 *
 *  1. EVERY column declares a semantic `preset`. A column without one takes the
 *     default floor + share, which is a legacy fallback, NOT a sizing decision.
 *  2. HEADER AFFORDANCES NEVER PARTICIPATE IN SIZING. The sort indicator and
 *     resize handle overlay the cell's padding-inline. Under share sizing they
 *     cannot inflate a track, and must not, because the FIRST DRAG measures the
 *     rendered header cells into the px template.
 *
 * The wrapper this template lands on must be `width: 100%; min-width:
 * min-content`. `width: fit-content` resolves the shares against a max-content
 * pass and quietly reinstates fixture-driven widths — the exact defect this
 * model avoids (see `SubResourceTable.module.css`).
 */
export type WidthMode = "flex" | "hug" | "fixed";
export type ColAlign = "start" | "end";

/** The subset of a column def this resolver reads. */
export interface ColumnLike {
  /** Stable id for persistence; falls back to `key`. */
  id?: string;
  key?: string;
  preset?: ColumnPreset;
  widthMode?: WidthMode;
  minWidth?: number;
  maxWidth?: number;
  /** Explicit share of the table's slack. Overrides the preset's. */
  share?: number;
  fixedWidth?: number;
  align?: ColAlign;
  truncate?: boolean;
  tooltip?: boolean;
  isPrimary?: boolean;
  isActions?: boolean;
  /** Legacy flags (still honored); legacy `w` is ignored. */
  flex?: boolean;
  strong?: boolean;
}

export interface ColMeta {
  widthMode: WidthMode;
  minWidth?: number;
  maxWidth: number;
  /** Resolved share of the slack — the `fr` half of this column's track. */
  share: number;
  fixedWidth?: number;
  align: ColAlign;
  truncate: boolean;
  isPrimary: boolean;
  isActions: boolean;
  tooltip: boolean;
}

export type ColumnPreset =
  | "primaryName"
  | "id"
  | "cidr"
  | "ip"
  | "mac"
  | "ipVersion"
  | "date"
  | "numeric"
  | "status"
  | "boolean"
  | "badge"
  | "text"
  | "actions";

// ---- tokens ----
export const TABLE_COLUMN_FLOOR_DEFAULT = 130; // floor of a column with no preset
export const TABLE_COLUMN_SHARE_DEFAULT = 1.3; // share of a column with no preset
export const TABLE_COLUMN_IDENTITY_SHARE = 1.8; // share of the identity column (flex / isPrimary / primaryName)
export const TABLE_COLUMN_MAX_CONTENT_WIDTH = 260; // reference scale an explicit `maxWidth` tightens a share against
export const TABLE_RESIZED_COLUMN_MIN_WIDTH = 64; // absolute min in manual px mode (list AND sub-table)
export const ACTION_WIDTHS: Record<number, number> = { 0: 0, 1: 56, 2: 84 }; // >2 → 84 track + dropdown

// ---- semantic presets --------------------------------------------------------
// No fixedWidth except `actions` — a preset sets a FLOOR (the width below which
// that KIND of value stops being readable, padding included) and a SHARE (how
// much of the table's slack that kind deserves), never a geometric fixed width
// per type. Chosen by meaning, never by header label.
//
// Reading the shares: an opaque, arbitrary-length value (a name, free text, a
// uuid) earns the most slack because it is the value most likely to be cut; a
// value with a known maximum length (an IP, a MAC, a date, a status label, a
// boolean, an enum) earns less, because past its own content width the extra
// pixels are void. Floors fit the widest ordinary value of that kind without
// truncating: an IPv6 gateway, `Provisioning`, `31 Aug 2026, 14:12`.
export const columnPresets: Record<ColumnPreset, Partial<ColMeta>> = {
  primaryName: { widthMode: "flex", minWidth: 140, share: 1.8, isPrimary: true, truncate: true, tooltip: true },
  id: { widthMode: "hug", minWidth: 140, share: 1.5, maxWidth: 260, truncate: true, tooltip: true }, // uuid / long id
  text: { widthMode: "hug", minWidth: 120, share: 1.4, maxWidth: 260 },
  cidr: { widthMode: "hug", minWidth: 140, share: 1.1, maxWidth: 220 },
  ip: { widthMode: "hug", minWidth: 130, share: 1.1, maxWidth: 200 },
  mac: { widthMode: "hug", minWidth: 140, share: 1.0, maxWidth: 180 }, // fixed-length hardware address
  status: { widthMode: "hug", minWidth: 120, share: 1.0, maxWidth: 180 }, // StatusCell dot + label
  badge: { widthMode: "hug", minWidth: 112, share: 1.0, maxWidth: 180 },
  // A timestamp is a date and a time everywhere in the product (`formatDateTime`),
  // and this preset carries neither `truncate` nor `tooltip` — a floor a few px
  // short would silently clip the minutes off every timestamp in the console,
  // with no ellipsis and no hover fallback. In Chromium "20 Aug 2026, 19:53"
  // renders 120px wide, and at 156 the cell bottoms out at 152px of content
  // box — unclipped down to a 900px viewport, which a table with two of these
  // columns still fits without horizontal scroll.
  date: { widthMode: "hug", minWidth: 156, share: 0.9, maxWidth: 200, align: "start" },
  numeric: { widthMode: "hug", minWidth: 96, share: 0.8, maxWidth: 140, align: "end" }, // Size, counts → right-aligned
  boolean: { widthMode: "hug", minWidth: 96, share: 0.8, maxWidth: 140 }, // Enabled / Disabled text
  ipVersion: { widthMode: "hug", minWidth: 96, share: 0.6, maxWidth: 96 },
  actions: { widthMode: "fixed", isActions: true }, // fixedWidth resolved to 56/84
};

/** Merge preset defaults ← explicit overrides ← global, honoring legacy flex/strong. */
export function resolveColMeta(col: ColumnLike | undefined): ColMeta {
  const c = col ?? {};
  const base: Partial<ColMeta> = c.preset && columnPresets[c.preset] ? columnPresets[c.preset] : {};
  const meta: ColMeta = {
    widthMode: c.widthMode ?? base.widthMode ?? (c.flex ? "flex" : "hug"),
    minWidth: c.minWidth != null ? c.minWidth : base.minWidth,
    maxWidth: c.maxWidth != null ? c.maxWidth : base.maxWidth != null ? base.maxWidth : TABLE_COLUMN_MAX_CONTENT_WIDTH,
    fixedWidth: c.fixedWidth != null ? c.fixedWidth : base.fixedWidth,
    align: c.align ?? base.align ?? "start",
    truncate: c.truncate != null ? c.truncate : base.truncate != null ? base.truncate : true,
    isPrimary: c.isPrimary != null ? c.isPrimary : base.isPrimary || !!c.strong,
    isActions: c.isActions != null ? c.isActions : !!base.isActions,
    tooltip: false,
    share: 0,
  };
  // tooltip defaults to whatever truncate resolves to (only helps truncatable cells)
  meta.tooltip = c.tooltip != null ? c.tooltip : base.tooltip != null ? base.tooltip : meta.truncate;

  // Explicit `share` wins; else the preset's; else the default. A column that is
  // the identity but carries no preset share (a bare legacy `flex`/`strong`
  // flag) takes the identity share.
  let share =
    c.share != null
      ? c.share
      : base.share != null
        ? base.share
        : meta.widthMode === "flex" || meta.isPrimary
          ? TABLE_COLUMN_IDENTITY_SHARE
          : TABLE_COLUMN_SHARE_DEFAULT;
  // An explicitly declared `maxWidth` is a TIGHTNESS HINT under share sizing:
  // an `fr` track cannot be capped in CSS, so a caller asking for a narrower
  // column gets a proportionally smaller share instead. It only ever tightens,
  // never widens, and never below half — a column the caller wanted narrow must
  // still reach its floor before anything else grows.
  if (c.maxWidth != null) {
    const k = c.maxWidth / TABLE_COLUMN_MAX_CONTENT_WIDTH;
    share = share * Math.max(0.5, Math.min(1, k));
  }
  meta.share = Math.max(0.3, Math.round(share * 100) / 100);
  return meta;
}

/**
 * The IDENTITY column's index: explicit `widthMode:'flex'` → `isPrimary`/`strong`
 * → last non-action data column. Under share sizing it does not select "the one
 * track that absorbs the slack" — every track shares. It names the column
 * carrying the row's identity, for callers that need to know which one that is,
 * so two columns declaring `flex` is not an error (both take the identity
 * share). Callers exclude hidden columns first.
 */
export function resolveFlexIndex(cols: ColumnLike[]): number {
  let flexAt = -1;
  let primaryAt = -1;
  let lastData = -1;
  for (let i = 0; i < cols.length; i++) {
    const m = resolveColMeta(cols[i]);
    if (m.isActions) continue;
    lastData = i;
    if (flexAt < 0 && m.widthMode === "flex") flexAt = i;
    if (primaryAt < 0 && m.isPrimary) primaryAt = i;
  }
  if (flexAt >= 0) return flexAt;
  if (primaryAt >= 0) return primaryAt;
  return lastData;
}

export function resolveActionWidth(count: number): number {
  if (!count) return 0;
  return count >= 2 ? ACTION_WIDTHS[2] : ACTION_WIDTHS[1];
}

/**
 * One data track's automatic size: `minmax(<floor>px, <share>fr)`.
 *
 * Every intrinsic keyword is deliberately absent. `fit-content()` is invalid as
 * a `<track-breadth>` inside `minmax()` — the CSS parser drops the WHOLE
 * `grid-template-columns` declaration and the table collapses to one implicit
 * column — and `max-content` would let a long value push the track past its
 * share, which is the concentration defect this model exists to remove. The
 * floor is the only px the track guarantees; everything above it is a share of
 * the slack, and anything that still does not fit end-truncates in the cell
 * (`min-width: 0` + `overflow: hidden` + ellipsis).
 */
export function trackFor(meta: ColMeta): string {
  if (meta.widthMode === "fixed" && meta.fixedWidth != null) return `${meta.fixedWidth}px`;
  const floor = meta.minWidth || TABLE_COLUMN_FLOOR_DEFAULT;
  return `minmax(${floor}px, ${Math.round(meta.share * 100) / 100}fr)`;
}

/** Automatic tracks for the whole table, one per column plus the action track when it has a width. */
export function buildAutoTracks(cols: ColumnLike[], actionCount: number): string[] {
  const tracks = cols.map((c) => trackFor(resolveColMeta(c)));
  const aw = resolveActionWidth(actionCount);
  if (aw) tracks.push(`${aw}px`);
  return tracks;
}

/** Automatic `grid-template-columns` for the whole table (data + action track). */
export function buildAutoTemplate(cols: ColumnLike[], actionCount: number): string {
  return buildAutoTracks(cols, actionCount).join(" ");
}

/** Column id used for persistence: `key` if present, else `id`. */
export function colId(col: ColumnLike): string {
  return (col.key != null ? col.key : col.id) ?? "";
}

/** Fixed px template after a manual resize. `widthById` maps column id → px. */
export function buildPxTemplate(
  cols: ColumnLike[],
  widthById: Record<string, number> | null | undefined,
  actionCount: number,
  actionPx?: number,
): string {
  const floor = TABLE_RESIZED_COLUMN_MIN_WIDTH;
  const tracks = cols.map((c) => {
    const w = widthById ? widthById[colId(c)] : undefined;
    return `${Math.max(floor, Math.round(w || floor))}px`;
  });
  const aw = resolveActionWidth(actionCount);
  if (aw) tracks.push(`${actionPx || aw}px`);
  return tracks.join(" ");
}

// ---- persistence (versioned, keyed by column id) -----------------------------
// Only the v2 generation is read. A v1 payload, frozen under the earlier
// `minmax(floor, 1fr)` per-row-grid model, is byte-indistinguishable from one
// written under the current model — there is nothing to discriminate on, so the
// whole generation is ignored. Such widths would reopen a table in manual px mode
// at widths that no longer fit its content, a state an operator could only clear
// by hand on every visit.
const SCHEMA_VERSION = 2;
export function storageKey(tableId: string): string {
  return `subtable:${tableId}:v2`;
}
// Retired key generations — never read, only cleared.
function retiredKeys(tableId: string): string[] {
  return [`subtable:${tableId}:v1`, `subtable:${tableId}`];
}

function safeParse(raw: string | null): unknown {
  try {
    return raw == null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Returns `{ [columnId]: px }` or null. Reads the current schema only — a payload
 * from a retired generation is ignored, so the table falls back to the automatic
 * share template. Any mismatch / parse error → null, never throws. An entry whose value is not a
 * finite number is dropped, so a hand-edited store cannot put `NaNpx` into a grid template.
 */
export function readWidths(tableId: string, colIds: readonly string[]): Record<string, number> | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = safeParse(localStorage.getItem(storageKey(tableId))) as
      | { version?: number; columns?: Record<string, unknown> }
      | null;
    if (stored && stored.version === SCHEMA_VERSION && stored.columns) {
      const out: Record<string, number> = {};
      let has = false;
      for (const id of colIds) {
        const v = stored.columns[id];
        if (typeof v === "number" && Number.isFinite(v)) {
          out[id] = v;
          has = true;
        }
      }
      return has ? out : null;
    }
  } catch {
    /* localStorage may throw (private mode) — ignore */
  }
  return null;
}

export function writeWidths(tableId: string, map: Record<string, number>): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(storageKey(tableId), JSON.stringify({ version: SCHEMA_VERSION, columns: map }));
  } catch {
    /* ignore */
  }
}

export function resetWidths(tableId: string): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(storageKey(tableId));
    for (const k of retiredKeys(tableId)) localStorage.removeItem(k);
  } catch {
    /* ignore */
  }
}

// ---- persistence (raw, unversioned — the list `data-table`'s wire shape) ----
// Deliberately NOT the versioned envelope above: `DataTable` persists a bare
// `{ colKey: px }` map under a caller-supplied `storageKey`
// (e.g. `cf-servers-cols`), locked by `e2e/resource-list.spec.ts`.

/**
 * Returns `{ colKey: px }` for a raw, unversioned key. `{}` for a missing
 * key, malformed JSON, a non-object payload (array/string/null), or an
 * inaccessible store — never throws. Any entry whose value is not a finite
 * number is dropped, which is what makes the caller's state type honest
 * (the raw payload is otherwise `JSON.parse`d straight into
 * `Record<string, number>` with no validation).
 */
export function readRawWidths(key: string): Record<string, number> {
  if (typeof window === "undefined") return {};
  try {
    const parsed = safeParse(localStorage.getItem(key));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    }
    return out;
  } catch {
    /* localStorage may throw (private mode) — ignore */
    return {};
  }
}

export function writeRawWidths(key: string, widths: Record<string, number>): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(widths));
  } catch {
    /* ignore */
  }
}

// ---- storage adapters ---------------------------------------------------------
// `useColumnWidths` persists through one of these, so the two wire shapes above
// stay separate while the hook is shared.

export type ColumnWidths = Record<string, number>;

export interface ColumnWidthStorage {
  /** The stored widths for `columnIds`, or null when there are none. Never throws. */
  read(key: string, columnIds: readonly string[]): ColumnWidths | null;
  write(key: string, widths: ColumnWidths): void;
  /** Removes the stored widths. Absent when the shape keeps nothing to clear. */
  clear?(key: string): void;
}

/** The `{ version: 2, columns }` envelope under `subtable:{id}:v2`, read by column id. */
export const versionedColumnWidthStorage: ColumnWidthStorage = {
  read: readWidths,
  write: writeWidths,
  clear: resetWidths,
};

/** The bare `{ colKey: px }` map under the caller's own key. */
export const rawColumnWidthStorage: ColumnWidthStorage = {
  read: (key) => {
    const stored = readRawWidths(key);
    return Object.keys(stored).length ? stored : null;
  },
  write: writeRawWidths,
};
