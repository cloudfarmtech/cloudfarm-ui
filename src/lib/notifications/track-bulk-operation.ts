"use client";

/**
 * track-bulk-operation.ts — the fan-out runner for OpenStack bulk actions (no
 * batch endpoint → per-target requests, partial success first-class). It owns
 * the store choreography (start → setProcessing → succeed | fail); the caller
 * supplies the COPY decision via `resolve`, which maps the fan-out result to a
 * terminal (a partial is a SUCCESS carrying "X of N" + a description; per-item
 * failures pick the verbatim service message). Titles come from copy.ts.
 */

import { buildErrorPatch, buildSuccessPatch, extractOperationFault, settleGood } from "./settle";
import { useOperationsStore, type Operation } from "./operations-store";
import type { TrackStore } from "./track-operation";

export type BulkTerminal =
  | {
      status: "success";
      title?: string;
      description?: string;
      action?: Operation["action"];
      /**
       * Which terminal good outcome the batch lands in — see
       * `SettleConfig.terminal`. A bulk delete the backends merely accepted
       * passes `"accepted"` alongside its `bulkBeingDeletedTitle`, so the store
       * records what the toast already says. Defaults to `"success"`.
       */
      terminal?: "success" | "accepted";
    }
  | { status: "error"; message: string; title?: string; action?: Operation["action"] };

export interface TrackBulkConfig<T> {
  /** Pending headline (gerund bulk title, e.g. "Deleting 3 Instances"). */
  title: string;
  description?: string;
  resource?: Operation["resource"];
  /** The fan-out; resolves with the per-item results the caller then maps. */
  run: () => Promise<T>;
  /**
   * Error headline when `run` itself throws ("Failed to delete 500 Objects").
   * Only a fan-out that can throw needs it; without it the pending title stays.
   */
  errorTitle?: string;
  /**
   * Side effect after `run`, before the terminal (e.g. invalidate on any
   * success). Never allowed to fail the operation: the fan-out already ran.
   */
  afterRun?: (result: T) => void;
  /** Map the fan-out result to the terminal toast (single | all | none | partial). */
  resolve: (result: T) => BulkTerminal;
}

/**
 * Start a bulk op, run its fan-out to a terminal state. Resolves with the run
 * result (so the caller can still return it). A thrown `run()` or `resolve()`
 * fails the op with the parsed fault and rethrows, so the caller's promise
 * rejects and no toast is left spinning.
 *
 * Assumes a non-empty target set — callers guard the `targets.length === 0`
 * early return themselves before calling in (as `runBulkDelete` does), so this
 * runner never has to special-case "no-op".
 */
export async function trackBulkOperation<T>(
  config: TrackBulkConfig<T>,
  store: TrackStore = useOperationsStore.getState(),
): Promise<T> {
  const id = store.start({ title: config.title, description: config.description, resource: config.resource });
  store.setProcessing(id);

  let result: T;
  try {
    result = await config.run();
  } catch (err) {
    const { message, code } = extractOperationFault(err);
    store.fail(id, message, buildErrorPatch({ title: config.errorTitle, code }));
    throw err;
  }

  try {
    config.afterRun?.(result);
  } catch {
    // Swallowed on purpose: the requests already went out. A failed refresh
    // must not leave the toast spinning or report the batch as failed.
  }

  let terminal: BulkTerminal;
  try {
    terminal = config.resolve(result);
  } catch (err) {
    store.fail(id, extractOperationFault(err).message);
    throw err;
  }
  const patch = buildSuccessPatch(terminal);
  if (terminal.status === "success") settleGood(store, id, terminal.terminal ?? "success", patch);
  else store.fail(id, terminal.message, patch);
  return result;
}
