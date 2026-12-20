"use client";

/**
 * use-database-detail.ts — TanStack Query hook backing the Managed Database
 * (Trove) detail screen (`/databases/[id]`).
 *
 * Transport: DIRECT to Trove via the proxy + X-Auth-Token, through
 * `troveBase()` (project id in the path — see `catalog.ts`). PRIMARY read is
 * `GET /instances/{id}` — drives pageState (loading/not-found/error/ready),
 * so a primary-read failure renders the full-page error, never a fabricated
 * identity header over a non-existent object.
 *
 * Every other read is a SUB-read, settled independently so one failing call
 * never blanks the page:
 *   - GET /flavors/{id} — the instance record has no flavor name; resolved
 *     once the primary read returns a flavor id.
 *   - GET /instances/{id}/databases | /users | /backups — each backs its own
 *     accordion section, independently loading/erroring/retrying.
 *   - Replicas: `replicas[]` on the instance is ids-only, so a primary's
 *     Replicas section fans out `GET /instances/{replica_id}` per entry
 *     (bounded ≤3). A replica instance instead resolves its
 *     single primary the same way.
 *
 * Polling: refetches every 5s while `status` is one of the transitional
 * values — mirrors the Load Balancers hook's PENDING_* poll.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";

import { shouldPollBackups } from "@/hooks/use-database-backups";
import { resolveRefetchInterval } from "@/lib/transition-refetch";
import { ApiError } from "@/lib/api";
import * as trove from "@/lib/openstack/trove";
import { isTroveTransitional } from "@/app/[type]/_components/database-config";
import { useScope } from "@/hooks/use-overview";
import { qk, STALE } from "@/lib/query-keys";
import * as neutron from "@/lib/openstack/neutron";
import {
  assembleDatabaseDetailView,
  type DatabaseDetailView,
  type DetailReads,
  type PageState,
} from "@/app/[type]/[id]/_components/databases-detail-view";
import type { SectionState, SectionStateMap } from "@/lib/async-state";

const REPLICA_FANOUT_LIMIT = 3;

function subSectionState(
  q: { isError: boolean; isLoading: boolean; isFetching: boolean },
  pending: boolean,
): SectionState {
  if (q.isError) return "error";
  if (q.isLoading && q.isFetching) return "loading";
  // `pending` only when the section has nothing to show. An instance that goes
  // transitional with rows already on screen keeps them — the operator is
  // watching a restart, not losing the schema list.
  if (pending) return "pending";
  return "ready";
}

async function fetchReplicaInstances(ids: string[]): Promise<trove.TroveInstance[]> {
  const bounded = ids.slice(0, REPLICA_FANOUT_LIMIT);
  if (!bounded.length) return [];
  const results = await Promise.allSettled(bounded.map((id) => trove.getInstance(id)));
  return results
    .filter((r): r is PromiseFulfilledResult<{ instance: trove.TroveInstance }> => r.status === "fulfilled")
    .map((r) => r.value.instance);
}

export interface UseDatabaseDetailResult {
  view: DatabaseDetailView | null;
  pageState: PageState;
  sectionStates: SectionStateMap;
  refetch: () => void;
  /** Retry for the Backups section's incremental-backups check: refetches the
   *  project-wide backups list the delete rules are read from. `retrying` is
   *  true while that refetch is in flight. */
  backupsCheck: { retry: () => void; retrying: boolean };
  retry: {
    databases: () => void;
    users: () => void;
    backups: () => void;
    replicas: () => void;
  };
}

const NO_PENDING_DELETES: ReadonlySet<string> = new Set();

/**
 * `pendingBackupDeletes` holds the backups whose delete Trove accepted. Their
 * rows are blocked as already being deleted, and both backup reads keep
 * polling until the row is gone.
 */
