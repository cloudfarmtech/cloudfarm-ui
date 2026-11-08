"use client";

/**
 * use-router-detail.ts — TanStack Query hook backing the Router (Neutron L3)
 * detail screen (`/routers/[id]`).
 *
 * Transport: reads go DIRECT to Neutron via the proxy + X-Auth-Token, with one
 * skyline read for the interface ports:
 *   - neutron GET /v2.0/routers/{id}                  → header / overview (PRIMARY)
 *   - skyline GET /extension/ports?device_id={id}     → Interfaces table (filtered
 *       to router_interface owners; network_name enriches each interface).
 *   - neutron GET /v2.0/subnets                       → subnet name + CIDR join
 *   - neutron GET /v2.0/floatingips?router_id={id}    → FIP cross-link + guards
 *   - neutron GET /v2.0/networks?router:external=true → gateway network name
 *
 * The PRIMARY `getRouter` read drives the page state (loading / not-found(404) /
 * error / ready). Sub-resource reads are best-effort (Promise.allSettled) and
 * never blank the page.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { ApiError, apiFetch } from "@/lib/api";
import * as neutron from "@/lib/openstack/neutron";
import { useScope } from "@/hooks/use-overview";
import {
  mapRouterInterface,
  mapRouterFloatingIp,
  isRouterInterfaceOwner,
} from "@/hooks/use-router-actions";
import { toRouterGateway } from "@/hooks/use-routers";
import { ipv4InCidr } from "@/app/[type]/new/_lib/router-create-validate";
import {
  type PageState,
  type RouterDetailView,
  type RouterInterface,
} from "@/app/[type]/[id]/_components/routers-detail-view";
import { qk } from "@/lib/query-keys";

const DASH = "—";

/* --------------------------------- helpers -------------------------------- */

/** The ext-port fields the detail interfaces join consumes (skyline extension). */
interface ExtPort {
  id: string;
  network_name?: string | null;
  network_id?: string | null;
  ipv4?: string[] | null;
  ipv6?: string[] | null;
  device_owner?: string | null;
  status?: string | null;
  admin_state_up?: boolean | null;
  origin_data?: {
    network_id?: string | null;
    admin_state_up?: boolean | null;
    fixed_ips?: Array<{ ip_address?: string; subnet_id?: string }> | null;
  } | null;
}

/**
 * Resolve the connected subnet + network for an IP by matching it against the
 * router's connected-interface CIDRs — the interface subnet whose prefix CONTAINS
 * the IP. Used to cross-link a static route's next hop and a floating IP's fixed
 * (destination) IP back to the subnet/network they live on. IPv4 only: Neutron
 * extra-route next hops and FIP fixed IPs on a directly-connected prefix are v4 in
 * practice, and there is no IPv6-containment helper in scope — an unmatched, empty,
 * or IPv6 address yields `{}` (the table renders "—"). `net` is omitted when the
 * matched interface carries no network id (avoids a dead /networks/ link). Pure —
 * exported for the logic tests.
 */
export function resolveConnectedHop(
  ip: string | null | undefined,
  interfaces: RouterInterface[],
): { subnet?: string; net?: { name: string; id: string } } {
  const addr = (ip ?? "").trim();
  if (!addr || addr === DASH || addr.includes(":")) return {};
  for (const iface of interfaces) {
    if (iface.cidr && iface.cidr !== DASH && ipv4InCidr(addr, iface.cidr)) {
      return {
        subnet: iface.subnetName,
        net: iface.networkId
          ? { name: iface.networkName, id: iface.networkId }
          : undefined,
      };
    }
  }
  return {};
}

/* -------------------------------- assembly -------------------------------- */

interface DetailReads {
  router: neutron.Router;
  ports: ExtPort[];
  subnets: neutron.Subnet[];
  floatingIps: neutron.FloatingIp[];
  extNetNameById: Record<string, string>;
}

/** Per-section read state (mirrors use-network-detail's SectionStateMap). */
import type { SectionState, SectionStateMap } from "@/lib/async-state";
export type { SectionStateMap };

/** Each of the 4 independent sub-reads owns exactly one accordion section:
 *   - ports        → interfaces (the Interfaces table is the ports read itself)
 *   - subnets      → static routes (hop Subnet/Network columns are derived from it)
 *   - floatingIps  → floating IPs
 *   - extNets      → external gateway (the gateway network NAME resolution) */

