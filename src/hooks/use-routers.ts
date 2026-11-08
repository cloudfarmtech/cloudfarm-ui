"use client";

/**
 * use-routers.ts — TanStack Query hook backing the Routers list screen
 * (`/routers`). All server state flows through TanStack Query (CONTRIBUTING.md,
 * "API and transport"); the component never calls `fetch` directly.
 *
 * Transport: routers are read DIRECT from Neutron via the proxy + X-Auth-Token,
 * not through skyline `/extension/*`:
 *   - neutron GET /v2.0/routers                       → all project-visible routers
 *   - neutron GET /v2.0/networks?router:external=true → ONE-SHOT id→name map used to
 *       resolve every router's gateway network name (NOT a per-row N+1).
 *
 * The default list is a SINGLE GET /v2.0/routers + the one external-network map.
 * Interface and floating-IP counts are NOT fetched per row here (the Interfaces
 * column is default-OFF and joins via a ports read only when toggled on; the
 * delete pre-flight fetches blockers on demand) — so the list stays one round-trip.
 *
 * Auto-refresh: the list component owns the user-selected fixed cadence. This hook
 * adds the always-on TRANSITION POLL — while any router is BUILD (provisioning) it
 * refetches every 5 s until everything settles.
 *
 * Scoping: the query key includes the active project + region (shared `useScope`)
 * so switching project/region re-keys and re-fetches.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import * as neutron from "@/lib/openstack/neutron";
import { useScope } from "@/hooks/use-overview";
import { classifyPortSource } from "@/hooks/use-security-group-ports";
import {
  type RouterGateway,
  type RouterRow,
} from "@/app/[type]/_components/router-config";
import { qk, STALE } from "@/lib/query-keys";
import { transitionRefetch } from "@/lib/transition-refetch";

/* -------------------------------- constants ------------------------------- */

export const ROUTER_POLL_INTERVAL_MS = 5_000;

/* -------------------------------- mapping --------------------------------- */

/** Project a Neutron router's `external_gateway_info` onto the list `RouterGateway`,
 *  resolving the network name from the one-shot external-network id→name map
 *  (falls back to the raw id when the map has no entry). `null` when no gateway. */
export function toRouterGateway(
  gw: neutron.ExternalGatewayInfo | null | undefined,
  extNetNameById: Record<string, string> = {},
): RouterGateway | null {
  if (!gw || !gw.network_id) return null;
  const fixedIps = (gw.external_fixed_ips ?? [])
    .map((f) => f.ip_address ?? "")
    .filter(Boolean);
  return {
    networkId: gw.network_id,
    networkName: extNetNameById[gw.network_id] ?? gw.network_id,
    snat: gw.enable_snat ?? true,
    fixedIps,
  };
}

/**
 * Project a Neutron router onto the list `RouterRow`. `name` falls back to the id
 * when blank (never fabricated). The gateway resolves its network NAME from the
 * one-shot external-network map. `interfaces` / `floatingIps` are left EMPTY here
 * (the list is a single GET; the delete pre-flight fetches blockers on demand) so
 * a bare list row reads as deletable until the pre-flight proves otherwise.
 * Pure — exported for the logic tests.
 */
export function toRouterRow(
  r: neutron.Router,
  extNetNameById: Record<string, string> = {},
): RouterRow {
  return {
    id: r.id,
    name: r.name?.trim() || r.id,
    status: r.status,
    admin_state_up: r.admin_state_up,
    gateway: toRouterGateway(r.external_gateway_info, extNetNameById),
    interfaces: [],
    routes: (r.routes ?? []).map((rt) => ({
      destination: rt.destination,
      nextHop: rt.nexthop,
    })),
    floatingIps: [],
    availabilityZones: r.availability_zones,
    description: r.description ?? undefined,
    tags: r.tags,
    project: r.project_id ? { name: "", id: r.project_id } : undefined,
  };
}

/** Build the external-network id→name map from a networks list. Pure. */
export function externalNetworkNameMap(
  networks: neutron.Network[] | undefined,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const n of networks ?? []) {
    map[n.id] = n.name?.trim() || n.id;
  }
  return map;
}

/** True when any router is mid-provision (BUILD) — drives the transition poll. */
export function anyRouterTransitioning(
  routers: neutron.Router[] | undefined,
): boolean {
  return !!routers && routers.some((r) => r.status === "BUILD");
}

/* --------------------------------- result --------------------------------- */

interface RouterListData {
  routers: neutron.Router[];
  extNetNameById: Record<string, string>;
}

