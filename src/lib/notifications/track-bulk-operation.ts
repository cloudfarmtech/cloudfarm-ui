"use client";

/**
 * track-bulk-operation.ts — the fan-out runner for OpenStack bulk actions (no
 * batch endpoint → per-target requests, partial success first-class). It owns
 * the store choreography (start → setProcessing → succeed | fail); the caller
 * supplies the COPY decision via `resolve`, which maps the fan-out result to a
 * terminal (a partial is a SUCCESS carrying "X of N" + a description; per-item
 * failures pick the verbatim service message). Titles come from copy.ts.
 */

import { extractOperationFault } from "./settle";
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
  /** Side effect after `run`, before the terminal (e.g. invalidate on any success). */
  afterRun?: (result: T) => void;
  /** Map the fan-out result to the terminal toast (single | all | none | partial). */
  resolve: (result: T) => BulkTerminal;
}

/**
 * Start a bulk op, run its fan-out to a terminal state. Resolves with the run
 * result (so the caller can still return it). A thrown `run()` fails the op with
 * the parsed fault and rethrows (preserving the hooks that `throw err`).
 *
 * Assumes a non-empty target set — callers guard the `targets.length === 0`
 * early return themselves before calling in (mirroring use-snapshot-actions.ts
 * / use-backup-actions.ts), so this runner never has to special-case "no-op".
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
    const { message } = extractOperationFault(err);
    store.fail(id, message);
    throw err;
  }

  config.afterRun?.(result);

  const terminal = config.resolve(result);
  if (terminal.status === "success") {
    const patch: Partial<Operation> = {};
    if (terminal.title !== undefined) patch.title = terminal.title;
    if (terminal.description !== undefined) patch.description = terminal.description;
    if (terminal.action !== undefined) patch.action = terminal.action;
    const settled = Object.keys(patch).length ? patch : undefined;
    if (terminal.terminal === "accepted") store.accept(id, settled);
    else store.succeed(id, settled);
  } else {
    const patch: Partial<Operation> = {};
    if (terminal.title !== undefined) patch.title = terminal.title;
    if (terminal.action !== undefined) patch.action = terminal.action;
    store.fail(id, terminal.message, Object.keys(patch).length ? patch : undefined);
  }
  return result;
}
