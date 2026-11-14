"use client";

/**
 * use-floating-ip-detail.ts — TanStack Query hooks backing the Floating IP
 * (Neutron) detail screen (`/floating-ips/[id]`).
 *
 * Transport (direct-Neutron contract): every read goes DIRECT to the OpenStack
 * services via the proxy + X-Auth-Token. There is no skyline endpoint for
 * floating IPs.
 *
 *   - neutron GET /v2.0/floatingips/{id}              → the FIP (PRIMARY read)
 *   - neutron GET /v2.0/networks/{id}                 → external-network name
 *   - neutron GET /v2.0/routers/{id}                  → router name
 *   - neutron GET /v2.0/qos/policies/{id}             → QoS policy name
 *   - neutron GET /v2.0/ports/{id}                    → the bound port, only when
 *       the cloud lacks `fip-port-details` (otherwise it is already inlined)
 *   - nova    GET /servers/{device_id}                → attached instance name
 *
 * SINGLE-OBJECT reads, deliberately. "One collection read, never one per row"
 * (see `getQosPolicy` in `src/lib/openstack/neutron.ts`) is a LIST-surface rule about an N+1 across rows;
 * this screen has exactly one row, and pulling four collections to name four
 * ids would be the more expensive shape.
 *
 * The PRIMARY read drives the page state (loading / not-found(404) / error /
 * ready). Every name join is best-effort (`Promise.allSettled`) — a failure
 * falls the name back to its id and never blanks the page. `port_details`
 * removes the ports read but NOT the Nova one: it carries `device_id`, never a
 * server name.
 *
 * Port forwardings are their own query, so the section owns its loading, error
 * and retry state instead of holding up the page (CONTRIBUTING.md, "Required
 * states").
 */

import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import type { PanelState } from "@/lib/async-state";
import * as neutron from "@/lib/openstack/neutron";
import * as nova from "@/lib/openstack/nova";
import { useScope } from "@/hooks/use-overview";
import { fetchServerDirectory } from "@/lib/server-directory";
import { qk, STALE } from "@/lib/query-keys";
import {
  buildTakenFixedIpsByPort,
  isComputeOwner,
  type TakenFixedIpsByPort,
} from "@/app/[type]/_components/_lib/fip-logic";
import {
  assembleFloatingIpView,
  toPortForwardingRow,
  type FipDetailReads,
  type FipPortForwardingRow,
  type FloatingIpDetailView,
  type PageState,
} from "@/app/[type]/[id]/_components/floating-ips-detail-view";
import {
  buildPfCandidates,
  type PfCandidate,
} from "@/app/[type]/[id]/_components/port-forwarding-form";

export type { PageState };

/* ------------------------------- primary read ------------------------------ */

interface QueryData {
  notFound?: true;
  reads?: FipDetailReads;
}

/** Settle a promise to `undefined` rather than letting a name join fail a page. */
async function settle<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p;
  } catch {
    return undefined;
  }
}

export interface UseFloatingIpDetailResult {
  view: FloatingIpDetailView | null;
  pageState: PageState;
  refetch: () => void;
}

export function useFloatingIpDetail(id: string): UseFloatingIpDetailResult {
  const { projectId, region } = useScope();
  const enabled = projectId != null && Boolean(id);

  const query = useQuery({
    queryKey: qk.floatingIpDetail.detail(projectId, region, id),
    enabled,
    refetchOnMount: "always",
    queryFn: async (): Promise<QueryData> => {
      let fip: neutron.FloatingIp;
      try {
        fip = (await neutron.getFloatingIp(id)).floatingip;
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return { notFound: true };
        throw err;
      }

      // The bound port: inlined by `fip-port-details` on most clouds, otherwise
      // read once. Either way it is only a source of `device_id` and a name.
      const inlined = fip.port_details ?? undefined;
      const port =
        fip.port_id && !inlined
          ? (await settle(neutron.getPort(fip.port_id)))?.port
          : undefined;
      const deviceId = (inlined?.device_id ?? port?.device_id ?? "").trim();
      const deviceOwner = inlined?.device_owner ?? port?.device_owner;

      const [extNetRes, routerRes, qosRes, serverRes] = await Promise.all([
        settle(neutron.getNetwork(fip.floating_network_id)),
        fip.router_id ? settle(neutron.getRouter(fip.router_id)) : undefined,
        fip.qos_policy_id ? settle(neutron.getQosPolicy(fip.qos_policy_id)) : undefined,
        deviceId && isComputeOwner(deviceOwner)
          ? settle(nova.getServer(deviceId))
          : undefined,
      ]);

      return {
        reads: {
          fip,
          deviceId,
          deviceOwner,
          extNetName: extNetRes?.network.name ?? undefined,
          routerName: routerRes?.router.name ?? undefined,
          qosName: qosRes?.policy.name ?? undefined,
          instanceName: serverRes?.server.name ?? undefined,
          portName: inlined?.name ?? port?.name ?? undefined,
        },
      };
    },
  });

  const view = useMemo(
    () => (query.data?.reads ? assembleFloatingIpView(query.data.reads) : null),
    [query.data],
  );

  const pageState: PageState = !enabled
    ? "loading"
    : query.isLoading || query.isPending
      ? "loading"
      : query.isSuccess && query.data?.notFound === true
        ? "not-found"
        : query.isError
          ? "error"
          : "ready";

  return {
    view,
    pageState,
    refetch: () => {
      void query.refetch();
    },
  };
}

/* --------------------------- associate prerequisites ---------------------- */

