"use client";

import { SnapshotIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";

import { SizeCell, SnapshotNameCell, SnapshotSourceCell, SnapshotStatusCell, ProgressCell } from "./snapshot-cells";
import type { GenericResourceConfig } from "./_lib/list-adapter";
import type {
  FilterFieldConfig,
  ListColumnOf,
} from "./_lib/list-config";
import kp from "./keypair.module.css";
import { ListEmpty, ListLoading } from "./states";
import { VOLUME_SNAPSHOTS_LOADING } from "./list-loading-columns";

/* ---------------------------------- types --------------------------------- */

/** A candidate source volume for the Create-snapshot picker, doubling as the
 *  one-shot `listVolumes()` id→name resolution map for the Source column. */
export interface VolumeCandidate {
  id: string;
  name: string;
  size: number;
  /** Only `available` / `in-use` volumes are snapshot candidates. An `in-use`
   *  (attached) volume requires Force. */
  status: "available" | "in-use";
  /** Instance the volume is attached to — shown when `in-use`. */
  attached?: string;
}

export interface SnapshotRow {
  /** `snapshot.id` — copyable (dialog-only). */
  id: string;
  /** `snapshot.name` — nullable; falls back to `id` in the Name cell. */
  name: string | null;
  /** `snapshot.status` — drives the chip + auto-refresh poll. */
  status: string;
  /** `snapshot.size` (GiB). */
  size: number;
  /** `snapshot.volume_id` — the source volume; resolved to a name client-side. */
  volume_id: string;
  /** `snapshot.created_at` (formatted, date-only). The main sort key. */
  created: string;
  /** `snapshot.created_at`, raw ISO — the View dialog's Created row renders
   *  the full date AND time from this, never from the pre-formatted
   *  date-only `created` above. */
  createdAt: string | null;
  /** `snapshot.updated_at` (formatted, date-only) — dialog-only. */
  updated: string;
  /** `snapshot.updated_at`, raw ISO — the View dialog's Updated row (same
   *  reasoning as `createdAt`). `null` until the snapshot is modified after
   *  creation, per Cinder's own reference response. */
  updatedAt: string | null;
  /** `os-extended-snapshot-attributes:progress` (0–100) — only meaningful while
   *  `creating`, and `null` when Cinder served no value for it (the attribute is
   *  an extension). Never coerced to 0: see `parseProgress`. */
  progress: number | null;
  /** `snapshot.description` — dialog-only. */
  desc: string;
  /** `snapshot.metadata` — read-only key/value map shown in View. */
  meta: Record<string, string>;
  /** Resolved source-volume name (client-side via the listVolumes() id→name
   *  map); null on a miss → the muted "—" / raw-id fallback. */
  sourceName?: string | null;
  /** Owning project id, from Cinder's
   *  `os-extended-snapshot-attributes:project_id` extended attribute (not
   *  `os-vol-tenant-attr:tenant_id`, which is the volume key; see `toSnapshotRow`
   *  in `use-snapshots.ts` for the citation). Undefined when the extension is
   *  unavailable/absent; Edit/Delete gating fails open (never locks) on an
   *  unresolved owner. */
  ownerProjectId?: string;
}

export type ListColumn = ListColumnOf<SnapshotRow>;

/* --------------------------------- status --------------------------------- */
// Cinder snapshot status enum (8) + the progress / error / terminal buckets the
// volumes machinery uses. An unrecognized status falls into the `unknown`
// bucket → the CHIP renders a NEUTRAL grey dot (never a spinner), per
// docs/UI-CONVENTIONS.md, "Status, chips and values".

export type SnapshotBucket = "good" | "progress" | "error" | "unknown";

export const SNAPSHOT_STATUS: Record<string, { label: string; bucket: SnapshotBucket }> = {
  available: { label: "Available", bucket: "good" },
  creating: { label: "Creating", bucket: "progress" },
  deleting: { label: "Deleting", bucket: "progress" },
  restoring: { label: "Restoring", bucket: "progress" },
  "backing-up": { label: "Backing up", bucket: "progress" },
  unmanaging: { label: "Unmanaging", bucket: "progress" },
  error: { label: "Error", bucket: "error" },
  error_deleting: { label: "Error deleting", bucket: "error" },
};

export function snapMeta(status: string): { label: string; bucket: SnapshotBucket } {
  // Unrecognized → `unknown` (neutral grey dot, raw label). NOT `progress` —
  // a spinner would claim ongoing work for a terminal/unknown state.
  return SNAPSHOT_STATUS[status] ?? { label: status, bucket: "unknown" };
}
export function isSnapProgress(status: string): boolean {
  // An unknown status also counts as in-flight for the polling/gating gate
  // (`anySnapshotTransitioning`, `snapshot-list-controller`): we don't recognize
  // the state, so keep polling until it resolves to a known terminal one. The
  // neutral CHIP is routed separately via `isSnapUnknown`, checked first in the
  // status cell — so this never renders a spinner for an unknown status.
  const b = snapMeta(status).bucket;
  return b === "progress" || b === "unknown";
}
export function isSnapError(status: string): boolean {
  return snapMeta(status).bucket === "error";
}
export function isSnapUnknown(status: string): boolean {
  return snapMeta(status).bucket === "unknown";
}

/* --------------------------------- columns -------------------------------- */
// Default visible: Name (locked, built with the live `onView` handler) · Status
// (locked) · Size · Source volume · Created. Optional (column popover, hidden):
// Progress.

/** Body columns (everything but Name). Pure/static — no interactive state. */
const bodyColumns: ListColumn[] = [
  {
    key: "status",
    header: "Status",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => snapMeta(r.status).label,
    cell: (r) => <SnapshotStatusCell status={r.status} progress={r.progress} />,
  },
  {
    key: "size",
    header: "Size",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.size,
    cell: (r) => <SizeCell size={r.size} />,
  },
  {
    key: "source",
    header: "Source Volume",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.volume_id,
    cell: (r) => <SnapshotSourceCell row={r} />,
  },
  {
    key: "created",
    header: "Created",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.created,
    cell: (r) => (
      <span className="font-mono text-[length:var(--fs-sm)] whitespace-nowrap text-[var(--text-muted)]">
        {r.created}
      </span>
    ),
  },
  {
    key: "progress",
    header: "Progress",
    colClass: "optional",
    sortable: true,
    // An unreported progress sorts BELOW 0%, so the rows the service could not
    // answer for group together instead of posing as freshly started ones.
    sortAccessor: (r) => r.progress ?? -1,
    cell: (r) => <ProgressCell row={r} />,
  },
];

/**
 * Name is locked and carries the View-details handler — the ONE column the
 * static module-scope array can't express (it needs a per-render `onView`
 * closure, unlike every other resource's Name column which just links to a
 * detail route). `SnapshotListView` rebuilds `config.columns` every render as
 * `[buildNameColumn(setView), ...snapshotBodyColumns]`.
 */
export function buildNameColumn(onView: (row: SnapshotRow) => void): ListColumn {
  return {
    key: "name",
    header: "Name",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => r.name ?? r.id,
    cell: (r) => <SnapshotNameCell row={r} onView={() => onView(r)} />,
  };
}

export const snapshotBodyColumns = bodyColumns;

/** Numeric columns — `size`/`progress` sort as numbers (the generic's
 *  `orderRows` requires them declared up front). Every other column sorts as a
 *  string. */
export const snapshotNumericSortKeys = ["size", "progress"];

/* --------------------------------- filters --------------------------------- */
// name/source are free-text substring over a resolved-name-with-id-fallback;
// status is a strict-equality pick-list.

const filterFields: FilterFieldConfig<SnapshotRow>[] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name ?? r.id },
  {
    key: "status",
    label: "Status",
    getValue: (r) => r.status,
    options: Object.keys(SNAPSHOT_STATUS).map((k) => ({ value: k, label: SNAPSHOT_STATUS[k].label })),
  },
  { key: "source", label: "Source volume", freeText: true, getValue: (r) => r.sourceName ?? r.volume_id },
];

