"use client";

/**
 * use-network-detail.ts — TanStack Query hook backing the Network (Neutron)
 * detail screen (`/networks/[id]`).
 *
 * Transport: reads go DIRECT to the OpenStack services via the proxy + X-Auth-Token,
 * with ONE skyline read for ports:
 *   - neutron GET /v2.0/networks/{id}            → header / overview (PRIMARY read)
 *   - neutron GET /v2.0/subnets?network_id={id}  → Subnets section
 *   - skyline GET /extension/ports?network_id={id}
 *        → Ports section + delete pre-flight (enriched: server_name / ipv4 /
 *          device_owner). The only skyline GET used here (read-only); ports are
 *          not read from Neutron directly.
 *   - neutron GET /v2.0/networks/{id}/dhcp-agents → DHCP agents (admin only)
 *
 * The PRIMARY `getNetwork` read drives the page state (loading / not-found(404) /
 * error / ready). Sub-resource reads are best-effort (Promise.allSettled): a
 * subnets / ports / dhcp-agents read failure drives THAT section to its
 * per-section "Couldn’t load …" error slot (via `sectionStates`), instead of
 * blanking the whole page.
 *
 * NEVER fabricates provider/admin fields: provider type/segment, project name,
 * and AZ are left blank ("—") when Neutron does not return them.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { ApiError, apiFetch } from "@/lib/api";
import * as neutron from "@/lib/openstack/neutron";
import { useScope } from "@/hooks/use-overview";
import { isBlockingPort } from "@/hooks/use-network-actions";
import {
  type NetworkDetailView,
  type NetworkSubnetRow,
  type NetworkPortRow,
  type NetworkDhcpAgentRow,
  type NetworkBlockerPort,
  type NetworkStatus,
  type PageState,
  type PortOwner,
} from "@/app/[type]/[id]/_components/networks-detail-view";
import { qk } from "@/lib/query-keys";

const DASH = "—";

/* --------------------------------- helpers -------------------------------- */

/**
 * The enriched skyline `/extension/ports` row shape (only the fields the detail
 * page consumes). `origin_data` carries the raw Neutron port (for security
 * groups + the fixed-IP fallback).
 */
interface ExtPort {
  id: string;
  /** The port's own name — the only human label a blocking port that belongs to
   *  no instance or router has. */
  name?: string | null;
  server_name?: string | null;
  network_name?: string | null;
  ipv4?: string[] | null;
  ipv6?: string[] | null;
  mac_address?: string | null;
  device_owner?: string | null;
  device_id?: string | null;
  status?: string | null;
  port_security_enabled?: boolean | null;
  origin_data?: {
    security_groups?: string[] | null;
    fixed_ips?: Array<{ ip_address?: string; subnet_id?: string }> | null;
    mac_address?: string | null;
    port_security_enabled?: boolean | null;
  } | null;
}

/**
 * Coerce a raw Neutron `device_owner` into one of the view-model's friendly
 * buckets. Real owners are open-ended (`compute:<az>`, `network:router_gateway`,
 * `network:ha_router_replicated_interface`, unbound `""`, …); the four painted
 * buckets are matched explicitly and anything unmatched falls to `other` —
 * rendered as a muted "Other" with the raw owner in the cell title (never as
 * visible copy). The raw string is preserved on the row's `ownerRaw`.
 */
export function mapPortOwner(deviceOwner: string | null | undefined): PortOwner {
  const o = (deviceOwner ?? "").trim().toLowerCase();
  if (o.startsWith("compute:")) return "compute:nova";
  // One device-owner lexicon corpus-wide, at the ports screen's granularity: the
  // gateway, SNAT and interface router owners stay distinct, matching
  // `_lib/port-model.ts`.
  if (o === "network:router_gateway") return "network:router_gateway";
  if (o === "network:router_centralized_snat") return "network:router_centralized_snat";
  if (o.startsWith("network:router") || o === "network:ha_router_replicated_interface") {
    return "network:router_interface";
  }
  if (o === "network:floatingip") return "network:floatingip";
  if (o === "network:dhcp") return "network:dhcp";
  if (o === "octavia" || o.startsWith("neutron:loadbalancer")) return "octavia";
  return "other";
}

