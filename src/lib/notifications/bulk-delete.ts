"use client";

/**
 * bulk-delete.ts — the delete fan-out every list surface runs, in one place.
 *
 * OpenStack has no batch delete, so deleting N rows is N requests and PARTIAL
 * SUCCESS is a first-class outcome. `trackBulkOperation` owns the store
 * choreography; this module owns the layer above it — the pool, the outcome
 * split, and the four-way terminal (single · all-good · all-failed · partial)
 * — so no resource hook carries its own copy of that block.
 *
 * ATTEMPT-AND-REPORT, deliberately: every selected row is attempted and the
 * service's own refusal is what the operator reads. A list row's status is a
 * poll-old snapshot, so a client-side eligibility split would silently drop rows
 * the service would have accepted.
 *
 * TWO POLICIES, because the services answer differently, and the toast may only
 * claim what actually happened:
 *
 *  - `runBulkDelete` — the endpoint answers 202 and the resource lingers in a
 *    deleting state. The toast says "is being deleted", the terminal is
 *    `accepted`, and a failure carries the verbatim fault plus a Retry.
 *  - `runConfirmedBulkDelete` — the endpoint answers 204 and the next read is
 *    already a 404. The toast says "was removed", the terminal is `success`, and
 *    a failure offers no Retry: re-running a delete the service refused outright
 *    would only repeat the refusal.
 *
 * They share the fan-out and nothing else. A flag would have hidden the one
 * thing a reader of a calling hook needs to know.
 */

import { runPool } from "@/lib/run-pool";

import {
  beingDeletedTitle,
  bulkBeingDeletedTitle,
  bulkTitle,
  opTitle,
  VERBS,
} from "./copy";
import { trackBulkOperation, type BulkTerminal } from "./track-bulk-operation";

/** One row to delete. Structurally the `ConfirmTarget` the dialogs hand over. */
export interface BulkDeleteTarget {
  id: string;
  name: string;
}

interface FanOut<T> {
  deleted: T[];
  failed: Array<{ target: T; error: string }>;
}

async function fanOut<T>(
  targets: T[],
  deleteOne: (target: T) => Promise<unknown>,
  fault: (err: unknown) => string,
): Promise<FanOut<T>> {
  const outcomes = await runPool(targets, async (target) => {
    try {
      await deleteOne(target);
      return { target, error: null };
    } catch (err) {
      return { target, error: fault(err) };
    }
  });

  const deleted: T[] = [];
  const failed: FanOut<T>["failed"] = [];
  for (const o of outcomes) {
    if (o.error == null) deleted.push(o.target);
    else failed.push(o);
  }
  return { deleted, failed };
}

/**
 * The Retry a failed `runBulkDelete` offers. Built outside it so the toast's
 * handler holds only the rows to retry and the config, not the whole selection.
 */
function retryAction(rows: BulkDeleteTarget[], config: BulkDeleteConfig) {
  return { label: "Retry", onClick: () => void runBulkDelete(rows, config) };
}

export interface BulkDeleteConfig {
  /** Resource slug (the Type slot). Every title in the toast derives from it. */
  type: string;
  /** Delete ONE row. Rejects with the service fault — never pre-gate in here. */
  deleteOne: (target: BulkDeleteTarget) => Promise<unknown>;
  /** Turn a rejection into the verbatim service fault the toast shows. */
  fault: (err: unknown) => string;
  /**
   * Pending body, given the number of rows — "Removing the backup…" for one,
   * "Removing 3 backups…" for many. Omit it for a title-only pending toast.
   */
  describe?: (count: number) => string | undefined;
  /** Refresh the list after any accepted delete. */
  invalidate: () => void;
}

/**
 * Delete one or many rows the service merely ACCEPTED, through ONE tracked
 * operation, offering a Retry scoped to the rows that failed.
 *
 * Retry re-enters this same function (keep-the-row), so a second partial narrows
 * the set again instead of re-attempting what already went. Never throws; an
 * empty target set is a no-op.
 */
