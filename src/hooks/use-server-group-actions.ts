"use client";

/**
 * use-server-group-actions.ts — the mutation runners behind the Server
 * Groups list (`/server-groups`): create and delete. Per `CONTRIBUTING.md, "API and
 * transport"`, components make no raw fetch; every write flows through this hook to
 * Nova via the proxy + X-Auth-Token at the pinned microversion 2.79.
 *
 * Transport: DIRECT to Nova (no skyline `/extension/*` write path exists):
 *   - create → POST   /os-server-groups { server_group: { name, policy, rules? } }
 *   - delete → DELETE /os-server-groups/{id}   (BY ID — fan-out for bulk)
 *
 * Create surfaces Nova's verbatim error inline: `createGroup` THROWS the
 * parseable `ApiError` so the Create dialog renders the message via
 * `formatServiceError`. Delete is a fan-out (Nova has no batch endpoint): a bulk
 * delete runs per-ID DELETEs and reports ALL outcomes (single, bulk-all-success,
 * bulk-all-fail, bulk-partial) through ONE tracked Sonner operation — no result
 * modal. The fan-out keys on the group `id` (the delete identity) while every
 * chip / toast displays the human `name`. On any successful write the
 * `["server-groups"]` query tree is invalidated so the list refetches.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import {
  createServerGroup,
  deleteServerGroup,
  type CreateServerGroupInput,
  type ServerGroup,
} from "@/lib/openstack/nova";
import { trackBulkOperation, opTitle, bulkTitle, VERBS } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";
import { runPool } from "@/lib/run-pool";
import { formatServiceError } from "@/lib/openstack/errors";
import type { ServerGroupPolicy } from "@/app/[type]/_components/server-group-cells";

/* --------------------------------- inputs --------------------------------- */

export interface CreateGroupInput {
  name: string;
  policy: ServerGroupPolicy;
  /** Anti-affinity tuning. null/blank = Nova default (rules OMITTED). */
  max: number | null;
}

/** A delete target: identity is `id`, display is `name`. */
export interface DeleteGroupTarget {
  id: string;
  name: string;
}

/**
 * Pure: resolve the UI create input → the Nova `createServerGroup` input,
 * OMITTING `rules` entirely unless policy === "anti-affinity" AND `max` is a
 * non-blank positive integer. Nova 400s if `rules` is sent for any other policy,
 * so this is the single guarded transform the Create flow runs. Exported so the
 * omit behaviour can be asserted directly (no network needed).
 */
export function toCreatePayload(input: CreateGroupInput): CreateServerGroupInput {
  const base: CreateServerGroupInput = { name: input.name, policy: input.policy };
  if (
    input.policy === "anti-affinity" &&
    input.max != null &&
    Number.isInteger(input.max) &&
    input.max > 0
  ) {
    return { ...base, rules: { max_server_per_host: input.max } };
  }
  // No `rules` key at all — never `rules: {}`.
  return base;
}

/* --------------------------------- fan-out -------------------------------- */

/** Aggregate outcome of a (possibly bulk) delete fan-out. Partial = first-class. */
interface DeleteOutcome {
  deleted: DeleteGroupTarget[];
  failed: Array<DeleteGroupTarget & { error: string }>;
}

async function fanOutDelete(targets: DeleteGroupTarget[]): Promise<DeleteOutcome> {
  const outcomes = await runPool(targets, async (t) => {
    try {
      // Delete keys on the group ID (its identity); the name is for display.
      await deleteServerGroup(t.id);
      return { ...t, error: null as string | null };
    } catch (err) {
      // Verbatim Nova message, e.g. "Server group not found. (HTTP 404)".
      return { ...t, error: formatServiceError(err) };
    }
  });

  const deleted: DeleteGroupTarget[] = [];
  const failed: Array<DeleteGroupTarget & { error: string }> = [];
  for (const o of outcomes) {
    if (o.error == null) deleted.push({ id: o.id, name: o.name });
    else failed.push({ id: o.id, name: o.name, error: o.error });
  }
  return { deleted, failed };
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseServerGroupActionsResult {
  /** Create a server group. Resolves the created group; THROWS the ApiError on
   *  failure so the Create dialog surfaces Nova's 400/409 inline. */
  createGroup: (input: CreateGroupInput) => Promise<ServerGroup>;
  /** Delete one or many server groups (fan-out DELETE by ID). Drives a tracked
   *  Sonner operation toast for every outcome (single / bulk-all-success /
   *  bulk-all-fail / bulk-partial) — never throws; callers await without
   *  try/catch. */
  removeServerGroups: (targets: DeleteGroupTarget[]) => Promise<void>;
}

export function useServerGroupActions(): UseServerGroupActionsResult {
  const queryClient = useQueryClient();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.serverGroups.all });
  }, [queryClient]);

  const createGroup = useCallback(
    async (input: CreateGroupInput): Promise<ServerGroup> => {
      const { server_group } = await createServerGroup(toCreatePayload(input));
      invalidate();
      return server_group;
    },
    [invalidate],
  );

  const removeServerGroups = useCallback(
    async (targets: DeleteGroupTarget[]): Promise<void> => {
      if (targets.length === 0) return;

      const single = targets.length === 1 ? targets[0] : null;
      const verb = VERBS.delete;
      const type = "server-groups";

      await trackBulkOperation<DeleteOutcome>({
        title: single
          ? opTitle("pending", { verb, type, name: single.name })
          : bulkTitle("pending", { verb, count: targets.length, type }),
        // Pending body ("Removing the server group…"); bulk carries the count.
        description: single ? "Removing the server group…" : `Removing ${targets.length} server groups…`,
        resource: { type },
        run: () => fanOutDelete(targets),
        afterRun: ({ deleted }) => {
          if (deleted.length) invalidate();
        },
        resolve: ({ deleted, failed }) => {
          const nDone = deleted.length;
          const nFail = failed.length;

          if (single) {
            if (nFail === 0) {
              return {
                status: "success",
                title: opTitle("success", { verb, type, name: single.name }),
                description: `${single.name} was removed.`,
              };
            }
            return {
              status: "error",
              message: failed[0].error,
              title: opTitle("error", { verb, type, name: single.name }),
            };
          }
          if (nFail === 0) {
            return { status: "success", title: bulkTitle("success", { verb, count: targets.length, type }) };
          }
          if (nDone === 0) {
            return {
              status: "error",
              message: "None of the selected server groups could be deleted.",
              title: bulkTitle("error", { verb, count: targets.length, type }),
            };
          }
          return {
            status: "success",
            title: bulkTitle("success", { verb, count: targets.length, type, succeeded: nDone }),
            description: `${nFail} failed — some server groups could not be deleted. Check the list.`,
          };
        },
      });
    },
    [invalidate],
  );

  return { createGroup, removeServerGroups };
}
