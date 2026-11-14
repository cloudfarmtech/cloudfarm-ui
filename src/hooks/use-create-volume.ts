"use client";

/**
 * use-create-volume.ts — the Create-Volume flow, as a BACKGROUND tracked op.
 *
 * There is no provisioning screen. On submit the client navigates to `/volumes`
 * immediately and the create runs as ONE global toast:
 *
 *   POST {cinder}/volumes  (body from `buildCreateVolumeBody`)
 *     → tracked op "Creating Volume {name}"  (pending)
 *     → `Volume “{name}” is being created`  (accepted) | the surfaced fault (error)
 *
 * Cinder returns the volume in `creating`, so acceptance is all the response
 * confirms and the operation ends there. Provisioning belongs to the Volumes
 * table's status column: a toast that never claims "Created" can never get ahead
 * of the row that still says "Creating".
 *
 * The op is driven by the DETACHED `trackOperation` runner against the global
 * store, so it survives the create page unmounting on navigation.
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";

import * as cinder from "@/lib/openstack/cinder";
import { getQueryClient } from "@/lib/query-client";
import {
  opTitle,
  stateReportTitle,
  trackOperation,
  VERBS,
  createErrorBody,
  type TrackStore,
  type TrackedOperationHandle,
} from "@/lib/notifications";
import { qk } from "@/lib/query-keys";
import { serviceErrorMessage } from "@/lib/openstack/errors";

/** The screen's form shape (resolved from the live pickers). */
export interface VolumeCreateForm {
  name: string;
  size: number;
  volumeType?: string;
  availabilityZone?: string;
  description?: string;
  metadata?: Record<string, string>;
  /** Boot/source — exactly one of these (or none for an empty volume). */
  imageRef?: string;
  snapshotId?: string;
  sourceVolid?: string;
}

export function buildCreateVolumeBody(form: VolumeCreateForm): cinder.CreateVolumeBody {
  return {
    volume: {
      size: form.size,
      name: form.name.trim() || undefined,
      description: form.description?.trim() || undefined,
      volume_type: form.volumeType || undefined,
      availability_zone: form.availabilityZone || undefined,
      imageRef: form.imageRef || undefined,
      snapshot_id: form.snapshotId || undefined,
      source_volid: form.sourceVolid || undefined,
      metadata:
        form.metadata && Object.keys(form.metadata).length > 0
          ? form.metadata
          : undefined,
    },
  };
}

/**
 * The create-ERROR toast BODY: calm first-person-plural framing wrapping the
 * VERBATIM backend mutation fault — `We couldn't create the volume. {fault}`
 * (docs/UI-CONVENTIONS.md, "Notifications"; CONTRIBUTING.md, "Required states").
 * The fault is surfaced verbatim; this line only frames it. Calm same-voice
 * fallback when the backend gave no usable message. Pure export so the wording
 * is unit-asserted.
 */
export function volumeCreateErrorBody(fault?: string): string {
  return createErrorBody("volumes", fault);
}

/* ------------------------------- detached run ----------------------------- */

// When the user left the name blank, omit the name slot ("Creating Volume")
// rather than inventing the literal word "volume".
const volName = (form: VolumeCreateForm): string => form.name.trim();

/**
 * Start the create as a detached tracked op (POST → accepted|fail). Pure
 * of React — safe to call right before navigating away. Returns the op handle so
 * a test (or a caller) can await the terminal state. The store is injectable for
 * unit tests; production uses the real global store.
 */
export function startVolumeCreate(
  form: VolumeCreateForm,
  store?: TrackStore,
  successAction?: (id: string) => { label: string; onClick: () => void },
): TrackedOperationHandle<string> {
  const name = volName(form);
  const body = buildCreateVolumeBody(form);

  return trackOperation<string>(
    {
      title: opTitle("pending", { verb: VERBS.create, type: "volumes", name }),
      resource: { type: "volume", name },
      run: async () => {
        const { volume } = await cinder.createVolume(body);
        return volume.id;
      },
      terminal: "accepted",
      successTitle: stateReportTitle(VERBS.create, { type: "volumes", name }),
      errorTitle: opTitle("error", { verb: VERBS.create, type: "volumes", name }),
      // Frame the VERBATIM Cinder fault (or the poll-terminal error state) in the
      // create-error voice. That body carries no "(HTTP N)" suffix, so drop the
      // parsed fault code from the failure patch.
      errorMessage: (err) => volumeCreateErrorBody(serviceErrorMessage(err).message),
      dropCodeOnOverride: true,
      successAction,
      // The launcher navigates to the list in the same tick as this op starts, so
      // the list's own mount-refetch can land BEFORE the backend accepted the
      // POST. Refresh the moment it has, or the new row stays absent until the
      // list's own transition-poll happens to catch it.
      onSuccess: () => {
        void getQueryClient().invalidateQueries({ queryKey: qk.volumes.all });
      },
    },
    store,
  );
}

/* --------------------------------- hook ----------------------------------- */

/**
 * The Create-Volume launcher the form uses. Returns a `launch(form)` that starts
 * the detached tracked op and navigates to the list — no provisioning screen.
 */
export function useVolumeCreateLauncher(): (form: VolumeCreateForm) => void {
  const router = useRouter();
  return useCallback(
    (form: VolumeCreateForm) => {
      // Start FIRST (the loading toast appears), then navigate — the op runs on
      // the global store and outlives this page's unmount.
      startVolumeCreate(form, undefined, (id) => ({
        label: "Open volume",
        onClick: () => router.push(`/volumes/${id}`),
      })).result.catch(() => {
        /* failure is surfaced on the error toast; nothing to do here */
      });
      router.push("/volumes");
    },
    [router],
  );
}
