"use client";

/**
 * use-database-backup-actions.ts — the writes behind `/database-backups`.
 * DIRECT to Trove via the proxy + X-Auth-Token.
 *
 * - CREATE is `POST /backups` (202, row at `NEW`). It THROWS on rejection so
 *   the Create dialog, which stays open until the write is accepted, can show
 *   Trove's fault on the form the operator filled in — a busy source database
 *   answers 422, and a name or description outside the schema 400.
 * - DELETE is a client-side fan-out of `DELETE /backups/{id}` (202 each,
 *   accepted, no DELETING status). A backup's delete cascades to its
 *   incremental descendants, so any selected backup another selected backup
 *   already covers is dropped before the fan-out (`pruneCascaded`).
 *
 * Both invalidate the database detail page too: its Backups section reads the
 * same backups through `GET /instances/{id}/backups`.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import * as trove from "@/lib/openstack/trove";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { runBulkDelete } from "@/lib/notifications";
import type { ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { qk } from "@/lib/query-keys";

import { pruneCascaded, type DatabaseBackupRow } from "@/app/[type]/_components/_lib/database-backup-rules";

const TYPE = "database-backups";

export interface UseDatabaseBackupActionsResult {
  /** Resolves once Trove accepted the backup; throws the API error otherwise. */
  createBackup: (input: trove.CreateBackupInput) => Promise<trove.TroveBackup>;
  /** Delete one or many backups. Never throws — outcomes go to the toast.
   *  `onAccepted` fires per id once Trove answered 202, so the list can keep
   *  polling until the row is really gone. */
  removeBackups: (
    targets: ConfirmTarget[],
    byId: Record<string, DatabaseBackupRow>,
    onAccepted?: (id: string) => void,
  ) => Promise<void>;
}

export function useDatabaseBackupActions(): UseDatabaseBackupActionsResult {
  const queryClient = useQueryClient();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.databaseBackups.all });
    void queryClient.invalidateQueries({ queryKey: qk.databaseDetail.all });
  }, [queryClient]);

  const createBackup = useCallback(
    async (input: trove.CreateBackupInput) => {
      const { backup } = await trove.createBackup(input);
      invalidate();
      // The source database reports BACKUP while it runs.
      void queryClient.invalidateQueries({ queryKey: qk.databases.all });
      return backup;
    },
    [invalidate, queryClient],
  );

  const removeBackups = useCallback(
    (targets: ConfirmTarget[], byId: Record<string, DatabaseBackupRow>, onAccepted?: (id: string) => void) =>
      runBulkDelete(pruneCascaded(targets, byId), {
        type: TYPE,
        deleteOne: async (t) => {
          await trove.deleteBackup(t.id);
          onAccepted?.(t.id);
        },
        fault: (err) => parseOpenStackError(err).message,
        describe: (n) => (n === 1 ? "Removing the backup…" : `Removing ${n} backups…`),
        invalidate,
      }),
    [invalidate],
  );

  return { createBackup, removeBackups };
}
