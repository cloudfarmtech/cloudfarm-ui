"use client";

/**
 * settle.ts — the ONE shared terminal choreography for the operation system.
 *
 * Both runners (`trackOperation` detached, `useTrackedMutation` component-bound)
 * and the optimistic server-action hooks drive the SAME sequence:
 *   run → (optional: setProcessing → poll) → succeed(patch) | fail(message, patch)
 * with the SAME OpenStack-fault extraction, so the same failure reads the same
 * whichever runner ran it.
 */

import { parseOpenStackError } from "@/lib/openstack/errors";
import type { Operation } from "./operations-store";
import type { TrackStore } from "./track-operation";

/** A value, or a function of the given arguments that produces it. */
export type Resolvable<T, A extends unknown[]> = T | ((...args: A) => T);

/** Call `value` with `args` when it is a function; otherwise return it as is. */
export function resolve<T, A extends unknown[]>(value: Resolvable<T, A>, ...args: A): T {
  return typeof value === "function" ? (value as (...a: A) => T)(...args) : value;
}

/** A string, or a function of the thrown error, resolving to a message. */
export type ErrorOverride = string | ((err: unknown) => string);

/** The terminal GOOD outcomes a completed `run` can resolve to. */
export type TerminalGood = "success" | "accepted" | "warning";

/**
 * The canonical fault extraction: the service message + HTTP/fault code, via the
 * single OpenStack parser. The parse ALWAYS runs (so its code is always
 * available); an `override` (caller `errorMessage`) replaces the message only —
 * it never suppresses the parsed code. Whether a given runner keeps or drops
 * that code alongside its own override is that runner's call (see
 * `SettleConfig.dropCodeOnOverride`), not this function's.
 */
export function extractOperationFault(
  err: unknown,
  override?: ErrorOverride,
): { message: string; code?: number } {
  const fault = parseOpenStackError(err);
  const message = override === undefined ? fault.message : resolve(override, err);
  return fault.code !== undefined ? { message, code: fault.code } : { message };
}

export function buildSuccessPatch(opts: {
  title?: string;
  description?: string;
  action?: Operation["action"];
}): Partial<Operation> | undefined {
  const patch: Partial<Operation> = {};
  if (opts.title !== undefined) patch.title = opts.title;
  if (opts.description !== undefined) patch.description = opts.description;
  if (opts.action !== undefined) patch.action = opts.action;
  return Object.keys(patch).length ? patch : undefined;
}

export function buildErrorPatch(opts: {
  title?: string;
  code?: number;
  retry?: () => void;
}): Partial<Operation> | undefined {
  const patch: Partial<Operation> = {};
  if (opts.retry) patch.action = { label: "Retry", onClick: opts.retry };
  if (opts.title !== undefined) patch.title = opts.title;
  if (opts.code !== undefined) patch.errorCode = opts.code;
  return Object.keys(patch).length ? patch : undefined;
}

