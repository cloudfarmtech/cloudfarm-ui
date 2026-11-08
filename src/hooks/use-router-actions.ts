"use client";

/**
 * use-router-actions.ts — the delete runner + EXTENDED delete pre-flight
 * behind the `/routers` list (per-row ⋯ Delete + selection-bar bulk Delete) and
 * the router detail page. Mirrors use-network-actions.
 *
 * Two transports, both via the proxy + X-Auth-Token (no raw fetch in components;
 * everything flows through this hook; CONTRIBUTING.md, "API and transport"):
 *
 *  1. DELETE PRE-FLIGHT (read), run in parallel for each target:
 *     - skyline `GET /extension/ports?device_id={id}` → the router's ports;
 *       filtered client-side to the router_interface owners
 *       (network:router_interface[_distributed], ha_router_replicated_interface).
 *       This is the only skyline read used here (network_name resolves
 *       the interface's network); router_gateway ports are NOT interface blockers.
 *     - neutron `GET /v2.0/floatingips?router_id={id}` → associated floating IPs.
 *     - neutron `GET /v2.0/subnets` → resolve each interface's subnet name + CIDR.
 *     A router is BLOCKED while it has interfaces OR floating IPs (Neutron would
 *     409 `RouterInUse`). The external gateway is INFORMATIONAL (auto-clears on
 *     delete) and never blocks — see `deleteEligibility`.
 *
 *  2. DELETE (write) — DIRECT to Neutron, `DELETE /v2.0/routers/{id}`
 *     (`neutron.deleteRouter`). Neutron has no batch endpoint, so a "bulk" delete
 *     is a client-side fan-out with PARTIAL SUCCESS as a first-class outcome.
 *     Neutron stays the final authority: a router that became in-use between the
 *     pre-flight and the delete surfaces its 409 honestly on the per-target result.
 *
 * The whole delete is wrapped in ONE tracked sonner operation driven through the
 * global operations store (pending → processing → success | partial | error). On
 * any successful delete the `["routers","list"]` query tree is invalidated.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ApiError, apiFetch } from "@/lib/api";
import * as neutron from "@/lib/openstack/neutron";
import { trackBulkOperation, opTitle, bulkTitle, VERBS, type BulkTerminal } from "@/lib/notifications";
import type {
  RouterRow,
  RouterInterface,
  RouterFloatingIp,
} from "@/app/[type]/_components/router-config";
import type { RouterDeleteTarget } from "@/app/[type]/_components/RouterDeleteDialog";
import { qk } from "@/lib/query-keys";
import { runPool } from "@/lib/run-pool";

const DASH = "—";

/* ----------------------------- ext port shape ----------------------------- */

/** The enriched skyline `/extension/ports` row fields the pre-flight consumes. */
interface ExtPort {
  id: string;
  network_name?: string | null;
  network_id?: string | null;
  ipv4?: string[] | null;
  ipv6?: string[] | null;
  device_owner?: string | null;
  device_id?: string | null;
  status?: string | null;
  admin_state_up?: boolean | null;
  origin_data?: {
    network_id?: string | null;
    admin_state_up?: boolean | null;
    fixed_ips?: Array<{ ip_address?: string; subnet_id?: string }> | null;
  } | null;
}

/* -------------------------------- classifiers ----------------------------- */

/**
 * True for a router_interface device_owner (the ports that BLOCK a router delete).
 * Covers the legacy, distributed (DVR) and HA replicated owners. The
 * `network:router_gateway` port is the EXTERNAL GATEWAY — it auto-clears on delete
 * and is NOT an interface blocker. Pure — exported for the logic tests.
 */
export function isRouterInterfaceOwner(deviceOwner: string | null | undefined): boolean {
  const o = (deviceOwner ?? "").trim().toLowerCase();
  return (
    o.startsWith("network:router_interface") ||
    o === "network:ha_router_replicated_interface"
  );
}

/** Primary fixed IP for an ext port (ipv4 first, then ipv6, then raw fixed_ips). */
function primaryIp(p: ExtPort): string {
  const v4 = (p.ipv4 ?? []).find(Boolean);
  if (v4) return v4;
  const v6 = (p.ipv6 ?? []).find(Boolean);
  if (v6) return v6;
  const raw = (p.origin_data?.fixed_ips ?? []).find((f) => f?.ip_address);
  return raw?.ip_address ?? DASH;
}

/** First subnet id referenced by an ext port's fixed IPs (for the subnet join). */
function firstSubnetId(p: ExtPort): string | null {
  return (p.origin_data?.fixed_ips ?? []).find((f) => f?.subnet_id)?.subnet_id ?? null;
}

