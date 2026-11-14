"use client";

/**
 * use-floating-ips.ts — TanStack Query hooks backing the Floating IPs list
 * screen (`/floating-ips`). All server state flows through TanStack Query; the
 * component never calls `fetch` directly (CONTRIBUTING.md, "API and transport").
 *
 * Transport: there is NO skyline `/extension/*` endpoint for floating IPs — every
 * read goes DIRECT to Neutron via the proxy + X-Auth-Token. The default list is a
 * SINGLE batched fan of one-shot reads (NOT a per-row N+1):
 *   - neutron GET /v2.0/floatingips                       → all visible FIPs
 *   - neutron GET /v2.0/networks?router:external=true     → ONE-SHOT id→name map
 *       (floating_network_id → external-network / pool name)
 *   - neutron GET /v2.0/routers                           → ONE-SHOT id→name map
 *       (router_id → router name)
 *   - neutron GET /v2.0/qos/policies                      → ONE-SHOT id→name map
 *       (qos_policy_id → policy name; best-effort, only with the qos-fip ext)
 *   - nova    GET /servers                                → ONE-SHOT id→name map
 *       (port device_id → instance name + the /servers/{id} link), read through
 *       the shared server directory
 *   - neutron GET /v2.0/ports                             → FALLBACK only, used to
 *       resolve port_id → device_id/fixed_ips when the cloud lacks the
 *       `fip-port-details` extension (preferred when present, no ports read then).
 * Every name-resolution map is built ONCE and reused across all rows.
 *
 * Scoping: the query key includes the active project + region (shared `useScope`)
 * so switching project / region re-keys and re-fetches the rows and the count.
 * Admin: Neutron policy already returns ALL projects' FIPs for an admin token and
 * only the caller's project for a member — so no `all_tenants` flag is needed; the
 * admin Project column simply renders `project_id` resolved to a name.
 */

import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import * as neutron from "@/lib/openstack/neutron";
import { getSession } from "@/lib/auth";
import { useScope } from "@/hooks/use-overview";
import { formatDateTime } from "@/lib/format";
import type {
  AssociableTarget,
} from "@/app/[type]/_components/AssociateFloatingIpDialog";
import type { FloatingIpRow } from "@/app/[type]/_components/floating-ip-config";
import {
  buildAssociableTargets,
  toFipForwardingSummary,
  hasNeutronExtension,
  hasQosFipExtension,
  idNameMap,
  isComputeOwner,
  type TakenFixedIpsByPort,
} from "@/app/[type]/_components/_lib/fip-logic";
import { fetchServerDirectory } from "@/lib/server-directory";
import { qk, STALE } from "@/lib/query-keys";
import { autoRefetch } from "@/lib/transition-refetch";

// Re-exported from the pure logic module (single source, render-free) so import
// sites and tests can pull them from either location.
export { idNameMap, isComputeOwner };

/* --------------------------------- helpers -------------------------------- */

/** Format an ISO timestamp as the list's "12 Jun 2026, 14:05" — date AND
 *  time, like every other timestamp shown as data. */
export function fmtFipDate(iso?: string | null): string {
  return formatDateTime(iso);
}

/* --------------------------------- mapping -------------------------------- */

/** The per-row name-resolution context built once from the batched reads. */
export interface FipResolveContext {
  extNetNameById: Record<string, string>;
  routerNameById: Record<string, string>;
  qosNameById: Record<string, string>;
  serverNameById: Record<string, string>;
  /** port_id → its device (owner + device_id) — fallback when no port_details. */
  portById: Record<string, neutron.Port>;
  /** project_id → name (admin Project column). */
  projectNameById: Record<string, string>;
}

/**
 * Project a Neutron floating IP onto the list `FloatingIpRow`, resolving every id
 * to a friendly name via the one-shot maps in `ctx` (never a per-row fetch). The
 * "Associated with" cell is NAME-ONLY and links to the REAL instance detail route
 * (`/servers/{instanceId}`); the link is set only when the bound port belongs to a
 * compute instance we can name — router-interface / VIP ports resolve to a
 * non-linked label, free FIPs to `null`. Pure.
 */
