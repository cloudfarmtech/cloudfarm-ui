"use client";

/**
 * use-port-detail.ts — TanStack Query hook backing the Port (Neutron) detail
 * screen (`/ports/[id]`).
 *
 * Transport: reads go DIRECT to the OpenStack services
 * via the proxy + X-Auth-Token:
 *   - neutron GET /v2.0/ports/{id}                 → the port (PRIMARY read)
 *   - neutron GET /v2.0/networks/{id}              → network name (link text)
 *   - neutron GET /v2.0/subnets?network_id={id}    → fixed-IP subnet names
 *   - nova   GET /servers/{id}    (compute:nova)   → attachment owner name
 *   - neutron GET /v2.0/routers/{id} (router owner)→ attachment owner name
 *
 * The PRIMARY `getPort` read drives the page state (loading / not-found(404) /
 * error / ready). The three enrichment reads are best-effort (Promise.allSettled):
 * a failure just falls the network / subnet / owner name back to its id — it
 * never blanks the page. While the port is mid-provision (BUILD) the query polls
 * (mirrors networks/routers).
 *
 * The pure `assemblePortView` / `mapFixedIps` / `mapAddressPairs` transforms are
 * exported for the unit tests. The raw `device_owner` / `device_id` tokens
 * are carried on the view ONLY to build the attachment translation + links — they
 * are never rendered (`docs/UI-CONVENTIONS.md`, "Copy, casing and terminology").
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as neutron from "@/lib/openstack/neutron";
import * as nova from "@/lib/openstack/nova";
import { useScope } from "@/hooks/use-overview";
import { qk } from "@/lib/query-keys";
import {
  attachmentOf,
  type PortDetailView,
  type PortFixedIp,
  type PortAddressPair,
} from "@/app/[type]/_components/_lib/port-model";

export type PortPageState = "loading" | "not-found" | "error" | "ready";

/* --------------------------------- mappers -------------------------------- */

/**
 * The reads assembled into a view: the raw port plus the three best-effort name
 * joins. `subnetNames` maps a subnet id → its display name (missing entries fall
 * back to the id at render). `ownerName` is the resolved instance/router display
 * name — undefined for unattached / non-navigable owners, and also undefined
 * when the owner read fails or is forbidden (never the raw device id).
 */
export interface PortReads {
  port: neutron.Port;
  networkName?: string;
  subnetNames: Record<string, string>;
  ownerName?: string;
  /**
   * Whether the owning instance/router could actually be READ by this caller.
   * `undefined` when there is no navigable owner at all; `false` when the read
   * failed (a Trove/Octavia-managed server lives in a service project and
   * answers 404 here). A `false` owner must not be offered as a link or as a
   * Detach target — both dead-end.
   */
  ownerVisible?: boolean;
}

/** A subnet on the port's network — the Add-fixed-IP dialog's picker options. */
export interface PortSubnetOption {
  id: string;
  name: string;
  cidr: string;
}

/** Join each fixed IP to its subnet name (undefined until the subnets read lands). */
export function mapFixedIps(
  port: neutron.Port,
  subnetNames: Record<string, string>,
): PortFixedIp[] {
  return (port.fixed_ips ?? []).map((f) => ({
    ip: f.ip_address,
    subnetId: f.subnet_id,
    subnetName: subnetNames[f.subnet_id],
  }));
}

/** Map the allowed address pairs (IP + optional MAC; pairs carry no subnet). */
export function mapAddressPairs(port: neutron.Port): PortAddressPair[] {
  return (port.allowed_address_pairs ?? []).map((p) => ({
    ip: p.ip_address,
    mac: p.mac_address,
  }));
}

/**
 * Map the raw Neutron port + name joins onto the `PortDetailView`. Pure. The
 * `serverName` slot is populated ONLY for a compute:nova owner (it drives the
 * attachment cell's "Attached to <server>" copy); a router owner's name is
 * surfaced out-of-band via the hook's `ownerName` instead (the view model has
 * no router-name slot).
 */
export function assemblePortView(reads: PortReads): PortDetailView {
  const p = reads.port;
  const owner = (p.device_owner ?? "").trim();
  const attachment = attachmentOf(owner, p.device_id, undefined);
  const vnic = p["binding:vnic_type"]?.trim();
  return {
    id: p.id,
    // Left blank when the port is unnamed (common for system ports) — the client
    // falls back to a short id in the header.
    name: p.name?.trim() || "",
    networkId: p.network_id,
    networkName: reads.networkName,
    fixedIps: mapFixedIps(p, reads.subnetNames),
    status: p.status,
    adminStateUp: Boolean(p.admin_state_up),
    macAddress: p.mac_address,
    deviceOwner: owner,
    deviceId: (p.device_id ?? "").trim(),
    serverName: attachment.klass === "instance" ? reads.ownerName : undefined,
    securityGroups: p.security_groups ?? [],
    // Absent from a GET is treated as ON — never silently disable filtering
    // affordances when the flag simply wasn't returned.
    portSecurityEnabled: p.port_security_enabled ?? true,
    vnicType: vnic || undefined,
    projectId: p.project_id ?? p.tenant_id,
    tags: p.tags ?? [],
    description: p.description ?? "",
    // Raw ISO timestamps: the Overview renders them through `ValueDateTime`,
    // which owns both the format and the absent-value dash (a hook never
    // manufactures a "—" sentinel).
    createdAt: p.created_at ?? "",
    updatedAt: p.updated_at ?? "",
    allowedAddressPairs: mapAddressPairs(p),
    dnsName: p.dns_name?.trim() || undefined,
    dnsDomain: p.dns_domain?.trim() || undefined,
    qosPolicyId: p.qos_policy_id ?? undefined,
    revisionNumber: p.revision_number,
  };
}

