import type { TableColumn } from "@/components/ui/data-table";

/**
 * Column visibility class for the Columns show/hide control:
 * - "locked" — always shown, cannot be hidden (e.g. Name, Status);
 * - "default" — visible initially, can be hidden via the Columns menu;
 * - "optional" — hidden until enabled via the Columns menu.
 * Each resource's *-config.tsx assigns the class per column; the canonical
 * VM assignment lives in resource-config.tsx.
 */
export type ColClass = "locked" | "default" | "optional";

/** A table column plus its visibility class for the Columns show/hide control. */
export type ListColumnOf<T> = TableColumn<T> & {
  colClass: ColClass;
  /** Optional trailing badge rendered next to the column's label in the
   *  Columns-menu row (e.g. Router's `interfaces` column: "Requires a ports
   *  join"). A column without `hint` renders no badge. */
  hint?: { label: string; title?: string };
};

/**
 * One filterable field's config, generic over the resource's row type so each
 * adapter supplies its own row accessor instead of the generic hard-coding a
 * VmRow-shaped `rowField` switch. `Row` defaults to `unknown` so untyped
 * `FilterFieldConfig[]` call sites keep compiling; they simply don't set
 * `getValue`/`formatOption`.
 */
export interface FilterFieldConfig<Row = unknown> {
  /** Matches a FilterBar token's `field` and a column key. */
  key: string;
  label: string;
  /** Free substring match instead of a value pick-list. */
  freeText?: boolean;
  /** Fixed pick-list options (omit to derive distinct values from rows via
   *  `getValue`). When present, this list wins over deriving from rows. */
  options?: Array<{ value: string; label: string }>;
  /** Row accessor: the matchable string this field reads off a row. REQUIRED
   *  for any field that can be selected as a filter — including a fixed
   *  `options` field: `fieldAccessor` (`_lib/list-logic.ts`) falls back to
   *  `""` when `getValue` is missing, so a fixed-options field without it
   *  renders a working-looking pick-list whose every selection silently
   *  matches ZERO rows (no error, no warning). Only a display-only field that
   *  never appears in a filter token (never rendered as a filterable column /
   *  never wired into `filterFields`) may omit it. */
  getValue?: (row: Row) => string;
  /** Formats a derived distinct value into its option label (e.g. a status
   *  bucket → its display label). Defaults to the raw value when omitted. Has
   *  no effect when `options` is a fixed list (those labels are authored
   *  directly). */
  formatOption?: (value: string) => string;
}
