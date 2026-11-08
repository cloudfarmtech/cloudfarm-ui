"use client";

import { BackupIcon } from "@/components/icons";

import {
  BackupSourceCell,
  BackupStatusCell,
  IncrementalCell,
  SizeCell,
} from "./backup-cells";
import type {
  FilterFieldConfig,
  ListColumnOf,
} from "./_lib/list-config";
import type { GenericResourceConfig } from "./_lib/list-adapter";

/* ---------------------------------- types --------------------------------- */

/** A candidate source/target volume for the Create + Restore pickers, doubling
 *  as the one-shot `listVolumes()` id→name resolution map for the Source column. */
export interface VolumeCandidate {
  id: string;
  name: string;
  size: number;
  /** Only `available` / `in-use` volumes are backup candidates. An `in-use`
   *  (attached) volume backs up forced (auto-set). Restore targets are
   *  `available` only. */
  status: "available" | "in-use";
  /** Instance the volume is attached to — shown when `in-use`. */
  attached?: string;
}

export interface BackupRow {
  /** `backup.id` — copyable (dialog-only). */
  id: string;
  /** `backup.name` — nullable; falls back to `id` in the Name cell. */
  name: string | null;
  /** `backup.status` — drives the chip + auto-refresh poll. */
  status: string;
  /** `backup.size` (GiB). */
  size: number;
  /** `backup.volume_id` — the source volume; resolved to a name client-side. */
  volume_id: string;
  /** `backup.is_incremental` — Full / Incremental chip. */
  incremental: boolean;
  /** `backup.created_at` (formatted, date-only). The main sort key. */
  created: string;
  /** `backup.created_at`, raw ISO — the View dialog's Created row renders the
   *  full date AND time from this, never from the date-only `created` above. */
  createdAt: string | null;
  /** `backup.data_timestamp` (formatted, date + time) — dialog-only. */
  data_ts: string;
  /** `backup.data_timestamp`, raw ISO — the View dialog's own row. */
  dataTsAt: string | null;
  /** `backup.updated_at` (formatted, date-only) — dialog-only. */
  updated: string;
  /** `backup.updated_at`, raw ISO — same reasoning as `createdAt`. */
  updatedAt: string | null;
  /** `backup.container` — read-only line in View. */
  container: string;
  /** `backup.has_dependent_backups` — gates Delete (dialog + kebab reason). */
  has_dependent: boolean;
  /** `backup.object_count` — dialog-only. */
  object_count: number;
  /** `backup.snapshot_id` — set when the backup was taken from a snapshot. */
  snapshot_id: string | null;
  /** `backup.fail_reason` — shown only in the error bucket (verbatim). */
  fail_reason: string;
  /** `backup.availability_zone` — optional column (hidden by default). */
  az: string;
  /** `backup.description` — dialog-only. */
  desc: string;
  /** `backup.metadata` — read-only key/value map shown in View. */
  meta: Record<string, string>;
  /** Resolved source-volume name (client-side via the listVolumes() id→name
   *  map); null on a miss → the muted "—" / raw-id fallback. */
  sourceName?: string | null;
  /** Owning project id, from Cinder's `os-backup-project-attr:project_id`
   *  extended attribute. Stock Cinder policy makes the key admin-only, so it
   *  does not reach a non-admin token (see `use-backups.ts`'s `toBackupRow`).
   *  Feeds `backupEditGate`; undefined fails open (no lock), so Delete-gating
   *  is inert for Backups under stock policy. */
  ownerProjectId?: string;
}

export type ListColumn = ListColumnOf<BackupRow>;

// BackupResourceConfig is the BackupRow specialization of the generic adapter surface
// (`GenericResourceConfig<Row>`, see `_lib/list-adapter.ts`), with extra fields
// (`volumes`/`hasFull`/`fullBackupSize`) the generic doesn't know about: the Create source
// picker + Restore target candidate set + the base-full maps, read by
// `useBackupsListController` (closed over in `BackupListView`, not threaded through the
// generic's `ListControllerDeps`).
export interface BackupResourceConfig extends GenericResourceConfig<BackupRow> {
  /** Source-volume directory (the listVolumes() resolution source + the Create
   *  source picker + the Restore existing-volume target picker). The static
   *  default; `BackupListView` supplies the live Cinder volume list. */
  volumes: VolumeCandidate[];
  /** Volumes that already have a prior FULL backup — gates the Create incremental
   *  toggle (an incremental needs a base full). The static default; the live
   *  join replaces it. */
  hasFull: Record<string, boolean>;
  /** Latest available full backup's SIZE per volume_id — the incremental toggle
   *  additionally requires `volume.size === this` (an extended volume can't take
   *  an incremental against its old, smaller full). The static default; the live
   *  join replaces it. */
  fullBackupSize: Record<string, number>;
}

