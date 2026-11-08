"use client";

/**
 * use-object-mutations.ts — the writes the object browser performs on objects
 * rather than on the bucket: create a folder, rename, move.
 *
 * All three go over the S3 lane, because that is where the verbs are.
 *
 * **Rename and Move are the same operation.** The store has no rename and no
 * move: both are `CopyObject` followed by `DeleteObject`. That makes them
 * NON-ATOMIC, and the failure it admits is real — if the copy lands and the
 * delete does not, BOTH objects exist afterwards. The dialogs say so before the
 * operator commits, and the error copy here says which half survived, because
 * "move failed" would leave them guessing whether anything moved.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useS3Context } from "@/hooks/use-s3-context";
import * as s3 from "@/lib/openstack/s3/client";
import { trackOperation, opTitle, VERBS } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";

export interface UseObjectMutationsResult {
  ready: boolean;
  createFolder: (bucket: string, prefix: string, name: string) => Promise<void>;
  /** Rename within the same folder. `nextLabel` is the new last segment. */
  renameObject: (bucket: string, key: string, nextLabel: string) => Promise<void>;
  /** Move to another folder in the same bucket. `destination` ends in `/`. */
  moveObject: (bucket: string, key: string, destination: string) => Promise<void>;
  /** Discard an interrupted upload's parts. */
  abortUpload: (bucket: string, key: string, uploadId: string) => Promise<void>;
}

/** The folder an object key sits in, trailing slash included. */
function folderOf(key: string): string {
  const cut = key.lastIndexOf("/");
  return cut === -1 ? "" : key.slice(0, cut + 1);
}

/** The last segment of an object key. */
function labelOf(key: string): string {
  return key.slice(folderOf(key).length);
}

/**
 * @param onDone Called after a write lands. REQUIRED for the listing to repaint:
 *   the object browser's listing is a CURSOR-ACCUMULATING hook holding its pages
 *   in `useState`, not a TanStack query, so `invalidateQueries` cannot reach it
 *   however broad the key. Without this callback a new folder, a rename or a
 *   move stays invisible until the operator reloads — the same symptom a stale
 *   cache produces, from a different cause. `useS3Uploads(onSettled)` and
 *   `useBucketObjectActions(bucket, onDone)` take the same callback for the same
 *   reason.
 */
export function useObjectMutations(onDone?: () => void): UseObjectMutationsResult {
  const queryClient = useQueryClient();
  const { context, readiness } = useS3Context();

  const invalidate = useCallback(() => {
    // The bucket LIST caches counts and sizes this write just changed…
    void queryClient.invalidateQueries({ queryKey: qk.buckets.all });
    // …and the browser's own listing, which no query key reaches.
    onDone?.();
  }, [queryClient, onDone]);

  const requireContext = useCallback(() => {
    if (!context) throw new Error("Object storage access isn’t set up yet.");
    return context;
  }, [context]);

  const createFolder = useCallback(
    async (bucket: string, prefix: string, name: string) => {
      const verb = VERBS.create;
      const type = "folders";
      const { result } = trackOperation({
        title: opTitle("pending", { verb, type, name }),
        description: "Creating the folder…",
        resource: { type },
        run: () => s3.createFolder(requireContext(), bucket, `${prefix}${name}`),
        successTitle: opTitle("success", { verb, type, name }),
        // Says what keeps it, because a marker object is not a record the store
        // holds on to — an operator who creates one and finds it gone would
        // otherwise think the create failed.
        successDescription: "Upload something into it to keep it.",
        errorTitle: opTitle("error", { verb, type, name }),
        onSuccess: invalidate,
      });
      await result.catch(() => {});
    },
    [requireContext, invalidate],
  );

  /**
   * Copy, then delete — shared by rename and move because they ARE one
   * operation. The two differ only in which half of the key changes.
   */
  const copyThenDelete = useCallback(
    async (bucket: string, key: string, destinationKey: string) => {
      const ctx = requireContext();
      await s3.copyObject(ctx, bucket, key, destinationKey);
      // Only after the copy is known to have landed. Deleting first would risk
      // losing the object outright rather than duplicating it.
      await s3.deleteObject(ctx, bucket, key);
    },
    [requireContext],
  );

  const renameObject = useCallback(
    async (bucket: string, key: string, nextLabel: string) => {
      const verb = VERBS.rename;
      const type = "objects";
      const name = labelOf(key);
      const destinationKey = `${folderOf(key)}${nextLabel}`;

      const { result } = trackOperation({
        title: opTitle("pending", { verb, type, name }),
        description: "Copying the object, then removing the old name…",
        resource: { type },
        run: () => copyThenDelete(bucket, key, destinationKey),
        successTitle: opTitle("success", { verb, type, name }),
        successDescription: `It is now called ${nextLabel}.`,
        errorTitle: opTitle("error", { verb, type, name }),
        onSuccess: invalidate,
      });
      await result.catch(() => {});
    },
    [copyThenDelete, invalidate],
  );

  const moveObject = useCallback(
    async (bucket: string, key: string, destination: string) => {
      const verb = VERBS.move;
      const type = "objects";
      const name = labelOf(key);
      const destinationKey = `${destination}${name}`;

      const { result } = trackOperation({
        title: opTitle("pending", { verb, type, name }),
        description: "Copying the object, then removing the original…",
        resource: { type },
        run: () => copyThenDelete(bucket, key, destinationKey),
        successTitle: opTitle("success", { verb, type, name }),
        successDescription: `It is now at ${bucket}/${destinationKey}.`,
        errorTitle: opTitle("error", { verb, type, name }),
        onSuccess: invalidate,
      });
      await result.catch(() => {});
    },
    [copyThenDelete, invalidate],
  );

  const abortUpload = useCallback(
    async (bucket: string, key: string, uploadId: string) => {
      const verb = VERBS.delete;
      const type = "unfinished uploads";
      const { result } = trackOperation({
        title: opTitle("pending", { verb, type, name: key }),
        description: "Discarding the parts already sent…",
        resource: { type },
        run: () => s3.abortMultipartUpload(requireContext(), bucket, key, uploadId),
        successTitle: opTitle("success", { verb, type, name: key }),
        successDescription: `Its storage was released in ${bucket}.`,
        errorTitle: opTitle("error", { verb, type, name: key }),
        onSuccess: invalidate,
      });
      await result.catch(() => {});
    },
    [requireContext, invalidate],
  );

  return { ready: readiness === "ready", createFolder, renameObject, moveObject, abortUpload };
}
