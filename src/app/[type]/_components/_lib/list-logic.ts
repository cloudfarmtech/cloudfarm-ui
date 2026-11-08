/**
 * Pure list-page logic extracted from `ResourceListClient` so it can be
 * unit-tested in isolation. No React, no I/O, no side effects — the component
 * renders from these helpers.
 */

import type { FilterField, FilterToken } from "@/components/ui/filter-bar";
import type { SortState } from "@/components/ui/data-table";
import type { ColClass, VmRow } from "../resource-config";
import type { FilterFieldConfig, ListColumnOf } from "./list-config";

/* ------------------------------ pagination -------------------------------- */

export interface PageInfo {
  /** Cursor clamped to 0 when it overruns a shrunken total. */
  safeCursor: number;
  /** 1-based index of the first row on the page (0 when total === 0). */
  start: number;
  /** 1-based index of the last row on the page (0 when total === 0). */
  end: number;
  /** 1-based current page number. */
  pageNum: number;
  /** Total page count (never below 1). */
  pageCount: number;
}

/**
 * Footer math for "Showing start–end of total" + the Pagination control:
 *   safeCursor = cursor >= total ? 0 : cursor
 *   start      = total === 0 ? 0 : safeCursor + 1
 *   end        = min(safeCursor + pageSize, total)
 *   pageNum    = floor(safeCursor / pageSize) + 1
 *   pageCount  = max(1, ceil(total / pageSize))
 */
export function pageInfo(
  total: number,
  pageSize: number,
  cursor: number,
): PageInfo {
  const safeCursor = cursor >= total ? 0 : cursor;
  const start = total === 0 ? 0 : safeCursor + 1;
  const end = Math.min(safeCursor + pageSize, total);
  const pageNum = Math.floor(safeCursor / pageSize) + 1;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  return { safeCursor, start, end, pageNum, pageCount };
}

/**
 * Cursor a 1-based page number maps to, clamping the page into [1, pageCount]
 * first. Drives `Pagination.onPageChange`:
 *   cursor = (clamp(page, 1, pageCount) - 1) * pageSize
 */
export function cursorForPage(
  page: number,
  pageCount: number,
  pageSize: number,
): number {
  return (Math.max(1, Math.min(page, pageCount)) - 1) * pageSize;
}

/**
 * Cursor after a page-size change. Changing rows-per-page always resets to the
 * first page (cursor 0).
 */
export const PAGE_RESET_CURSOR = 0;

/* -------------------------------- filtering ------------------------------- */

/**
 * Free-text filter fields: substring, case-insensitive. Every other field
 * matches by strict string equality (option facets).
 */
export const FREE_FIELDS: ReadonlySet<string> = new Set(["name", "id", "ip"]);

/**
 * Matchable string a column key reads off a VmRow (the per-field accessor).
 * Free fields (name/id/ip) feed substring matching; option fields
 * (image/az/flavor/status) feed strict equality.
 */
export function rowField(r: VmRow, key: string): string {
  switch (key) {
    case "name":
      return r.name;
    case "id":
      return r.id;
    case "ip":
      return [...r.floatingIps, ...r.fixedIps].join(" ");
    case "image":
      return r.image_name ?? "Boot volume";
    case "az":
      return r.az ?? "—";
    case "flavor":
      return r.flavor;
    case "status":
      return r.status;
    default:
      return "";
  }
}

/**
 * Apply filter tokens: OR within a field, AND across fields. Free-text fields
 * match case-insensitive substring; option fields match strict equality.
 * Returns the input array unchanged when there are no tokens.
 *
 * Generic over `Row` via an explicit `getValue` accessor + `freeFields` set, so
 * every resource supplies its own (via `fieldAccessor` + each config's
 * `FilterFieldConfig.freeText`/`getValue`). `getValue` and `freeFields` default
 * to VmRow's `rowField`/`FREE_FIELDS`, so servers can call it with two or three
 * arguments.
 */
export function applyFilterTokens<Row = VmRow>(
  rows: Row[],
  tokens: FilterToken[],
  getValue: (row: Row, key: string) => string = rowField as unknown as (
    row: Row,
    key: string,
  ) => string,
  freeFields: ReadonlySet<string> = FREE_FIELDS,
): Row[] {
  const byField: Record<string, FilterToken[]> = {};
  for (const t of tokens) (byField[t.field] = byField[t.field] || []).push(t);
  const keys = Object.keys(byField);
  if (keys.length === 0) return rows;
  return rows.filter((r) =>
    keys.every((f) => {
      const free = freeFields.has(f);
      const hay = getValue(r, f);
      return byField[f].some((t) =>
        free
          ? hay.toLowerCase().indexOf(String(t.value).toLowerCase()) >= 0
          : hay === String(t.value),
      );
    }),
  );
}