/* --------------------------------- status --------------------------------- */
// Cinder backup status enum (6) + the progress / error / terminal buckets the
// volumes/snapshots machinery uses. An unrecognized status falls into the
// `unknown` bucket → the CHIP renders a NEUTRAL grey dot (never a spinner); see the
// unknown-status fallback in docs/UI-CONVENTIONS.md.

export type BackupBucket = "good" | "progress" | "error" | "unknown";

export const BACKUP_STATUS: Record<string, { label: string; bucket: BackupBucket }> = {
  available: { label: "Available", bucket: "good" },
  creating: { label: "Creating", bucket: "progress" },
  restoring: { label: "Restoring", bucket: "progress" },
  deleting: { label: "Deleting", bucket: "progress" },
  error: { label: "Error", bucket: "error" },
  error_deleting: { label: "Error deleting", bucket: "error" },
};

export function backupMeta(status: string): { label: string; bucket: BackupBucket } {
  // Unrecognized → `unknown` (neutral grey dot, raw label). NOT `progress` —
  // a spinner would claim ongoing work for a terminal/unknown state.
  return BACKUP_STATUS[status] ?? { label: status, bucket: "unknown" };
}
export function isBackupProgress(status: string): boolean {
  // An unknown status also counts as in-flight for the polling/gating gate
  // (`anyBackupTransitioning`, `backupActionGate`): we don't recognize the
  // state, so keep polling / keep Edit+Delete gated until it resolves to a known
  // terminal one. The neutral CHIP is routed separately via `isBackupUnknown`,
  // checked first in the status cell — so this never renders a spinner for an
  // unknown status.
  const b = backupMeta(status).bucket;
  return b === "progress" || b === "unknown";
}
export function isBackupError(status: string): boolean {
  return backupMeta(status).bucket === "error";
}
export function isBackupUnknown(status: string): boolean {
  return backupMeta(status).bucket === "unknown";
}

/* ------------------------------ row action gate --------------------------- */

/** Per-row availability of the kebab actions (Restore / Edit / Delete).
 *
 *  - Restore is offered only at `available`.
 *  - Edit / Delete are offered at the terminal states (`available` / `error` /
 *    `error_deleting`) — a progress state (`creating` / `restoring` / `deleting`,
 *    or any unknown status) is transient and gates them off.
 *  - Delete is ADDITIONALLY gated off when the backup has dependent (incremental)
 *    backups — Cinder would reject the delete (400), so the row is blocked with a
 *    "delete those first" reason. Pure — the single source of truth for the kebab. */
export function backupActionGate(
  row: Pick<BackupRow, "status" | "has_dependent">,
): {
  transient: boolean;
  canRestore: boolean;
  canEdit: boolean;
  canDelete: boolean;
  chainBlocked: boolean;
} {
  const transient = isBackupProgress(row.status);
  const settled =
    row.status === "available" || row.status === "error" || row.status === "error_deleting";
  const chainBlocked = row.has_dependent;
  return {
    transient,
    canRestore: row.status === "available",
    canEdit: settled,
    chainBlocked,
    canDelete: settled && !chainBlocked,
  };
}

/* --------------------------------- columns -------------------------------- */
// Default visible: Name (locked, client) · Status (locked) · Size · Source
// volume · Incremental · Created. Optional (column popover, hidden): AZ.

const columns: ListColumn[] = [
  {
    key: "status",
    header: "Status",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => backupMeta(r.status).label,
    cell: (r) => <BackupStatusCell status={r.status} failReason={r.fail_reason} />,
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
    sortAccessor: (r) => r.sourceName ?? r.volume_id,
    cell: (r) => <BackupSourceCell row={r} />,
  },
  {
    key: "incremental",
    header: "Type",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => (r.incremental ? 1 : 0),
    cell: (r) => <IncrementalCell incremental={r.incremental} />,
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
    key: "az",
    header: "Availability Zone",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.az,
    cell: (r) => (
      <span className="font-mono text-[length:var(--fs-sm)] whitespace-nowrap text-[var(--text-muted)]">
        {r.az}
      </span>
    ),
  },
];

