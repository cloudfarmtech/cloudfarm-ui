"use client";

/**
 * use-instance-snapshot-actions.ts — the mutation runners behind the
 * Instance Snapshots surface: the safe COMPOUND delete (single + bulk) and the
 * name/description Edit. No raw fetch in components (CONTRIBUTING.md, "API and
 * transport"); every write flows through this hook.
 *
 * Transport: DIRECT to OpenStack via the proxy + X-Auth-Token —
 *   - delete → the shared `deleteInstanceSnapshotCompound` helper: backing
 *     Cinder volume snapshot(s) FIRST (poll each to 404), then the Glance image
 *     (`DELETE /v2/images/{id}`). A backing snapshot that reverts to `available`
 *     (busy) / goes `error_deleting`, or a synchronous Cinder 4xx, ABORTS before
 *     the image is touched so the pair never orphans — surfaced verbatim.
 *   - edit → `PATCH /v2/images/{id}` (name + description, RFC-6902 json-patch).
 *
 * Every write is wrapped in the global tracked-toast lifecycle and invalidates
 * the instance-snapshots list + the images list + the volume-snapshots list
 * (a backing Cinder snapshot vanished) on success.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as glance from "@/lib/openstack/glance";
import { deleteInstanceSnapshotCompound } from "@/lib/openstack/instance-snapshot";
import {
  trackOperation,
  trackBulkOperation,
  opTitle,
  bulkTitle,
  VERBS,
} from "@/lib/notifications";
import type { InstanceSnapshotRow } from "@/app/[type]/_components/instance-snapshot-config";
import { qk } from "@/lib/query-keys";
import { runPool } from "@/lib/run-pool";

const RESOURCE_TYPE = "instance-snapshots";

/** Verbatim mutation-error text: the compound helper throws a pre-formatted
 *  Error for every Cinder abort; only an unexpected Glance image-delete failure
 *  arrives as a raw ApiError. */
function compoundErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    return `The image service returned an error (HTTP ${err.status}).`;
  }
  return err instanceof Error ? err.message : String(err);
}

/** Non-missing backing snapshot ids — a `missing` backing is already gone (404),
 *  so it is skipped by the compound delete. */
export function deletableBackingIds(row: InstanceSnapshotRow): string[] {
  return row.backing.filter((b) => !b.missing).map((b) => b.id);
}

/* --------------------------------- fan-out -------------------------------- */

export interface CompoundDeleteResult {
  id: string;
  name: string;
  outcome: "done" | "failed";
  detail: string;
}

async function deleteOne(
  row: InstanceSnapshotRow,
): Promise<CompoundDeleteResult> {
  try {
    await deleteInstanceSnapshotCompound({
      imageId: row.id,
      backingSnapshotIds: deletableBackingIds(row),
    });
    return { id: row.id, name: row.name, outcome: "done", detail: "deleted" };
  } catch (err) {
    return {
      id: row.id,
      name: row.name,
      outcome: "failed",
      detail: compoundErrorMessage(err),
    };
  }
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseInstanceSnapshotActionsResult {
  /** Delete one or many compounds (backing snapshots then image, per-compound
   *  independent). One tracked toast; invalidates on any success. */
  runDelete: (
    targets: InstanceSnapshotRow[],
  ) => Promise<CompoundDeleteResult[]>;
  /** Edit name + description (PATCH the Glance image). Tracked toast; throws on
   *  failure. */
  edit: (
    row: InstanceSnapshotRow,
    next: { name: string; description: string },
  ) => Promise<void>;
}

export function useInstanceSnapshotActions(): UseInstanceSnapshotActionsResult {
  const queryClient = useQueryClient();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.instanceSnapshots.lists });
    void queryClient.invalidateQueries({ queryKey: qk.images.lists });
    void queryClient.invalidateQueries({ queryKey: qk.snapshots.lists });
  }, [queryClient]);

  const runDelete = useCallback(
    async (
      targets: InstanceSnapshotRow[],
    ): Promise<CompoundDeleteResult[]> => {
      if (targets.length === 0) return [];
      const single = targets.length === 1 ? targets[0] : null;

      return await trackBulkOperation<CompoundDeleteResult[]>({
        title: single
          ? opTitle("pending", {
              verb: VERBS.delete,
              type: RESOURCE_TYPE,
              name: single.name,
            })
          : bulkTitle("pending", {
              verb: VERBS.delete,
              count: targets.length,
              type: RESOURCE_TYPE,
            }),
        resource: { type: RESOURCE_TYPE },
        run: () => runPool(targets, deleteOne),
        afterRun: (results) => {
          if (results.some((r) => r.outcome === "done")) invalidate();
        },
        resolve: (results) => {
          const nDone = results.filter((r) => r.outcome === "done").length;
          const nFail = results.length - nDone;

          if (single) {
            const it = results[0];
            if (it.outcome === "done") {
              return {
                status: "success",
                title: opTitle("success", {
                  verb: VERBS.delete,
                  type: RESOURCE_TYPE,
                  name: single.name,
                }),
              };
            }
            return {
              status: "error",
              message: it.detail,
              title: opTitle("error", {
                verb: VERBS.delete,
                type: RESOURCE_TYPE,
                name: single.name,
              }),
            };
          }
          if (nFail === 0) {
            return {
              status: "success",
              title: bulkTitle("success", {
                verb: VERBS.delete,
                count: targets.length,
                type: RESOURCE_TYPE,
              }),
            };
          }
          if (nDone === 0) {
            return {
              status: "error",
              message:
                "None of the selected instance snapshots could be deleted.",
              title: bulkTitle("error", {
                verb: VERBS.delete,
                count: targets.length,
                type: RESOURCE_TYPE,
              }),
            };
          }
          return {
            status: "success",
            title: bulkTitle("success", {
              verb: VERBS.delete,
              count: targets.length,
              type: RESOURCE_TYPE,
              succeeded: nDone,
            }),
            description: `${nFail} failed — some snapshots could not be deleted. Check the list.`,
          };
        },
      });
    },
    [invalidate],
  );

  const edit = useCallback(
    async (
      row: InstanceSnapshotRow,
      next: { name: string; description: string },
    ): Promise<void> => {
      const name = next.name.trim();
      const description = next.description.trim();
      const prevDesc = row.description ?? "";
      const ops: glance.GlanceJsonPatchOp[] = [
        { op: "replace", path: "/name", value: name },
      ];
      if (description !== prevDesc) {
        if (description) {
          ops.push({ op: "add", path: "/description", value: description });
        } else if (prevDesc) {
          ops.push({ op: "remove", path: "/description" });
        }
      }
      const { result } = trackOperation({
        title: opTitle("pending", {
          verb: VERBS.edit,
          type: RESOURCE_TYPE,
          name,
        }),
        resource: { type: RESOURCE_TYPE, id: row.id, name },
        run: () => glance.patchImage(row.id, ops),
        successTitle: opTitle("success", {
          verb: VERBS.edit,
          type: RESOURCE_TYPE,
          name,
        }),
        errorTitle: opTitle("error", {
          verb: VERBS.edit,
          type: RESOURCE_TYPE,
          name,
        }),
        errorMessage: (err) => compoundErrorMessage(err),
        dropCodeOnOverride: true,
        onSuccess: invalidate,
      });
      await result;
    },
    [invalidate],
  );

  return { runDelete, edit };
}
