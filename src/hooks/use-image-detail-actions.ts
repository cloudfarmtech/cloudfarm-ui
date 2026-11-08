"use client";

/**
 * use-image-detail-actions.ts — maps every Glance image detail-page mutation to
 * its call as a tracked-toast operation, mirroring
 * use-network-detail-actions / use-volume-actions.
 *
 * Transport: all writes go DIRECT to Glance via the
 * proxy + X-Auth-Token (skyline `/api/v1/*` is read-only and used for none):
 *   - Edit metadata  → PATCH  /v2/images/{id}   (json-patch media type)
 *       Content-Type: application/openstack-images-v2.1-json-patch
 *       diffed ops for name / visibility / min_disk / min_ram / protected.
 *       disk_format / container_format are IMMUTABLE post-data → NEVER patched.
 *   - Edit tags      → PATCH  /v2/images/{id}   replace /tags
 *   - Add/Edit/Remove property (os_ / hw_ string k/v)
 *                    → PATCH  /v2/images/{id}   add | replace | remove /<key>
 *   - Protect/Unprotect, Deactivate/Reactivate, Delete — REUSED from the list
 *     runner `useImageActions` (one place owns the json-patch /protected, the
 *     POST /actions/{de,re}activate, and the protected-blocked DELETE fan-out
 *     with its 403/409 verbatim surfacing). The detail query is invalidated
 *     alongside the list on success, and Delete navigates back to /images.
 *   - Download — NONE. Skyline-console has no in-browser image download; a
 *     Blob-download of a multi-GB image OOMs/hangs the tab. The action bar's
 *     "Download via CLI" instead opens a dialog with the `openstack image
 *     save` command (images-detail-view.ts `imageSaveCommand`) — no mutation,
 *     no network call, so it is not modeled here.
 *
 * Every PATCH invalidates the `["image-detail"]` and `["images","list"]` query
 * trees so the detail page and the list both refresh.
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";

import * as glance from "@/lib/openstack/glance";
import type { GlanceJsonPatchOp } from "@/lib/openstack/glance";
import {
  useTrackedMutation,
  propertyTitle,
  VERBS,
} from "@/lib/notifications";
import { useImageActions, glanceErrorMessage } from "@/hooks/use-image-actions";
import type { ImageRow, ImageVisibility } from "@/app/[type]/_components/image-config";
import type { ImageDetailView } from "@/app/[type]/[id]/_components/images-detail-view";
import { qk } from "@/lib/query-keys";

/* ------------------------------ submit payloads --------------------------- */

export interface EditImageValues {
  name: string;
  visibility: ImageVisibility;
  minDisk: number;
  minRam: number;
  protected: boolean;
}

/* ------------------------------ patch builders ---------------------------- */
// Pure, side-effect-free builders so the json-patch bodies can be asserted
// directly.

/**
 * Diff the Edit-metadata dialog values against the current view and emit only the
 * CHANGED fields as `replace` ops. name/visibility/min_disk/min_ram/protected are
 * always present on a Glance image so `replace` is safe. disk_format /
 * container_format are NEVER included (immutable once data exists).
 */
export function buildMetadataPatch(
  view: ImageDetailView,
  v: EditImageValues,
): GlanceJsonPatchOp[] {
  const ops: GlanceJsonPatchOp[] = [];
  const name = v.name.trim();
  if (name !== view.name) ops.push({ op: "replace", path: "/name", value: name });
  if (v.visibility !== view.visibility)
    ops.push({ op: "replace", path: "/visibility", value: v.visibility });
  if (v.minDisk !== view.minDisk)
    ops.push({ op: "replace", path: "/min_disk", value: v.minDisk });
  if (v.minRam !== view.minRam)
    ops.push({ op: "replace", path: "/min_ram", value: v.minRam });
  if (v.protected !== view.protected)
    ops.push({ op: "replace", path: "/protected", value: v.protected });
  return ops;
}

