"use client";

/**
 * use-networks.ts — TanStack Query hook backing the Networks list screen
 * (`/networks`). All server state flows through TanStack Query (CONTRIBUTING.md,
 * "API and transport"); the component never calls `fetch` directly.
 *
 * Transport: networks are read DIRECT from Neutron via the proxy + X-Auth-Token,
 * not through skyline `/extension/networks` (as Volumes reads Cinder directly):
 *   - neutron GET /v2.0/networks → all project-visible networks (every status)
 *
 * Subnet count is free from the network object — `network.subnets` is the list of
 * subnet ids; its length is the count, so `/subnets` is not fetched (CIDRs are
 * detail-only).
 *
 * Auto-refresh: the list component owns the user-selected fixed cadence (its own
 * interval calls `refetch`). This hook adds the always-on TRANSITION POLL — while
 * any network is BUILD (provisioning) it refetches every 5 s until everything
 * settles, independent of the toolbar setting.
 *
 * Scoping: the query key includes the active project + region (shared `useScope`)
 * so switching project/region re-keys and re-fetches.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import * as neutron from "@/lib/openstack/neutron";
import { useScope } from "@/hooks/use-overview";
import { type NetworkRow } from "@/app/[type]/_components/network-config";
import { qk } from "@/lib/query-keys";
import { transitionRefetch } from "@/lib/transition-refetch";

/* -------------------------------- constants ------------------------------- */

export const NETWORK_POLL_INTERVAL_MS = 5_000;

/* -------------------------------- mapping --------------------------------- */

/**
 * Project a Neutron network onto the list `NetworkRow`. `networkType` comes from
 * the wire key `provider:network_type` (blank when absent — never fabricated);
 * `external` from `router:external`; `subnetCount` from the `subnets` id list.
 */
export function toNetworkRow(n: neutron.Network): NetworkRow {
  return {
    id: n.id,
    name: n.name?.trim() || n.id,
    status: n.status,
    admin_state_up: n.admin_state_up,
    subnetCount: (n.subnets ?? []).length,
    shared: n.shared,
    external: n["router:external"],
    networkType: n["provider:network_type"] ?? n.provider_network_type,
    mtu: n.mtu,
    portSecurity: n.port_security_enabled,
    availabilityZones: n.availability_zones,
    tags: n.tags,
    project: n.project_id ? { name: "", id: n.project_id } : undefined,
  };
}

/* --------------------------------- result --------------------------------- */

export interface UseNetworkListResult {
  rows: NetworkRow[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
  dataUpdatedAt: number;
}

/** True when any network is mid-provision (BUILD) — drives the transition poll. */
export function anyNetworkTransitioning(
  networks: neutron.Network[] | undefined,
): boolean {
  return !!networks && networks.some((n) => n.status === "BUILD");
}

/* ---------------------------------- hook ---------------------------------- */

/**
 * Drives the Networks list. Returns mapped `NetworkRow[]` plus loading/error
 * flags and a `refetch` for the toolbar Refresh button and the error-state retry.
 * The transition-poll is always on (5 s while any network is provisioning).
 */
export function useNetworkList(autoRefreshMs: number | null = null): UseNetworkListResult {
  const { projectId, region } = useScope();

  const query = useQuery({
    queryKey: qk.networks.list(projectId, region),
    queryFn: () => neutron.listNetworks(),
    enabled: projectId != null,
    refetchOnMount: "always",
    refetchInterval: transitionRefetch(
      (data: { networks: neutron.Network[] } | undefined) =>
        anyNetworkTransitioning(data?.networks),
      NETWORK_POLL_INTERVAL_MS,
      autoRefreshMs,
    ),
  });

  const rows = useMemo(() => {
    const data = query.data;
    if (!data) return [] as NetworkRow[];
    return data.networks.map(toNetworkRow);
  }, [query.data]);

  return {
    rows,
    isLoading: query.isLoading || (projectId != null && query.isPending),
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
    dataUpdatedAt: query.dataUpdatedAt,
  };
}