/* ------------------------------ placeholder data -------------------------- */
// Placeholder source-volume directory — the listVolumes() name-join source + the
// Create-snapshot picker candidate set. Overridden by the live Cinder volume
// list in `SnapshotListView` once the query resolves.
export const SNAPSHOT_VOLUMES: VolumeCandidate[] = [
  { id: "b1c4-77a0", name: "web-data", size: 200, status: "in-use", attached: "web-prod-01" },
  { id: "d2e9-1f3b", name: "db-primary", size: 500, status: "in-use", attached: "db-primary" },
  { id: "a7f0-9c12", name: "backup-store", size: 1000, status: "available" },
  { id: "c3b8-04de", name: "scratch", size: 50, status: "available" },
  { id: "e5a1-62bc", name: "media-assets", size: 300, status: "available" },
];

// Placeholder rows (6 snapshots: one creating with progress, one error with a
// fault, one orphaned source volume).
const placeholderRows: SnapshotRow[] = [
  {
    id: "s1a2-9f0e",
    name: "web-data-snap-0628",
    status: "available",
    size: 200,
    volume_id: "b1c4-77a0",
    created: "28 Jun 2026",
    createdAt: "2026-06-28T09:14:00Z",
    updated: "28 Jun 2026",
    updatedAt: "2026-06-28T09:14:00Z",
    progress: 100,
    desc: "Pre-deploy checkpoint before the 4.2 rollout.",
    meta: { app: "web", tier: "prod", taken_by: "user.one" },
  },
  {
    id: "s2b3-1c4d",
    name: "db-primary-nightly",
    status: "creating",
    size: 500,
    volume_id: "d2e9-1f3b",
    created: "29 Jun 2026",
    createdAt: "2026-06-29T02:00:00Z",
    updated: "29 Jun 2026",
    updatedAt: "2026-06-29T02:00:00Z",
    progress: 47,
    desc: "Automated nightly snapshot.",
    meta: { schedule: "nightly", tier: "prod" },
  },
  {
    id: "s3c4-5e6f",
    name: "backup-store-weekly",
    status: "available",
    size: 1000,
    volume_id: "a7f0-9c12",
    created: "22 Jun 2026",
    createdAt: "2026-06-22T03:00:00Z",
    updated: "22 Jun 2026",
    updatedAt: "2026-06-22T03:00:00Z",
    progress: 100,
    desc: "",
    meta: { schedule: "weekly" },
  },
  {
    id: "s4d5-7a8b",
    name: "scratch-pre-migrate",
    status: "error",
    size: 50,
    volume_id: "c3b8-04de",
    created: "24 Jun 2026",
    createdAt: "2026-06-24T14:20:00Z",
    updated: "24 Jun 2026",
    updatedAt: "2026-06-24T14:22:00Z",
    progress: 0,
    desc: "Failed — Ceph reported no space on the snapshot pool.",
    meta: {},
  },
  {
    id: "s5e6-9b0c",
    name: "media-assets-2026q2",
    status: "available",
    size: 300,
    volume_id: "e5a1-62bc",
    created: "18 Jun 2026",
    createdAt: "2026-06-18T07:45:00Z",
    updated: "20 Jun 2026",
    updatedAt: "2026-06-20T11:30:00Z",
    progress: 100,
    desc: "Quarterly archive point.",
    meta: { quarter: "2026Q2", retain: "1y" },
  },
  {
    id: "s6f7-2d3e",
    name: "legacy-orphan-snap",
    status: "available",
    size: 80,
    volume_id: "f9z9-0000",
    created: "11 Jun 2026",
    createdAt: "2026-06-11T16:05:00Z",
    updated: "11 Jun 2026",
    updatedAt: "2026-06-11T16:05:00Z",
    progress: 100,
    desc: "Source volume was deleted.",
    meta: {},
  },
];

