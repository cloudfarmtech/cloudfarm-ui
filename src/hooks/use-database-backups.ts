"use client";

/**
 * use-database-backups.ts — TanStack Query hook backing the Trove backup list
 * (`/database-backups`).
 *
 * Transport: DIRECT to Trove via the proxy + X-Auth-Token, through
 * `troveBase()` (project id in the path).
 *
 * Two reads:
 * - `GET /backups`, paged to exhaustion, de-duplicated and sorted newest first
 *   by `trove.listBackups()` (offset paging — see there);
 * - the SHARED `GET /instances` the databases list already makes, on the same
 *   query key, joined client-side to name each backup's source database. A
 *   failed join degrades the Database cell to the bare id and never blanks
 *   the list.
 *
 * Polls every 5s while any backup is still running (`NEW`/`BUILDING`/
 * `SAVING`), the same cadence `useDatabaseList` uses for instances — and
 * while a backup whose DELETE Trove accepted is still listed. The delete runs
 * in the background with no DELETING status, so without that second rule the
 * row would sit there as Completed until a manual refresh.
 *
 * API facts: see `TroveBackup` and `listBackups` in src/lib/openstack/trove.ts.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import * as trove from "@/lib/openstack/trove";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";
import { resolveRefetchInterval } from "@/lib/transition-refetch";
import { toUtcDate } from "@/lib/format";

const RUNNING = new Set(["NEW", "BUILDING", "SAVING"]);

/** Trove refuses a DELETE on a running backup younger than
 *  `running_backups_expires` (the upstream default is 3 days); an older stuck
 *  one is deletable. */
export const RUNNING_BACKUP_EXPIRY_MS = 3 * 24 * 60 * 60 * 1000;

export function isBackupRunning(status: string): boolean {
  return RUNNING.has(status);
}

export interface DatabaseBackupRow {
  id: string;
  name: string;
  /** `""` when absent. */
  description: string;
  status: string;
  /** GB of data on the source volume when the backup started; `null` while
   *  the backup is `NEW`. */
  sizeGb: number | null;
  /** Non-null marks an incremental backup. */
  parentId: string | null;
  incremental: boolean;
  /** `null` on a `RESTORED` (imported) backup — there is no source. */
  instanceId: string | null;
  /** The source database's name, or `null` when it cannot be resolved: the
   *  database was deleted (the id outlives it), or the instances read failed
   *  or has not settled. The cell then shows the bare id. */
  instanceName: string | null;
  datastoreName: string;
  datastoreVersion: string;
  /** `datastore.type` + `.version` fused, as `/databases` does. */
  datastoreLabel: string;
  locationRef: string;
  /** NAIVE Trove datetimes, unparsed — `""` when absent. Parse with `toUtcDate`. */
  created: string;
  updated: string;
  /** Every incremental backup built on this one, recursively. Deleting this
   *  row deletes all of them first. */
  descendantIds: string[];
  /** `created` of every running descendant. Trove applies the same 3-day
   *  running-delete refusal to each one mid-cascade, after already deleting
   *  part of the chain — so a young one blocks the delete, a stuck old one
   *  does not. */
  runningDescendantsCreated: string[];
}

function backupRow(b: trove.TroveBackup, instanceNames: Map<string, string> | null): DatabaseBackupRow {
  const datastoreName = b.datastore?.type ?? "";
  const datastoreVersion = b.datastore?.version ?? "";
  const instanceId = b.instance_id ?? null;
  return {
    id: b.id,
    name: b.name,
    description: b.description ?? "",
    status: b.status,
    sizeGb: typeof b.size === "number" ? b.size : null,
    parentId: b.parent_id ?? null,
    incremental: !!b.parent_id,
    instanceId,
    instanceName: instanceId && instanceNames ? (instanceNames.get(instanceId) ?? null) : null,
    datastoreName,
    datastoreVersion,
    datastoreLabel: `${datastoreName} ${datastoreVersion}`.trim(),
    locationRef: b.locationRef ?? "",
    created: b.created ?? "",
    updated: b.updated ?? "",
    descendantIds: [],
    runningDescendantsCreated: [],
  };
}

/**
 * Map the collection to rows and compute each row's incremental descendants
 * from `parent_id` over the WHOLE list — the one place the cascade a delete
 * will perform can be known before it happens.
 */