export async function runBulkDelete(
  targets: BulkDeleteTarget[],
  config: BulkDeleteConfig,
): Promise<void> {
  if (targets.length === 0) return;
  const { type, deleteOne, fault, describe, invalidate } = config;
  const count = targets.length;
  const single = count === 1 ? targets[0] : null;
  const verb = VERBS.delete;

  await trackBulkOperation({
    title: single
      ? opTitle("pending", { verb, type, name: single.name })
      : bulkTitle("pending", { verb, count, type }),
    description: describe?.(count),
    resource: { type },
    run: () => fanOut(targets, deleteOne, fault),
    afterRun: ({ deleted }) => {
      if (deleted.length > 0) invalidate();
    },
    resolve: ({ deleted, failed }): BulkTerminal => {
      const nDone = deleted.length;
      const nFail = failed.length;
      const retry = retryAction(
        failed.map((f) => ({ id: f.target.id, name: f.target.name })),
        config,
      );

      if (single) {
        return nFail === 0
          ? { status: "success", terminal: "accepted", title: beingDeletedTitle(type, single.name) }
          : {
              status: "error",
              message: failed[0].error,
              title: opTitle("error", { verb, type, name: single.name }),
              action: retry,
            };
      }
      if (nFail === 0) {
        return { status: "success", terminal: "accepted", title: bulkBeingDeletedTitle(count, type) };
      }
      if (nDone === 0) {
        return {
          status: "error",
          message: failed[0].error,
          title: bulkTitle("error", { verb, count, type }),
          action: retry,
        };
      }
      return {
        status: "success",
        terminal: "accepted",
        title: bulkBeingDeletedTitle(count, type, nDone),
        description: `${nFail} failed — ${failed[0].error}`,
        action: retry,
      };
    },
  });
}

export interface ConfirmedBulkDeleteConfig<T> {
  /** Resource slug (the Type slot). Every title in the toast derives from it. */
  type: string;
  /**
   * What the toast calls one row. A nameless resource falls back to its short
   * id, which is what its Name cell shows — the two must agree.
   */
  label: (target: T) => string;
  /** Delete ONE row. Rejects with the service fault — never pre-gate in here. */
  deleteOne: (target: T) => Promise<unknown>;
  /** Turn a rejection into the verbatim service fault the toast shows. */
  fault: (err: unknown) => string;
  /** Plural noun for the two summary lines a bulk failure needs. */
  plural: string;
  /** Pending body. Takes the lone target too, for a resource whose copy needs it. */
  describe?: (count: number, single: T | null) => string | undefined;
  /** Refresh the list after any completed delete. */
  invalidate: () => void;
}

/**
 * Delete one or many rows the service actually REMOVED, through ONE tracked
 * operation. Simple past tense, no Retry — see the file header.
 *
 * A bulk failure summarises rather than quoting one row's fault: with nothing to
 * retry, naming one of N refusals would read as the reason for all of them. The
 * single case still quotes verbatim, because there it IS the reason.
 */
export async function runConfirmedBulkDelete<T>(
  targets: T[],
  config: ConfirmedBulkDeleteConfig<T>,
): Promise<void> {
  if (targets.length === 0) return;
  const { type, label, deleteOne, fault, plural, describe, invalidate } = config;
  const count = targets.length;
  const single = count === 1 ? targets[0] : null;
  const name = single ? label(single) : "";
  const verb = VERBS.delete;

  await trackBulkOperation({
    title: single
      ? opTitle("pending", { verb, type, name })
      : bulkTitle("pending", { verb, count, type }),
    description: describe?.(count, single),
    resource: { type },
    run: () => fanOut(targets, deleteOne, fault),
    afterRun: ({ deleted }) => {
      if (deleted.length > 0) invalidate();
    },
    resolve: ({ deleted, failed }): BulkTerminal => {
      const nDone = deleted.length;
      const nFail = failed.length;

      if (single) {
        return nFail === 0
          ? {
              status: "success",
              title: opTitle("success", { verb, type, name }),
              description: `${name} was removed.`,
            }
          : {
              status: "error",
              message: failed[0].error,
              title: opTitle("error", { verb, type, name }),
            };
      }
      if (nFail === 0) {
        return { status: "success", title: bulkTitle("success", { verb, count, type }) };
      }
      if (nDone === 0) {
        return {
          status: "error",
          message: `None of the selected ${plural} could be deleted.`,
          title: bulkTitle("error", { verb, count, type }),
        };
      }
      return {
        status: "success",
        title: bulkTitle("success", { verb, count, type, succeeded: nDone }),
        description: `${nFail} failed — some ${plural} could not be deleted. Check the list.`,
      };
    },
  });
}
