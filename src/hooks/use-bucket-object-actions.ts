"use client";

/**
 * use-bucket-object-actions.ts — deleting objects and folders from the browser.
 *
 * A folder is not a thing Swift can delete. It is a listing artefact derived
 * from `delimiter=/`, so "delete this folder" is really *list every object
 * under this prefix, at every depth, then delete all of them*. Two consequences
 * shape this file:
 *
 *  1. **List, then confirm.** The expansion runs BEFORE the confirm opens its
 *     gate, so the dialog's facts band can state how many objects are about to
 *     go. A confirm that says "everything inside goes with it" without a number
 *     is an unbounded destructive action — the number is the whole difference.
 *  2. **Chunking is mandatory, not defensive.** `bulk_delete` refuses more than
 *     1000 paths per request, and a folder of 4000 objects is ordinary.
 *
 * `bulkDeleteObjects` answers **200 even when individual deletions failed**,
 * reporting them in the body, so the fan-out is resolved from the per-path
 * error list and not from the HTTP status.
 */

import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import * as swift from "@/lib/openstack/swift";
import { useScope } from "@/hooks/use-overview";
import { bulkTitle, opTitle, trackBulkOperation, VERBS } from "@/lib/notifications";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { qk } from "@/lib/query-keys";
import type { BrowserEntry } from "@/hooks/use-bucket-objects";

/** What a pending delete will actually remove, once folders are expanded. */
export interface DeleteExpansion {
  /** Every full object name to delete, folder markers included. */
  names: string[];
  /** Selected rows that are folders. */
  folderCount: number;
  /** Selected rows that are objects. */
  objectCount: number;
}

/* ------------------------------- expansion --------------------------------- */

/**
 * List every object a selection removes: the selected objects plus every
 * object under each selected folder, at every depth.
 *
 * A folder can hold hundreds of thousands of objects, more than a spread into
 * `push()` takes as call arguments, so its names are appended one by one.
 */
export async function expandDeleteSelection(
  bucket: string,
  objects: BrowserEntry[],
  folders: BrowserEntry[],
): Promise<DeleteExpansion> {
  const names = objects.map((o) => o.name);
  for (const folder of folders) {
    const under = await swift.listAllObjectNames(bucket, folder.prefix ?? folder.name);
    for (const name of under) names.push(name);
  }
  // A file and a folder may legitimately share a name (`report` beside
  // `report/`), and a folder marker can also appear under a parent prefix,
  // so the same path can arrive twice. Sending a duplicate would count one
  // deletion as two.
  return {
    names: Array.from(new Set(names)),
    folderCount: folders.length,
    objectCount: objects.length,
  };
}

/**
 * Expand a selection into the object names it really removes.
 *
 * Runs only while a delete confirm is `open`: a selection the user is still
 * building must not fire a recursive listing per checkbox click.
 */
export function useDeleteExpansion(
  bucket: string,
  targets: BrowserEntry[],
  open: boolean,
): { expansion: DeleteExpansion | null; isLoading: boolean; isError: boolean } {
  const { projectId, region } = useScope();
  const folders = targets.filter((t) => t.kind === "folder");
  const objects = targets.filter((t) => t.kind === "object");
  const enabled = open && projectId != null && targets.length > 0;

  const query = useQuery({
    queryKey: [
      ...qk.buckets.all,
      bucket,
      "delete-expansion",
      targets.map((t) => t.id).sort().join("\u0000"),
      projectId,
      region,
    ],
    enabled,
    // A recursive listing is expensive and the answer is only wanted for as
    // long as this dialog is open.
    gcTime: 0,
    staleTime: 0,
    queryFn: () => expandDeleteSelection(bucket, objects, folders),
  });

  // Nothing to expand — an all-objects selection is already its own answer, and
  // making the confirm wait on a query for it would flicker a spinner over a
  // number we already have.
  if (folders.length === 0 && targets.length > 0) {
    return {
      expansion: {
        names: objects.map((o) => o.name),
        folderCount: 0,
        objectCount: objects.length,
      },
      isLoading: false,
      isError: false,
    };
  }

  return {
    expansion: query.data ?? null,
    isLoading: enabled && query.isPending,
    isError: query.isError,
  };
}

/* -------------------------------- deletion --------------------------------- */

export interface UseBucketObjectActionsResult {
  /**
   * Delete every name in `expansion`. Drives ONE tracked operation; never
   * throws — the toast carries both outcomes.
   *
   * `selection` is what the USER picked (three rows), which is what the toast
   * counts; `expansion.names` is what is actually sent (three rows that
   * happened to contain 812 objects).
   */
  /**
   * Delete a selection. Resolves the per-key outcome so the caller can open the
   * report — the toast can only say ONE thing happened, and a delete that
   * refused three of forty keys has to name which three and why each.
   * `null` when nothing was attempted.
   */
  removeEntries: (
    selection: BrowserEntry[],
    expansion: DeleteExpansion,
  ) => Promise<swift.BulkDeleteResult | null>;
}

