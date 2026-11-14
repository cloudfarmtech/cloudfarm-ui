"use client";

/**
 * use-ports.ts — TanStack Query hook backing the Ports list screen (`/ports`).
 * All server state flows through TanStack Query (CONTRIBUTING.md, "API and
 * transport"); the component never calls `fetch` directly.
 *
 * Transport (direct OpenStack via the proxy + X-Auth-Token — mirrors
 * `use-networks.ts`):
 *   - neutron GET /v2.0/ports    → all project-visible ports (every status)      [PRIMARY]
 *   - neutron GET /v2.0/networks → resolve each port's network name by id join   [best-effort]
 *   - neutron GET /v2.0/routers  → resolve the router name for a router-owned   [best-effort]
 *       port by id join. ONE batched read, never a per-router fan-out — the same
 *       shape `use-network-detail.ts` uses for the same join.
 *   - nova    GET /servers       → resolve the instance name for an instance-    [best-effort]
 *       attached port (`isInstanceOwner`) from the shared server directory;
 *       GET /servers/{id} only for an instance the directory does not hold
 *       (another project's instance, visible to an admin token).
 *
 * Failure isolation: ONLY the ports read drives `isLoading`/`isError`. The
 * network-, router- and server-name joins are best-effort — a failure there
 * leaves the name undefined and the column falls back to the resource's short
 * id; it NEVER fails the whole surface.
 *
 * Auto-refresh: the list component owns the user-selected fixed cadence (its own
 * interval calls `refetch`). This hook adds the always-on TRANSITION POLL — while
 * any port is BUILD (provisioning) it refetches every 5 s until everything
 * settles, independent of the toolbar setting (mirrors `use-networks.ts`).
 *
 * Scoping: the query keys include the active project + region (shared `useScope`)
 * so switching project/region re-keys and re-fetches.
 */

import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import * as neutron from "@/lib/openstack/neutron";
import { useScope } from "@/hooks/use-overview";
import { isInstanceOwner, type PortRow } from "@/app/[type]/_components/_lib/port-model";
import { qk } from "@/lib/query-keys";
import { resolveServerNames } from "@/lib/server-directory";
import { transitionRefetch } from "@/lib/transition-refetch";

/* -------------------------------- constants ------------------------------- */

export const PORT_POLL_INTERVAL_MS = 5_000;

/* -------------------------------- mapping --------------------------------- */

/** Resolved names joined onto a port before it becomes a row. Both optional —
 *  an unresolved name simply drops through to the id fallback in the cell. */
export interface PortRowNames {
  networkName?: string;
  serverName?: string;
  routerName?: string;
}

/**
 * Project a raw Neutron port onto the list `PortRow`. Pure — the network name
 * and (for `compute:nova` ports) the server name are joined by the hook and
 * passed in. The raw `name` is preserved verbatim (may be empty — the name cell
 * owns the short-id fallback). `device_owner`/`device_id` ride through raw for
 * the attachment translation + gate; they are NEVER rendered directly.
 */
export function toPortRow(port: neutron.Port, names: PortRowNames = {}): PortRow {
  return {
    id: port.id,
    name: port.name ?? "",
    networkId: port.network_id,
    networkName: names.networkName,
    fixedIps: (port.fixed_ips ?? []).map((f) => ({
      ip: f.ip_address,
      subnetId: f.subnet_id,
    })),
    status: port.status,
    adminStateUp: port.admin_state_up,
    macAddress: port.mac_address,
    deviceOwner: port.device_owner ?? "",
    deviceId: port.device_id ?? "",
    serverName: names.serverName,
    routerName: names.routerName,
    securityGroups: port.security_groups ?? [],
    portSecurityEnabled: port.port_security_enabled ?? false,
    vnicType: port["binding:vnic_type"],
    projectId: port.project_id ?? port.tenant_id,
    tags: port.tags ?? [],
    description: port.description ?? undefined,
    createdAt: port.created_at,
    updatedAt: port.updated_at,
  };
}

/* --------------------------------- result --------------------------------- */

/** The ports query payload: the raw ports plus the resolved server-name map. */
interface PortsData {
  ports: neutron.Port[];
  serverNames: Record<string, string>;
}