/* --------------------------- bespoke state views --------------------------- */
// Loading/error don't need any interactive state (unlike Empty, which carries
// the Create CTA) — both are stable, module-scope-safe closures assigned
// directly on `snapshotsConfig` (no per-render override needed).



/* --------------------- header / empty Create-trigger builders -------------- */
// Both the header button (always visible) and the empty-state CTA (only when
// the list is empty) open the SAME lifted `createOpen` state —
// `SnapshotListView` passes its `setCreateOpen` in here fresh each render.

export function buildSnapshotHeaderActions(onCreate: () => void) {
  // Named (not an anonymous arrow) so `react/display-name` is satisfied — this
  // is invoked as `config.headerActions()`, a plain render-function slot, not a
  // JSX-mounted component, but the rule can't tell the two apart.
  function SnapshotHeaderActions() {
    return (
      <div className={kp.headerActions}>
        {/* 18/1.7 — the header CTA and the empty-state CTA draw the same
            create icon, so the two buttons must not differ. */}
        <Button variant="primary" iconLeft={<SnapshotIcon size={18} strokeWidth={1.7} />} onClick={onCreate}>
          {snapshotsConfig.createLabel}
        </Button>
      </div>
    );
  }
  return SnapshotHeaderActions;
}

export function buildSnapshotEmpty(onCreate: () => void) {
  function SnapshotEmptyState() {
    return (
      <ListEmpty
        icon={<SnapshotIcon size={34} strokeWidth={1.6} aria-hidden="true" />}
        title={snapshotsConfig.emptyTitle}
        message={snapshotsConfig.emptyMessage}
        action={
          <Button variant="primary" iconLeft={<SnapshotIcon size={18} strokeWidth={1.7} />} onClick={onCreate}>
            {snapshotsConfig.createLabel}
          </Button>
        }
      />
    );
  }
  return SnapshotEmptyState;
}