/**
 * Builds the `(row, key) => string` accessor `applyFilterTokens` needs from a
 * config's own `FilterFieldConfig[]` — looks up the field by key and calls its
 * `getValue`. A key with no matching field, or a field with no `getValue`
 * (e.g. a fixed-`options`-only field that's never free-text), reads as `""`.
 */
export function fieldAccessor<Row>(
  fields: FilterFieldConfig<Row>[],
): (row: Row, key: string) => string {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  return (row, key) => byKey.get(key)?.getValue?.(row) ?? "";
}

/** The set of field keys marked `freeText` — the `freeFields` argument
 *  `applyFilterTokens` needs, derived from the config instead of a
 *  hand-maintained constant per resource (VmRow's FREE_FIELDS={name,id,ip}
 *  matches `vmFilterFields`' three `freeText: true` entries). */
export function freeFieldKeys<Row>(
  fields: FilterFieldConfig<Row>[],
): ReadonlySet<string> {
  return new Set(fields.filter((f) => f.freeText).map((f) => f.key));
}

/**
 * Derives the FilterBar's `FilterField[]` from a resource's
 * `FilterFieldConfig[]` + its current rows. Honors, in order:
 *   1. `freeText` → a free-substring field, no options;
 *   2. `options` → a FIXED pick-list, used verbatim (rows are not scanned);
 *   3. otherwise → distinct values are derived from `rows` via `getValue`,
 *      sorted, and labeled via `formatOption` (identity when omitted).
 * Pure and Row-generic so it's unit-testable without mounting
 * `ResourceListClient`.
 */
export function deriveFilterFields<Row>(
  fields: FilterFieldConfig<Row>[],
  rows: Row[],
): FilterField[] {
  return fields.map((f) => {
    if (f.freeText) return { key: f.key, label: f.label, freeText: true };
    if (f.options) return { key: f.key, label: f.label, options: f.options };
    // Blank ("") derived values are never offered as a pick, for an optional,
    // admin-read-only, or otherwise-absent field. Never produced for servers
    // (its `getValue`s fall back to sentinel strings like "—" / "Boot volume",
    // not "").
    const values = Array.from(
      new Set(rows.map((r) => f.getValue?.(r) ?? "").filter((v) => v !== "")),
    ).sort();
    const options = values.map((v) => ({
      value: v,
      label: f.formatOption ? f.formatOption(v) : v,
    }));
    return { key: f.key, label: f.label, options };
  });
}

/* ----------------------------- result tone/toast -------------------------- */

export type ResultToneKey = "danger" | "warning" | "success";
export type ResultToastKind = "warning" | "success";

export interface ResultTone {
  /** Result-panel tone: worst outcome wins. */
  toneKey: ResultToneKey;
  /** Toast method to call: failures surface a partial-result warning. */
  toastKind: ResultToastKind;
}

/**
 * Worst-outcome selection for a bulk-action result.
 *   panel tone:  failed → danger, else skipped → warning, else success
 *   toast kind:  failed → warning (partial result), else success
 */
export function resultTone(tally: {
  nDone: number;
  nSkip: number;
  nFail: number;
}): ResultTone {
  const toneKey: ResultToneKey =
    tally.nFail > 0 ? "danger" : tally.nSkip > 0 ? "warning" : "success";
  const toastKind: ResultToastKind = tally.nFail > 0 ? "warning" : "success";
  return { toneKey, toastKind };
}

/**
 * Bulk operation tally for the toast DESCRIPTION line: "N done · M skipped · K
 * failed". The TITLE itself follows the shared copy grammar (`bulkTitle`); this
 * detail rides the description when a batch is partial.
 */
export function bulkOpSummary(tally: {
  nDone: number;
  nSkip: number;
  nFail: number;
}): string {
  return `${tally.nDone} done · ${tally.nSkip} skipped · ${tally.nFail} failed`;
}

/* ------------------------------- ordering ---------------------------------- */

