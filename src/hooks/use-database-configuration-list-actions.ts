"use client";

/**
 * use-database-configuration-list-actions.ts — the bulk delete behind
 * the Configuration Groups list (`/database-configurations`). DIRECT to
 * Trove via the proxy + X-Auth-Token (CONTRIBUTING.md, "API and transport"):
 * `DELETE /configurations/{id}` has no batch form, so a "bulk" delete is a
 * client-side fan-out with PARTIAL SUCCESS as a first-class outcome,
 * mirroring `use-database-backup-actions.ts`'s `removeBackups`.
 *
 * ATTEMPT-AND-REPORT, deliberately: every selected row is attempted. Trove
 * 400s a delete while a group is still attached to any non-terminated
 * instance, and that 400 already names the remedy ("Detach the
 * configuration group from all non-terminated instances…") — the SAME
 * doctrine `use-database-configuration-actions.ts`'s single-item
 * `deleteGroup` already follows (never pre-gated on the client-side
 * `appliedCount`, which is a best-effort join and can be stale). This hook
 * does not read `appliedCount` at all; it is not a source of truth here.
 *
 * Terminal is always `"accepted"`: the detail page's own `deleteGroup`
 * reports "is being deleted" via `stateReportTitle`/`terminal: "accepted"`,
 * so the bulk version matches with `bulkBeingDeletedTitle`.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import * as trove from "@/lib/openstack/trove";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { runBulkDelete } from "@/lib/notifications";
import type { ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { qk } from "@/lib/query-keys";

const CONFIG_TYPE = "database-configurations";

/** Delete one or many configuration groups; outcome matrix in `runBulkDelete`. */
function runConfigurationDelete(targets: ConfirmTarget[], invalidate: () => void): Promise<void> {
  return runBulkDelete(targets, {
    type: CONFIG_TYPE,
    deleteOne: (t) => trove.deleteConfiguration(t.id),
    fault: (err) => parseOpenStackError(err).message,
    describe: (n) =>
      n === 1 ? "Removing the configuration group…" : `Removing ${n} configuration groups…`,
    invalidate,
  });
}

export interface UseDatabaseConfigurationListActionsResult {
  /** Delete one or many configuration groups (fan-out DELETE by id). Never throws. */
  removeConfigurations: (targets: ConfirmTarget[]) => Promise<void>;
}

export function useDatabaseConfigurationListActions(): UseDatabaseConfigurationListActionsResult {
  const queryClient = useQueryClient();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.databases.configurationsAll });
  }, [queryClient]);

  const removeConfigurations = useCallback(
    (targets: ConfirmTarget[]): Promise<void> => runConfigurationDelete(targets, invalidate),
    [invalidate],
  );

  return { removeConfigurations };
}