export function toDatabaseBackupRows(
  backups: trove.TroveBackup[],
  instanceNames: Map<string, string> | null = null,
): DatabaseBackupRow[] {
  const rows = backups.map((b) => backupRow(b, instanceNames));
  const children = new Map<string, DatabaseBackupRow[]>();
  for (const r of rows) {
    if (!r.parentId) continue;
    const list = children.get(r.parentId) ?? [];
    list.push(r);
    children.set(r.parentId, list);
  }
  for (const r of rows) {
    const seen = new Set<string>([r.id]);
    const stack = [...(children.get(r.id) ?? [])];
    while (stack.length > 0) {
      const c = stack.pop()!;
      if (seen.has(c.id)) continue; // a malformed cycle must not loop forever
      seen.add(c.id);
      r.descendantIds.push(c.id);
      if (isBackupRunning(c.status)) r.runningDescendantsCreated.push(c.created);
      stack.push(...(children.get(c.id) ?? []));
    }
  }
  return rows;
}

/**
 * Why Trove would refuse to delete this backup right now, as a lowercase
 * fragment — or `null` when the delete can go ahead.
 */
export function backupDeleteBlock(row: DatabaseBackupRow, now: number = Date.now()): string | null {
  if (isBackupRunning(row.status) && refusedWhileRunning(row.created, now)) return "still running";
  if (row.runningDescendantsCreated.some((c) => refusedWhileRunning(c, now))) {
    return "an incremental backup of it is still running";
  }
  return null;
}

/** Trove's `(now - created).days < running_backups_expires`. An unknown
 *  `created` counts as young — refusing is the safe reading. */
function refusedWhileRunning(created: string, now: number): boolean {
  const age = created ? now - toUtcDate(created).getTime() : 0;
  return !(age >= RUNNING_BACKUP_EXPIRY_MS);
}

/**
 * Drop every selected backup that another selected backup's cascade already
 * deletes. The parent's cascade runs in the background after its 202, so the
 * child's own DELETE may be accepted too — queueing the delete twice and
 * counting it against the quota twice — or 404 and read as a failure.
 */
export function pruneCascaded<T extends { id: string }>(
  targets: T[],
  byId: Record<string, DatabaseBackupRow>,
): T[] {
  const covered = new Set<string>();
  for (const t of targets) for (const d of byId[t.id]?.descendantIds ?? []) covered.add(d);
  return targets.filter((t) => !covered.has(t.id));
}

/** Whether the list must keep polling: a backup is running, or one whose
 *  delete was accepted has not disappeared yet. */
export function shouldPollBackups(
  data: trove.TroveBackup[] | undefined,
  pendingDeletes: ReadonlySet<string>,
): boolean {
  return data?.some((b) => isBackupRunning(b.status) || pendingDeletes.has(b.id)) ?? false;
}

export interface UseDatabaseBackupListResult {
  rows: DatabaseBackupRow[];
  /** The project's databases, for the create dialog's source picker. `[]`
   *  while loading or on failure. */
  instances: trove.TroveInstance[];
  instancesLoading: boolean;
  instancesError: boolean;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
  dataUpdatedAt: number;
}

export function useDatabaseBackupList(
  autoRefreshMs: number | null = null,
  pendingDeletes: ReadonlySet<string> = new Set(),
): UseDatabaseBackupListResult {
  const { projectId, region } = useScope();
  const enabled = projectId != null;

  const query = useQuery({
    queryKey: qk.databaseBackups.list(projectId, region),
    enabled,
    refetchOnMount: "always",
    refetchInterval: (q) => {
      const data = q.state.data as trove.TroveBackup[] | undefined;
      return resolveRefetchInterval(shouldPollBackups(data, pendingDeletes), 5000, autoRefreshMs);
    },
    queryFn: async () => (await trove.listBackups()).backups,
  });

  const instancesQuery = useQuery({
    queryKey: qk.databases.list(projectId, region),
    enabled,
    queryFn: async () => (await trove.listInstances()).instances,
  });

  const instanceNames = useMemo(() => {
    if (!instancesQuery.isSuccess || !instancesQuery.data) return null;
    return new Map(instancesQuery.data.map((i) => [i.id, i.name] as const));
  }, [instancesQuery.isSuccess, instancesQuery.data]);

  const rows = useMemo(() => toDatabaseBackupRows(query.data ?? [], instanceNames), [query.data, instanceNames]);

  return {
    rows,
    instances: instancesQuery.data ?? [],
    instancesLoading: instancesQuery.isLoading || (enabled && instancesQuery.isPending),
    instancesError: instancesQuery.isError,
    // The `isPending` half keeps the skeleton up while the project scope is
    // still resolving, as `useDatabaseList` does.
    isLoading: query.isLoading || (enabled && query.isPending),
    isError: query.isError,
    error: query.error,
    refetch: () => void query.refetch(),
    dataUpdatedAt: query.dataUpdatedAt,
  };
}
