"use client";

/**
 * use-snapshot-actions.ts — the write actions behind the Snapshots list
 * (`/volume-snapshots`): create (source-volume picker + conditional Force),
 * edit (name/description), create-volume-from-snapshot (cross-resource restore
 * with a deep-link to the new volume), and delete (single + bulk fan-out). All
 * DIRECT to Cinder via the proxy + X-Auth-Token; skyline has no snapshot write
 * endpoint and none is used (CONTRIBUTING.md, "API and transport" — no raw fetch in
 * components).
 *
 * Settle model:
 *  - create → SYNCHRONOUS 202, then poll `getSnapshot` creating → available |
 *    error (detached `trackOperation`, so the dialog can close immediately).
 *  - create-volume-from-snapshot → 202, then poll the NEW volume to `available`;
 *    the success toast carries an "Open volume" deep-link to `/volumes/{id}`
 *    (the operations-store `action` slot — the plain toast wrapper has none).
 *  - edit → SYNCHRONOUS 200 (tracked mutation, no poll).
 *  - delete → fan-out one DELETE per id with PARTIAL SUCCESS first-class, through
 *    ONE tracked Sonner operation (no result modal). A Cinder 400 (dependent
 *    volumes/snapshots) is surfaced VERBATIM via `formatServiceError`; the row is
 *    kept (the failed delete leaves it) and the error toast offers Retry.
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
import type { CreateSnapshotValues } from "@/app/[type]/_components/CreateSnapshotDialog";
import type { CreateVolumeValues } from "@/app/[type]/_components/CreateVolumeFromSnapshotDialog";
import type { EditSnapshotValues } from "@/app/[type]/_components/EditSnapshotDialog";
import type { ConfirmTarget as DeleteTarget } from "@/components/patterns/ConfirmDialog";
import { qk } from "@/lib/query-keys";
import { formatServiceError, serviceErrorMessage } from "@/lib/openstack/errors";

const SNAPSHOT_TYPE = "volume-snapshots";

/* ---------------------------------- create -------------------------------- */

/**
 * Start the create-snapshot flow as a detached tracked op (POST → poll → succeed
 * | fail). `force` is sent ONLY when an in-use volume was picked (the dialog gates
 * the Force toggle on in-use). Pure of React except for the query invalidate.
 */
export function startSnapshotCreate(
  values: CreateSnapshotValues,
  router: { push: (href: string) => void },
): void {
  const name = values.name.trim() || `${values.sourceName}-snap`;
  const handle = trackOperation<string>({
    title: opTitle("pending", { verb: VERBS.create, type: SNAPSHOT_TYPE, name }),
    resource: { type: SNAPSHOT_TYPE, name },
    run: async () => {
      const { snapshot } = await cinder.createSnapshot({
        snapshot: {
          volume_id: values.volumeId,
          // Send the SAME derived name the toast announces, so the user is never
          // told a name and then finds an unnamed row in the list. The dialog's
          // own placeholder offers `<source>-snap`, so honouring it is what the
          // screen promises.
          name,
          description: values.description.trim() || undefined,
          // Only attach force for an in-use source (the dialog set it true then).
          force: values.force ? true : undefined,
        },
      });
      return snapshot.id;
    },
    // Cinder returns the snapshot in `creating`. Acceptance is the terminal
    // outcome; the Snapshots table's status column carries the rest.
    terminal: "accepted",
    successTitle: stateReportTitle(VERBS.create, { type: SNAPSHOT_TYPE, name }),
    // List-only resource (no per-id snapshot detail route) → the collection deep-link.
    successAction: { label: "Open snapshots", onClick: () => router.push("/volume-snapshots") },
    errorTitle: opTitle("error", { verb: VERBS.create, type: SNAPSHOT_TYPE, name }),
    // Frame the VERBATIM Cinder fault (or the poll-terminal error-state fault)
    // in the standard create-error voice.
    errorMessage: (err) => createErrorBody(SNAPSHOT_TYPE, serviceErrorMessage(err).message),
    dropCodeOnOverride: true,
    onSuccess: () => {
      void getQueryClient().invalidateQueries({ queryKey: qk.snapshots.lists });
      // The Volume-create "From snapshot" source picker caches this list under
      // a separate key (`volume-picker`) with its own 5-minute staleTime —
      // without this it keeps serving a stale snapshot list for up to 5
      // minutes after a new snapshot becomes available.
      void getQueryClient().invalidateQueries({ queryKey: qk.volumePicker.all });
    },
  });
  void handle.result.catch(() => {
    /* failure surfaces on the error toast; nothing to do here */
  });
}

/* ---------------------- create volume from snapshot ----------------------- */

/**
 * Start the cross-resource restore as a detached tracked op (POST → poll the new
 * volume → succeed | fail). On success the toast offers an "Open volume"
 * deep-link to the new volume's detail page (fed the REAL created id, set in the
 * same terminal succeed via `successAction`).
 */
