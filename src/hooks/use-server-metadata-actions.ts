"use client";

/**
 * use-server-metadata-actions.ts — the per-row metadata writes behind the
 * Instance-detail Metadata section (per-row inline model, mirroring
 * volumes-detail Metadata and images-detail Properties). Each op is ONE key,
 * DIRECT to Nova via the proxy + X-Auth-Token:
 *
 *   add    → POST   /servers/{id}/metadata        { metadata: {k:v} }  (MERGE)
 *   edit   → PUT    /servers/{id}/metadata/{key}  { meta: {k:v} }      (merge-one)
 *   remove → DELETE /servers/{id}/metadata/{key}                       (404 benign)
 *
 * NONE of these use the REPLACE-all `PUT /servers/{id}/metadata` (which would wipe
 * every other pair). Every mutation is a tracked Sonner toast (pending → success |
 * error, Nova fault surfaced VERBATIM via `formatServiceError`) and invalidates the
 * server-detail query tree so `view.overview.metadata` reflects the change.
 */

import * as nova from "@/lib/openstack/nova";
import { propertyTitle, useTrackedMutation, VERBS } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";
import { formatServiceError } from "@/lib/openstack/errors";

const TYPE = "servers";
// Invalidated on each terminal success so the detail read refetches and the
// Metadata section reflects the add / edit / remove (the removed row drops).
const INVALIDATE = [qk.serverDetail.all];

export interface UseServerMetadataActionsResult {
  /**
   * Add one new key/value pair (POST — merge; other pairs kept).
   *
   * Returns the settled promise, NOT void: KeyValueSection's in-row editor
   * awaits it and keeps itself open with the operator's value when it rejects.
   * `settleOperation` rethrows after failing the tracked toast, so the verbatim
   * Nova fault still reaches the operator through the toast — the rejection is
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
 * Wire the three per-row metadata mutations for a single instance. `serverName`
 * feeds the tracked-toast titles; the server-detail query tree is invalidated on
 * success so the section refetches.
 */
export function useServerMetadataActions(
  serverId: string,
  serverName: string,
): UseServerMetadataActionsResult {
  const add = useTrackedMutation<unknown, { key: string; value: string }>({
    mutationFn: ({ key, value }) => nova.addServerMetadataItem(serverId, key, value),
    messages: {
      pending: ({ key }) => propertyTitle("pending", { verb: VERBS.update, property: key, type: TYPE, name: serverName }),
      success: (_d, { key }) => propertyTitle("success", { verb: VERBS.update, property: key, type: TYPE, name: serverName }),
      error: (err) => formatServiceError(err),
      failure: (_e, { key }) => propertyTitle("error", { verb: VERBS.update, property: key, type: TYPE, name: serverName }),
    },
    resource: { type: TYPE, id: serverId, name: serverName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  const edit = useTrackedMutation<unknown, { key: string; value: string }>({
    mutationFn: ({ key, value }) => nova.updateServerMetadataItem(serverId, key, value),
    messages: {
      pending: ({ key }) => propertyTitle("pending", { verb: VERBS.edit, property: key, type: TYPE, name: serverName }),
      success: (_d, { key }) => propertyTitle("success", { verb: VERBS.edit, property: key, type: TYPE, name: serverName }),
      error: (err) => formatServiceError(err),
      failure: (_e, { key }) => propertyTitle("error", { verb: VERBS.edit, property: key, type: TYPE, name: serverName }),
    },
    resource: { type: TYPE, id: serverId, name: serverName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  const remove = useTrackedMutation<void, string>({
    mutationFn: (key) => nova.removeServerMetadataItem(serverId, key),
    messages: {
      pending: (key) => propertyTitle("pending", { verb: VERBS.remove, property: key, type: TYPE, name: serverName }),
      success: (_d, key) => propertyTitle("success", { verb: VERBS.remove, property: key, type: TYPE, name: serverName }),
      error: (err) => formatServiceError(err),
      failure: (_e, key) => propertyTitle("error", { verb: VERBS.remove, property: key, type: TYPE, name: serverName }),
    },
    resource: { type: TYPE, id: serverId, name: serverName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  return {
    addMetadata: (key, value) => add.mutateAsync({ key, value }),
    editMetadata: (key, value) => edit.mutateAsync({ key, value }),
    removeMetadata: remove.mutate,
  };
}
