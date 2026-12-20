"use client";

/* ========================================================================== *
 *  List config — `/database-backups` (Trove backups, project-wide)
 * ========================================================================== *
 *
 * API facts: see `TroveBackup` and `listBackups` in `src/lib/openstack/trove.ts`.
 *
 * - The Name column is prepended by `useDatabaseBackupListController`, because
 *   it opens the View dialog and needs the controller's state. There is no
 *   per-id route; the View dialog is the detail surface, as for Volume Backups.
 * - NO EDIT. Trove has no `PUT`/`PATCH /backups/{id}`; a backup's name and
 *   description are fixed at create.
 * - Restore is not offered here yet (it is a create-database flow with a
 *   `restorePoint` key, not a backup action).
 */

import { BackupIcon } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { formatDateTime, toUtcDate } from "@/lib/format";

import { MutedCell, SourceRefCell } from "./cells";
import { SizeCell } from "./backup-cells";
import { ListLoading } from "./states";
import { DATABASE_BACKUPS_LOADING } from "./list-loading-columns";
import { BackupStatusCell, TROVE_BACKUP_STATUS } from "./database-config";
import { DatastoreCell } from "./database-configuration-config";
import type { DatabaseBackupRow } from "./_lib/database-backup-rules";
import type { GenericResourceConfig } from "./_lib/list-adapter";
import type { ListColumnOf } from "./_lib/list-config";

export function backupStatusLabel(status: string): string {
  return TROVE_BACKUP_STATUS[status]?.label ?? status;
}

export function backupTypeLabel(row: Pick<DatabaseBackupRow, "incremental">): string {
  return row.incremental ? "Incremental" : "Full";
}

/**
 * The source database. Three readings:
 * - no source at all (an imported `RESTORED` backup) → the em dash;
 * - resolved → the database name, linking to its page;
 * - unresolved → the bare id, muted: the database was deleted (Trove keeps
 *   the id), or the instances read failed. Never a link that would 404.
 */
export function BackupDatabaseCell({ row }: { row: Pick<DatabaseBackupRow, "instanceId" | "instanceName"> }) {
  if (!row.instanceId) return <MutedCell value="—" />;
  return (
    <SourceRefCell id={row.instanceId} name={row.instanceName} href={`/databases/${row.instanceId}`} kind="database" />
  );
}

const ts = (value: string) => (value ? toUtcDate(value).getTime() : 0);

export const databaseBackupColumns: ListColumnOf<DatabaseBackupRow>[] = [
  {
    key: "status",
    header: "Status",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => backupStatusLabel(r.status),
    cell: (r) => <BackupStatusCell status={r.status} />,
  },
  {
    key: "database",
    header: "Database",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.instanceName ?? r.instanceId ?? "",
    cell: (r) => <BackupDatabaseCell row={r} />,
  },
  {
    key: "datastore",
    header: "Datastore",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.datastoreLabel,
    cell: (r) => <DatastoreCell name={r.datastoreName} version={r.datastoreVersion} />,
  },
  {
    key: "type",
    header: "Type",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => backupTypeLabel(r),
    // Categorical chip: a closed two-value classification the list filters by.
    cell: (r) => (
      <Badge tone="neutral" size="sm">
        {backupTypeLabel(r)}
      </Badge>
    ),
  },
  {
    // The data on the source volume when the backup started — not the stored
    // file's size. Blank until the backup leaves `NEW`.
    key: "size",
    header: "Size",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.sizeGb ?? -1,
    cell: (r) => (r.sizeGb == null ? <MutedCell value="—" /> : <SizeCell size={r.sizeGb} />),
  },
  {
    key: "created",
    header: "Created",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => ts(r.created),
    cell: (r) => <MutedCell value={r.created ? formatDateTime(r.created) : "—"} />,
  },
  {
    key: "description",
    header: "Description",
    colClass: "optional",
    sortable: true,
    sortAccessor: (r) => r.description || "~",
    cell: (r) => <MutedCell value={r.description || "—"} title={r.description || undefined} />,
  },
];

/* ------------------------------ filter fields ------------------------------ */

// Client-side over the fully paged list: every page is already fetched.
const filterFields: GenericResourceConfig<DatabaseBackupRow>["filterFields"] = [
  { key: "name", label: "Name", freeText: true, getValue: (r) => r.name },
  {
    key: "status",
    label: "Status",
    options: Object.values(TROVE_BACKUP_STATUS).map((s) => ({ value: s.label, label: s.label })),
    getValue: (r) => backupStatusLabel(r.status),
  },
  { key: "database", label: "Database", getValue: (r) => r.instanceName ?? r.instanceId ?? "" },
  { key: "datastore", label: "Datastore", getValue: (r) => r.datastoreName },
  {
    key: "type",
    label: "Type",
    options: [
      { value: "Full", label: "Full" },
      { value: "Incremental", label: "Incremental" },
    ],
    getValue: (r) => backupTypeLabel(r),
  },
];

/* ------------------------------ placeholder data --------------------------- */
// Loading-skeleton shape only; the wired view always passes live rows.

const placeholderRows: DatabaseBackupRow[] = [
  {
    id: "b1",
    name: "appdb-20250115-0300",
    description: "",
    status: "COMPLETED",
    sizeGb: 1.42,
    parentId: null,
    incremental: false,
    instanceId: "i1",
    instanceName: "appdb",
    datastoreName: "MariaDB",
    datastoreVersion: "11.4",
    datastoreLabel: "MariaDB 11.4",
    locationRef: "",
    created: "2025-01-15T03:00:00",
    updated: "2025-01-15T03:02:00",
    descendantIds: [],
    runningDescendantsCreated: [],
    restoreBlock: null,
  },
];

/* -------------------------------- config map ------------------------------- */

export const databaseBackupsConfig: GenericResourceConfig<DatabaseBackupRow> = {
  type: "database-backups",
  apiResource: "backups",
  apiPath: "/backups",
  title: "Database Backups",
  subtitle: "Point-in-time copies of managed databases.",
  icon: BackupIcon,
  // Create opens a dialog, so no `createHref`; `DatabaseBackupListView` renders
  // the header and empty-state buttons from this one label.
  createLabel: "Create Backup",
  filterPlaceholder: "Filter by name, status, database or datastore…",
  filterFields,
  columns: databaseBackupColumns,
  placeholderRows,
  numericSortKeys: ["size", "created"],
  // `listBackups()` already returns newest first; kept here so a stable order
  // survives any future change to the read.
  defaultSort: (a, b) => ts(b.created) - ts(a.created),
  storageKey: "database-backups.filters",
  colvisTitleId: "database-backups-colvis",
  columnStorageKey: "database-backups.columns",
  density: "compact",
  refreshMessage: "Showing the latest database backups.",
  errorLabel: "database backups",
  errorServiceLabel: "database",
  emptyTitle: "No database backups yet",
  emptyMessage: "Back up a database to keep a point-in-time copy of it.",
  emptyFilteredText: "No database backups match your filters",
  emptyFilteredMessage: "Clear a filter to widen the search.",
  renderLoading: () => <ListLoading {...DATABASE_BACKUPS_LOADING} />,
};