/** Primary fixed IP for a port row (ipv4 first, then ipv6, then raw fixed_ips). */
function primaryIp(p: ExtPort): string {
  const v4 = (p.ipv4 ?? []).find(Boolean);
  if (v4) return v4;
  const v6 = (p.ipv6 ?? []).find(Boolean);
  if (v6) return v6;
  const raw = (p.origin_data?.fixed_ips ?? []).find((f) => f?.ip_address);
  return raw?.ip_address ?? DASH;
}

/**
 * EVERY fixed IP the port holds, comma-joined — matching what the /ports list
 * renders for the same port.
 *
 * A port on a multi-subnet network holds one address per subnet, so showing the
 * first address only would disagree with /ports about the same object and
 * understate the addressing.
 *
 * `primaryIp` serves the blocker rows, where one address is the right amount
 * of detail for a one-line "what is holding this network up" summary.
 */
function allIps(p: ExtPort): string {
  const listed = [...(p.ipv4 ?? []), ...(p.ipv6 ?? [])].filter(Boolean);
  const ips = listed.length
    ? listed
    : (p.origin_data?.fixed_ips ?? []).map((f) => f?.ip_address).filter((ip): ip is string => !!ip);
  return ips.length ? ips.join(", ") : DASH;
}

function mapPort(
  p: ExtPort,
  routerNames: Record<string, string>,
  sgNames: Record<string, string>,
): NetworkPortRow {
  const owner = mapPortOwner(p.device_owner);
  const isCompute = owner === "compute:nova";
  const isRouter = owner === "network:router_interface";
  const sgs = p.origin_data?.security_groups ?? [];
  const mac = p.mac_address ?? p.origin_data?.mac_address ?? DASH;
  // Router-interface ports carry the owning router id so the Attached-device
  // cell can link to /routers/<id>. Surface the router's display name as the
  // link text (joined from the batched routers read); fall back to the id when
  // the name map has no entry (e.g. the routers read failed) so the link still
  // shows something other than the empty dash.
  const routerId = isRouter ? (p.device_id || null) : null;
  let device = DASH;
  if (isCompute) device = p.server_name?.trim() || p.device_id || DASH;
  else if (routerId) device = routerNames[routerId] || routerId;
  return {
    id: p.id,
    ip: allIps(p),
    mac,
    // Row status is constrained to active|down; anything not ACTIVE reads down.
    status: (p.status ?? "").toUpperCase() === "ACTIVE" ? "active" : "down",
    owner,
    ownerRaw: (p.device_owner ?? "").trim(),
    // Only compute ports carry a /servers link (deviceId); router ports link via
    // routerId. dhcp/fip device names are not joined.
    device,
    deviceId: isCompute ? (p.device_id || null) : null,
    routerId,
    // Neutron returns security_groups as ids. A raw UUID is hard to scan for a
    // misapplied group, so the name is shown; the id falls through only when the
    // best-effort name join has no entry.
    securityGroups: sgs.length ? sgs.map((id) => sgNames[id] || id).join(", ") : DASH,
    // A port on a port-security-disabled network gets no anti-spoofing and no
    // security groups; the flag lets the Security groups cell say so instead of
    // reading "—", which looks like "none chosen".
    portSecurity: p.origin_data?.port_security_enabled ?? p.port_security_enabled ?? null,
  };
}