/**
 * Map a router_interface ext port → the `RouterInterface` the delete dialog +
 * detail Interfaces table render. Subnet name/CIDR are joined from `subnetById`
 * (left as the id / "—" when the subnets read is unavailable — never fabricated).
 * Pure — exported for the logic tests.
 */
export function mapRouterInterface(
  p: ExtPort,
  subnetById: Record<string, { name: string; cidr: string }> = {},
): RouterInterface {
  const subnetId = firstSubnetId(p);
  const subnet = subnetId ? subnetById[subnetId] : undefined;
  const status = (p.status ?? "").toUpperCase();
  return {
    portId: p.id,
    subnetId: subnetId ?? undefined,
    subnetName: subnet?.name || subnetId || DASH,
    cidr: subnet?.cidr || DASH,
    networkName: p.network_name?.trim() || p.network_id || p.origin_data?.network_id || DASH,
    networkId: p.network_id || p.origin_data?.network_id || "",
    fixedIp: primaryIp(p),
    portStatus: status === "DOWN" || status === "ERROR" ? (status as "DOWN" | "ERROR") : "ACTIVE",
    adminStateUp: p.admin_state_up ?? p.origin_data?.admin_state_up ?? true,
  };
}

/** Map a Neutron floating IP → the `RouterFloatingIp` cross-link / blocker row.
 *  The associated INSTANCE is not joined here (no cheap port→server lookup),
 *  so `instance` reads "—" rather than fabricating a name — but the bound
 *  PORT is carried through, because Neutron returns `port_id` on every
 *  floating IP and the detail table's Port column needs it. Pure. */
export function mapRouterFloatingIp(fip: neutron.FloatingIp): RouterFloatingIp {
  return {
    id: fip.id,
    floatingIp: fip.floating_ip_address,
    fixedIp: fip.fixed_ip_address?.trim() || DASH,
    instance: DASH,
    instanceId: null,
    portId: fip.port_id?.trim() || null,
  };
}

/* ------------------------------ blocker reads ----------------------------- */

export interface RouterBlockers {
  interfaces: RouterInterface[];
  floatingIps: RouterFloatingIp[];
}

/**
 * Read a single router's blockers — interfaces (skyline ports, router_interface
 * owners) + floating IPs (neutron) + subnet join (neutron). Never throws: a failed
 * sub-read resolves to an empty list (cannot confirm a blocker → let the delete
 * attempt proceed; Neutron's 409 stays the backstop).
 */
export async function fetchRouterBlockers(routerId: string): Promise<RouterBlockers> {
  const [portsRes, fipsRes, subnetsRes] = await Promise.allSettled([
    apiFetch<{ ports: ExtPort[] }>(
      `/extension/ports?device_id=${encodeURIComponent(routerId)}`,
    ),
    neutron.listFloatingIps({ router_id: routerId }),
    neutron.listSubnets(),
  ]);

  const subnetById: Record<string, { name: string; cidr: string }> = {};
  if (subnetsRes.status === "fulfilled") {
    for (const s of subnetsRes.value.subnets) {
      subnetById[s.id] = { name: s.name?.trim() || s.id, cidr: s.cidr };
    }
  }

  const interfaces =
    portsRes.status === "fulfilled"
      ? (portsRes.value.ports ?? [])
          .filter((p) => isRouterInterfaceOwner(p.device_owner))
          .map((p) => mapRouterInterface(p, subnetById))
      : [];

  const floatingIps =
    fipsRes.status === "fulfilled"
      ? (fipsRes.value.floatingips ?? []).map(mapRouterFloatingIp)
      : [];

  return { interfaces, floatingIps };
}

/* -------------------------------- fan-out --------------------------------- */

/** Per-router delete outcome (partial success is first-class). */
export interface RouterDeleteResult {
  id: string;
  name: string;
  outcome: "done" | "failed";
  detail: string;
}

/** Classification of a delete selection after the pre-flight. */
export interface RouterDeletePreflight {
  /** Not in use — eligible to delete. */
  deletable: RouterRow[];
  /** In use (interfaces or floating IPs) or building — SKIPPED, shown as blockers. */
  blocked: RouterRow[];
}

