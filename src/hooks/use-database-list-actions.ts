"use client";

/**
 * use-database-list-actions.ts — the bulk delete behind the Managed
 * Database list (`/databases`). DIRECT to Trove via the proxy + X-Auth-Token
 * (CONTRIBUTING.md, "API and transport"): `DELETE /instances/{id}` has no batch
 * form, so a "bulk" delete is a client-side fan-out with PARTIAL SUCCESS as a first-class
 * outcome — the same shape `use-database-configuration-list-actions.ts` uses
 * for configuration groups.
 *
 * ATTEMPT-AND-REPORT, deliberately: every selected row is attempted. Trove
 * refuses a delete whose instance is not in a deletable state (a primary that
 * still has replicas, an instance mid-resize/mid-backup) and the fault it
 * returns already names the remedy, so the client never pre-gates on the list
 * row's `status`/`role` — both are a poll-old snapshot, and a client-side
 * eligibility split would silently drop rows Trove would have accepted. This
 * is the doctrine `DatabasesDetailClient`'s own single delete already
 * follows.
 *
 * Terminal is always `"accepted"`: `DELETE /instances/{id}` returns 202 and
 * the instance sits in SHUTDOWN/DELETING for a while, so the detail page's
 * delete reports "is being deleted" via `stateReportTitle`/`terminal:
 * "accepted"` and the bulk version matches with `bulkBeingDeletedTitle`.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import * as trove from "@/lib/openstack/trove";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { runBulkDelete } from "@/lib/notifications";
import type { ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { qk } from "@/lib/query-keys";

const DATABASE_TYPE = "databases";

/** Delete one or many databases; see `runBulkDelete` for the outcome matrix. */
function runDatabaseDelete(targets: ConfirmTarget[], invalidate: () => void): Promise<void> {
  return runBulkDelete(targets, {
    type: DATABASE_TYPE,
    deleteOne: (t) => trove.deleteInstance(t.id),
    fault: (err) => parseOpenStackError(err).message,
    describe: (n) => (n === 1 ? "Removing the database…" : `Removing ${n} databases…`),
    invalidate,
  });
}

export interface UseDatabaseListActionsResult {
  /** Delete one or many databases (fan-out DELETE by id). Never throws. */
  removeDatabases: (targets: ConfirmTarget[]) => Promise<void>;
}

export function useDatabaseListActions(): UseDatabaseListActionsResult {
  const queryClient = useQueryClient();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.databases.lists });
  }, [queryClient]);

  const removeDatabases = useCallback(
    (targets: ConfirmTarget[]): Promise<void> => runDatabaseDelete(targets, invalidate),
    [invalidate],
  );

  return { removeDatabases };
}