export function toFloatingIpRow(
  fip: neutron.FloatingIp,
  ctx: FipResolveContext,
  /** `expose-port-forwarding-in-fip` is enabled — see `FloatingIpRow.forwardingsKnown`. */
  forwardingsKnown: boolean,
): FloatingIpRow {
  const forwarding = toFipForwardingSummary(fip.port_forwardings);

  let assoc: FloatingIpRow["assoc"] = null;
  if (fip.port_id) {
    // Prefer the inlined fip-port-details; else the fallback ports map.
    const pd = fip.port_details ?? undefined;
    const port = ctx.portById[fip.port_id];
    const deviceId = pd?.device_id ?? port?.device_id ?? null;
    const deviceOwner = pd?.device_owner ?? port?.device_owner ?? null;
    const fixedIp =
      fip.fixed_ip_address?.trim() ||
      pd?.fixed_ips?.[0]?.ip_address ||
      port?.fixed_ips?.[0]?.ip_address ||
      "";

    if (deviceId && isComputeOwner(deviceOwner) && ctx.serverNameById[deviceId]) {
      assoc = { name: ctx.serverNameById[deviceId], instanceId: deviceId, fixedIp };
    } else {
      // Router interface / VIP / unknown — name it without a /servers link.
      const name =
        pd?.name?.trim() ||
        port?.name?.trim() ||
        (deviceOwner ? deviceOwner : fip.port_id);
      assoc = { name, instanceId: null, fixedIp };
    }
  }

  return {
    id: fip.id,
    ip: fip.floating_ip_address,
    status: fip.status,
    port_id: fip.port_id,
    // Both read the SAME projection, so the predicate the gates use and the
    // words the cell shows can never disagree about one address.
    forwardsPorts: forwarding.count > 0,
    forwarding,
    forwardingsKnown,
    assoc,
    description: fip.description?.trim() || "",
    qos: fip.qos_policy_id
      ? ctx.qosNameById[fip.qos_policy_id] ?? fip.qos_policy_id
      : null,
    router: fip.router_id
      ? ctx.routerNameById[fip.router_id] ?? fip.router_id
      : null,
    routerId: fip.router_id ?? null,
    extNet: ctx.extNetNameById[fip.floating_network_id] ?? fip.floating_network_id,
    created: fmtFipDate(fip.created_at),
    project: fip.project_id
      ? { name: ctx.projectNameById[fip.project_id] ?? fip.project_id, id: fip.project_id }
      : undefined,
  };
}

/* --------------------------------- result --------------------------------- */

interface FloatingIpListData {
  fips: neutron.FloatingIp[];
  ctx: FipResolveContext;
}

