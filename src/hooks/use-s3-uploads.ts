"use client";

/**
 * use-s3-uploads.ts — the upload runner behind the object browser.
 *
 * Two behaviours define it:
 *
 *   - **Progress lives in the app-root tray**, not in a toast. A toast is one
 *     line for a whole drop and dies with the route; a per-file panel has to
 *     outlive navigation, so the rows go to the transfers store and the tray
 *     reads them wherever it is mounted.
 *   - **An upload that would overwrite something ASKS FIRST.** The store has no
 *     "don't clobber" flag — `PUT` replaces silently — so the check happens here,
 *     before any byte is sent.
 *
 * The conflict check is one `HEAD` per file rather than a comparison against
 * the loaded listing. The listing is a partial window: a file whose name
 * collides with an object three pages down would pass a local check and then
 * silently replace it.
 */

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useS3Context } from "@/hooks/use-s3-context";
import { transfersStore } from "@/lib/transfers-store";
import * as s3 from "@/lib/openstack/s3/client";
import { qk } from "@/lib/query-keys";
import { uploadObjectName, type PendingUpload } from "@/hooks/use-bucket-uploads";
import {
  keepBothName,
  type ConflictResolution,
} from "@/app/[type]/[id]/_components/_lib/upload-conflicts";
import type { UploadConflict } from "@/app/[type]/[id]/_components/buckets-detail-dialogs";

/** One id per file per attempt, so a retry is its own row. */
let seq = 0;
const nextId = () => `tx-${(seq += 1)}`;

export interface UseS3UploadsResult {
  /** Start a drop. Resolves once every file has settled. */
  upload: (bucket: string, prefix: string, files: PendingUpload[]) => Promise<void>;
  /** The decision the run is waiting on, or null. */
  pendingConflict: UploadConflict | null;
  /** The name a "keep both" would use for `pendingConflict`. */
  keepName: string;
  resolveConflict: (resolution: ConflictResolution, applyToAll: boolean) => void;
}

/**
 * @param onSettled Called once a drop has finished. REQUIRED for the listing to
 *   update: the object browser's rows come from a cursor-accumulating hook, not
 *   from the query cache, so invalidating queries alone cannot reach them and
 *   an uploaded object would not appear until a manual refresh.
 */
export function useS3Uploads(onSettled?: () => void): UseS3UploadsResult {
  const queryClient = useQueryClient();
  const { context } = useS3Context();

  const [pendingConflict, setPendingConflict] = React.useState<UploadConflict | null>(null);
  const [keepName, setKeepName] = React.useState("");
  // The runner parks here until the operator answers.
  const answer = React.useRef<((value: { resolution: ConflictResolution; applyToAll: boolean }) => void) | null>(null);

  const resolveConflict = React.useCallback(
    (resolution: ConflictResolution, applyToAll: boolean) => {
      answer.current?.({ resolution, applyToAll });
      answer.current = null;
      setPendingConflict(null);
    },
    [],
  );

  const ask = React.useCallback((conflict: UploadConflict, suggested: string) => {
    setPendingConflict(conflict);
    setKeepName(suggested);
    return new Promise<{ resolution: ConflictResolution; applyToAll: boolean }>((resolve) => {
      answer.current = resolve;
    });
  }, []);

  const upload = React.useCallback(
    async (bucket: string, prefix: string, files: PendingUpload[]) => {
      if (!context || files.length === 0) return;

      // Resolve every conflict BEFORE sending anything: a decision made
      // half-way through a drop cannot un-replace what already landed.
      //
      // A HEAD rather than a bare existence check, because the prompt COMPARES
      // the two objects — "replace" is unrecoverable, so the operator has to
      // see the size and date of what they are about to lose.
      const existing = new Map<string, s3.S3ObjectHead>();
      for (const file of files) {
        const head = await s3.headObjectIfExists(
          context,
          bucket,
          uploadObjectName(prefix, file.relativePath),
        );
        if (head) existing.set(file.relativePath, head);
      }
      const conflicts = [...existing.keys()];

      const taken = [...conflicts];
      const plan: Array<{ file: PendingUpload; target: string | null }> = [];
      let blanket: ConflictResolution | null = null;

      for (const file of files) {
        if (!conflicts.includes(file.relativePath)) {
          plan.push({ file, target: file.relativePath });
          continue;
        }

        let resolution = blanket;
        if (resolution == null) {
          const suggested = keepBothName(file.relativePath, taken);
          const answered = await ask(
            {
              relativePath: file.relativePath,
              incomingBytes: file.file.size,
              existingBytes: existing.get(file.relativePath)?.size ?? null,
              existingModified: existing.get(file.relativePath)?.lastModified ?? null,
              conflictCount: conflicts.length,
            },
            suggested,
          );
          resolution = answered.resolution;
          if (answered.applyToAll) blanket = answered.resolution;
        }

        if (resolution === "skip") {
          plan.push({ file, target: null });
        } else if (resolution === "replace") {
          plan.push({ file, target: file.relativePath });
        } else {
          const renamed = keepBothName(file.relativePath, taken);
          taken.push(renamed);
          plan.push({ file, target: renamed });
        }
      }

      const destination = `${bucket}/${prefix}`;

      const run = async (file: PendingUpload, target: string) => {
        const id = nextId();
        const controller = new AbortController();
        transfersStore.add({
          id,
          name: target,
          destination,
          bytes: file.file.size,
          status: "uploading",
        });
        transfersStore.registerController(id, controller);
        transfersStore.registerRetry(id, () => void run(file, target));

        try {
          // Through the sanitiser, always: a browser-supplied relative path can
          // carry `..` segments, and joining it raw would write outside the
          // destination the operator chose.
          await s3.putObject(context, bucket, uploadObjectName(prefix, target), file.file, {
            contentType: file.file.type || undefined,
            signal: controller.signal,
            onProgress: (loaded) => transfersStore.patch(id, { loaded }),
          });
          transfersStore.patch(id, { status: "done", loaded: file.file.size });
        } catch (error) {
          transfersStore.patch(id, {
            // A cancelled transfer is NOT a failure — it is what the operator
            // asked for, and calling it an error would put a red row in front
            // of them for doing the thing they chose.
            status: error instanceof DOMException && error.name === "AbortError"
              ? "cancelled"
              : "failed",
            error: error instanceof Error ? error.message : "The upload failed.",
          });
        }
      };

      // Sequential: a browser opens a handful of connections at best, and a
      // parallel fan-out over forty files would starve each one's progress
      // without finishing sooner.
      for (const { file, target } of plan) {
        if (target != null) await run(file, target);
      }

      // Both trees: the bucket list's cached counters, and the browser's own
      // listing, which the cache cannot reach.
      void queryClient.invalidateQueries({ queryKey: qk.buckets.all });
      onSettled?.();
    },
    [context, ask, queryClient, onSettled],
  );

  return { upload, pendingConflict, keepName, resolveConflict };
}