export function startVolumeFromSnapshot(
  values: CreateVolumeValues,
  router: { push: (href: string) => void },
): void {
  const name = values.name.trim();
  const handle = trackOperation<string>({
    title: opTitle("pending", { verb: VERBS.create, type: "volumes", name }),
    resource: { type: "volume", name },
    run: async () => {
      const { volume } = await cinder.createVolumeFromSnapshot({
        snapshot_id: values.snapshotId,
        size: values.size,
        name: values.name,
      });
      return volume.id;
    },
    // Cinder returns the new volume in `creating`. Acceptance is the terminal
    // outcome; the Volumes table's status column carries the provisioning.
    terminal: "accepted",
    successTitle: stateReportTitle(VERBS.create, { type: "volumes", name }),
    successDescription: "Provisioning from the snapshot.",
    successAction: (id) => ({
      label: "Open volume",
      onClick: () => router.push(`/volumes/${id}`),
    }),
    errorTitle: opTitle("error", { verb: VERBS.create, type: "volumes", name }),
    onSuccess: () => {
      void getQueryClient().invalidateQueries({ queryKey: qk.volumes.all });
    },
  });
  void handle.result.catch(() => {});
}

/* ----------------------------------- edit --------------------------------- */

/** Vars for the snapshot edit mutation (id + the new name/description). */
export type EditSnapshotVars = EditSnapshotValues;

/**
 * Edit a snapshot's name / description (synchronous PUT). One tracked mutation;
 * invalidates the list on success so the row reflects the new values.
 */
export function useSnapshotEdit() {
  return useTrackedMutation<unknown, EditSnapshotVars>({
    mutationFn: (v) =>
      cinder.updateSnapshot(v.id, {
        name: v.name.trim(),
        description: v.description.trim(),
      }),
    messages: {
      pending: (v) => opTitle("pending", { verb: VERBS.edit, type: SNAPSHOT_TYPE, name: v.name }),
      success: (_d, v) => opTitle("success", { verb: VERBS.edit, type: SNAPSHOT_TYPE, name: v.name }),
      failure: (_e, v) => opTitle("error", { verb: VERBS.edit, type: SNAPSHOT_TYPE, name: v.name }),
      error: (err) => formatServiceError(err),
    },
    resource: (v) => ({ type: SNAPSHOT_TYPE, id: v.id, name: v.name }),
    invalidateKeys: [qk.snapshots.lists],
    retry: true,
  });
}

/* ---------------------------------- delete -------------------------------- */

/**
 * Delete one or many snapshots; `runBulkDelete` owns the outcome matrix and the
 * Retry. No pending body: the delete toast is title-only for both single and
 * bulk (no service-name description).
 */
function runSnapshotDelete(targets: DeleteTarget[], invalidate: () => void): Promise<void> {
  return runBulkDelete(targets, {
    type: SNAPSHOT_TYPE,
    deleteOne: (t) => cinder.deleteSnapshot(t.id),
    // Verbatim Cinder fault — e.g. "Snapshot has dependent volumes. (HTTP 400)".
    fault: (err) => formatServiceError(err),
    invalidate,
  });
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseSnapshotActionsResult {
  /** Create a snapshot (detached tracked op: POST → poll → terminal toast). */
  createSnapshot: (values: CreateSnapshotValues) => void;
  /** Edit name/description (synchronous PUT through a tracked mutation). */
  editSnapshot: (values: EditSnapshotValues) => void;
  /** Provision a new volume from a snapshot (tracked op + "Open volume" link). */
  createVolumeFromSnapshot: (values: CreateVolumeValues) => void;
  /**
   * Delete one or many snapshots (fan-out DELETE by id). Drives ONE tracked Sonner
   * operation for every outcome (single / all-success / all-fail / partial), with
   * Cinder's verbatim 400 surfaced and a Retry action. Never throws.
   */
  removeSnapshots: (targets: DeleteTarget[]) => Promise<void>;
}

export function useSnapshotActions(): UseSnapshotActionsResult {
  const router = useRouter();
  const queryClient = useQueryClient();
  const edit = useSnapshotEdit();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.snapshots.lists });
    // Keep the Volume-create "From snapshot" picker's cache in sync — see the
    // comment in startSnapshotCreate's onSuccess above.
    void queryClient.invalidateQueries({ queryKey: qk.volumePicker.all });
  }, [queryClient]);

  const removeSnapshots = useCallback(
    (targets: DeleteTarget[]): Promise<void> => runSnapshotDelete(targets, invalidate),
    [invalidate],
  );

  const createSnapshot = useCallback(
    (values: CreateSnapshotValues) => {
      startSnapshotCreate(values, router);
    },
    [router],
  );

  const createVolumeFromSnapshot = useCallback(
    (values: CreateVolumeValues) => {
      startVolumeFromSnapshot(values, router);
    },
    [router],
  );

  const editSnapshot = useCallback(
    (values: EditSnapshotValues) => {
      edit.mutate(values);
    },
    [edit],
  );

  return { createSnapshot, editSnapshot, createVolumeFromSnapshot, removeSnapshots };
}