/** Map a thrown Neutron error onto the `failed` outcome detail. Pure. */
export function failedDetail(err: unknown): string {
  if (err instanceof ApiError) {
    // 409 from Neutron on a router delete is almost always `RouterInUse` — a
    // router that became in-use after the pre-flight. Surface it as such.
    if (err.status === 409) return "failed — in use (interfaces or floating IPs)";
    const msg = (err.message ?? "").trim();
    return `failed — ${err.status}${msg ? " " + msg : ""}`;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return `failed — ${msg || "request failed"}`;
}

async function deleteOne(r: RouterRow): Promise<RouterDeleteResult> {
  try {
    await neutron.deleteRouter(r.id);
    return { id: r.id, name: r.name, outcome: "done", detail: "delete requested (204)" };
  } catch (err) {
    return { id: r.id, name: r.name, outcome: "failed", detail: failedDetail(err) };
  }
}

async function fanOutDelete(targets: RouterRow[]): Promise<RouterDeleteResult[]> {
  return runPool(targets, deleteOne);
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseRouterDeleteResult {
  /**
   * Enrich a single row with its LIVE blockers (interfaces + floating IPs) and the
   * carried gateway, for the shared `RouterDeleteDialog`. Never throws.
   */
  preflightRow: (row: RouterRow) => Promise<RouterDeleteTarget>;
  /**
   * Run the pre-flight for `targets` and partition them into deletable / blocked
   * (interfaces, floating IPs, or BUILD). Feeds the bulk confirm dialog's blocker
   * note. Never throws.
   */
  preflight: (targets: RouterRow[]) => Promise<RouterDeletePreflight>;
  /**
   * Delete the already-eligible `targets`. Fans out one DELETE per router, drives
   * a single tracked toast through its lifecycle (pending → success | partial |
   * error), and invalidates the routers list on any successful delete.
   */
  runDelete: (targets: RouterRow[]) => Promise<RouterDeleteResult[]>;
}

export function useRouterDelete(): UseRouterDeleteResult {
  const queryClient = useQueryClient();

  const preflightRow = useCallback(
    async (row: RouterRow): Promise<RouterDeleteTarget> => {
      const blockers = await fetchRouterBlockers(row.id);
      return {
        id: row.id,
        name: row.name,
        status: row.status,
        gateway: row.gateway,
        interfaces: blockers.interfaces,
        floatingIps: blockers.floatingIps,
      };
    },
    [],
  );

  const preflight = useCallback(
    async (targets: RouterRow[]): Promise<RouterDeletePreflight> => {
      const blockerLists = await Promise.all(
        targets.map((r) =>
          r.status === "BUILD"
            ? Promise.resolve<RouterBlockers>({ interfaces: [], floatingIps: [] })
            : fetchRouterBlockers(r.id),
        ),
      );
      const deletable: RouterRow[] = [];
      const blocked: RouterRow[] = [];
      targets.forEach((r, i) => {
        const b = blockerLists[i];
        const isBlocked =
          r.status === "BUILD" || b.interfaces.length > 0 || b.floatingIps.length > 0;
        (isBlocked ? blocked : deletable).push(r);
      });
      return { deletable, blocked };
    },
    [],
  );

  const runDelete = useCallback(
    async (targets: RouterRow[]): Promise<RouterDeleteResult[]> => {
      if (targets.length === 0) return [];

      const single = targets.length === 1 ? targets[0] : null;

      return await trackBulkOperation({
        title: single
          ? opTitle("pending", { verb: VERBS.delete, type: "routers", name: single.name })
          : bulkTitle("pending", { verb: VERBS.delete, count: targets.length, type: "routers" }),
        resource: { type: "routers" },
        run: () => fanOutDelete(targets),
        afterRun: (results) => {
          if (results.some((r) => r.outcome === "done")) {
            void queryClient.invalidateQueries({ queryKey: qk.routers.lists });
          }
        },
        resolve: (results): BulkTerminal => {
          const nDone = results.filter((r) => r.outcome === "done").length;
          const nFail = results.length - nDone;

          if (single) {
            const it = results[0];
            return it.outcome === "done"
              ? {
                  status: "success",
                  title: opTitle("success", { verb: VERBS.delete, type: "routers", name: single.name }),
                }
              : {
                  status: "error",
                  message: it.detail,
                  title: opTitle("error", { verb: VERBS.delete, type: "routers", name: single.name }),
                };
          }
          if (nFail === 0) {
            return {
              status: "success",
              title: bulkTitle("success", { verb: VERBS.delete, count: targets.length, type: "routers" }),
            };
          }
          if (nDone === 0) {
            return {
              status: "error",
              message: "None of the selected routers could be deleted.",
              title: bulkTitle("error", { verb: VERBS.delete, count: targets.length, type: "routers" }),
            };
          }
          return {
            status: "success",
            title: bulkTitle("success", {
              verb: VERBS.delete,
              count: targets.length,
              type: "routers",
              succeeded: nDone,
            }),
            description: `${nFail} failed — some routers could not be deleted. Check the list.`,
          };
        },
      });
    },
    [queryClient],
  );

  return { preflightRow, preflight, runDelete };
}