/** Assemble the detail view-model from the live reads. Pure — exported for tests. */
export function assembleRouterView(reads: DetailReads): RouterDetailView {
  const r = reads.router;
  const az = (r.availability_zones ?? []).filter(Boolean);

  const subnetById: Record<string, { name: string; cidr: string }> = {};
  for (const s of reads.subnets) {
    subnetById[s.id] = { name: s.name?.trim() || s.id, cidr: s.cidr };
  }

  const interfaces = reads.ports
    .filter((p) => isRouterInterfaceOwner(p.device_owner))
    .map((p) => mapRouterInterface(p, subnetById));

  return {
    id: r.id,
    uid: r.id,
    name: r.name?.trim() || r.id,
    status: r.status,
    adminStateUp: Boolean(r.admin_state_up),
    // Raw ISO timestamps: the Overview renders them through `ValueDateTime`,
    // which owns both the format and the absent-value dash (a hook never
    // manufactures a "—" sentinel).
    created: r.created_at ?? "",
    updated: r.updated_at ?? "",
    revision: r.revision_number ?? 0,
    az: az.join(", "),
    description: r.description?.trim() || "",
    tags: r.tags ?? [],
    gateway: toRouterGateway(r.external_gateway_info, reads.extNetNameById),
    interfaces,
    // Static routes come straight from the router object (destination + nexthop);
    // the Subnet + Network columns are DERIVED — the connected subnet whose CIDR
    // contains the next hop, surfaced with its network name/id (else "—").
    routes: (r.routes ?? []).map((rt) => {
      const hop = resolveConnectedHop(rt.nexthop, interfaces);
      return {
        destination: rt.destination,
        nextHop: rt.nexthop,
        subnet: hop.subnet,
        net: hop.net,
      };
    }),
    // FIPs from GET /v2.0/floatingips?router_id; the destination Subnet + Network
    // are DERIVED from the FIP's fixed (destination) IP against the connected
    // interfaces — no extra read (the fixed IP sits on a connected prefix).
    floatingIps: reads.floatingIps.map((fip) => {
      const base = mapRouterFloatingIp(fip);
      const hop = resolveConnectedHop(fip.fixed_ip_address, interfaces);
      return { ...base, subnet: hop.subnet, net: hop.net };
    }),
    // Project NAME is not on the Neutron router object (only project_id) — left
    // blank rather than fabricated; the UI renders the id beside it.
    project: { name: "", id: r.project_id ?? "" },
    adminAttrs: {
      distributed: Boolean(r.distributed),
      ha: Boolean(r.ha),
      flavor: r.flavor_id ?? "",
    },
  };
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseRouterDetailResult {
  view: RouterDetailView | null;
  pageState: PageState;
  /** Per-section settled state (interfaces/routes/fips/gateway may fail alone). */
  sectionStates: SectionStateMap;
  isError: boolean;
  /** Page-wide — refetches the primary read AND every sub-read. Only the
   *  primary error page and the Overview/Admin-Attributes fields (which ride
   *  the primary read) use this; every other section retries through `retry`. */
  refetch: () => void;
  /** One entry per independently-settled sub-read. A section's Retry
   *  refetches exactly the read that failed, never the whole detail query. */
  retry: {
    interfaces: () => void;
    routes: () => void;
    fips: () => void;
    gateway: () => void;
  };
}

/** True while the router is mid-provision (BUILD) — drives the transition poll. */
function isProgress(status: string | undefined): boolean {
  return status === "BUILD";
}

/** Derive a sub-read's SectionState from its own query — the same pattern as
 *  k8s's nodegroups read and use-network-detail's split. */
function subSectionState(q: {
  isError: boolean;
  isLoading: boolean;
  isFetching: boolean;
}): SectionState {
  if (q.isError) return "error";
  if (q.isLoading && q.isFetching) return "loading";
  return "ready";
}

/**
 * Drives the Router detail screen. The primary read and each of the 4
 * sub-reads (ports/subnets/floatingIps/extNets) are INDEPENDENT queries: each
 * section's loading skeleton is reachable on its own timing, and each
 * section's Retry refetches only the read that failed, never the whole
 * detail query.
 */
export function useRouterDetail(id: string): UseRouterDetailResult {
  const { projectId, region } = useScope();
  const enabled = projectId != null && Boolean(id);

  const routerQuery = useQuery({
    queryKey: qk.routerDetail.detail(projectId, region, id),
    enabled,
    refetchInterval: (q) => {
      const data = q.state.data as { router?: neutron.Router } | undefined;
      return isProgress(data?.router?.status) ? 5000 : false;
    },
    queryFn: async (): Promise<{ notFound?: true; router?: neutron.Router }> => {
      try {
        return { router: (await neutron.getRouter(id)).router };
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return { notFound: true };
        throw err;
      }
    },
  });

  const polling = isProgress(routerQuery.data?.router?.status);

  const portsQuery = useQuery({
    queryKey: qk.routerDetail.ports(projectId, region, id),
    enabled,
    refetchInterval: polling ? 5000 : false,
    queryFn: () =>
      apiFetch<{ ports: ExtPort[] }>(`/extension/ports?device_id=${encodeURIComponent(id)}`),
  });

  const subnetsQuery = useQuery({
    queryKey: qk.routerDetail.subnets(projectId, region, id),
    enabled,
    refetchInterval: polling ? 5000 : false,
    queryFn: () => neutron.listSubnets(),
  });

  const fipsQuery = useQuery({
    queryKey: qk.routerDetail.floatingIps(projectId, region, id),
    enabled,
    refetchInterval: polling ? 5000 : false,
    queryFn: () => neutron.listFloatingIps({ router_id: id }),
  });

  const extNetsQuery = useQuery({
    queryKey: qk.routerDetail.extNets(projectId, region, id),
    enabled,
    refetchInterval: polling ? 5000 : false,
    queryFn: () => neutron.listExternalNetworks(),
  });
  const extNetNameById = useMemo<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    for (const n of extNetsQuery.data?.networks ?? []) out[n.id] = n.name?.trim() || n.id;
    return out;
  }, [extNetsQuery.data]);

  const view = useMemo(() => {
    const router = routerQuery.data?.router;
    if (!router) return null;
    const reads: DetailReads = {
      router,
      ports: portsQuery.data?.ports ?? [],
      subnets: subnetsQuery.data?.subnets ?? [],
      floatingIps: fipsQuery.data?.floatingips ?? [],
      extNetNameById,
    };
    return assembleRouterView(reads);
  }, [routerQuery.data, portsQuery.data, subnetsQuery.data, fipsQuery.data, extNetNameById]);

  const isNotFound = routerQuery.isSuccess && routerQuery.data?.notFound === true;
  const pageState: PageState = !enabled
    ? "loading"
    : routerQuery.isLoading || routerQuery.isPending
      ? "loading"
      : isNotFound
        ? "not-found"
        : routerQuery.isError
          ? "error"
          : "ready";

  const sectionStates = useMemo<SectionStateMap>(
    () => ({
      interfaces: subSectionState(portsQuery),
      routes: subSectionState(subnetsQuery),
      fips: subSectionState(fipsQuery),
      gateway: subSectionState(extNetsQuery),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberate: the memo reads only these query FIELDS, and depending on the query OBJECT would rebuild it on every render
    [
      portsQuery.isError, portsQuery.isLoading, portsQuery.isFetching,
      subnetsQuery.isError, subnetsQuery.isLoading, subnetsQuery.isFetching,
      fipsQuery.isError, fipsQuery.isLoading, fipsQuery.isFetching,
      extNetsQuery.isError, extNetsQuery.isLoading, extNetsQuery.isFetching,
    ],
  );

  return {
    view,
    pageState,
    sectionStates,
    isError: routerQuery.isError,
    refetch: () => {
      void routerQuery.refetch();
      void portsQuery.refetch();
      void subnetsQuery.refetch();
      void fipsQuery.refetch();
      void extNetsQuery.refetch();
    },
    retry: {
      interfaces: () => void portsQuery.refetch(),
      routes: () => void subnetsQuery.refetch(),
      fips: () => void fipsQuery.refetch(),
      gateway: () => void extNetsQuery.refetch(),
    },
  };
}
