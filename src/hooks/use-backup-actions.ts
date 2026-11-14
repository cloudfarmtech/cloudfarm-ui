"use client";

/**
 * use-backup-actions.ts — the write actions behind the Volume Backups list
 * (`/backups`): create (source-volume picker + auto-Force + incremental toggle),
 * restore (to a NEW volume with an "Open volume" deep-link, or OVERWRITE an
 * existing volume), edit (name/description), and delete (single + bulk fan-out).
 * All DIRECT to Cinder via the proxy + X-Auth-Token; skyline has no backup write
 * endpoint and none is used (CONTRIBUTING.md, "API and transport": no raw fetch in
 * components).
 * Mirrors `use-snapshot-actions.ts`.
 *
 * Settle model:
 *  - create → SYNCHRONOUS 202, then poll `getBackup` creating → available | error
 *    (detached `trackOperation`, so the dialog can close immediately). `force` is
 *    sent ONLY when an in-use volume was picked (the dialog auto-set it true then);
 *    `incremental` rides from the toggle. A Cinder 4xx (incremental-without-base,
 *    …) is surfaced VERBATIM via `formatServiceError`.
 *  - restore → 202 returning the created/target `volume_id`, then poll THAT volume
 *    to `available`. New-volume mode adds an "Open volume" deep-link to
 *    `/volumes/{id}` (the operations-store `action` slot — mirroring snapshot
 *    create-volume). A Cinder 4xx (restore-size, …) is surfaced verbatim.
 *  - edit → SYNCHRONOUS 200 (tracked mutation, no poll).
 *  - delete → fan-out one DELETE per id with PARTIAL SUCCESS first-class, through
 *    ONE tracked Sonner operation (no result modal). A Cinder 400 (dependent
 *    incremental backups) is surfaced VERBATIM; the row is kept and the error
 *    toast offers Retry.
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";

import * as cinder from "@/lib/openstack/cinder";
import { getQueryClient } from "@/lib/query-client";
import {
  opTitle,
  runBulkDelete,
  stateReportTitle,
  trackOperation,
  useTrackedMutation,
  VERBS,
  createErrorBody,
} from "@/lib/notifications";
import type { CreateBackupValues } from "@/app/[type]/_components/CreateBackupDialog";
import type { RestoreBackupValues } from "@/app/[type]/_components/RestoreBackupDialog";
import type { EditBackupValues } from "@/app/[type]/_components/EditBackupDialog";
import type { ConfirmTarget as DeleteTarget } from "@/components/patterns/ConfirmDialog";
import { qk } from "@/lib/query-keys";
import { formatServiceError, serviceErrorMessage } from "@/lib/openstack/errors";

const BACKUP_TYPE = "backups";

/* ---------------------------------- create -------------------------------- */

/**
 * Start the create-backup flow as a detached tracked op (POST → accepted | fail).
 * `force` is sent ONLY when an in-use volume was picked (the dialog gates Force
 * on in-use); `incremental` rides from the toggle. Titled with the create
 * grammar around the BACKUP, ending in the state-report form ("Creating Backup
 * web-data-bk" → `Backup “web-data-bk” is being created`). Pure of React except
 * the invalidate.
 */
export function startBackupCreate(
  values: CreateBackupValues,
  router: { push: (href: string) => void },
): void {
  const backupName = values.name.trim() || `${values.sourceName}-bk`;
  const handle = trackOperation<string>({
    title: opTitle("pending", { verb: VERBS.create, type: BACKUP_TYPE, name: backupName }),
    resource: { type: BACKUP_TYPE, name: backupName },
    run: async () => {
      const { backup } = await cinder.createBackup({
        backup: {
          volume_id: values.volumeId,
          // Send the SAME derived name the toast announces — see the matching
          // note in use-snapshot-actions.ts.
          name: backupName,
          description: values.description.trim() || undefined,
          // Only attach force for an in-use source (the dialog set it true then).
          force: values.force ? true : undefined,
          incremental: values.incremental ? true : undefined,
        },
      });
      return backup.id;
    },
    // Cinder returns the backup in `creating` and the upload runs for as long as
    // the volume is large. Acceptance is the terminal outcome; the Backups
    // table's status column carries the upload.
    terminal: "accepted",
    successTitle: stateReportTitle(VERBS.create, { type: BACKUP_TYPE, name: backupName }),
    successDescription: `${values.incremental ? "Incremental" : "Full"} backup of ${values.sourceName}.`,
    // List-only resource (no per-id backup detail route) → the collection deep-link.
    successAction: { label: "Open backups", onClick: () => router.push("/backups") },
    // Frame the VERBATIM Cinder fault (e.g. incremental-without-base, or the
    // poll-terminal error-state fault) in the create-error voice.
    errorMessage: (err) => createErrorBody(BACKUP_TYPE, serviceErrorMessage(err).message),
    dropCodeOnOverride: true,
    errorTitle: opTitle("error", { verb: VERBS.create, type: BACKUP_TYPE, name: backupName }),
    onSuccess: () => {
      void getQueryClient().invalidateQueries({ queryKey: qk.backups.lists });
    },
  });
  void handle.result.catch(() => {
    /* failure surfaces on the error toast; nothing to do here */
  });
}

/* ---------------------------------- restore ------------------------------- */

