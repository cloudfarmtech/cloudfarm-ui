"use client";

/**
 * use-k8s-detail.ts — TanStack Query hook backing the Kubernetes (Magnum)
 * cluster detail screen `/k8s/[id]`. Mirrors use-load-balancer-detail.ts's
 * pageState / sectionStates / refetch idiom.
 *
 * Transport: DIRECT to Magnum via the proxy + X-Auth-Token. Three keyed reads:
 *   - `GET /clusters/{id}` (PRIMARY, `qk.k8s.detail`) — drives pageState; a 404
 *     → not-found, any other read failure → the full-page error.
 *   - `GET /clusters/{id}/nodegroups` (`qk.k8s.nodegroups`) — the Nodegroups
 *     section; fires in parallel with the cluster read. Its failure degrades to
 *     `sectionStates.nodegroups = 'error'` and never blanks the page.
 *   - `GET /clustertemplates/{template_id}` (`qk.k8s.template`) — DEPENDENT on
 *     the cluster's `cluster_template_id`; resolves the template NAME. A fetch
 *     failure folds into the view as the raw id (field → source table).
 *
 * Polling: refetches the cluster + nodegroups at STALE.realtime while EITHER
 * signal says the cluster is still moving —
 *   1. `status` ends `_IN_PROGRESS` (catches CREATE/UPDATE/DELETE/ROLLBACK), or
 *   2. the client-side settling window for this cluster is open.
 *
 * (2) exists because (1) is not sufficient under capi-helm: a resize or a
 * nodegroup create never sets `UPDATE_IN_PROGRESS` at all — the cluster goes
 * straight to `UPDATE_COMPLETE` while the driver is still building nodes. With
 * only (1) the page would sit unchanged after a resize and correct only on a
 * manual reload. See `k8s-reconcile.ts`.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as magnum from "@/lib/openstack/magnum";
import * as neutron from "@/lib/openstack/neutron";
import { useScope } from "@/hooks/use-overview";
import { qk, STALE } from "@/lib/query-keys";
import { useIsReconciling } from "@/lib/k8s-reconcile";
import {
  toK8sDetailView,
  looksLikeUuid,
  findCapiNetwork,
  type K8sDetailView,
  type PageState,
} from "@/app/[type]/[id]/_components/k8s-detail-view";
import type { SectionState, SectionStateMap } from "@/lib/async-state";

/** True while the cluster is mid-transition — drives the poll interval. Pure. */
export function isProgress(status: string | undefined | null): boolean {
  return !!status && status.endsWith("_IN_PROGRESS");
}

type ClusterResult = { cluster: magnum.Cluster } | { notFound: true };

export interface UseK8sDetailResult {
  view: K8sDetailView | null;
  pageState: PageState;
  sectionStates: SectionStateMap;
  /** True while the page is still reading out a change it submitted — either
   *  Magnum reports a transition, or the client-side settling window is open
   *  because capi-helm reports none. Drives the header state and action gating. */
  busy: boolean;
  refetch: () => void;
}