export interface UseRouterListResult {
  rows: RouterRow[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
  dataUpdatedAt: number;
}

/* ---------------------------------- hook ---------------------------------- */

/**
 * Drives the Routers list. Returns mapped `RouterRow[]` plus loading/error flags
 * and a `refetch` for the toolbar Refresh button and the error-state retry. The
 * transition-poll is always on (5 s while any router is provisioning).
 */
export function useRouterList(autoRefreshMs: number | null = null): UseRouterListResult {
  const { projectId, region } = useScope();

  const query = useQuery({
    queryKey: qk.routers.list(projectId, region),
    enabled: projectId != null,
    refetchOnMount: "always",
    refetchInterval: transitionRefetch(
      (data: RouterListData | undefined) => anyRouterTransitioning(data?.routers),
      ROUTER_POLL_INTERVAL_MS,
      autoRefreshMs,
    ),
    queryFn: async (): Promise<RouterListData> => {
      const [routersRes, extNetsRes] = await Promise.all([
        neutron.listRouters(),
        // Best-effort: a failure to resolve names must not blank the list — the
        // gateway then shows the raw id. Never throws the whole list.
        neutron.listExternalNetworks().catch(() => ({ networks: [] })),
      ]);
      return {
        routers: routersRes.routers,
        extNetNameById: externalNetworkNameMap(extNetsRes.networks),
      };
    },
  });

  const rows = useMemo(() => {
    const data = query.data;
    if (!data) return [] as RouterRow[];
    return data.routers.map((r) => toRouterRow(r, data.extNetNameById));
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

/* ------------------------------- picker hooks ----------------------------- */

export interface PickerOption {
  id: string;
  label: string;
}

/**
 * Live external-network picker (`router:external=true`) for the create-router
 * gateway select and the detail Set/Change-gateway dialog. Direct Neutron read,
 * scoped by project + region.
 */
export function useExternalNetworks(): {
  options: PickerOption[];
  isLoading: boolean;
  isError: boolean;
} {
  const { projectId, region } = useScope();
  const query = useQuery({
    queryKey: qk.routers.externalNetworks(projectId, region),
    queryFn: () => neutron.listExternalNetworks(),
    enabled: projectId != null,
    staleTime: STALE.medium,
  });
  const options = useMemo<PickerOption[]>(
    () => (query.data?.networks ?? []).map((n) => ({ id: n.id, label: n.name?.trim() || n.id })),
    [query.data],
  );
  return { options, isLoading: query.isLoading, isError: query.isError };
}

/**
 * Decide which subnets a router interface can actually be attached to. Pure —
 * exported for the logic tests.
 *
 * Neutron rejects three kinds of subnet, and offering any of them only defers
 * the failure to submit-time:
 *   - already attached to THIS router  → 400 "Router already has a port on subnet"
 *   - on an EXTERNAL network           → 400 "…not owned by project making the
 *     request" (external networks are admin-owned; a tenant cannot make one an
 *     internal interface, and the router reaches it through its gateway instead)
 *   - already attached to ANOTHER router → a subnet carries at most one router
 *     interface, so this is 400/409 too
 *
 * `routerPorts` is the project's port list; any `network:router*` /
 * `ha_router_replicated_interface` owner marks its subnets as taken. Matching on
 * the owner PREFIX (via the shared `classifyPortSource`) is deliberate: DVR and
 * HA deployments use `network:router_interface_distributed` and
 * `network:ha_router_replicated_interface`, not just `network:router_interface`.
 */
export function attachableSubnetOptions(
  subnets: neutron.Subnet[],
  networks: neutron.Network[],
  routerPorts: neutron.Port[],
  attachedSubnetIds: string[],
): PickerOption[] {
  const attached = new Set(attachedSubnetIds.filter(Boolean));
  const externalNetIds = new Set(
    networks.filter((n) => n["router:external"] === true).map((n) => n.id),
  );
  const takenByAnyRouter = new Set<string>();
  for (const p of routerPorts) {
    if (classifyPortSource(p.device_owner) !== "router") continue;
    for (const fip of p.fixed_ips ?? []) {
      if (fip.subnet_id) takenByAnyRouter.add(fip.subnet_id);
    }
  }
  return subnets
    .filter(
      (s) =>
        !attached.has(s.id) &&
        !externalNetIds.has(s.network_id) &&
        !takenByAnyRouter.has(s.id),
    )
    .map((s) => ({ id: s.id, label: `${s.name?.trim() || s.id} · ${s.cidr}` }));
}

/**
 * Live attachable-subnet picker for the detail Connect-subnet dialog: every
 * project-visible subnet a router interface can actually be created on. Direct
 * Neutron reads, scoped by project + region. `attachedSubnetIds` comes from the
 * router's current interfaces; see `attachableSubnetOptions` for what is
 * excluded and why.
 */
export function useAttachableSubnets(attachedSubnetIds: string[]): {
  options: PickerOption[];
  isLoading: boolean;
  isError: boolean;
} {
  const { projectId, region } = useScope();
  const enabled = projectId != null;
  const query = useQuery({
    queryKey: qk.routers.subnets(projectId, region),
    queryFn: () => neutron.listSubnets(),
    enabled,
    staleTime: STALE.short,
  });
  // The two exclusion sources. Both are one flat project-scoped list — no N+1.
  const netsQuery = useQuery({
    queryKey: qk.routers.attachNetworks(projectId, region),
    queryFn: () => neutron.listNetworks(),
    enabled,
    staleTime: STALE.short,
  });
  const portsQuery = useQuery({
    queryKey: qk.routers.attachPorts(projectId, region),
    queryFn: () => neutron.listPorts(),
    enabled,
    staleTime: STALE.short,
  });

  const options = useMemo<PickerOption[]>(
    () =>
      attachableSubnetOptions(
        query.data?.subnets ?? [],
        netsQuery.data?.networks ?? [],
        portsQuery.data?.ports ?? [],
        attachedSubnetIds,
      ),
    [query.data, netsQuery.data, portsQuery.data, attachedSubnetIds],
  );
  return {
    options,
    // The picker is only trustworthy once every exclusion source has answered —
    // reporting "ready" early would flash unattachable subnets into the list.
    isLoading: query.isLoading || netsQuery.isLoading || portsQuery.isLoading,
    isError: query.isError || netsQuery.isError || portsQuery.isError,
  };
}
