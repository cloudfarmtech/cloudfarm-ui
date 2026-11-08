"use client";

/**
 * use-port-actions.ts — the delete runner behind the `/ports` list (per-row
 * ⋯ Delete + selection-bar bulk Delete). LIST scope only: the list's only data
 * write is Delete; View/Edit NAVIGATE to the detail page.
 *
 * Delete policy: ports have NO client-side delete pre-flight (unlike
 * networks/routers). The port-edit-gate already hides Delete on system-owned
 * ports in the UI; anything that still reaches Neutron is the authority — a
 * bound port (router / compute / dhcp / octavia) returns 409 and that message
 * is surfaced VERBATIM (CONTRIBUTING.md, "Required states"). Direct to
 * Neutron via the proxy + X-Auth-Token; skyline is never used for the write.
 *
 * Neutron has no batch endpoint, so a "bulk" delete is a client-side fan-out with
 * PARTIAL SUCCESS as a first-class outcome. The whole delete is wrapped in ONE
 * tracked sonner operation (pending → success | partial | error), and on any
 * successful delete the `["ports","list"]` query tree is invalidated so the rows
 * refresh. Structural sibling: `use-security-group-actions.ts` (delete half).
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as neutron from "@/lib/openstack/neutron";
import { neutronErrorMessage } from "@/lib/openstack/neutron-errors";
import {
  trackBulkOperation,
  opTitle,
  bulkTitle,
  VERBS,
  type BulkTerminal,
} from "@/lib/notifications";
import type { PortRow } from "@/app/[type]/_components/_lib/port-model";
import { qk } from "@/lib/query-keys";
import { runPool } from "@/lib/run-pool";

/* -------------------------------- fan-out --------------------------------- */

/** Per-port delete outcome (partial success is first-class). */
export interface PortDeleteResult {
  id: string;
  name: string;
  outcome: "done" | "failed";
  detail: string;
}

/**
 * Map a thrown Neutron error onto the `failed` outcome detail, surfacing
 * Neutron's OWN message verbatim (e.g. a 409 on a bound port). Pure — exported
 * for the logic tests. `neutronErrorMessage` is preferred (parses the
 * `NeutronError` envelope); only a body with no message falls back to a status.
 */
export function failedDetail(err: unknown): string {
  const msg = neutronErrorMessage(err);
  if (msg) return msg;
  if (err instanceof ApiError) return `Request failed (${err.status}).`;
  return "The port could not be deleted.";
}

/** The display name a port shows in the toast — the name, else its short id is
 *  not resolved here; callers pass the row's already-resolved display name. */
function portName(r: PortRow): string {
  return r.name.trim() || r.id;
}

async function deleteOne(r: PortRow): Promise<PortDeleteResult> {
  try {
    await neutron.deletePort(r.id);
    return { id: r.id, name: portName(r), outcome: "done", detail: "delete requested (204)" };
  } catch (err) {
    return { id: r.id, name: portName(r), outcome: "failed", detail: failedDetail(err) };
  }
}

async function fanOutDelete(targets: PortRow[]): Promise<PortDeleteResult[]> {
  return runPool(targets, deleteOne);
}

/* ---------------------------------- hook ---------------------------------- */

export interface UsePortDeleteResult {
  /**
   * Delete the given ports. Fans out one DELETE per port, drives a single tracked
   * toast through its lifecycle (pending → success | partial | error) with
   * Neutron's message surfaced verbatim, and invalidates the ports list on any
   * successful delete. Resolves with the per-target results.
   */
  runDelete: (targets: PortRow[]) => Promise<PortDeleteResult[]>;
}

export function usePortDelete(): UsePortDeleteResult {
  const queryClient = useQueryClient();

  const runDelete = useCallback(
    async (targets: PortRow[]): Promise<PortDeleteResult[]> => {
      if (targets.length === 0) return [];

      // A single target reads as a single-resource toast, not a batch tally.
      const single = targets.length === 1 ? targets[0] : null;

      return await trackBulkOperation<PortDeleteResult[]>({
        title: single
          ? opTitle("pending", { verb: VERBS.delete, type: "port", name: portName(single) })
          : bulkTitle("pending", { verb: VERBS.delete, count: targets.length, type: "port" }),
        resource: { type: "port" },
        run: () => fanOutDelete(targets),
        afterRun: (results) => {
          // Refresh the list as soon as anything was actually deleted (prefix key —
          // matches every project/region-scoped ["ports","list",…] variant).
          if (results.some((r) => r.outcome === "done")) {
            void queryClient.invalidateQueries({ queryKey: qk.ports.lists });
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
                  title: opTitle("success", { verb: VERBS.delete, type: "port", name: portName(single) }),
                }
              : {
                  status: "error",
                  message: it.detail,
                  title: opTitle("error", { verb: VERBS.delete, type: "port", name: portName(single) }),
                };
          }
          if (nFail === 0) {
            return {
              status: "success",
              title: bulkTitle("success", { verb: VERBS.delete, count: targets.length, type: "port" }),
            };
          }
          if (nDone === 0) {
            return {
              status: "error",
              message: "None of the selected ports could be deleted.",
              title: bulkTitle("error", { verb: VERBS.delete, count: targets.length, type: "port" }),
            };
          }
          // PARTIAL — some deleted, some rejected. A partial is a SUCCESS toast
          // whose title carries the true "X of N" count and whose description
          // carries the failure tally.
          return {
            status: "success",
            title: bulkTitle("success", {
              verb: VERBS.delete,
              count: targets.length,
              type: "port",
              succeeded: nDone,
            }),
            description: `${nFail} failed — some ports could not be deleted. Check the list.`,
          };
        },
      });
    },
    [queryClient],
  );

  return { runDelete };
}