/** Ports that would make Neutron reject the delete with 409 (see isBlockingPort). */
function mapBlockerPort(p: ExtPort): NetworkBlockerPort {
  const owner = (p.device_owner ?? "").trim();
  const isCompute = owner.startsWith("compute:");
  const isRouter = owner === "network:router_interface";
  const ip = primaryIp(p);
  // Anything outside the two known kinds is a plain port. Its
  // display name is its own name, then its id: unlike an instance or router
  // interface it has no parent resource to borrow a name from, and `device_id`
  // is empty for the unattached case this branch mostly serves.
  const kind: NetworkBlockerPort["kind"] = isCompute ? "instance" : isRouter ? "router" : "port";
  const name =
    kind === "port"
      ? p.name?.trim() || p.id
      : p.server_name?.trim() || p.device_id || p.id;
  const label =
    kind === "instance" ? "Instance" : kind === "router" ? "Router interface" : "Port";
  return {
    id: p.id,
    kind,
    name,
    // Friendly owner label (matching the ports table's OWNER map) — never the raw
    // Neutron device_owner token in user-facing copy (docs/UI-CONVENTIONS.md,
    // "Copy, casing and terminology").
    detail: `${label} · ${ip}`,
    deviceId: isCompute ? (p.device_id || null) : null,
    // A router-kind blocker's device_id IS the owning router's id (same value
    // the Ports table joins against `GET /v2.0/routers` for its device link).
    routerId: isRouter ? (p.device_id || null) : null,
    remedy:
      kind === "instance"
        ? "Delete or detach the instance first."
        : kind === "router"
          ? "Remove the router interface on this subnet first."
          : "Delete this port first, from Networking → Ports.",
  };
}

function mapSubnet(s: neutron.Subnet): NetworkSubnetRow {
  const dns = (s.dns_nameservers ?? []).filter(Boolean);
  return {
    id: s.id,
    name: s.name?.trim() || s.id,
    cidr: s.cidr,
    ipVersion: s.ip_version === 6 ? "IPv6" : "IPv4",
    gateway: s.gateway_ip?.trim() || DASH,
    dhcp: s.enable_dhcp ?? false,
    dns: dns.length ? dns.join(", ") : DASH,
    // The Edit dialog prefills its repeatable rows from these. They
    // are NOT display columns; they exist so an edit re-sends what the subnet
    // already has instead of replacing it with an empty form's contents.
    allocationPools: (s.allocation_pools ?? []).map(
      (p) => [p.start ?? "", p.end ?? ""] as [string, string],
    ),
    hostRoutes: (s.host_routes ?? []).map(
      (r) => [r.destination ?? "", r.nexthop ?? ""] as [string, string],
    ),
  };
}

function mapAgent(a: neutron.DhcpAgent): NetworkDhcpAgentRow {
  return {
    id: a.id,
    host: a.host?.trim() || a.id,
    alive: Boolean(a.alive),
    adminUp: Boolean(a.admin_state_up),
  };
}

/** Build the provider segment summary, never fabricated. */
function providerSummary(n: neutron.Network): string {
  const type = n["provider:network_type"] ?? n.provider_network_type;
  const seg = n["provider:segmentation_id"];
  if (!type) return DASH;
  return seg != null && String(seg).trim() !== "" ? `${type} · seg ${seg}` : type;
}

/* -------------------------------- assembly -------------------------------- */

interface DetailReads {
  network: neutron.Network;
  subnets: neutron.Subnet[];
  ports: ExtPort[];
  agents: neutron.DhcpAgent[];
  /**
   * router id → display name, from the batched `GET /v2.0/routers` read. Used to
   * surface a name on router-interface ports' Attached-device link. Optional /
   * defaults to `{}` so an untouched caller (and the unit tests) need not supply
   * it; a missing entry falls back to the router id.
   */
  routerNames?: Record<string, string>;
  /**
   * Best-effort security-group id→name join for the Ports section, on the same
   * contract as `routerNames`: optional, and a missing entry falls back to the
   * id rather than blanking the cell.
   */
  securityGroupNames?: Record<string, string>;
}

