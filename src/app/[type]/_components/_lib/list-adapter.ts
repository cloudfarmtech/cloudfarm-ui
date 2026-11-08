"use client";

import type * as React from "react";

import type { ListColumnOf, FilterFieldConfig } from "./list-config";
import type { BulkActionRunner } from "../vm-actions";
import { isAdminRoles, type StoredSession } from "@/lib/auth";
import type { EditGateSession } from "@/lib/resource-edit-gate";

export type { FilterFieldConfig };
export type { EditGateSession };

/** Maps the raw session snapshot to the small shape `resourceEditGate` needs.
 *  `session` is `null` before the client-only session read resolves (mirrors
 *  every other `getSession()` call site in this codebase) — an unresolved
 *  session must never look "admin" or "owns everything", so it maps to the
 *  same locked-down defaults as an anonymous caller. */
export function deriveEditGateSession(session: StoredSession | null): EditGateSession {
  return {
    projectId: session?.project.id,
    isAdmin: isAdminRoles(session?.roles),
  };
}

/** The auto-refresh segmented control's value: "off" or a poll period in seconds. */
export type AutoInterval = "off" | "10" | "30" | "60";

/** Noun-safe fallback for the manual/auto refresh toast body, used only when a
 *  config omits its own `refreshMessage`. Deliberately noun-free ("results")
 *  so a config that forgets to declare `refreshMessage` never mislabels its
 *  rows with another resource's noun. */
export const DEFAULT_REFRESH_MESSAGE = "Showing the latest results.";

/** The per-resource controller the generic invokes as a hook. It owns every
 *  stateful, resource-specific concern the shared chrome must NOT know about:
 *  the selection bar's bulk model, the row-action menu, and the dialog set
 *  (delete/create/edit/view + their local state). Returning `undefined` from a
 *  slot means "the generic renders its default" (ListEmpty/ListError/ListLoading,
 *  no selection bar, no row actions, no dialogs). */
export interface ListController<Row> {
  renderSelectionBar?: (
    selected: Set<string | number>,
    clear: () => void,
  ) => React.ReactNode;
  renderRowActions?: (row: Row) => React.ReactNode;
  /** Resource dialogs (delete/create/edit/view). Rendered once at page root,
   *  a sibling of the table, so their open-state survives table re-renders. */
  renderDialogs?: () => React.ReactNode;
  /** Opt-in whole-row click handler (checkbox + kebab cells stop propagation).
   *  Used where a row opens an in-place dialog instead of navigating to a detail
   *  route — Instance Snapshots open their compound View here. Omitted by every
   *  other controller, so their rows stay non-clickable. */
  onRowClick?: (row: Row) => void;
}

/** Inputs the generic threads into the controller hook (rows, byId, refetch
 *  handles). */
export interface ListControllerDeps<Row> {
  rows: Row[];
  byId: Record<string, Row>;
  onRefresh?: () => void;
  /** Servers-only: the per-instance Nova fan-out, threaded straight from
   *  `ResourceListClientProps.onBulkAction` so `useServersListController`'s
   *  `runBulk` can invoke it. Other controllers ignore this field — it is
   *  optional and VM-shaped on purpose. */
  onBulkAction?: BulkActionRunner;
  /** Ownership/policy session facts for `resourceEditGate` — computed once by
   *  `ResourceListClient` from the shared session snapshot and threaded to
   *  every resource's controller. See `src/lib/resource-edit-gate.ts`. */
  session: EditGateSession;
}

