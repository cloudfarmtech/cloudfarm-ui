"use client";

/**
 * use-network-actions.ts — the delete runner behind the `/networks` list
 * (per-row ⋯ Delete + selection-bar bulk Delete). LIST scope only: the list's
 * only data write is Delete; Edit/Manage-subnets NAVIGATE to the detail page.
 *
 * Two transports, both via the proxy + X-Auth-Token (no raw fetch in components;
 * everything flows through this hook — CONTRIBUTING.md, "API and transport"):
 *
 *  1. DELETE PRE-FLIGHT (read) — skyline `GET /extension/ports?network_id={id}`.
 *     This is the ONE sanctioned skyline read here: the enriched ports list
 *     carries `device_owner`, which classifies whether a network is IN-USE and
 *     must be skipped. Neutron is never asked to delete an in-use network up
 *     front (it would 409 `NetworkInUse`), and an in-use target is surfaced in
 *     the confirm dialog's blocker note instead.
 *
 *  2. DELETE (write) — DIRECT to Neutron, `DELETE /v2.0/networks/{id}`
 *     (`neutron.deleteNetwork`). Neutron has no batch endpoint, so a "bulk"
 *     delete is a client-side fan-out with PARTIAL SUCCESS as a first-class
 *     outcome. Neutron stays the final authority: a network that became in-use
 *     between the pre-flight and the delete surfaces its 409 honestly on the
 *     per-target result (no fake success).
 *
 * The whole delete is wrapped in ONE tracked sonner operation driven through the
 * global operations store (pending → processing → success | partial | error),
 * exactly as the Volumes/Servers bulk runners drive theirs. On any successful
 * delete the `["networks","list"]` query tree is invalidated so the rows refresh.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ApiError, apiFetch } from "@/lib/api";
import * as neutron from "@/lib/openstack/neutron";
import { trackBulkOperation, opTitle, bulkTitle, VERBS, type BulkTerminal } from "@/lib/notifications";
import type { NetworkRow } from "@/app/[type]/_components/network-config";
import { qk } from "@/lib/query-keys";
import { runPool } from "@/lib/run-pool";

/* ----------------------------- ports pre-flight --------------------------- */

/** The single field we need off a skyline `/extension/ports` row. */
interface PreflightPort {
  device_owner?: string | null;
}

/**
 * Owners Neutron removes by itself when a network is deleted. Everything else
 * on the network makes it answer 409 NetworkInUse.
 *
 * A network holding only a `network:distributed` OVN metadata port deletes
 * cleanly and takes the port with it, while the same network holding one
 * unattached user port (`device_owner: ""`) is refused with NetworkInUse naming
 * exactly that port.
 */
const AUTO_DELETE_PORT_OWNERS = new Set(["network:dhcp", "network:distributed"]);

/**
 * The device_owner BLOCKING rule (pure — exported for unit tests).
 *
 * This is an ALLOW-LIST, not a deny-list: a port blocks its network's deletion
 * unless Neutron is known to cascade it. An owner nobody anticipated therefore
 * blocks, which costs at worst one avoidable warning; a deny-list would
 * instead promise a clean delete for every owner it had not heard of.
 *
 * The case that matters is the empty owner: a port created from /ports and
 * never attached carries `device_owner: ""`. It blocks, because Neutron refuses
 * the delete with NetworkInUse while such a port remains.
 */
export function isBlockingPort(deviceOwner: string | null | undefined): boolean {
  return !AUTO_DELETE_PORT_OWNERS.has((deviceOwner ?? "").trim());
}

/** True when ANY of the network's ports is a blocking (in-use) port. */
export function networkInUse(ports: PreflightPort[]): boolean {
  return ports.some((p) => isBlockingPort(p.device_owner));
}

/**
 * Pre-flight one network: read its ports (skyline extension) and classify.
 * A FAILED read resolves to `inUse: false` (cannot confirm in-use → let the
 * delete attempt proceed; Neutron's 409 stays the backstop). Never throws.
 */
async function preflightOne(networkId: string): Promise<boolean> {
  try {
    const res = await apiFetch<{ ports: PreflightPort[] }>(
      `/extension/ports?network_id=${encodeURIComponent(networkId)}`,
    );
    return networkInUse(res.ports ?? []);
  } catch {
    return false;
  }
}

/** Classification of a delete selection after the ports pre-flight. */
export interface NetworkDeletePreflight {
  /** Not in use — eligible to delete. */
  deletable: NetworkRow[];
  /** In use (compute / router-interface ports) — SKIPPED, shown as blockers. */
  blocked: NetworkRow[];
}

/* -------------------------------- fan-out --------------------------------- */