export function assembleView(reads: DetailReads): NetworkDetailView {
  const n = reads.network;
  const routerNames = reads.routerNames ?? {};
  const sgNames = reads.securityGroupNames ?? {};
  const az = (n.availability_zones ?? []).filter(Boolean);
  const blockerPorts = reads.ports
    .filter((p) => isBlockingPort(p.device_owner))
    .map(mapBlockerPort);

  return {
    id: n.id,
    uid: n.id,
    name: n.name?.trim() || n.id,
    status: n.status as NetworkStatus,
    shared: Boolean(n.shared),
    external: Boolean(n["router:external"]),
    adminStateUp: Boolean(n.admin_state_up),
    subnetsCount: (n.subnets ?? []).length,
    mtu: n.mtu ?? 0,
    portSecurity: Boolean(n.port_security_enabled),
    // Raw ISO timestamps: the Overview renders them through `ValueDateTime`,
    // which owns both the format and the absent-value dash (a hook never
    // manufactures a "—" sentinel).
    created: n.created_at ?? "",
    updated: n.updated_at ?? "",
    az: az.join(", "),
    networkType: providerSummary(n),
    // Project NAME is not on the Neutron network object (only project_id) — left
    // blank rather than fabricated; the UI renders the id beside it.
    project: { name: "", id: n.project_id ?? "" },
    description: n.description?.trim() || "",
    tags: n.tags ?? [],
    subnets: reads.subnets.map(mapSubnet),
    ports: reads.ports.map((p) => mapPort(p, routerNames, sgNames)),
    dhcpAgents: reads.agents.map(mapAgent),
    blockerPorts,
  };
}

/* ---------------------------------- hook ---------------------------------- */

import type { SectionState, SectionStateMap } from "@/lib/async-state";
export type { SectionStateMap };

export interface UseNetworkDetailResult {
  view: NetworkDetailView | null;
  pageState: PageState;
  sectionStates: SectionStateMap;
  isError: boolean;
  /** Page-wide — refetches the primary read AND every sub-read. Only the
   *  primary error page and the Overview section (which rides the primary
   *  read) use this; every other section retries through `retry` below. */
  refetch: () => void;
  /** One entry per independently-settled sub-read. A section's Retry
   *  refetches exactly the read that failed, never the whole detail query. */
  retry: {
    subnets: () => void;
    ports: () => void;
    dhcp: () => void;
  };
}

/** True while the network is mid-provision (BUILD) — drives the transition poll. */
function isProgress(status: string | undefined): boolean {
  return status === "BUILD";
}

/** Derive a sub-read's SectionState from its own query, using the
 *  independent-query pattern of k8s's nodegroups read
 *  (error takes priority, then genuinely-fetching, else ready). */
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
 * Drives the Network detail screen. `admin` gates the (admin-only) DHCP-agents
 * read so a project user never issues a call they cannot make. The
 * primary read and each of the three sub-reads (subnets/ports/dhcp) are
 * INDEPENDENT queries: each section's loading skeleton is reachable on its own
 * timing, and each section's Retry refetches only the read that failed, never
 * the whole detail query. The router-name join stays a best-effort auxiliary
 * read with no section of its own (a failure just falls interface links back
 * to the raw router id).
 */