/**
 * Start the restore flow as a detached tracked op (POST → poll the created/target
 * volume → succeed | fail). The 202 returns the `volume_id` of the new (mode
 * "new") or overwritten (mode "existing") volume; we poll THAT volume to
 * `available`. New-volume mode adds an "Open volume" deep-link to the new
 * volume's detail page (fed the REAL id in the same terminal succeed).
 */
export function startBackupRestore(
  values: RestoreBackupValues,
  router: { push: (href: string) => void },
): void {
  const isNew = values.mode === "new";
  // Restore provisions/overwrites a VOLUME, not the backup — name the toast
  // after the target/result volume (the same isNew branch successDescription
  // uses below).
  const name = isNew ? values.name! : values.targetName!;
  const handle = trackOperation<string>({
    title: opTitle("pending", { verb: VERBS.restore, type: "volumes", name }),
    resource: { type: "volume", name },
    run: async () => {
      const { restore } = await cinder.restoreBackup(
        values.backupId,
        isNew ? { name: values.name! } : { volume_id: values.volumeId! },
      );
      return restore.volume_id;
    },
    // Cinder returns the target volume in `restoring-backup`. Acceptance is the
    // terminal outcome; the Volumes table's status column carries the restore.
    terminal: "accepted",
    successTitle: stateReportTitle(VERBS.restore, { type: "volumes", name }),
    successDescription: isNew
      ? `Provisioning ${values.name} from the backup.`
      : `Overwriting ${values.targetName}.`,
    successAction: isNew
      ? (volumeId) => ({
          label: "Open volume",
          onClick: () => router.push(`/volumes/${volumeId}`),
        })
      : undefined,
    // No `errorMessage`: the default extraction already shows Cinder's verbatim
    // 4xx (e.g. restore-size mismatch) with its code.
    errorTitle: opTitle("error", { verb: VERBS.restore, type: "volumes", name }),
    onSuccess: () => {
      const qc = getQueryClient();
      void qc.invalidateQueries({ queryKey: qk.backups.lists });
      void qc.invalidateQueries({ queryKey: qk.volumes.all });
    },
  });
  void handle.result.catch(() => {});
}

/* ----------------------------------- edit --------------------------------- */

/** Vars for the backup edit mutation (id + the new name/description). */
export type EditBackupVars = EditBackupValues;

/**
 * Edit a backup's name / description (synchronous PUT). One tracked mutation;
 * invalidates the list on success so the row reflects the new values.
 */
export function useBackupEdit() {
  return useTrackedMutation<unknown, EditBackupVars>({
    mutationFn: (v) =>
      cinder.updateBackup(v.id, {
        name: v.name.trim(),
        description: v.description.trim(),
      }),
    messages: {
      pending: (v) => opTitle("pending", { verb: VERBS.edit, type: BACKUP_TYPE, name: v.name }),
      success: (_d, v) => opTitle("success", { verb: VERBS.edit, type: BACKUP_TYPE, name: v.name }),
      failure: (_e, v) => opTitle("error", { verb: VERBS.edit, type: BACKUP_TYPE, name: v.name }),
      error: (err) => formatServiceError(err),
    },
    resource: (v) => ({ type: BACKUP_TYPE, id: v.id, name: v.name }),
    invalidateKeys: [qk.backups.lists],
    retry: true,
  });
}

/* ---------------------------------- delete -------------------------------- */

/**
 * Delete one or many backups; `runBulkDelete` owns the outcome matrix and the
 * Retry. The pending body ("Removing the backup…") mirrors the Snapshots twin.
 */
function runBackupDelete(targets: DeleteTarget[], invalidate: () => void): Promise<void> {
  return runBulkDelete(targets, {
    type: BACKUP_TYPE,
    deleteOne: (t) => cinder.deleteBackup(t.id),
    // Verbatim Cinder fault — e.g. "Backup has dependent backups. (HTTP 400)".
    fault: (err) => formatServiceError(err),
    describe: (n) => (n === 1 ? "Removing the backup…" : `Removing ${n} backups…`),
    invalidate,
  });
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseBackupActionsResult {
  /** Create a backup (detached tracked op: POST → poll → terminal toast). */
  createBackup: (values: CreateBackupValues) => void;
  /** Restore to a new / existing volume (tracked op + poll + "Open volume" link). */
  restoreBackup: (values: RestoreBackupValues) => void;
  /** Edit name/description (synchronous PUT through a tracked mutation). */
  editBackup: (values: EditBackupValues) => void;
  /**
   * Delete one or many backups (fan-out DELETE by id). Drives ONE tracked Sonner
   * operation for every outcome (single / all-success / all-fail / partial), with
   * Cinder's verbatim 400 surfaced and a Retry action. Never throws.
   */
  removeBackups: (targets: DeleteTarget[]) => Promise<void>;
}

export function useBackupActions(): UseBackupActionsResult {
  const router = useRouter();
  const queryClient = useQueryClient();
  const edit = useBackupEdit();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.backups.lists });
  }, [queryClient]);

  const removeBackups = useCallback(
    (targets: DeleteTarget[]): Promise<void> => runBackupDelete(targets, invalidate),
    [invalidate],
  );

  const createBackup = useCallback(
    (values: CreateBackupValues) => {
      startBackupCreate(values, router);
    },
    [router],
  );

  const restoreBackup = useCallback(
    (values: RestoreBackupValues) => {
      startBackupRestore(values, router);
    },
    [router],
  );

  const editBackup = useCallback(
    (values: EditBackupValues) => {
      edit.mutate(values);
    },
    [edit],
  );

  return { createBackup, restoreBackup, editBackup, removeBackups };
}
