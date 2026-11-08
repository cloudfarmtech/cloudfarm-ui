"use client";

/**
 * use-load-balancers.ts — TanStack Query hook backing the Load Balancers list
 * screen (`/load-balancers`). All server state flows through TanStack Query;
 * the component never calls `fetch` directly (CONTRIBUTING.md, "API and
 * transport").
 *
 * Transport: there is NO skyline `/extension/*` endpoint for load balancers —
 * every read goes DIRECT to
 * Octavia via the proxy + X-Auth-Token (`GET /v2/lbaas/loadbalancers`, one
 * shot — no per-row join: listener/pool COUNTS come straight off the embedded
 * `listeners[]`/`pools[]` id-ref arrays Octavia already returns on the list
 * response; resolving those refs to full listener/pool objects is a detail-page
 * concern, out of scope here).
 *
 * Scoping: the query key includes the active project + region (shared
 * `useScope`) so switching project/region re-keys and re-fetches.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import * as octavia from "@/lib/openstack/octavia";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";
import type { LoadBalancerRow } from "@/app/[type]/_components/load-balancer-config";
import { autoRefetch } from "@/lib/transition-refetch";

/* --------------------------------- mapping -------------------------------- */

/** Ref-array length — pure, exported for unit tests. */
export function listenerCountOf(lb: Pick<octavia.LoadBalancer, "listeners">): number {
  return lb.listeners?.length ?? 0;
}

/** Ref-array length — pure, exported for unit tests. */
export function poolCountOf(lb: Pick<octavia.LoadBalancer, "pools">): number {
  return lb.pools?.length ?? 0;
}

/**
 * Project a raw Octavia load balancer onto the list `LoadBalancerRow`. Pure —
 * exported for unit tests. `name` falls back to the id (Octavia allows a
 * blank name); `az` is null when the Octavia deployment has no AZs configured
 * (availability zones are deployment-conditional).
 */
export function toLoadBalancerRow(lb: octavia.LoadBalancer): LoadBalancerRow {
  return {
    id: lb.id,
    name: lb.name?.trim() || lb.id,
    operatingStatus: lb.operating_status,
    provisioningStatus: lb.provisioning_status,
    vip: lb.vip_address,
    provider: lb.provider,
    createdAt: lb.created_at ?? "",
    listenerCount: listenerCountOf(lb),
    poolCount: poolCountOf(lb),
    az: lb.availability_zone?.trim() || null,
    ownerProjectId: lb.project_id,
  };
}

/* --------------------------------- result --------------------------------- */

export interface UseLoadBalancerListResult {
  rows: LoadBalancerRow[];
  isLoading: boolean;
  isError: boolean;
  /** The raw thrown error — the list's `renderError` slot parses it verbatim
   *  via `parseOpenStackError`/`formatFault` (never a static string). */
  error: unknown;
  refetch: () => void;
  /** Epoch ms of the last successful read — drives the toolbar's "Updated" stamp. */
  dataUpdatedAt: number;
}

/* ---------------------------------- hook ---------------------------------- */

export function useLoadBalancerList(
  autoRefreshMs: number | null = null,
): UseLoadBalancerListResult {
  const { projectId, region } = useScope();

  const query = useQuery({
    queryKey: qk.loadBalancers.list(projectId, region),
    enabled: projectId != null,
    refetchOnMount: "always",
    refetchInterval: autoRefetch(autoRefreshMs),
    queryFn: async () => {
      const res = await octavia.listLoadBalancers();
      return res.loadbalancers;
    },
  });

  const rows = useMemo(
    () => (query.data ?? []).map(toLoadBalancerRow),
    [query.data],
  );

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