/* ---------------------------------- hook ---------------------------------- */

export interface UsePortDetailResult {
  view: PortDetailView | null;
  pageState: PortPageState;
  /** Resolved instance/router display name (undefined when not navigable). */
  ownerName?: string;
  /** False when the port HAS an owner that this project cannot read. */
  ownerVisible?: boolean;
  /** The port's network subnets — the Add-fixed-IP picker options (already read). */
  subnets: PortSubnetOption[];
  isError: boolean;
  refetch: () => void;
}

/** True while the port is mid-provision (BUILD) — drives the transition poll. */
function isProgress(status: string | undefined): boolean {
  return status === "BUILD";
}

interface QueryData {
  notFound?: true;
  reads?: PortReads;
  /** Subnet picker options (separate from the view — used by the Add dialog). */
  subnets?: PortSubnetOption[];
}

export function usePortDetail(id: string): UsePortDetailResult {
  const { projectId, region } = useScope();
  const enabled = projectId != null && Boolean(id);

  const query = useQuery({
    queryKey: qk.portDetail.detail(projectId, region, id),
    enabled,
    refetchInterval: (q) => {
      const data = q.state.data as QueryData | undefined;
      return data?.reads && isProgress(data.reads.port.status) ? 5000 : false;
    },
    queryFn: async (): Promise<QueryData> => {
      let port: neutron.Port;
      try {
        port = (await neutron.getPort(id)).port;
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return { notFound: true };
        throw err;
      }

      // Pick the owner-name read off the translated attachment link — instance →
      // Nova, router → Neutron, everything else (SNAT / DHCP / FIP / unattached)
      // resolves nothing. This reuses the one translation table (attachmentOf)
      // rather than re-classifying device_owner here.
      const attachment = attachmentOf(port.device_owner, port.device_id, undefined);
      const ownerRead: Promise<{ server?: nova.Server; router?: neutron.Router } | null> =
        attachment.link?.type === "instance"
          ? nova.getServer(attachment.link.id).then((r) => ({ server: r.server }))
          : attachment.link?.type === "router"
            ? neutron.getRouter(attachment.link.id).then((r) => ({ router: r.router }))
            : Promise.resolve(null);

      const [netRes, subnetRes, ownerRes] = await Promise.allSettled([
        neutron.getNetwork(port.network_id),
        neutron.listSubnets({ network_id: port.network_id }),
        ownerRead,
      ]);

      const networkName =
        netRes.status === "fulfilled" ? netRes.value.network.name?.trim() || undefined : undefined;

      const subnetList = subnetRes.status === "fulfilled" ? subnetRes.value.subnets : [];
      const subnetNames: Record<string, string> = Object.fromEntries(
        subnetList.map((s) => [s.id, s.name?.trim() || s.id]),
      );
      const subnets: PortSubnetOption[] = subnetList.map((s) => ({
        id: s.id,
        name: s.name?.trim() || s.id,
        cidr: s.cidr,
      }));

      let ownerName: string | undefined;
      // Did the owner read land at all? Distinct from "has a name": a resolved
      // server with a blank name is still visible, an unreadable one is not.
      let ownerVisible: boolean | undefined;
      if (attachment.link) {
        ownerVisible = ownerRes.status === "fulfilled" && ownerRes.value != null;
        const resolved =
          ownerRes.status === "fulfilled" && ownerRes.value
            ? (ownerRes.value.server?.name ?? ownerRes.value.router?.name)?.trim()
            : undefined;
        // NEVER fall back to the device id. An unresolvable owner (a
        // cross-project instance the user cannot read — e.g. an Octavia-owned
        // amphora port) would put the raw UUID in user-facing copy, in the
        // Overview value and in the Detach consequence. Leaving it undefined
        // lets each render site use its own honest fallback ("the instance").
        ownerName = resolved || undefined;
      }

      return { reads: { port, networkName, subnetNames, ownerName, ownerVisible }, subnets };
    },
  });

  const view = useMemo(() => {
    const reads = query.data?.reads;
    return reads ? assemblePortView(reads) : null;
  }, [query.data]);

  const isNotFound = query.isSuccess && query.data?.notFound === true;
  const pageState: PortPageState = !enabled
    ? "loading"
    : query.isLoading || query.isPending
      ? "loading"
      : isNotFound
        ? "not-found"
        : query.isError
          ? "error"
          : "ready";

  return {
    view,
    pageState,
    ownerName: query.data?.reads?.ownerName,
    ownerVisible: query.data?.reads?.ownerVisible,
    subnets: query.data?.subnets ?? [],
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
  };
}