/**
 * The per-port taken-fixed-IP map the Associate picker needs, from ONE
 * `GET /v2.0/floatingips`. Neutron's uniqueness constraint is on the
 * (port_id, fixed_ip_address) pair, so a target's already-bound addresses stay
 * visible but disabled rather than the whole target disappearing.
 *
 * Its OWN query key, deliberately — NOT `qk.floatingIps.list`. That key is
 * already owned by `useFloatingIpList`, whose queryFn returns the much richer
 * `{ fips, ctx }` shape; a second observer with a different queryFn on the same
 * key would overwrite the cache entry on refetch and leave the list reading
 * `data.fips` off an object that no longer has it. One key, one shape.
 *
 * `enabled` is the address's own eligibility — an attached floating IP can
 * never open the Associate dialog, so it never issues this read.
 */
export function useFloatingIpTakenFixedIps(enabled: boolean): TakenFixedIpsByPort {
  const { projectId, region } = useScope();
  const query = useQuery({
    queryKey: qk.floatingIpDetail.takenFixedIps(projectId, region),
    enabled: enabled && projectId != null,
    queryFn: () => neutron.listFloatingIps(),
  });
  return useMemo(
    () => buildTakenFixedIpsByPort(query.data?.floatingips ?? []),
    [query.data],
  );
}

/* ----------------------------- port forwardings ---------------------------- */

export interface UseFipPortForwardingsResult {
  rows: FipPortForwardingRow[];
  state: "loading" | "error" | "ready";
  refetch: () => void;
}

/**
 * The floating IP's port forwardings, read from the authoritative
 * sub-collection. The caller passes `enabled: false` when the
 * `floating-ip-port-forwarding` extension is absent — the whole sub-collection
 * 404s on such a cloud, and the section is not rendered at all.
 */
export function useFipPortForwardings(
  id: string,
  enabled: boolean,
): UseFipPortForwardingsResult {
  const { projectId, region } = useScope();
  const on = enabled && projectId != null && Boolean(id);

  const query = useQuery({
    queryKey: qk.floatingIpDetail.portForwardings(projectId, region, id),
    enabled: on,
    queryFn: async () => {
      const res = await neutron.listFloatingIpPortForwardings(id);
      return res.port_forwardings ?? [];
    },
  });

  const rows = useMemo(
    () => (query.data ?? []).map(toPortForwardingRow),
    [query.data],
  );

  return {
    rows,
    state: !on || query.isLoading || query.isPending
      ? "loading"
      : query.isError
        ? "error"
        : "ready",
    refetch: () => {
      void query.refetch();
    },
  };
}

/* --------------------------- forwarding candidates ------------------------- */

export interface UseFipForwardingCandidatesResult {
  candidates: PfCandidate[];
  /** `ChoiceList`'s three picker states, so the field owns its own empty and
   *  error presentation instead of the dialog guessing from a boolean. */
  state: PanelState;
  refetch: () => void;
}

/**
 * The instance interfaces a port forwarding on THIS address may target.
 *
 * Five collection reads, batched, issued only while the Forward-port or Edit
 * dialog can actually be opened — never on page load. Each answers one of the
 * picker's rules, and there is no cheaper shape for any of them:
 *   - neutron GET /v2.0/ports      → the candidates themselves (instance-owned),
 *       their IPv4 addresses, AND the router-interface rows that say which router
 *       reaches which network. Neutron's filters are exact-match, so `compute:*`
 *       cannot be pushed down as a query parameter.
 *   - neutron GET /v2.0/routers    → each router's external gateway, to tell a
 *       router that reaches this address's pool from one that does not
 *   - neutron GET /v2.0/networks   → the network name in each option's title
 *   - neutron GET /v2.0/floatingips→ one read answers "already bound" for every
 *       candidate; per-port it would be an N+1
 *   - nova    GET /servers         → the instance name in each option's title
 *
 * Every read is best-effort: a failed join degrades a NAME (an id shows instead),
 * while a failed `/ports` leaves nothing to pick and surfaces as the picker's own
 * error state with a retry. The rules themselves never soften — a candidate whose
 * router cannot be proven is reported closed with the reason, which is what
 * Neutron would have answered.
 */
export function useFipForwardingCandidates(
  externalNetworkId: string,
  enabled: boolean,
): UseFipForwardingCandidatesResult {
  const { projectId, region } = useScope();
  const queryClient = useQueryClient();
  const on = enabled && projectId != null && Boolean(externalNetworkId);

  const query = useQuery({
    queryKey: qk.floatingIpDetail.forwardingCandidates(projectId, region, externalNetworkId),
    enabled: on,
    staleTime: STALE.short,
    queryFn: async () => {
      const [ports, routers, networks, fips, servers] = await Promise.all([
        neutron.listPorts(),
        neutron.listRouters().catch(() => ({ routers: [] })),
        neutron.listNetworks().catch(() => ({ networks: [] })),
        neutron.listFloatingIps().catch(() => ({ floatingips: [] })),
        fetchServerDirectory(queryClient, { projectId, region }).catch(() => ({ servers: [] })),
      ]);
      return {
        ports: ports.ports,
        routers: routers.routers,
        networks: networks.networks,
        floatingIps: fips.floatingips,
        servers: servers.servers,
      };
    },
  });

  const candidates = useMemo(
    () =>
      query.data
        ? buildPfCandidates({
            ports: query.data.ports,
            routers: query.data.routers,
            networks: query.data.networks,
            floatingIps: query.data.floatingIps,
            servers: query.data.servers,
            externalNetworkId,
          })
        : [],
    [query.data, externalNetworkId],
  );

  return {
    candidates,
    state: !on || query.isLoading || query.isPending
      ? "loading"
      : query.isError
        ? "error"
        : candidates.length === 0
          ? "empty"
          : "ready",
    refetch: () => {
      void query.refetch();
    },
  };
}