/** Replace the whole tags array (Glance always returns `/tags`, possibly empty).
 *  The array goes in ONE replace, so a single over-long tag fails the whole
 *  save — the Edit-tags dialog caps a chip at `GLANCE_TAG_MAX` before it can
 *  get here. */
export function buildTagsPatch(tags: string[]): GlanceJsonPatchOp[] {
  return [{ op: "replace", path: "/tags", value: tags }];
}

/** RFC-6901 json-pointer escaping for a property key used as a `/key` path. */
export function jsonPointer(key: string): string {
  return `/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
}

/* ----------------------------- ImageRow adapter --------------------------- */
// The list runner (useImageActions) operates on `ImageRow`; project the detail
// view onto one so protect/deactivate/delete reuse the SAME code path.
function toRow(view: ImageDetailView): ImageRow {
  return {
    id: view.id,
    name: view.name,
    status: view.status,
    visibility: view.visibility,
    disk_format: view.diskFormat,
    container_format: view.containerFormat,
    size: view.size,
    protected: view.protected,
    min_disk: view.minDisk,
    min_ram: view.minRam,
    owner: view.owner.id,
    created_at: "",
  };
}

const INVALIDATE: QueryKey[] = [qk.imageDetail.all, qk.images.lists];

/* ---------------------------------- hook ---------------------------------- */

export interface UseImageDetailActionsResult {
  editMetadata: (values: EditImageValues) => void;
  editTags: (tags: string[]) => void;
  /**
   * Add one new property (json-patch `add /<key>`).
   *
   * Returns the settled promise, NOT void: KeyValueSection's in-row editor
   * awaits it and keeps itself open with the operator's value when it rejects.
   * `settleOperation` rethrows after failing the tracked toast, so the verbatim
   * Glance fault still reaches the operator through the toast — the rejection
   * is purely what tells the editor not to close.
   */
  addProperty: (key: string, value: string) => Promise<unknown>;
  /** Edit one existing property's value (json-patch `replace /<key>`). Same promise contract. */
  editProperty: (key: string, value: string) => Promise<unknown>;
  /** Remove one property (json-patch `remove /<key>`). Fire-and-forget:
   *  removal rides a ConfirmDialog, which has no editor to keep open. */
  removeProperty: (key: string) => void;
  /** Set/clear the protected flag (reuses the list runner). */
  protect: (next: boolean) => void;
  /** Deactivate (true) / reactivate (false) — admin only (reuses the list runner). */
  deactivate: (deactivate: boolean) => void;
  /** Pre-flight + DELETE, then navigate back to /images on success. */
  deleteImage: () => Promise<void>;
}

export function useImageDetailActions(
  view: ImageDetailView,
): UseImageDetailActionsResult {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { protect: listProtect, deactivate: listDeactivate, runDelete } =
    useImageActions();

  const imageName = view.name || view.id;

  const invalidateDetail = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.imageDetail.all });
  }, [queryClient]);

  /* ---- Edit metadata (json-patch diff) ---- */
  const editMeta = useTrackedMutation<unknown, EditImageValues>({
    mutationFn: (v) => {
      const ops = buildMetadataPatch(view, v);
      // No effective change — resolve without a request (Glance rejects an empty
      // patch with 400; an untouched Save should be a silent no-op success).
      return ops.length ? glance.patchImage(view.id, ops) : Promise.resolve(undefined);
    },
    messages: {
      pending: () => propertyTitle("pending", { verb: VERBS.edit, property: "Metadata", type: "images", name: imageName }),
      success: () => propertyTitle("success", { verb: VERBS.edit, property: "Metadata", type: "images", name: imageName }),
      error: (err) => glanceErrorMessage(err),
      failure: () => propertyTitle("error", { verb: VERBS.edit, property: "Metadata", type: "images", name: imageName }),
    },
    resource: { type: "image", id: view.id, name: imageName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Edit tags (json-patch replace /tags) ---- */
  const editTagsMut = useTrackedMutation<unknown, string[]>({
    mutationFn: (tags) => glance.patchImage(view.id, buildTagsPatch(tags)),
    messages: {
      pending: () => propertyTitle("pending", { verb: VERBS.edit, property: "Tags", type: "images", name: imageName }),
      success: () => propertyTitle("success", { verb: VERBS.edit, property: "Tags", type: "images", name: imageName }),
      error: (err) => glanceErrorMessage(err),
      failure: () => propertyTitle("error", { verb: VERBS.edit, property: "Tags", type: "images", name: imageName }),
    },
    resource: { type: "image", id: view.id, name: imageName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Add / Edit property (json-patch add | replace /<key>) ---- */
  const addProp = useTrackedMutation<unknown, { key: string; value: string }>({
    mutationFn: ({ key, value }) =>
      glance.patchImage(view.id, [{ op: "add", path: jsonPointer(key), value }]),
    messages: {
      pending: ({ key }) => propertyTitle("pending", { verb: VERBS.update, property: key, type: "images", name: imageName }),
      success: (_d, { key }) => propertyTitle("success", { verb: VERBS.update, property: key, type: "images", name: imageName }),
      error: (err) => glanceErrorMessage(err),
      failure: (_e, { key }) => propertyTitle("error", { verb: VERBS.update, property: key, type: "images", name: imageName }),
    },
    resource: { type: "image", id: view.id, name: imageName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  const editProp = useTrackedMutation<unknown, { key: string; value: string }>({
    mutationFn: ({ key, value }) =>
      glance.patchImage(view.id, [{ op: "replace", path: jsonPointer(key), value }]),
    messages: {
      pending: ({ key }) => propertyTitle("pending", { verb: VERBS.edit, property: key, type: "images", name: imageName }),
      success: (_d, { key }) => propertyTitle("success", { verb: VERBS.edit, property: key, type: "images", name: imageName }),
      error: (err) => glanceErrorMessage(err),
      failure: (_e, { key }) => propertyTitle("error", { verb: VERBS.edit, property: key, type: "images", name: imageName }),
    },
    resource: { type: "image", id: view.id, name: imageName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  const removeProp = useTrackedMutation<unknown, string>({
    mutationFn: (key) =>
      glance.patchImage(view.id, [{ op: "remove", path: jsonPointer(key) }]),
    messages: {
      pending: (key) => propertyTitle("pending", { verb: VERBS.delete, property: key, type: "images", name: imageName }),
      success: (_d, key) => propertyTitle("success", { verb: VERBS.delete, property: key, type: "images", name: imageName }),
      error: (err) => glanceErrorMessage(err),
      failure: (_e, key) => propertyTitle("error", { verb: VERBS.delete, property: key, type: "images", name: imageName }),
    },
    resource: { type: "image", id: view.id, name: imageName },
    invalidateKeys: INVALIDATE,
    retry: true,
  });

  /* ---- Protect / Deactivate (reuse the list runner + invalidate detail) ---- */
  const protect = useCallback(
    (next: boolean) => {
      void listProtect(toRow(view), next).then(invalidateDetail).catch(() => {});
    },
    [listProtect, view, invalidateDetail],
  );

  const deactivate = useCallback(
    (deactivateAction: boolean) => {
      void listDeactivate(toRow(view), deactivateAction)
        .then(invalidateDetail)
        .catch(() => {});
    },
    [listDeactivate, view, invalidateDetail],
  );

  /* ---- Delete (reuse the list runner + navigate) ---- */
  const deleteImage = useCallback(async () => {
    const results = await runDelete([toRow(view)]);
    if (results[0]?.outcome === "done") router.push("/images");
  }, [runDelete, view, router]);

  return {
    editMetadata: editMeta.mutate,
    editTags: editTagsMut.mutate,
    addProperty: (key, value) => addProp.mutateAsync({ key, value }),
    editProperty: (key, value) => editProp.mutateAsync({ key, value }),
    removeProperty: removeProp.mutate,
    protect,
    deactivate,
    deleteImage,
  };
}