export function useK8sDetail(id: string): UseK8sDetailResult {
  const { projectId, region } = useScope();
  const enabled = projectId != null && Boolean(id);

  // capi-helm never sets `UPDATE_IN_PROGRESS` for a resize or a nodegroup
  // create, so `isProgress` alone would leave the page frozen for the whole
  // reconcile. The settling window opened by each mutation is the second,
  // client-side trigger — see `k8s-reconcile.ts` for why it has to exist.
  const reconciling = useIsReconciling(id);

  const clusterQuery = useQuery({
    queryKey: qk.k8s.detail(projectId, region, id),
    enabled,
    refetchInterval: (q) => {
      const data = q.state.data as ClusterResult | undefined;
      const status = data && "cluster" in data ? data.cluster.status : undefined;
      return isProgress(status) || reconciling ? STALE.realtime : false;
    },
    queryFn: async (): Promise<ClusterResult> => {
      try {
        return { cluster: await magnum.getCluster(id) };
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return { notFound: true };
        throw err;
      }
    },
  });

  const cluster =
    clusterQuery.data && "cluster" in clusterQuery.data ? clusterQuery.data.cluster : undefined;
  const templateId = cluster?.cluster_template_id;
  const polling = isProgress(cluster?.status) || reconciling;

  const nodegroupsQuery = useQuery({
    queryKey: qk.k8s.nodegroups(projectId, region, id),
    enabled,
    refetchInterval: polling ? STALE.realtime : false,
    queryFn: () => magnum.getNodegroups(id),
  });

  const templateQuery = useQuery({
    queryKey: qk.k8s.template(templateId ?? null),
    enabled: enabled && Boolean(templateId),
    queryFn: () => magnum.getClusterTemplate(templateId as string),
  });

  // Magnum's `fixed_network` is a name OR a UUID (the operator's choice at
  // cluster-create) — only a UUID needs resolving; a name is already the
  // visible label. Best-effort: a failed/absent read leaves `fixedNetworkName`
  // undefined, and the view degrades to plain unresolved text — it never falls
  // back to showing the raw UUID.
  const fixedNetwork = cluster?.fixed_network?.trim();
  const fixedNetworkIsUuid = Boolean(fixedNetwork && looksLikeUuid(fixedNetwork));
  const networkQuery = useQuery({
    queryKey: qk.k8s.fixedNetwork(fixedNetwork ?? null),
    enabled: enabled && fixedNetworkIsUuid,
    queryFn: () => neutron.getNetwork(fixedNetwork as string),
  });
  const fixedNetworkName = fixedNetworkIsUuid ? networkQuery.data?.network.name : undefined;

  // THE DEFAULT PATH. `fixed_network` is only set when the operator PASSED a
  // network at create time; otherwise CAPI creates one after the cluster POST
  // returns and Magnum never learns its id — the capi-helm driver writes back
  // only `stack_id` and `api_address`. So the Cluster Network field would be an
  // em dash on every cluster created without a network, which is not a missing
  // value but an unasked question.
  //
  // It is answerable from the name: CAPO names the network
  // `k8s-clusterapi-cluster-<namespace>-<release>`, and the release IS
  // `stack_id`. `findCapiNetwork` matches that suffix and answers only on a
  // single hit, so a miss costs the em dash we already had and never a link to
  // somebody else's network. CAPO applies no Neutron tags under this chart,
  // so a tag query is not available as the cheaper alternative.
  //
  // One extra list read, and only on the path that needs it: skipped entirely
  // when Magnum already holds the network.
  const stackId = cluster?.stack_id?.trim() || "";
  const needsDerivedNetwork = Boolean(!fixedNetwork && stackId);
  const capiNetworkQuery = useQuery({
    queryKey: qk.k8s.capiNetwork(projectId, region, stackId || null),
    enabled: enabled && needsDerivedNetwork,
    staleTime: STALE.long,
    queryFn: () => neutron.listNetworks(),
  });
  const derivedNetwork = useMemo(() => {
    const found = findCapiNetwork(capiNetworkQuery.data?.networks ?? [], stackId);
    return found ? { id: found.id, name: found.name } : null;
  }, [capiNetworkQuery.data, stackId]);

  const view = useMemo<K8sDetailView | null>(() => {
    if (!cluster) return null;
    return toK8sDetailView(cluster, nodegroupsQuery.data ?? [], templateQuery.data, fixedNetworkName, {
      network: derivedNetwork,
    });
  }, [cluster, nodegroupsQuery.data, templateQuery.data, fixedNetworkName, derivedNetwork]);

  const isNotFound =
    clusterQuery.isSuccess && !!clusterQuery.data && "notFound" in clusterQuery.data;

  const pageState: PageState = !enabled
    ? "loading"
    : clusterQuery.isLoading || clusterQuery.isPending
      ? "loading"
      : isNotFound
        ? "not-found"
        : clusterQuery.isError
          ? "error"
          : "ready";

  const sectionStates = useMemo<SectionStateMap>(() => {
    const nodegroups: SectionState = nodegroupsQuery.isError
      ? "error"
      : nodegroupsQuery.isLoading && nodegroupsQuery.isFetching
        ? "loading"
        : "ready";
    return { nodegroups };
  }, [nodegroupsQuery.isError, nodegroupsQuery.isLoading, nodegroupsQuery.isFetching]);

  return {
    view,
    pageState,
    sectionStates,
    busy: polling,
    refetch: () => {
      void clusterQuery.refetch();
      void nodegroupsQuery.refetch();
      void templateQuery.refetch();
    },
  };
}
