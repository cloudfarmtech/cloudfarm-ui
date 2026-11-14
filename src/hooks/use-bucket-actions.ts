"use client";

/**
 * use-bucket-actions.ts — the mutation runners behind the bucket list
 * (`/buckets`): create and delete. No raw fetch in components (CONTRIBUTING.md,
 * "API and transport"); every write flows through this hook to Ceph RGW over the
 * Swift API via the proxy + X-Auth-Token.
 *
 *   - create → PUT    <account>/<bucket>
 *   - delete → DELETE <account>/<bucket>
 *
 * Create surfaces RGW's own reason inline: `createBucket` THROWS so the Create
 * dialog renders the message via `formatSwiftError` (the server-groups create
 * contract). Delete drives ONE tracked Sonner operation.
 *
 * Delete is deliberately SINGLE-TARGET — no fan-out, no bulk. Swift refuses to
 * delete a non-empty bucket and offers no recursive variant, so a multi-select
 * delete would fail partially by construction, on the majority of real
 * selections. The list carries no checkboxes for the same reason.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import {
  createBucket,
  deleteBucket,
  formatBucketDeleteError,
  type CreateBucketInput,
} from "@/lib/openstack/swift";
import { trackOperation, opTitle, VERBS } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";

export interface UseBucketActionsResult {
  /**
   * Create a bucket. Resolves `{ created }` — `false` means the bucket already
   * existed (Swift's PUT is idempotent and answers 202), so the caller must not
   * announce a fresh create. THROWS the `ApiError` on failure so the Create
   * dialog can surface RGW's message inline.
   */
  createBucket: (input: CreateBucketInput) => Promise<{ created: boolean }>;
  /** Delete one bucket. Drives a tracked Sonner operation for both outcomes —
   *  never throws; callers await without try/catch. */
  removeBucket: (name: string) => Promise<void>;
}

export function useBucketActions(): UseBucketActionsResult {
  const queryClient = useQueryClient();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.buckets.all });
  }, [queryClient]);

  const create = useCallback(
    async (input: CreateBucketInput) => {
      const result = await createBucket(input);
      invalidate();
      return result;
    },
    [invalidate],
  );

  const removeBucket = useCallback(
    async (name: string): Promise<void> => {
      const verb = VERBS.delete;
      const type = "buckets";

      const { result } = trackOperation({
        title: opTitle("pending", { verb, type, name }),
        description: "Removing the bucket…",
        resource: { type },
        run: () => deleteBucket(name),
        successTitle: opTitle("success", { verb, type, name }),
        successDescription: `${name} was removed.`,
        errorTitle: opTitle("error", { verb, type, name }),
        // RGW words the same failure three different ways depending on which
        // handler the request landed in, so the not-empty case is keyed off the
        // HTTP status rather than the body text.
        errorMessage: (err) => formatBucketDeleteError(err),
        // Without this the toaster appends "(HTTP 409)" to a sentence that
        // already says the same thing plainly — "The bucket still has objects
        // in it. Delete them first. (HTTP 409)". The pass-through cases lose
        // nothing that matters: an RGW message is used verbatim, and the
        // bodyless fallback is "Request failed (N).", which already embeds
        // the status.
        dropCodeOnOverride: true,
        onSuccess: invalidate,
      });
      // The toast already carries the failure; swallow the rejection so a
      // failed delete never surfaces as an unhandled rejection.
      await result.catch(() => {});
    },
    [invalidate],
  );

  return { createBucket: create, removeBucket };
}
