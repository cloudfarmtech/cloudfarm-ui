"use client";

/**
 * use-volume-metadata-actions.ts — the per-row metadata writes behind the
 * Volumes-detail Metadata section (a per-row inline model, mirroring
 * images-detail Properties). Each op is ONE key, DIRECT to Cinder via the proxy
 * + X-Auth-Token:
 *
 *   add    → POST   /volumes/{id}/metadata        { metadata: {k:v} }  (MERGE)
 *   edit   → PUT    /volumes/{id}/metadata/{key}  { meta: {k:v} }      (merge-one)
 *   remove → DELETE /volumes/{id}/metadata/{key}                       (404 benign)
 *
 * NONE of these use the REPLACE-all `PUT /volumes/{id}/metadata` (which would wipe
 * every other pair). Every mutation is a tracked Sonner toast (pending → success |
 * error, Cinder fault surfaced VERBATIM via `formatServiceError`) and invalidates
 * the volume-detail query tree so `view.metadata` reflects the change — mirroring
 * `useImageDetailActions`' add/edit/removeProperty.
 */

import * as cinder from "@/lib/openstack/cinder";
import { propertyTitle, useTrackedMutation, VERBS } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";
import { formatServiceError } from "@/lib/openstack/errors";

const TYPE = "volumes";
// Invalidated on each terminal success so the detail read refetches and the
// Metadata section reflects the add / edit / remove (the removed row drops).
const INVALIDATE = [qk.volumeDetail.all];

export interface UseVolumeMetadataActionsResult {
  /**
   * Add one new key/value pair (POST — merge; other pairs kept).
   *
   * Returns the settled promise, NOT void: KeyValueSection's in-row editor
   * awaits it and keeps itself open with the operator's value when it rejects.
   * `settleOperation` rethrows after failing the tracked toast, so the verbatim
   * Cinder fault still reaches the operator through the toast — the rejection is
   * purely what tells the editor not to close.
   */
  addMetadata: (key: string, value: string) => Promise<unknown>;
  /** Edit one existing key's value (PUT /metadata/{key} — value-only). Same promise contract. */
  editMetadata: (key: string, value: string) => Promise<unknown>;
  /** Remove one key (DELETE /metadata/{key}; a 404 is benign). Fire-and-forget:
   *  removal rides a ConfirmDialog, which has no editor to keep open. */
  removeMetadata: (key: string) => void;
}

/**
 * Wire the three per-row metadata mutations for a single volume. `volumeName`
 * feeds the tracked-toast titles; the volume-detail query tree is invalidated on
 * success so the section refetches.
 */
export function useVolumeMetadataActions(
  volumeId: string,
  volumeName: string,
): UseVolumeMetadataActionsResult {
  const add = useTrackedMutation<unknown, { key: string; value: string }>({
    mutationFn: ({ key, value }) => cinder.addMetadataItem(volumeId, key, value),
    messages: {
      pending: ({ key }) => propertyTitle("pending", { verb: VERBS.update, property: key, type: TYPE, name: volumeName }),
      success: (_d, { key }) => propertyTitle("success", { verb: VERBS.update, property: key, type: TYPE, name: volumeName }),
      error: (err) => formatServiceError(err),
      failure: (_e, { key }) => propertyTitle("error", { verb: VERBS.update, property: key, type: TYPE, name: volumeName }),
    },
    resource: { type: TYPE, id: volumeId, name: volumeName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  const edit = useTrackedMutation<unknown, { key: string; value: string }>({
    mutationFn: ({ key, value }) => cinder.updateMetadataItem(volumeId, key, value),
    messages: {
      pending: ({ key }) => propertyTitle("pending", { verb: VERBS.edit, property: key, type: TYPE, name: volumeName }),
      success: (_d, { key }) => propertyTitle("success", { verb: VERBS.edit, property: key, type: TYPE, name: volumeName }),
      error: (err) => formatServiceError(err),
      failure: (_e, { key }) => propertyTitle("error", { verb: VERBS.edit, property: key, type: TYPE, name: volumeName }),
    },
    resource: { type: TYPE, id: volumeId, name: volumeName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  const remove = useTrackedMutation<void, string>({
    mutationFn: (key) => cinder.removeMetadataItem(volumeId, key),
    messages: {
      pending: (key) => propertyTitle("pending", { verb: VERBS.remove, property: key, type: TYPE, name: volumeName }),
      success: (_d, key) => propertyTitle("success", { verb: VERBS.remove, property: key, type: TYPE, name: volumeName }),
      error: (err) => formatServiceError(err),
      failure: (_e, key) => propertyTitle("error", { verb: VERBS.remove, property: key, type: TYPE, name: volumeName }),
    },
    resource: { type: TYPE, id: volumeId, name: volumeName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  return {
    addMetadata: (key, value) => add.mutateAsync({ key, value }),
    editMetadata: (key, value) => edit.mutateAsync({ key, value }),
    removeMetadata: remove.mutate,
  };
}