/** Global pre-page sort. When the active column is declared numeric, compare as
 *  numbers (NaN/null sink last); otherwise a locale string compare. Null-handling
 *  is av==null → +1, bv==null → -1.
 *
 *  `defaultSort` is the fallback comparator applied ONLY while no column sort is
 *  active (`sort.key === null`) — e.g. Flavor's size-ascending default. Omitted
 *  → rows pass through unchanged (servers are unsorted by default). */
export function orderRows<Row>(
  rows: Row[],
  sort: SortState,
  columns: ListColumnOf<Row>[],
  numericKeys?: Set<string>,
  defaultSort?: (a: Row, b: Row) => number,
): Row[] {
  if (!sort.key) return defaultSort ? [...rows].sort(defaultSort) : rows;
  const col = columns.find((c) => c.key === sort.key);
  const accessor =
    col?.sortAccessor ??
    ((r: Row) => (r as unknown as Record<string, unknown>)[sort.key as string]);
  const numeric = !!numericKeys?.has(sort.key);
  const tieBreak = col?.sortTieBreak;
  return [...rows].sort((a, b) => {
    const av = accessor(a) as string | number | null;
    const bv = accessor(b) as string | number | null;

    // Absent values sink in BOTH directions — a row whose number has not
    // arrived is not a small number. Two absent values are EQUAL: answering
    // "after" for both orderings of the same pair would make the comparator
    // inconsistent and the resulting order implementation-defined.
    if (av == null && bv == null) return tieBreak ? tieBreak(a, b) : 0;
    if (av == null) return 1;
    if (bv == null) return -1;

    const d = numeric
      ? Number(av) - Number(bv)
      : sort.dir === "asc"
        ? String(av).localeCompare(String(bv))
        : String(bv).localeCompare(String(av));
    const ordered = numeric && sort.dir !== "asc" ? -d : d;
    return ordered !== 0 ? ordered : tieBreak ? tieBreak(a, b) : 0;
  });
}

/* ----------------------------- column visibility -------------------------- */

/**
 * localStorage key for the servers column-visibility map (the key the toolbar
 * persists under).
 */
export const COLVIS_KEY = "cf-servers-colvis";

/** Minimal column shape the visibility helpers read (key + visibility class). */
export interface ColVisColumn {
  key: string;
  colClass: ColClass;
}

/**
 * Effective visibility per column (the rule behind `ResourceListClient`'s
 * `effVis` memo, kept here so it is unit-testable):
 *   locked   → always visible (cannot be hidden)
 *   stored   → honor the persisted boolean once the user touches a toggle
 *   default  → visible out of the box; optional → hidden out of the box
 * `colVis === null` means "no stored preference" → class defaults apply.
 */
export function effectiveColVis(
  columns: ColVisColumn[],
  colVis: Record<string, boolean> | null,
): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  for (const c of columns) {
    map[c.key] =
      c.colClass === "locked"
        ? true
        : colVis && c.key in colVis
          ? !!colVis[c.key]
          : c.colClass !== "optional";
  }
  return map;
}

/**
 * Next visibility map after toggling one column. Locked columns are a NO-OP
 * (returns null → the caller leaves state untouched, so Name/Status can never be
 * hidden). Otherwise returns the current effective map with `key` flipped.
 */
export function toggleColVis(
  columns: ColVisColumn[],
  effVis: Record<string, boolean>,
  key: string,
): Record<string, boolean> | null {
  const col = columns.find((c) => c.key === key);
  if (!col || col.colClass === "locked") return null;
  return { ...effVis, [key]: !effVis[key] };
}

/**
 * Read the persisted column-visibility map from localStorage. Returns null when
 * absent, empty, or unparseable — the caller then falls back to class defaults.
 * Never throws (storage may be unavailable or hold corrupt JSON). `key` defaults
 * to the servers `COLVIS_KEY`; the generic passes `config.storageKey` so each
 * resource persists under its own key.
 */
export function loadColVis(key: string = COLVIS_KEY): Record<string, boolean> | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, boolean> | null;
    return parsed ?? null;
  } catch {
    return null;
  }
}

/**
 * Persist (or clear) the column-visibility map. A null value removes the stored
 * preference (Reset → fall back to defaults). Never throws. `key` defaults to
 * the servers `COLVIS_KEY`; the generic passes `config.storageKey`.
 */
export function saveColVis(
  value: Record<string, boolean> | null,
  key: string = COLVIS_KEY,
): void {
  try {
    if (value) localStorage.setItem(key, JSON.stringify(value));
    else localStorage.removeItem(key);
  } catch {
    /* ignore unwritable storage */
  }
}