/* ------------------------------- config map ------------------------------- */

/**
 * Base config. `columns` (Name needs a live `onView` closure), `headerActions`
 * and `renderEmpty` (both need the live `setCreateOpen`), and `useController`
 * (needs `setView`/`setEdit`/`setCreateVolume`/`setDel` + the live mutations)
 * are all interactive-state-dependent and are OVERRIDDEN per-render by
 * `SnapshotListView` — the values here are structurally valid placeholders
 * that are never reached once a live `SnapshotListView` instance mounts.
 */
export const snapshotsConfig: GenericResourceConfig<SnapshotRow> = {
  type: "volume-snapshots",
  apiResource: "snapshots",
  apiPath: "/snapshots",
  // The subtitle carries the "block-storage volumes" context.
  title: "Volume Snapshots",
  subtitle: "Point-in-time copies of your block-storage volumes",
  icon: SnapshotIcon,
  createLabel: "Create Snapshot",
  filterPlaceholder: "Filter by name, status, source volume…",
  emptyTitle: "No snapshots yet",
  emptyMessage:
    "A snapshot captures a volume’s contents at a point in time. Create one to keep a restore point you can later provision a new volume from.",
  emptyFilteredText: "No snapshots match your filters",
  filterFields,
  columns: [buildNameColumn(() => {}), ...bodyColumns],
  placeholderRows,
  numericSortKeys: snapshotNumericSortKeys,
  storageKey: "cf-snapshots-colvis",
  colvisTitleId: "cf-snap-colvis-title",
  columnStorageKey: "cf-snapshots-cols",
  density: "compact",
  // Snapshots are pollable-by-design — the segmented control defaults to 30s
  // (not "off"); the e2e spec asserts the 30s tab pre-selected.
  autoRefreshDefault: "30",
  refreshMessage: "Showing the latest snapshots.",
  renderLoading: () => <ListLoading {...VOLUME_SNAPSHOTS_LOADING} />,
  errorLabel: "snapshots",
  errorServiceLabel: "block-storage",
};