// Each field carries its own `getValue` row accessor so the generic's
// `deriveFilterFields`/`applyFilterTokens` need no BackupRow-specific cast.
const filterFields: FilterFieldConfig<BackupRow>[] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name ?? r.id },
  {
    key: "status",
    label: "Status",
    options: Object.keys(BACKUP_STATUS).map((k) => ({ value: k, label: BACKUP_STATUS[k].label })),
    getValue: (r) => r.status,
  },
  { key: "source", label: "Source volume", freeText: true, getValue: (r) => r.sourceName ?? r.volume_id },
];

/* ------------------------------ placeholder data -------------------------- */
// Static source/target-volume directory — the listVolumes() name-join source + the Create
// source picker + the Restore existing-volume target candidate set. `BackupListView` supplies
// the live Cinder volume list in its place.
const VOLUMES: VolumeCandidate[] = [
  { id: "b1c4-77a0", name: "web-data", size: 200, status: "in-use", attached: "web-prod-01" },
  { id: "d2e9-1f3b", name: "db-primary", size: 500, status: "in-use", attached: "db-primary" },
  { id: "a7f0-9c12", name: "backup-store", size: 1000, status: "available" },
  { id: "c3b8-04de", name: "scratch", size: 50, status: "available" },
  { id: "e5a1-62bc", name: "media-assets", size: 300, status: "available" },
  { id: "aa11-rest1", name: "restore-target-lg", size: 600, status: "available" },
];

// Volumes that already have a prior FULL backup (so an incremental is legal).
const HAS_FULL: Record<string, boolean> = { "b1c4-77a0": true, "a7f0-9c12": true };

// Latest full backup's size per volume — matches each volume's current size below, so no
// volume is size-mismatched against its base full in this placeholder set.
const FULL_BACKUP_SIZE: Record<string, number> = { "b1c4-77a0": 200, "a7f0-9c12": 1000 };

