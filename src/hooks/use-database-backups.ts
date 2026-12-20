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
 * The row shape and the delete, restore and cascade rules live in
 * `_lib/database-backup-rules.ts`; this file owns the reads and the poll.
 *
 * API facts: see `TroveBackup` and `listBackups` in src/lib/openstack/trove.ts.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import * as trove from "@/lib/openstack/trove";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";
import { resolveRefetchInterval } from "@/lib/transition-refetch";
import {
  isBackupRunning,
  toDatabaseBackupRows,
  type DatabaseBackupRow,
} from "@/app/[type]/_components/_lib/database-backup-rules";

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