export function useNetworkDetail(
  id: string,
  opts: { admin: boolean },
): UseNetworkDetailResult {
  const { admin } = opts;
  const { projectId, region } = useScope();
  const enabled = projectId != null && Boolean(id);

  const networkQuery = useQuery({
    queryKey: qk.networkDetail.detail(projectId, region, id),
    enabled,
    refetchInterval: (q) => {
      const data = q.state.data as { network?: neutron.Network } | undefined;
      return isProgress(data?.network?.status) ? 5000 : false;
    },
    queryFn: async (): Promise<{ notFound?: true; network?: neutron.Network }> => {
      try {
        return { network: (await neutron.getNetwork(id)).network };
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return { notFound: true };
        throw err;
      }
    },
  });

  // Re-derive the poll condition from the LATEST fetched network on every
  // render (the option object above is rebuilt each render anyway) — a
  // plain boolean here reads straight off this query's own data.
  const netStatus = networkQuery.data?.network?.status;
  const polling = isProgress(netStatus);

  const subnetsQuery = useQuery({
    queryKey: qk.networkDetail.subnets(projectId, region, id),
    enabled,
    refetchInterval: polling ? 5000 : false,
    queryFn: () => neutron.listSubnets({ network_id: id }),
  });

  const portsQuery = useQuery({
    queryKey: qk.networkDetail.ports(projectId, region, id),
    enabled,
    refetchInterval: polling ? 5000 : false,
    queryFn: () =>
      apiFetch<{ ports: ExtPort[] }>(`/extension/ports?network_id=${encodeURIComponent(id)}`),
  });

  const agentsQuery = useQuery({
    queryKey: qk.networkDetail.dhcp(projectId, region, id),
    enabled: enabled && admin,
    refetchInterval: polling ? 5000 : false,
    queryFn: () => neutron.listNetworkDhcpAgents(id),
  });

  // Batched router id→name lookup for router-interface ports' Attached-device
  // link. Best-effort, never its own section: a failure just falls the link
  // text back to the raw router id.
  const routersQuery = useQuery({
    queryKey: qk.networkDetail.routerNames(projectId, region),
    enabled,
    queryFn: () => neutron.listRouters(),
  });
  const routerNames = useMemo<Record<string, string>>(
    () =>
      Object.fromEntries(
        (routersQuery.data?.routers ?? []).map((r) => [r.id, r.name?.trim() || r.id]),
      ),
    [routersQuery.data],
  );

  // Same best-effort join for the Ports section's Security groups column, which
  // would otherwise print Neutron's raw group ids. A failure here just leaves the
  // ids in place; it is never its own section and never an error state.
  const sgQuery = useQuery({
    queryKey: qk.networkDetail.securityGroupNames(projectId, region),
    enabled,
    queryFn: () => neutron.listSecurityGroups(),
  });
  const securityGroupNames = useMemo<Record<string, string>>(
    () =>
      Object.fromEntries(
        (sgQuery.data?.security_groups ?? []).map((g) => [g.id, g.name?.trim() || g.id]),
      ),
    [sgQuery.data],
  );

  const view = useMemo(() => {
    const network = networkQuery.data?.network;
    if (!network) return null;
    const reads: DetailReads = {
      network,
      subnets: subnetsQuery.data?.subnets ?? [],
      ports: portsQuery.data?.ports ?? [],
      agents: admin ? (agentsQuery.data?.agents ?? []) : [],
      routerNames,
      securityGroupNames,
    };
    return assembleView(reads);
  }, [
    networkQuery.data,
    subnetsQuery.data,
    portsQuery.data,
    agentsQuery.data,
    admin,
    routerNames,
    securityGroupNames,
  ]);

  const isNotFound = networkQuery.isSuccess && networkQuery.data?.notFound === true;
  const pageState: PageState = !enabled
    ? "loading"
    : networkQuery.isLoading || networkQuery.isPending
      ? "loading"
      : isNotFound
        ? "not-found"
        : networkQuery.isError
          ? "error"
          : "ready";

  const sectionStates = useMemo<SectionStateMap>(
    () => ({
      overview: "ready",
      subnets: subSectionState(subnetsQuery),
      ports: subSectionState(portsQuery),
      dhcp: admin ? subSectionState(agentsQuery) : "ready",
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberate: the memo reads only these query FIELDS, and depending on the query OBJECT would rebuild it on every render
    [
      admin,
      subnetsQuery.isError, subnetsQuery.isLoading, subnetsQuery.isFetching,
      portsQuery.isError, portsQuery.isLoading, portsQuery.isFetching,
      agentsQuery.isError, agentsQuery.isLoading, agentsQuery.isFetching,
    ],
  );

  return {
    view,
    pageState,
    sectionStates,
    isError: networkQuery.isError,
    refetch: () => {
      void networkQuery.refetch();
      void subnetsQuery.refetch();
      void portsQuery.refetch();
      if (admin) void agentsQuery.refetch();
      void routersQuery.refetch();
    },
    retry: {
      subnets: () => void subnetsQuery.refetch(),
      ports: () => void portsQuery.refetch(),
      dhcp: () => void agentsQuery.refetch(),
    },
  };
}