export function useBucketObjectActions(
  bucket: string,
  onDone?: () => void,
): UseBucketObjectActionsResult {
  const queryClient = useQueryClient();

  const removeEntries = useCallback(
    async (
      selection: BrowserEntry[],
      expansion: DeleteExpansion,
    ): Promise<swift.BulkDeleteResult | null> => {
      let outcome: swift.BulkDeleteResult | null = null;
      if (expansion.names.length === 0) return outcome;

      const single = selection.length === 1 ? selection[0] : null;
      const anyFolder = selection.some((s) => s.kind === "folder");
      // A mixed selection is neither "objects" nor "folders" — "items" is the
      // only noun true of both.
      const type = anyFolder ? (selection.every((s) => s.kind === "folder") ? "folder" : "item") : "object";

      const pendingTitle = single
        ? opTitle("pending", { verb: VERBS.delete, type: single.kind === "folder" ? "folder" : "object", name: single.label })
        : bulkTitle("pending", { verb: VERBS.delete, count: selection.length, type });
      const errorTitle = single
        ? opTitle("error", { verb: VERBS.delete, type: single.kind === "folder" ? "folder" : "object", name: single.label })
        : bulkTitle("error", { verb: VERBS.delete, count: selection.length, type });

      // Both trees: the browser's own listing, and the bucket list, whose
      // cached object count and size a delete changes.
      let refreshed = false;
      const refresh = () => {
        refreshed = true;
        void queryClient.invalidateQueries({ queryKey: qk.buckets.all });
        onDone?.();
      };

      try {
        await trackBulkOperation<swift.BulkDeleteResult>({
          title: pendingTitle,
          errorTitle,
          description:
            expansion.names.length > selection.length
              ? `${expansion.names.length} objects in total.`
              : undefined,
          resource: { type: "buckets", name: bucket },
          run: async () => {
            const merged: swift.BulkDeleteResult = { deleted: 0, errors: [] };
            outcome = merged;
            for (let i = 0; i < expansion.names.length; i += swift.BULK_DELETE_LIMIT) {
              const chunk = expansion.names.slice(i, i + swift.BULK_DELETE_LIMIT);
              let result: swift.BulkDeleteResult;
              try {
                result = await swift.bulkDeleteObjects(bucket, chunk);
              } catch (err) {
                // Earlier chunks are already gone, so the failure says how many.
                if (merged.deleted === 0) throw err;
                throw new Error(
                  `${merged.deleted} of ${expansion.names.length} objects were deleted before the failure: ${parseOpenStackError(err).message}`,
                );
              }
              merged.deleted += result.deleted;
              merged.errors.push(...result.errors);
            }
            return merged;
          },
          afterRun: refresh,
          resolve: (result) => {
            const failed = result.errors.length;
            if (failed === 0) {
              return {
                status: "success",
                title: single
                  ? opTitle("success", {
                      verb: VERBS.delete,
                      type: single.kind === "folder" ? "folder" : "object",
                      name: single.label,
                    })
                  : bulkTitle("success", { verb: VERBS.delete, count: selection.length, type }),
                description: single?.kind === "folder"
                  ? `Its contents were removed from ${bucket}.`
                  : `Removed from ${bucket}.`,
              };
            }
            // Keyed off the REFUSAL count, not off `deleted`: `deleted` folds
            // in Swift's "Number Not Found", so a batch where every path was
            // refused but one was already gone would report a partial success
            // over a total refusal.
            if (failed >= expansion.names.length) {
              return {
                status: "error",
                title: errorTitle,
                // The service's own words for the first refusal. `bulk_delete`
                // reports `[path, reason]`, and the reason is the only fact
                // there is about why.
                message: result.errors[0]?.[1] ?? "The object store refused the deletion.",
              };
            }
            // Partial: objects DID go, so this is not a failure — the count is
            // the honest headline.
            return {
              status: "success",
              title: bulkTitle("success", {
                verb: VERBS.delete,
                count: expansion.names.length,
                type: "object",
                succeeded: result.deleted,
              }),
              description: `${failed} could not be deleted — ${result.errors[0]?.[1] ?? "the object store refused them"}.`,
            };
          },
        });
      } catch {
        // The toast already carries the failure; a thrown fan-out must not
        // surface as an unhandled rejection. Chunks before the throw already
        // deleted objects, so the listing is stale unless refreshed here.
        if (!refreshed) refresh();
      }
      // Returned so the caller can open the per-key report. The toast can only
      // say ONE thing happened; a delete that refused three of forty keys needs
      // to name which three, and why each.
      return outcome;
    },
    [bucket, onDone, queryClient],
  );

  return { removeEntries };
}
