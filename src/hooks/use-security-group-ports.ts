"use client";

/**
 * use-security-group-ports.ts — the Associated Ports surface on the Security Group
 * detail page. A SEPARATE, INDEPENDENT TanStack query (not part of the primary
 * group read) so its loading / empty / error state is isolated: a failure here
 * NEVER breaks the rules table above it.
 *
 * Transport (direct OpenStack via the proxy + X-Auth-Token):
 *   - neutron GET /v2.0/ports?security_groups={id} → the ports referencing this
 *       group (PRIMARY for this surface)
 *   - each port's SOURCE is resolved from device_owner / device_id:
 *       compute:*            → nova   GET /servers (the shared server
 *                              directory; GET /servers/{device_id} only for
 *                              an instance it does not hold) → instance name,
 *                              deep-link /servers/{device_id}
 *       network:router_*     → neutron GET /v2.0/routers/{device_id} → router name,
 *                              deep-link /routers/{device_id}
 *       *loadbalancer* / Octavia → load-balancer label,
 *                              deep-link /load-balancers/{device_id}
 *   Lookups are deduped and best-effort (a failed name lookup falls back to the
 *   id and keeps the deep-link — it never fails the whole surface).
 */

import { useQuery, useQueryClient } from "@tanstack/react-query";

import * as neutron from "@/lib/openstack/neutron";
import { useScope } from "@/hooks/use-overview";
import { type AssociatedPort } from "@/app/[type]/[id]/_components/security-groups-detail-view";
import { qk } from "@/lib/query-keys";
import { resolveServerNames } from "@/lib/server-directory";

export type AssocPhase = "loading" | "ready" | "empty" | "error";

type SourceType = AssociatedPort["source"]["type"];

/**
 * Classify a port's referencing source from its Neutron `device_owner`. Pure —
 * exported for unit tests.
 *   - `compute:*`                              → instance
 *   - `network:router_*` / ha_router / snat    → router
 *   - contains "loadbalancer" / `Octavia`      → loadbalancer
 *   - anything else                            → other
 */
export function classifyPortSource(deviceOwner: string | null | undefined): SourceType {
  const o = (deviceOwner ?? "").trim().toLowerCase();
  if (o.startsWith("compute:")) return "instance";
  if (o.startsWith("network:router") || o === "network:ha_router_replicated_interface") {
    return "router";
  }
  if (o.includes("loadbalancer") || o === "octavia") return "loadbalancer";
  return "other";
}

/** The deep-link for a resolved source, or null for an unlinkable `other`. Pure. */
export function sourceHref(type: SourceType, deviceId: string): string | null {
  if (!deviceId) return null;
  switch (type) {
    case "instance":
      return `/servers/${deviceId}`;
    case "router":
      return `/routers/${deviceId}`;
    case "loadbalancer":
      return `/load-balancers/${deviceId}`;
    default:
      return null;
  }
}

interface ResolvedNames {
  servers: Record<string, string>;
  routers: Record<string, string>;
}

/** Build the AssociatedPort view rows from ports + resolved name maps. Pure. */
export function toAssociatedPorts(
  ports: neutron.Port[],
  names: ResolvedNames,
): AssociatedPort[] {
  return ports.map((p) => {
    const type = classifyPortSource(p.device_owner);
    const deviceId = p.device_id ?? "";
    let name: string;
    if (type === "instance") name = names.servers[deviceId] || deviceId || "Instance";
    else if (type === "router") name = names.routers[deviceId] || deviceId || "Router";
    else if (type === "loadbalancer") name = p.name?.trim() || deviceId || "Load balancer";
    // `other`: never surface the raw device_owner as visible copy — it rides in
    // the cell title via `ownerRaw` instead (docs/UI-CONVENTIONS.md, "Copy,
    // casing and terminology").
    else name = p.name?.trim() || deviceId || "—";
    const ownerRaw = type === "other" ? (p.device_owner ?? "").trim() || undefined : undefined;
    return {
      name: p.name ?? "",
      id: p.id,
      source: { type, name, href: sourceHref(type, deviceId), ownerRaw },
    };
  });
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseSecurityGroupPortsResult {
  phase: AssocPhase;
  ports: AssociatedPort[];
  /** Re-run the ports read (the section's own Retry). */
  retry: () => void;
}

/**
 * Lazy, independent Associated-Ports query. `enabled` defers the read (e.g. until
 * the section is in view). Resolves each port's source name via the server
 * directory and deduped Neutron router lookups; failures degrade to the id while keeping the deep-link.
 */
export function useSecurityGroupPorts(
  id: string,
  enabled = true,
): UseSecurityGroupPortsResult {
  const { projectId, region } = useScope();
  const queryClient = useQueryClient();
  const on = enabled && projectId != null && Boolean(id);

  const query = useQuery({
    queryKey: qk.securityGroupPorts.detail(projectId, region, id),
    enabled: on,
    queryFn: async (): Promise<AssociatedPort[]> => {
      const { ports } = await neutron.listPorts({ security_groups: id });
      if (!ports.length) return [];

      // Dedupe the source lookups by device id, per source type.
      const serverIds = new Set<string>();
      const routerIds = new Set<string>();
      for (const p of ports) {
        const type = classifyPortSource(p.device_owner);
        const did = p.device_id?.trim();
        if (!did) continue;
        if (type === "instance") serverIds.add(did);
        else if (type === "router") routerIds.add(did);
      }

      const routers: Record<string, string> = {};
      const [servers] = await Promise.all([
        // The server directory, with a per-id read only for an instance it does
        // not hold; an unresolved one falls back to the id, keeps the deep-link.
        resolveServerNames(queryClient, { projectId, region }, serverIds),
        ...Array.from(routerIds).map((rid) =>
          neutron
            .getRouter(rid)
            .then((r) => {
              routers[rid] = r.router.name?.trim() || rid;
            })
            .catch(() => {
              /* best-effort */
            }),
        ),
      ]);

      return toAssociatedPorts(ports, { servers, routers });
    },
  });

  const phase: AssocPhase = !on || query.isLoading || query.isPending
    ? "loading"
    : query.isError
      ? "error"
      : (query.data?.length ?? 0) === 0
        ? "empty"
        : "ready";

  return {
    phase,
    ports: query.data ?? [],
    retry: () => {
      void query.refetch();
    },
  };
}