export function useDatabaseDetail(
  id: string,
  pendingBackupDeletes: ReadonlySet<string> = NO_PENDING_DELETES,
): UseDatabaseDetailResult {
  const { projectId, region } = useScope();
  const queryClient = useQueryClient();
  const enabled = projectId != null && Boolean(id);

  const instanceQuery = useQuery({
    queryKey: qk.databaseDetail.detail(projectId, region, id),
    enabled,
    refetchInterval: (q) => {
      const data = q.state.data as { instance?: trove.TroveInstance } | undefined;
      return isTroveTransitional(data?.instance?.status) ? 5000 : false;
    },
    queryFn: async (): Promise<{ notFound?: true; instance?: trove.TroveInstance }> => {
      try {
        return { instance: (await trove.getInstance(id)).instance };
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return { notFound: true };
        throw err;
      }
    },
  });

  const instance = instanceQuery.data?.instance;
  const flavorId = instance?.flavor?.id ?? null;

  /**
   * Trove refuses the sub-resource reads while the instance is transitional —
   * `422 "is not ready, status: reset"` during a restart, `400 "An error
   * occurred communicating with the guest"` during a resize, and the same 422
   * for the whole of a replica's BUILD. None of those requests can succeed, so
   * none are made: the settle edge re-enables them, which is also the refetch
   * that keeps a completed backup from sitting at "Building…" once the instance
   * leaves BACKUP.
   *
   * What a section shows meanwhile depends on whether it already holds rows:
   * cached rows stay on screen, and a section that has never loaded reports
   * `pending` — not `error`, since "Couldn't load databases" with a Retry
   * button would be wrong on an instance that is simply still building.
   */
  const transitional = isTroveTransitional(instance?.status);
  const hasCached = (key: QueryKey) => queryClient.getQueryData(key) !== undefined;
  const subEnabled = () => enabled && instanceQuery.isSuccess && instance != null && !transitional;

  const flavorQuery = useQuery({
    queryKey: qk.databaseDetail.flavor(projectId, region, flavorId),
    enabled: enabled && !!flavorId,
    queryFn: async () => {
      try {
        return (await trove.getFlavor(flavorId!)).flavor;
      } catch {
        // A failed flavor resolve degrades to the raw id label — never blocks
        // the page.
        return null;
      }
    },
  });

  // The instance read names no network — `addresses[].network` is the Neutron
  // ID and nothing else (trove/instance/models.py:168-172). One read resolves
  // it, and a failure degrades the field to the plain id rather than blocking
  // the page: the link is worth having, the page does not depend on it.
  const networkId = instance?.addresses?.find((a) => a.type === "private" && a.network)?.network ?? "";
  const networkQuery = useQuery({
    queryKey: qk.databaseDetail.network(projectId, region, networkId || null),
    enabled: enabled && !!networkId,
    staleTime: STALE.long,
    queryFn: async () => {
      try {
        return (await neutron.getNetwork(networkId)).network;
      } catch {
        return null;
      }
    },
  });

  const databasesKey = qk.databaseDetail.databases(projectId, region, id);
  const databasesQuery = useQuery({
    queryKey: databasesKey,
    enabled: subEnabled(),
    queryFn: () => trove.listDatabases(id),
  });

  const usersKey = qk.databaseDetail.users(projectId, region, id);
  const usersQuery = useQuery({
    queryKey: usersKey,
    enabled: subEnabled(),
    queryFn: () => trove.listUsers(id),
  });

  const backupsKey = qk.databaseDetail.backups(projectId, region, id);
  const backupsQuery = useQuery({
    queryKey: backupsKey,
    enabled: subEnabled(),
    refetchInterval: (q) =>
      resolveRefetchInterval(
        q.state.data?.backups.some((b) => pendingBackupDeletes.has(b.id)) ?? false,
        5000,
        null,
      ),
    queryFn: () => trove.listInstanceBackups(id),
  });

  // Trove cascades a backup delete by `parent_id` across the whole project, so
  // the delete rules are read off the SAME query `/database-backups` uses
  // (shared cache, no extra endpoint), not off this instance's rows alone.
  const projectBackupsQuery = useQuery({
    queryKey: qk.databaseBackups.list(projectId, region),
    enabled: enabled && instanceQuery.isSuccess && instance != null,
    refetchOnMount: "always",
    refetchInterval: (q) =>
      resolveRefetchInterval(shouldPollBackups(q.state.data as trove.TroveBackup[] | undefined, pendingBackupDeletes), 5000, null),
    queryFn: async () => (await trove.listBackups()).backups,
  });
  const projectBackups: DetailReads["projectBackups"] = projectBackupsQuery.data
    ? projectBackupsQuery.data
    : projectBackupsQuery.isError
      ? "error"
      : "loading";

  // The project list polls only while its own rows show a running backup, so a
  // backup that reaches this instance's list first (made elsewhere, or before
  // the list's last read) would sit at "checking…" indefinitely. One refetch
  // per new set of missing ids settles it: either the id arrives, or the list
  // really does not carry it and the view falls back to this instance's rows.
  const projectData = projectBackupsQuery.data;
  const instanceBackups = backupsQuery.data?.backups;
  const missingKey = useMemo(() => {
    if (!projectData || !instanceBackups) return "";
    const known = new Set(projectData.map((b) => b.id));
    return instanceBackups.filter((b) => !known.has(b.id)).map((b) => b.id).sort().join(",");
  }, [projectData, instanceBackups]);
  const recheckedKey = useRef("");
  const [settledKey, setSettledKey] = useState("");
  const projectIdle = !projectBackupsQuery.isFetching;
  const refetchProjectBackups = projectBackupsQuery.refetch;
  useEffect(() => {
    if (!missingKey || !projectIdle || recheckedKey.current === missingKey) return;
    recheckedKey.current = missingKey;
    void refetchProjectBackups().then(() => setSettledKey(missingKey));
  }, [missingKey, projectIdle, refetchProjectBackups]);
  const missingFromProject: DetailReads["missingFromProject"] =
    missingKey !== "" && settledKey === missingKey ? (projectBackupsQuery.isError ? "error" : "absent") : undefined;

  const replicaIds = instance?.replica_of
    ? [instance.replica_of.id]
    : (instance?.replicas?.map((r) => r.id) ?? []);

  const replicasKey = qk.databaseDetail.replicas(projectId, region, id);
  const replicasQuery = useQuery({
    queryKey: replicasKey,
    enabled: subEnabled() && replicaIds.length > 0,
    queryFn: () => fetchReplicaInstances(replicaIds),
  });

  const view = useMemo(() => {
    if (!instance) return null;
    const replicaInstances = instance.replica_of ? [] : (replicasQuery.data ?? []);
    const replicaOfInstance = instance.replica_of ? (replicasQuery.data?.[0] ?? null) : null;
    const reads: DetailReads = {
      instance,
      flavor: flavorQuery.data ?? null,
      databases: databasesQuery.data?.databases ?? [],
      users: usersQuery.data?.users ?? [],
      backups: backupsQuery.data?.backups ?? [],
      projectBackups,
      missingFromProject,
      pendingBackupDeletes,
      replicaInstances,
      replicaOfInstance,
      networkName: networkQuery.data?.name ?? null,
    };
    return assembleDatabaseDetailView(reads);
  }, [instance, flavorQuery.data, databasesQuery.data, usersQuery.data, backupsQuery.data, projectBackups, missingFromProject, pendingBackupDeletes, replicasQuery.data, networkQuery.data]);

  const isNotFound = instanceQuery.isSuccess && instanceQuery.data?.notFound === true;
  const pageState: PageState = !enabled
    ? "loading"
    : instanceQuery.isLoading || instanceQuery.isPending
      ? "loading"
      : isNotFound
        ? "not-found"
        : instanceQuery.isError
          ? "error"
          : "ready";

  const pendingDatabases = transitional && !hasCached(databasesKey);
  const pendingUsers = transitional && !hasCached(usersKey);
  const pendingBackups = transitional && !hasCached(backupsKey);
  const pendingReplicas = transitional && !hasCached(replicasKey);

  const sectionStates = useMemo<SectionStateMap>(
    () => ({
      databases: subSectionState(databasesQuery, pendingDatabases),
      users: subSectionState(usersQuery, pendingUsers),
      backups: subSectionState(backupsQuery, pendingBackups),
      replicas: replicaIds.length > 0 ? subSectionState(replicasQuery, pendingReplicas) : "ready",
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberate: the memo reads only these query FIELDS, and depending on the query OBJECT would rebuild it on every render
    [
      databasesQuery.isError, databasesQuery.isLoading, databasesQuery.isFetching,
      usersQuery.isError, usersQuery.isLoading, usersQuery.isFetching,
      backupsQuery.isError, backupsQuery.isLoading, backupsQuery.isFetching,
      replicasQuery.isError, replicasQuery.isLoading, replicasQuery.isFetching,
      replicaIds.length,
      pendingDatabases, pendingUsers, pendingBackups, pendingReplicas,
    ],
  );

  return {
    view,
    pageState,
    sectionStates,
    refetch: () => {
      void instanceQuery.refetch();
      void flavorQuery.refetch();
      void databasesQuery.refetch();
      void usersQuery.refetch();
      void backupsQuery.refetch();
      void projectBackupsQuery.refetch();
      void replicasQuery.refetch();
    },
    backupsCheck: {
      retry: () => void projectBackupsQuery.refetch(),
      retrying: projectBackupsQuery.isFetching,
    },
    retry: {
      databases: () => void databasesQuery.refetch(),
      users: () => void usersQuery.refetch(),
      backups: () => {
        void backupsQuery.refetch();
        void projectBackupsQuery.refetch();
      },
      replicas: () => void replicasQuery.refetch(),
    },
  };
}