export interface GenericResourceConfig<Row extends { id: string }> {
  type: string;
  apiResource: string;
  apiPath: string;
  title: string;
  /** Optional header sub-line (KeyPair "SSH and X.509 keys", etc.). */
  subtitle?: string;
  /** `servers` only: bottom margin in px on the title. Every other list leaves
   *  the spacing to the subtitle's own top margin; servers has no subtitle, so
   *  its `<h1>` sits as a direct flex child of `.header` with no sibling to
   *  collapse against — omitting this drops the header 6px short. */
  titleMarginBottom?: number;
  icon: React.ComponentType<{ size?: number; strokeWidth?: number }>;
  /** Create affordance. `createHref` renders a <Link>; omit it and provide the
   *  button(s) via `headerActions` when create opens a dialog (KeyPair etc.). */
  createHref?: string;
  /** OPTIONAL, because a resource can legitimately have no create surface at
   *  all. Both consumers already gate on more than this field — the header CTA
   *  on `createHref`, the empty-state button on `createHref && createLabel` —
   *  so a config that sets neither renders no create affordance anywhere.
   *
   *  The database-configurations list has no create surface, and carrying a dead
   *  label "in case one lands" would invite a dead CTA. */
  createLabel?: string;
  /** Extra header buttons rendered to the right of the title block (Import …).
   *  A render function so it can close over the controller's dialog openers. */
  headerActions?: () => React.ReactNode;
  filterPlaceholder: string;
  filterFields: FilterFieldConfig<Row>[];
  columns: ListColumnOf<Row>[];
  placeholderRows: Row[];
  /** Column keys whose `sortAccessor` returns a number → numeric comparison.
   *
   *  `orderRows` (`_lib/list-logic.ts`) does NOT auto-detect numeric columns; it
   *  only compares numerically for keys explicitly listed here. Omitting a
   *  numeric column from `numericSortKeys` silently falls back to string compare
   *  (wrong order for multi-digit values, e.g. "10" < "2" lexicographically), so
   *  list every numeric column here — do not assume it is self-evident from the
   *  Row type.
   *
   *  `FilterFieldConfig.getValue` is single-valued (`(row) => string`): a field
   *  where ONE row contributes MULTIPLE filter values (array-includes matching)
   *  has no expression path through the generic. */
  numericSortKeys?: string[];
  /** Stable fallback order applied ONLY while no user sort is active (`sort.key
   *  === null`) — e.g. Flavor's size-ascending (vCPUs asc, RAM asc tiebreak)
   *  default (`defaultFlavorSort`). `orderRows` (`_lib/list-logic.ts`) returns
   *  rows UNCHANGED when this is omitted, so a resource whose raw query order is
   *  not already the desired default MUST set this — omitting it leaves
   *  unsorted API order whenever no column sort is active. */
  defaultSort?: (a: Row, b: Row) => number;
  /** localStorage key + colvis title id (kept per-resource so stored prefs and
   *  the aria-labelledby id stay stable). */
  storageKey: string;
  colvisTitleId: string;
  columnStorageKey: string;
  /** DataTable density passthrough (KeyPair uses "compact"). */
  density?: "default" | "compact";
  /** DataTable row-selection checkboxes (header select-all + per-row). Defaults
   *  to `true`. Set `false` for a resource with no bulk actions at all (e.g.
   *  Flavor), which would otherwise gain an unused checkbox column. */
  selectable?: boolean;
  /** Toast body for a manual/auto refresh ("Showing the latest volumes.", …).
   *  Every resource config should set its own noun here; when omitted it falls
   *  back to the noun-safe `DEFAULT_REFRESH_MESSAGE` ("Showing the latest
   *  results.") — never another resource's noun. */
  refreshMessage?: string;
  /** The segmented control's INITIAL selection (the toolbar's own auto-refresh
   *  state starts at "off" with no config override; Snapshot and Backup default
   *  their poll to "30" because their resources are pollable-by-design, so the
   *  30s tab is pre-selected on load). Omit for the "off" default. */
  autoRefreshDefault?: "off" | "10" | "30" | "60";
  /** Toolbar "N of M <noun>" count pill (KeyPair/Backup/…). When present, the
   *  generic renders the shared vertical `.divider` immediately after it — omit
   *  `toolbarCount` (as servers does) to keep the divider-free baseline toolbar.
   *
   *  Both counts arrive as `"—"` while the list is loading, so the pill reads
   *  "— of — <noun>" before the first response rather than hiding or showing a
   *  zero. Taking the em dash through the same slot keeps each resource's own
   *  noun instead of re-deriving it. */
  toolbarCount?: (
    filtered: number | string,
    grandTotal: number | string,
  ) => React.ReactNode;
  /** Default empty-state copy — backs the generic `ListEmpty` fallback when
   *  `renderEmpty` is omitted (and the table's own `emptyText` for the
   *  filtered-to-nothing case). */
  emptyTitle: string;
  emptyMessage: string;
  emptyFilteredText: string;
  /** The plural noun the load-error title names ("Couldn't load {…}").
   *
   *  Defaults to the page `title` lowercased, which is right wherever the page
   *  is named after the rows it lists. It is wrong where the page is named after
   *  the SERVICE: `/buckets` is titled "Object Storage" but lists buckets, so
   *  the error would read "Couldn't load object storage" instead of
   *  "Couldn't load buckets". Set this only when the two nouns differ. */
  errorLabel?: string;
  /** The second line of the filtered-empty block ("Clear a filter to widen the
   *  search."). Filtered-empty is a two-line `ListStateCard`; optional so a
   *  config that has not set it renders the single `emptyFilteredText` line. */
  emptyFilteredMessage?: string;
  /** Bespoke state views. Omit → generic ListEmpty/ListLoading/ListError. */
  renderEmpty?: () => React.ReactNode;
  renderLoading?: () => React.ReactNode;
  renderError?: (onRetry?: () => void) => React.ReactNode;
  /** The OpenStack service category behind this list, lowercase — "compute",
   *  "networking", "block-storage" — feeding the generic `ListError` fallback's
   *  "The {x} service is unavailable — retry in a moment." body. Required
   *  whenever `renderError` is omitted; ignored otherwise. */
  errorServiceLabel?: string;
  /** The stateful controller (bulk + row menu + dialogs). Omit only for a
   *  resource with no per-row menu AND no dialogs at all. A read-only resource
   *  with no bulk/selection (Flavor) still SETS this — it needs the Launch/View
   *  row-actions menu and the View dialog; it simply omits
   *  `renderSelectionBar`. Deps are the standard `ListControllerDeps`; a
   *  controller that also needs resource-local UI state (e.g. Flavor's View
   *  dialog `open` row) is built as a closure over that state by the resource's
   *  `*ListView` wrapper instead of calling its own hooks — see
   *  `FlavorListView.tsx`. */
  useController?: (deps: ListControllerDeps<Row>) => ListController<Row>;
}