/** Per-network delete outcome (partial success is first-class). */
export interface NetworkDeleteResult {
  id: string;
  name: string;
  outcome: "done" | "failed";
  detail: string;
}

/** Map a thrown Neutron error onto the `failed` outcome detail. */
export function failedDetail(err: unknown): string {
  if (err instanceof ApiError) {
    const msg = (err.message ?? "").trim();
    // A 409 here is Neutron's NetworkInUse, and its message NAMES the ports
    // still holding the network. That id is the only way the operator can find
    // the blocker among a project's ports, so it is carried through verbatim.
    if (err.status === 409 && msg) return `failed — ${msg}`;
    if (err.status === 409) return "failed — the network is still in use";
    return `failed — ${err.status}${msg ? " " + msg : ""}`;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return `failed — ${msg || "request failed"}`;
}

async function deleteOne(r: NetworkRow): Promise<NetworkDeleteResult> {
  try {
    await neutron.deleteNetwork(r.id);
    return { id: r.id, name: r.name, outcome: "done", detail: "delete requested (204)" };
  } catch (err) {
    return { id: r.id, name: r.name, outcome: "failed", detail: failedDetail(err) };
  }
}

async function fanOutDelete(targets: NetworkRow[]): Promise<NetworkDeleteResult[]> {
  return runPool(targets, deleteOne);
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseNetworkDeleteResult {
  /**
   * Run the ports pre-flight for `targets` and partition them into deletable /
   * blocked (in-use). Feeds the confirm dialog's blocker note. Never throws.
   */
  preflight: (targets: NetworkRow[]) => Promise<NetworkDeletePreflight>;
  /**
   * Delete the already-eligible `targets` (the dialog passes the deletable set).
   * Fans out one DELETE per network, drives a single tracked toast through its
   * lifecycle (pending → processing → success | partial | error), and
   * invalidates the networks list on any successful delete. Resolves with the
   * per-target results.
   */
  runDelete: (targets: NetworkRow[]) => Promise<NetworkDeleteResult[]>;
}

export function useNetworkDelete(): UseNetworkDeleteResult {
  const queryClient = useQueryClient();

  const preflight = useCallback(
    async (targets: NetworkRow[]): Promise<NetworkDeletePreflight> => {
      const flags = await Promise.all(targets.map((r) => preflightOne(r.id)));
      const deletable: NetworkRow[] = [];
      const blocked: NetworkRow[] = [];
      targets.forEach((r, i) => (flags[i] ? blocked : deletable).push(r));
      return { deletable, blocked };
    },
    [],
  );

  const runDelete = useCallback(
    async (targets: NetworkRow[]): Promise<NetworkDeleteResult[]> => {
      if (targets.length === 0) return [];

      // A single target reads as a single-resource toast, not a batch tally.
      const single = targets.length === 1 ? targets[0] : null;

      return await trackBulkOperation({
        title: single
          ? opTitle("pending", { verb: VERBS.delete, type: "networks", name: single.name })
          : bulkTitle("pending", { verb: VERBS.delete, count: targets.length, type: "networks" }),
        resource: { type: "network" },
        run: () => fanOutDelete(targets),
        afterRun: (results) => {
          // Refresh the list as soon as anything was actually deleted (prefix key —
          // matches every project/region-scoped ["networks","list",…] variant).
          if (results.some((r) => r.outcome === "done")) {
            void queryClient.invalidateQueries({ queryKey: qk.networks.lists });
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
                  title: opTitle("success", { verb: VERBS.delete, type: "networks", name: single.name }),
                }
              : {
                  status: "error",
                  message: it.detail,
                  title: opTitle("error", { verb: VERBS.delete, type: "networks", name: single.name }),
                };
          }
          if (nFail === 0) {
            return {
              status: "success",
              title: bulkTitle("success", { verb: VERBS.delete, count: targets.length, type: "networks" }),
            };
          }
          if (nDone === 0) {
            return {
              status: "error",
              message: "None of the selected networks could be deleted.",
              title: bulkTitle("error", { verb: VERBS.delete, count: targets.length, type: "networks" }),
            };
          }
          // PARTIAL — some deleted, some rejected. A partial is a SUCCESS
          // toast whose title carries the true "X of N" count and whose
          // description carries the failures.
          return {
            status: "success",
            title: bulkTitle("success", {
              verb: VERBS.delete,
              count: targets.length,
              type: "networks",
              succeeded: nDone,
            }),
            description: `${nFail} failed — some networks could not be deleted. Check the list.`,
          };
        },
      });
    },
    [queryClient],
  );

  return { preflight, runDelete };
}