export interface SettleConfig<T> {
  /** The work (POST/submit). Resolves with the data the op produced. */
  run: () => Promise<T>;
  /** Optional readiness poll after `run`; the op moves to processing first. */
  poll?: (data: T) => Promise<void>;
  /**
   * Which terminal outcome a completed `run` lands in:
   *
   *  - `"success"` (default) — the change is CONFIRMED, either because the
   *    response itself carries the settled resource (Neutron network create
   *    returns ACTIVE) or because `poll` watched it settle. The title is
   *    past-tense.
   *  - `"accepted"` — the backend returned 202 and the resource is still
   *    transitioning. `successTitle` carries the state-report form
   *    ("… is being created") and the operation ends there.
   *  - `"warning"` — the run partly succeeded AND the toast is the only
   *    surviving record of what failed. A persistent, non-auto-dismissing
   *    terminal GOOD outcome.
   *
   * `"accepted"` with a `poll` is not a supported combination: an accepted
   * operation makes no claim to watch for, so it has nothing to poll.
   *
   * Also accepts a function of the run's own data, so a single config can pick
   * the terminal from the outcome (e.g. a clean upload is `"success"`, a
   * partial one is `"warning"`).
   */
  terminal?: TerminalGood | ((data: T) => TerminalGood);
  /** Success title / description / action (all optional, resolved by the caller). */
  successTitle?: string;
  successDescription?: string;
  successAction?: Operation["action"];
  /** Override the surfaced error message (else the parsed fault). */
  errorMessage?: ErrorOverride;
  /**
   * When true AND `errorMessage` is set, the parsed fault code is dropped from
   * the failure patch (the caller's own override already carries whatever code
   * it wants embedded — what `useTrackedMutation` does). When false/omitted,
   * the parsed code is kept regardless of an `errorMessage` override
   * (`trackOperation`'s default).
   */
  dropCodeOnOverride?: boolean;
  /** Error title (the grammar's "Failed to …" form). Accepts a function of the thrown error. */
  errorTitle?: string | ((err: unknown) => string);
  /** When set, the error toast carries a Retry action invoking this. */
  retry?: () => void;
  /**
   * Side effect the moment `run` resolves — the backend has ACCEPTED the work
   * and the resource exists, even though `poll` has not yet seen it reach a
   * ready state. A create that navigates straight to its list needs this: the
   * list would otherwise keep rendering its pre-create snapshot for the whole
   * provisioning window, because `onSuccess` is terminal-only.
   *
   * Never allowed to fail the operation — the work already succeeded, so a
   * throwing side effect here must not be reported as a create failure.
   */
  onAccepted?: (data: T) => void;
  /**
   * Side effect after a terminal GOOD outcome — success or accepted alike (an
   * accepted operation still needs its list invalidated, so the table the toast
   * points the operator at shows the new row and its transitional status).
   * Runs after the terminal is recorded, so a throw here rejects the call but
   * leaves the reported outcome as it is.
   */
  onSuccess?: (data: T) => void;
  onError?: (err: unknown) => void;
}

/** Move operation `id` to the terminal good outcome `terminal`, applying `patch`. */
export function settleGood(
  store: TrackStore,
  id: string,
  terminal: TerminalGood,
  patch: Partial<Operation> | undefined,
): void {
  if (terminal === "accepted") store.accept(id, patch);
  else if (terminal === "warning") store.warn(id, patch);
  else store.succeed(id, patch);
}

/**
 * Run an already-started operation `id` to a terminal state against `store`.
 * The caller owns `store.start` (so `trackOperation` can return the id
 * synchronously and the server hooks can start before wiring an abort signal).
 */
export async function settleOperation<T>(
  store: TrackStore,
  id: string,
  config: SettleConfig<T>,
): Promise<T> {
  let data: T;
  try {
    data = await config.run();

    try {
      config.onAccepted?.(data);
    } catch {
      // Swallowed on purpose: the run already succeeded. A failed list
      // refresh must never turn an accepted create into a reported failure —
      // the terminal `onSuccess` refresh, and the list's own poll, still
      // catch up.
    }

    if (config.poll) {
      store.setProcessing(id);
      await config.poll(data);
    }

    const patch = buildSuccessPatch({
      title: config.successTitle,
      description: config.successDescription,
      action: config.successAction,
    });
    settleGood(store, id, resolve(config.terminal ?? "success", data), patch);
  } catch (err) {
    const { message, code } = extractOperationFault(err, config.errorMessage);
    const effectiveCode = config.dropCodeOnOverride && config.errorMessage !== undefined ? undefined : code;
    const title = config.errorTitle === undefined ? undefined : resolve(config.errorTitle, err);
    store.fail(id, message, buildErrorPatch({ title, code: effectiveCode, retry: config.retry }));
    config.onError?.(err);
    throw err;
  }

  // Outside the try: the operation has already settled good, so a throwing
  // callback rejects the caller's promise but never re-reports it as failed.
  config.onSuccess?.(data);
  return data;
}
