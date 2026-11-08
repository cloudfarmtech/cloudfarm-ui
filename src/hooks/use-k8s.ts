"use client";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import * as magnum from "@/lib/openstack/magnum";
import type { Cluster } from "@/lib/openstack/magnum";
import { qk } from "@/lib/query-keys";
import { transitionRefetch } from "@/lib/transition-refetch";
import { useAnyReconciling } from "@/lib/k8s-reconcile";
import { useScope } from "@/hooks/use-overview";

export interface ClusterRow {
  id: string;
  name: string;
  status: string;
  healthStatus: string;
  version: string;
  masters: number;
  nodes: number;
  created: string;
}

export function toClusterRow(c: Cluster): ClusterRow {
  return {
    id: c.uuid,
    name: c.name,
    status: c.status,
    healthStatus: c.health_status ?? "",
    version: ((c.coe_version ?? c.labels?.kube_tag) ?? "").replace(/^v/, ""),
    masters: c.master_count,
    nodes: c.node_count,
    created: c.created_at ?? "",
  };
}

/* -------------------------------- constants ------------------------------- */

export const K8S_POLL_INTERVAL_MS = 5_000;

/** True while any cluster is mid-operation — drives the transition poll.
 *  A `*_FAILED` cluster is settled: it will not move until an operator acts,
 *  so it deliberately does NOT keep the poll alive. */
export function anyClusterTransitioning(clusters: Cluster[] | undefined): boolean {
  return !!clusters && clusters.some((c) => c.status?.endsWith("_IN_PROGRESS"));
}

export interface UseClusterListResult {
  rows: ClusterRow[];
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
  /** Epoch ms of the last successful read — drives the toolbar's "Updated" stamp. */
  dataUpdatedAt: number;
}

export function useClusterList(
  autoRefreshMs: number | null = null,
): UseClusterListResult {
  const { projectId, region } = useScope();
  // Magnum writes a cluster's transitional status SECONDS AFTER it accepts the
  // request, so a status-only trigger misses the start of every operation — the
  // list would still show a cluster as "Ready" right after its DELETE returned 204.
  // The settling window bridges that gap (see `k8s-reconcile.ts`).
  const reconciling = useAnyReconciling();
  const query = useQuery({
    queryKey: qk.k8s.list(projectId, region),
    enabled: projectId != null,
    refetchOnMount: "always",
    // `transitionRefetch`, not `autoRefetch`: clusters have lifecycle state, so
    // the list polls whenever a cluster is moving, and the Auto cadence from the
    // toolbar still applies once nothing is.
    refetchInterval: transitionRefetch(
      (data: Cluster[] | undefined) => anyClusterTransitioning(data) || reconciling,
      K8S_POLL_INTERVAL_MS,
      autoRefreshMs,
    ),
    queryFn: async () => (await magnum.listClusters()).clusters,
  });
  const rows = useMemo(() => (query.data ?? []).map(toClusterRow), [query.data]);
  return {
    rows,
    isLoading: query.isLoading || (projectId != null && query.isPending),
    isError: query.isError,
    error: query.error,
    refetch: () => {
      void query.refetch();
    },
    dataUpdatedAt: query.dataUpdatedAt,
  };
}