export interface UseFloatingIpListResult {
  rows: FloatingIpRow[];
  /** Raw FIPs — feeds the associable-targets picker (associated-port exclusion). */
  fips: neutron.FloatingIp[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
  dataUpdatedAt: number;
}

/* ---------------------------------- hook ---------------------------------- */

/**
 * Drives the Floating IPs list. Returns mapped `FloatingIpRow[]` plus the raw FIP
 * list (for picker exclusion), loading/error flags, and a `refetch` for the
 * toolbar Refresh button + the error-state retry. One batched round-trip; every
 * name map is best-effort so a failed lookup degrades to the raw id rather than
 * blanking the list.
 */
export function useFloatingIpList(
  autoRefreshMs: number | null = null,
): UseFloatingIpListResult {
  const { projectId, region } = useScope();
  const queryClient = useQueryClient();
  const forwardingsKnown = useInlinedPortForwardingCapability();

  const query = useQuery({
    queryKey: qk.floatingIps.list(projectId, region),
    enabled: projectId != null,
    refetchOnMount: "always",
    refetchInterval: autoRefetch(autoRefreshMs),
    queryFn: async (): Promise<FloatingIpListData> => {
      const [fipsRes, extNetsRes, routersRes, qosRes, serversRes, portsRes] =
        await Promise.all([
          neutron.listFloatingIps(),
          neutron.listExternalNetworks().catch(() => ({ networks: [] })),
          neutron.listRouters().catch(() => ({ routers: [] })),
          neutron.listQosPolicies().catch(() => ({ policies: [] })),
          fetchServerDirectory(queryClient, { projectId, region }).catch(() => ({ servers: [] })),
          neutron.listPorts().catch(() => ({ ports: [] })),
        ]);

      const portById: Record<string, neutron.Port> = {};
      for (const p of portsRes.ports ?? []) portById[p.id] = p;

      const session = getSession();
      const projectNameById: Record<string, string> = {};
      for (const proj of session?.projects ?? []) {
        projectNameById[proj.id] = proj.name?.trim() || proj.id;
      }

      const ctx: FipResolveContext = {
        extNetNameById: idNameMap(extNetsRes.networks),
        routerNameById: idNameMap(routersRes.routers),
        qosNameById: idNameMap(qosRes.policies),
        serverNameById: idNameMap(serversRes.servers),
        portById,
        projectNameById,
      };
      return { fips: fipsRes.floatingips, ctx };
    },
  });

  const rows = useMemo(() => {
    const data = query.data;
    if (!data) return [] as FloatingIpRow[];
    return data.fips.map((f) => toFloatingIpRow(f, data.ctx, forwardingsKnown));
  }, [query.data, forwardingsKnown]);

  return {
    rows,
    fips: query.data?.fips ?? [],
    isLoading: query.isLoading || (projectId != null && query.isPending),
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
    dataUpdatedAt: query.dataUpdatedAt,
  };
}

/* ----------------------------- qos-fip capability ------------------------- */

/**
 * Detect the `qos-fip` Neutron extension at load (`GET /v2.0/extensions`). Drives
 * the QoS column + the Edit QoS field. Defaults to OFF until confirmed and on any
 * read failure — the already-built conditional then HIDES both surfaces (never a
 * disabled control). Cached for the session (extensions don't change at runtime).
 */
export function useQosFipCapability(): boolean {
  const query = useNeutronExtensionsQuery();
  return useMemo(
    () => hasQosFipExtension(query.data?.extensions),
    [query.data],
  );
}

/**
 * The `GET /v2.0/extensions` probe itself, shared by every floating-IP
 * capability gate. Same query key, same `staleTime: Infinity` — so the QoS gate
 * and the port-forwarding gate read ONE cached response per region rather than
 * issuing a request each.
 */
function useNeutronExtensionsQuery() {
  const { region } = useScope();
  return useQuery({
    queryKey: qk.floatingIps.qosFip(region),
    queryFn: () => neutron.listExtensions(),
    staleTime: Infinity,
  });
}

/**
 * Detect `floating-ip-port-forwarding`. Drives the detail page's Port
 * forwardings section: absent → the section is not rendered at all (the whole
 * sub-collection 404s on such a cloud), never an empty or disabled one.
 */
export function useFipPortForwardingCapability(): boolean {
  const query = useNeutronExtensionsQuery();
  return useMemo(
    () => hasNeutronExtension(query.data?.extensions, "floating-ip-port-forwarding"),
    [query.data],
  );
}

/**
 * Detect `expose-port-forwarding-in-fip` — the extension that INLINES the
 * `port_forwardings` array on each floating IP. Distinct from
 * `useFipPortForwardingCapability` above, which probes
 * `floating-ip-port-forwarding`, the extension that SERVES the forwardings:
 * a cloud can serve them without inlining them, and the dependency runs that
 * way only.
 *
 * The list has no second read to fall back on — settling it authoritatively is
 * one `GET /floatingips/{id}/port_forwardings` per row — so this drives what
 * the "Associated with" cell is entitled to claim, not the predicate itself. A
 * non-empty array always means the address is in use; an absent one means
 * nothing unless this is true. Resolves from the SAME cached extensions query
 * as the QoS gate, so it costs no request.
 */
export function useInlinedPortForwardingCapability(): boolean {
  const query = useNeutronExtensionsQuery();
  return useMemo(
    () => hasNeutronExtension(query.data?.extensions, "expose-port-forwarding-in-fip"),
    [query.data],
  );
}

/**
 * Detect `floating-ip-port-forwarding-port-ranges`. It decides two things about
 * the Forward-port form, not one: whether the Mapping control offering a port
 * RANGE is rendered at all, and — because the extension is what gives the
 * singular `external_port` / `internal_port` a server-side default — whether
 * those singular attributes are optional or MANDATORY on a create. The form
 * always sends one form per side, so the second half costs nothing; the first is
 * a hidden field, never a disabled one.
 */
export function useFipPortRangeCapability(): boolean {
  const query = useNeutronExtensionsQuery();
  return useMemo(
    () => hasNeutronExtension(query.data?.extensions, "floating-ip-port-forwarding-port-ranges"),
    [query.data],
  );
}

/**
 * Detect `floating-ip-port-forwarding-description`. Without it a forwarding has
 * no `description` attribute at all and Neutron answers 400 on a body carrying
 * one, so the field is hidden and the key omitted rather than sent hopefully.
 */
export function useFipPortForwardingDescriptionCapability(): boolean {
  const query = useNeutronExtensionsQuery();
  return useMemo(
    () => hasNeutronExtension(query.data?.extensions, "floating-ip-port-forwarding-description"),
    [query.data],
  );
}

/* ------------------------------- picker hooks ----------------------------- */

/**
 * External-network picker for the Allocate dialog: the names (the dialog renders
 * the single-network collapse from this list) plus the name→id map the allocate
 * mutation resolves the `floating_network_id` from. Direct Neutron read.
 */
export function useExternalNetworkPicker(): {
  names: string[];
  idByName: Record<string, string>;
  isLoading: boolean;
  isError: boolean;
} {
  const { projectId, region } = useScope();
  const query = useQuery({
    queryKey: qk.floatingIps.externalNetworks(projectId, region),
    queryFn: () => neutron.listExternalNetworks(),
    enabled: projectId != null,
    staleTime: STALE.medium,
  });
  const { names, idByName } = useMemo(() => {
    const idByName: Record<string, string> = {};
    const names: string[] = [];
    for (const n of query.data?.networks ?? []) {
      const label = n.name?.trim() || n.id;
      names.push(label);
      idByName[label] = n.id;
    }
    return { names, idByName };
  }, [query.data]);
  return { names, idByName, isLoading: query.isLoading, isError: query.isError };
}

/**
 * QoS-policy picker for the Edit dialog: policy names + the name→id map the edit
 * mutation resolves `qos_policy_id` from. Only fetched when the `qos-fip`
 * extension is present (the Edit field is hidden otherwise). Direct Neutron read.
 */
export function useQosPolicyPicker(enabled: boolean): {
  names: string[];
  idByName: Record<string, string>;
  isLoading: boolean;
  isError: boolean;
} {
  const { projectId, region } = useScope();
  const on = enabled && projectId != null;
  const query = useQuery({
    queryKey: qk.floatingIps.qosPolicies(projectId, region),
    queryFn: () => neutron.listQosPolicies(),
    enabled: on,
    staleTime: STALE.medium,
  });
  const { names, idByName } = useMemo(() => {
    const idByName: Record<string, string> = {};
    const names: string[] = [];
    for (const p of query.data?.policies ?? []) {
      const label = p.name?.trim() || p.id;
      names.push(label);
      idByName[label] = p.id;
    }
    return { names, idByName };
  }, [query.data]);
  return { names, idByName, isLoading: query.isLoading, isError: query.isError };
}

/**
 * Associable-target picker for the Associate dialog. Builds two lists from ONE
 * batched read of Nova servers + Neutron compute ports:
 *   - `instances`: compute ports (`device_owner` starts `compute:`) joined to the
 *     owning server's name. `value` is the PORT id (what the PUT binds), `fixedIps`
 *     are the port's fixed IPs (drives the conditional Fixed-IP select).
 *   - `ports`: the remaining ports that carry a fixed IP (router interfaces / VIPs).
 * Each target's fixed IPs are marked taken per (port_id, fixed_ip_address) —
 * Neutron's actual uniqueness constraint — via `takenFixedIpsByPort` (the
 * caller builds it from the already-loaded FIP list with
 * `buildTakenFixedIpsByPort`; no extra fetch). A target is excluded entirely
 * only when EVERY fixed IP is taken; a partially-free port stays selectable
 * with the taken IPs disabled in the Fixed IP picker. Direct reads; scoped by
 * project + region.
 */
export function useAssociableTargets(
  takenFixedIpsByPort: TakenFixedIpsByPort,
  /**
   * Opt out of the read entirely. The list keeps the default — its Associate
   * action is reachable from any row, so the picker is warmed on load. A DETAIL
   * page passes the one address's own eligibility, so an already-attached
   * floating IP costs neither the Nova servers read nor the Neutron ports read.
   */
  enabled = true,
): {
  instances: AssociableTarget[];
  ports: AssociableTarget[];
  isLoading: boolean;
  isError: boolean;
} {
  const { projectId, region } = useScope();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: qk.floatingIps.associable(projectId, region),
    enabled: enabled && projectId != null,
    staleTime: STALE.short,
    queryFn: async () => {
      const [serversRes, portsRes] = await Promise.all([
        fetchServerDirectory(queryClient, { projectId, region }).catch(() => ({ servers: [] })),
        neutron.listPorts().catch(() => ({ ports: [] })),
      ]);
      return { servers: serversRes.servers, ports: portsRes.ports };
    },
  });

  const { instances, ports } = useMemo(
    () => buildAssociableTargets(query.data?.servers, query.data?.ports, takenFixedIpsByPort),
    [query.data, takenFixedIpsByPort],
  );

  return { instances, ports, isLoading: query.isLoading, isError: query.isError };
}