export interface UsePortListResult {
  rows: PortRow[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
  dataUpdatedAt: number;
}

/** True when any port is mid-provision (BUILD) — drives the transition poll. */
export function anyPortTransitioning(ports: neutron.Port[] | undefined): boolean {
  return !!ports && ports.some((p) => p.status === "BUILD");
}

/* ---------------------------------- hook ---------------------------------- */

/**
 * Drives the Ports list. Returns mapped `PortRow[]` plus loading/error flags and
 * a `refetch` for the toolbar Refresh button and the error-state retry. The
 * transition poll is always on (5 s while any port is provisioning).
 */
export function usePortList(autoRefreshMs: number | null = null): UsePortListResult {
  const { projectId, region } = useScope();
  const queryClient = useQueryClient();

  // PRIMARY read — ports + the instance-port server-name resolution.
  // This query alone owns the surface's loading/error state.
  const portsQuery = useQuery({
    queryKey: qk.ports.list(projectId, region),
    enabled: projectId != null,
    refetchOnMount: "always",
    refetchInterval: transitionRefetch(
      (data: PortsData | undefined) => anyPortTransitioning(data?.ports),
      PORT_POLL_INTERVAL_MS,
      autoRefreshMs,
    ),
    queryFn: async (): Promise<PortsData> => {
      const { ports } = await neutron.listPorts();

      // Collect the instance device ids. The predicate is
      // `isInstanceOwner`, NOT `=== "compute:nova"`: Nova sets
      // `compute:<availability_zone>` on some clouds, so an equality test would
      // skip those instance ports and the Attachment column would name them by a
      // bare id instead of the instance.
      const serverIds = new Set<string>();
      for (const p of ports) {
        if (isInstanceOwner(p.device_owner)) {
          const did = p.device_id?.trim();
          if (did) serverIds.add(did);
        }
      }

      // Named from the server directory, with a per-id read only for an
      // instance it does not hold; an unresolved one falls back to the id /
      // "an instance" label.
      const serverNames = await resolveServerNames(queryClient, { projectId, region }, serverIds);

      return { ports, serverNames };
    },
  });

  // BEST-EFFORT read — the network-name join. A failure here must NOT fail the
  // ports surface (the Network column falls back to the short id), so this is a
  // separate query and never feeds `isLoading`/`isError`.
  const networksQuery = useQuery({
    queryKey: qk.ports.networks(projectId, region),
    enabled: projectId != null,
    queryFn: async (): Promise<Record<string, string>> => {
      const { networks } = await neutron.listNetworks();
      const map: Record<string, string> = {};
      for (const n of networks) map[n.id] = n.name?.trim() || n.id;
      return map;
    },
  });

  // BEST-EFFORT read — the router-name join, on the same contract as the
  // networks read above: its own query, never `isLoading`/`isError`. One batched
  // `GET /v2.0/routers` rather than a `getRouter(id)` per row, so a project with
  // many router interfaces still costs one call.
  const routersQuery = useQuery({
    queryKey: qk.ports.routers(projectId, region),
    enabled: projectId != null,
    queryFn: async (): Promise<Record<string, string>> => {
      const { routers } = await neutron.listRouters();
      const map: Record<string, string> = {};
      for (const r of routers) {
        const name = r.name?.trim();
        if (name) map[r.id] = name;
      }
      return map;
    },
  });

  const rows = useMemo(() => {
    const data = portsQuery.data;
    if (!data) return [] as PortRow[];
    const netNames = networksQuery.data ?? {};
    const routerNames = routersQuery.data ?? {};
    return data.ports.map((p) => {
      const did = p.device_id?.trim();
      return toPortRow(p, {
        networkName: netNames[p.network_id],
        serverName: did ? data.serverNames[did] : undefined,
        // Keyed by device id for EVERY port — `attachmentOf` decides which ones
        // are router-attached, and a non-router device id simply misses the map.
        routerName: did ? routerNames[did] : undefined,
      });
    });
  }, [portsQuery.data, networksQuery.data, routersQuery.data]);

  return {
    rows,
    isLoading: portsQuery.isLoading || (projectId != null && portsQuery.isPending),
    isError: portsQuery.isError,
    refetch: () => {
      void portsQuery.refetch();
      void networksQuery.refetch();
      void routersQuery.refetch();
    },
    dataUpdatedAt: portsQuery.dataUpdatedAt,
  };
}