// Static placeholder rows (7 backups: a full + its incremental, one creating, a full with a
// dependent chain, one error with a fault, one taken from a snapshot, one orphaned source
// volume).
const placeholderRows: BackupRow[] = [
  {
    id: "bk1-3a0e",
    name: "web-data-full-0628",
    status: "available",
    size: 200,
    volume_id: "b1c4-77a0",
    incremental: false,
    created: "28 Jan 2025",
    createdAt: "2025-01-28T02:00:00Z",
    data_ts: "28 Jan 2025 02:00",
    dataTsAt: "2025-01-28T02:00:00Z",
    updated: "28 Jan 2025",
    updatedAt: "2025-01-28T02:00:00Z",
    container: "cf-backups",
    has_dependent: true,
    object_count: 412,
    snapshot_id: null,
    fail_reason: "",
    az: "az-1",
    desc: "Weekly full — base of the web-data chain.",
    meta: { schedule: "weekly", tier: "prod" },
  },
  {
    id: "bk2-7c4d",
    name: "web-data-incr-0629",
    status: "available",
    size: 200,
    volume_id: "b1c4-77a0",
    incremental: true,
    created: "29 Jan 2025",
    createdAt: "2025-01-29T02:00:00Z",
    data_ts: "29 Jan 2025 02:00",
    dataTsAt: "2025-01-29T02:00:00Z",
    updated: "29 Jan 2025",
    updatedAt: "2025-01-29T02:00:00Z",
    container: "cf-backups",
    has_dependent: false,
    object_count: 38,
    snapshot_id: null,
    fail_reason: "",
    az: "az-1",
    desc: "Nightly incremental on top of the 0628 full.",
    meta: { schedule: "nightly" },
  },
  {
    id: "bk3-5e6f",
    name: "db-primary-weekly",
    status: "creating",
    size: 500,
    volume_id: "d2e9-1f3b",
    incremental: false,
    created: "30 Jan 2025",
    createdAt: "2025-01-30T01:30:00Z",
    data_ts: "30 Jan 2025 01:30",
    dataTsAt: "2025-01-30T01:30:00Z",
    updated: "30 Jan 2025",
    updatedAt: "2025-01-30T01:30:00Z",
    container: "cf-backups",
    has_dependent: false,
    object_count: 0,
    snapshot_id: null,
    fail_reason: "",
    az: "az-1",
    desc: "Automated weekly full.",
    meta: { schedule: "weekly", tier: "prod" },
  },
  {
    id: "bk4-9b0c",
    name: "backup-store-full",
    status: "available",
    size: 1000,
    volume_id: "a7f0-9c12",
    incremental: false,
    created: "22 Jan 2025",
    createdAt: "2025-01-22T03:00:00Z",
    data_ts: "22 Jan 2025 03:00",
    dataTsAt: "2025-01-22T03:00:00Z",
    updated: "22 Jan 2025",
    updatedAt: "2025-01-22T03:00:00Z",
    container: "cf-backups",
    has_dependent: true,
    object_count: 1980,
    snapshot_id: null,
    fail_reason: "",
    az: "az-2",
    desc: "",
    meta: { retain: "1y" },
  },
  {
    id: "bk5-2d3e",
    name: "scratch-adhoc",
    status: "error",
    size: 50,
    volume_id: "c3b8-04de",
    incremental: false,
    created: "24 Jan 2025",
    createdAt: "2025-01-24T14:11:00Z",
    data_ts: "24 Jan 2025 14:11",
    dataTsAt: "2025-01-24T14:11:00Z",
    updated: "24 Jan 2025",
    updatedAt: "2025-01-24T14:11:00Z",
    container: "cf-backups",
    has_dependent: false,
    object_count: 0,
    snapshot_id: null,
    fail_reason:
      "Backup driver reported: object store (Swift) returned 503 mid-transfer; backup aborted.",
    az: "az-1",
    desc: "Ad-hoc backup before a risky migration.",
    meta: {},
  },
  {
    id: "bk6-1f8a",
    name: "media-from-snap",
    status: "available",
    size: 300,
    volume_id: "e5a1-62bc",
    incremental: false,
    created: "18 Jan 2025",
    createdAt: "2025-01-18T06:00:00Z",
    data_ts: "18 Jan 2025 06:00",
    dataTsAt: "2025-01-18T06:00:00Z",
    updated: "20 Jan 2025",
    updatedAt: "2025-01-20T06:00:00Z",
    container: "cf-backups",
    has_dependent: false,
    object_count: 740,
    snapshot_id: "s5e6-9b0c",
    fail_reason: "",
    az: "az-2",
    desc: "Backup taken from the 2026Q2 snapshot.",
    meta: { quarter: "2026Q2" },
  },
  {
    id: "bk7-orph",
    name: "legacy-orphan-backup",
    status: "available",
    size: 80,
    volume_id: "f9z9-0000",
    incremental: false,
    created: "11 Jan 2025",
    createdAt: "2025-01-11T09:30:00Z",
    data_ts: "11 Jan 2025 09:30",
    dataTsAt: "2025-01-11T09:30:00Z",
    updated: "11 Jan 2025",
    updatedAt: "2025-01-11T09:30:00Z",
    container: "cf-backups",
    has_dependent: false,
    object_count: 120,
    snapshot_id: null,
    fail_reason: "",
    az: "az-1",
    desc: "Source volume was deleted.",
    meta: {},
  },
];

/* ------------------------------- config map ------------------------------- */

export const backupsConfig: BackupResourceConfig = {
  type: "backups",
  apiResource: "backups",
  apiPath: "/backups",
  title: "Volume Backups",
  subtitle: "Off-volume copies you can restore to a new or existing volume",
  icon: BackupIcon,
  createLabel: "Create Backup",
  filterPlaceholder: "Filter by name, status, source volume…",
  emptyTitle: "No backups yet",
  emptyMessage:
    "A backup copies a volume to the object store, off the volume’s own pool. Create one to keep a restore point you can later restore to a new or existing volume.",
  emptyFilteredText: "No backups match your filters",
  filterFields,
  columns,
  placeholderRows,
  volumes: VOLUMES,
  hasFull: HAS_FULL,
  fullBackupSize: FULL_BACKUP_SIZE,
  // Generic adapter surface: persisted-column storage keys and the column-popover title id.
  numericSortKeys: ["size", "incremental"],
  storageKey: "cf-backups-colvis",
  colvisTitleId: "cf-backup-colvis-title",
  columnStorageKey: "cf-backups-cols",
  density: "compact",
  // Backups poll on by default — unlike servers, which starts off.
  autoRefreshDefault: "30",
  refreshMessage: "Showing the latest backups.",
  // headerActions/renderEmpty/renderLoading/renderError/useController are left
  // unset on this static, placeholder-only config — `BackupListView` always
  // supplies the live versions (closing over its own `useBackupsListController`
  // instance) before this config reaches `ResourceListClient`. Only a direct,
  // un-wrapped render of `backupsConfig` (unreachable in the live app — see
  // page.tsx's dedicated `type === "backups"` branch) would see the degraded
  // (no create button, no row actions) generic fallback.
};
