"use client";

/**
 * use-load-balancer-actions.ts — the mutation runner behind the Load
 * Balancers list (`/load-balancers`): cascade delete (single + bulk).
 * No raw fetch in components (CONTRIBUTING.md, "API and transport"); every
 * write flows through this hook to Octavia via the proxy + X-Auth-Token.
 *
 * Transport: DIRECT to Octavia (no skyline `/extension/*` write path exists):
 *   - delete → DELETE /v2/lbaas/loadbalancers/{id}?cascade=true (fan-out for bulk)
 *
 * Octavia has no batch endpoint, so a bulk delete is a client-side fan-out
 * with PARTIAL SUCCESS as a first-class outcome, driven through ONE tracked
 * toast op — mirrors `use-floating-ip-actions.ts`'s `release`.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import { parseOpenStackError } from "@/lib/openstack/errors";
import * as octavia from "@/lib/openstack/octavia";
import {
  trackBulkOperation,
  createErrorBody,
  opTitle,
  bulkTitle,
  beingDeletedTitle,
  bulkBeingDeletedTitle,
  VERBS,
  type BulkTerminal,
} from "@/lib/notifications";
import { qk } from "@/lib/query-keys";
import { runPool } from "@/lib/run-pool";

/* --------------------------------- inputs ---------------------------------- */

export interface DeleteTarget {
  id: string;
  name: string;
}

/** Per-target delete outcome (partial success is first-class). */
export interface LbDeleteResult {
  id: string;
  name: string;
  outcome: "done" | "failed";
  detail: string;
}

/* --------------------------------- fan-out --------------------------------- */

/**
 * Map a thrown Octavia error onto the `failed` outcome detail. Pure.
 *
 * A mutation failure reads the verbatim backend fault, never a canned phrase
 * and never a raw HTTP status code, even when the fault is generic
 * (CONTRIBUTING.md, "Required states"). A 409 ("Load Balancer … is immutable while it
 * has a PENDING_UPDATE provisioning status.") is exactly the case where the
 * fault carries the only actionable detail, so it gets the same treatment as
 * every other status: framed through the shared `createErrorBody` generator
 * (see `use-import-certificate.ts`, `use-create-secret.ts`), never rewritten.
 */
export function lbFailedDetail(err: unknown): string {
  if (err instanceof ApiError) {
    const { message } = parseOpenStackError(err, "");
    return createErrorBody("load-balancers", message, VERBS.delete);
  }
  const msg = err instanceof Error ? err.message : String(err);
  return createErrorBody("load-balancers", msg, VERBS.delete);
}

async function deleteOne(t: DeleteTarget): Promise<LbDeleteResult> {
  try {
    await octavia.deleteLoadBalancer(t.id);
    return { id: t.id, name: t.name, outcome: "done", detail: "delete requested (202)" };
  } catch (err) {
    return { id: t.id, name: t.name, outcome: "failed", detail: lbFailedDetail(err) };
  }
}

async function fanOutDelete(targets: DeleteTarget[]): Promise<LbDeleteResult[]> {
  return runPool(targets, deleteOne);
}

/* ---------------------------------- hook ------------------------------------ */

export interface UseLoadBalancerActionsResult {
  /** Cascade-delete one or many load balancers — fan-out DELETE with partial
   *  success, driven through a single tracked toast; invalidates the list on
   *  any success. */
  deleteMany: (targets: DeleteTarget[]) => Promise<LbDeleteResult[]>;
}

export function useLoadBalancerActions(): UseLoadBalancerActionsResult {
  const queryClient = useQueryClient();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.loadBalancers.all });
  }, [queryClient]);

  const deleteMany = useCallback(
    async (targets: DeleteTarget[]): Promise<LbDeleteResult[]> => {
      if (targets.length === 0) return [];

      const single = targets.length === 1 ? targets[0] : null;

      return await trackBulkOperation({
        title: single
          ? opTitle("pending", { verb: VERBS.delete, type: "load-balancers", name: single.name })
          : bulkTitle("pending", { verb: VERBS.delete, count: targets.length, type: "load-balancers" }),
        resource: { type: "load-balancers" },
        run: () => fanOutDelete(targets),
        afterRun: (results) => {
          if (results.some((r) => r.outcome === "done")) invalidate();
        },
        resolve: (results): BulkTerminal => {
          const nDone = results.filter((r) => r.outcome === "done").length;
          const nFail = results.length - nDone;

          if (single) {
            const it = results[0];
            return it.outcome === "done"
              ? {
                  status: "success",
                  terminal: "accepted",
                  title: beingDeletedTitle("load-balancers", single.name),
                }
              : {
                  status: "error",
                  message: it.detail,
                  title: opTitle("error", { verb: VERBS.delete, type: "load-balancers", name: single.name }),
                };
          }
          if (nFail === 0) {
            return {
              status: "success",
              terminal: "accepted",
              title: bulkBeingDeletedTitle(targets.length, "load-balancers"),
            };
          }
          if (nDone === 0) {
            return {
              status: "error",
              message: "None of the selected load balancers could be deleted.",
              title: bulkTitle("error", { verb: VERBS.delete, count: targets.length, type: "load-balancers" }),
            };
          }
          return {
            status: "success",
            terminal: "accepted",
            title: bulkBeingDeletedTitle(targets.length, "load-balancers", nDone),
            description: `${nFail} failed — some load balancers could not be deleted. Check the list.`,
          };
        },
      });
    },
    [invalidate],
  );

  return { deleteMany };
}
