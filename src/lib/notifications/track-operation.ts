"use client";

/**
 * track-operation.ts — the DETACHED runner for the operation-notification system.
 *
 * `useTrackedMutation` is the ergonomic, component-bound entry point (it lives in
 * a TanStack `useMutation`, so React Query may abort/cancel it on unmount). That
 * is the wrong tool for a CREATE flow: the create page unmounts the moment we
 * navigate away after submit, and the operation must keep running (POST + poll)
 * to drive the toast to a terminal state.
 *
 * `trackOperation` solves this. It is a PLAIN async runner, not a hook: it grabs
 * the four lifecycle actions from the global Zustand store (the module singleton,
 * mounted in `Providers` above the router), starts the op SYNCHRONOUSLY (so the
 * caller can navigate immediately), then runs `run()` (pending) → optional
 * `poll()` (processing) → `succeed` | `fail` entirely on its own. Nothing about
 * its lifetime is tied to the component that launched it.
 *
 * It returns `{ id, result }`: `id` is the store op id; `result` is a promise
 * that resolves with the run data (so a second op can be CHAINED off it — e.g.
 * "Instance created" → then "Assigning floating IP") or rejects on failure.
 * Callers that do not chain must still attach a `.catch` so a failed op never
 * surfaces as an unhandled rejection (the toast already shows the error).
 *
 * The store is injected (defaulting to the real one) so the lifecycle is
 * unit-testable without zustand / sonner / React.
 */

import { settleOperation, type TerminalGood } from "./settle";
import { useOperationsStore, type Operation, type OperationsState } from "./operations-store";

/** The slice of the store `trackOperation` drives (injectable for tests). */
export type TrackStore = Pick<
  OperationsState,
  "start" | "setProcessing" | "setProgress" | "succeed" | "accept" | "warn" | "fail"
>;

type Resolvable<T, A> = T | ((arg: A) => T);

function resolve<T, A>(value: Resolvable<T, A> | undefined, arg: A): T | undefined {
  return typeof value === "function" ? (value as (a: A) => T)(arg) : value;
}

export interface TrackOperationConfig<T> {
  /** Headline while pending/processing — e.g. "Creating volume data-01". */
  title: string;
  /** Optional supporting line on the loading toast. */
  description?: string;
  /** What the op acts on (for grouping / future filtering). */
  resource?: Operation["resource"];
  /**
   * The work: the POST/submit. Resolves with the data the op produced.
   *
   * `report` lets a run that genuinely knows its own percentage drive the
   * toast's determinate rail — an object upload counting bytes is the only
   * such caller. Ignore the argument and the toast keeps its indeterminate
   * sweep, which is right for every operation whose backend reports status
   * transitions rather than fractions.
   */
  run: (report?: (percent: number) => void) => Promise<T>;
  /**
   * Optional readiness poll, run AFTER `run` resolves (the op moves to
   * `processing` first). Reject to fail the op (e.g. a `TerminalFailureError`).
   */
  poll?: (data: T) => Promise<void>;
  /**
   * Which terminal outcome a completed `run` lands in — see
   * `SettleConfig.terminal`. Async creates/updates pass `"accepted"` and a
   * state-report `successTitle`; only a synchronous, confirmed change keeps the
   * default `"success"`. A function of the run data can pick `"warning"` for a
   * partial whose only surviving record is the toast itself.
   */
  terminal?: Resolvable<TerminalGood, T>;
  /** Title on the terminal good outcome. Defaults to the pending title. */
  successTitle?: Resolvable<string, T>;
  /** Optional description on the success toast. */
  successDescription?: Resolvable<string | undefined, T>;
  /**
   * Optional action on the success toast (e.g. a deep-link to the created
   * resource). Resolved with the run data, so the real created id is available
   * — set in the SAME terminal succeed (no fragile second patch needed).
   */
  successAction?: Resolvable<Operation["action"] | undefined, T>;
  /** Override the surfaced error message. Defaults to the extracted fault. */
  errorMessage?: string | ((err: unknown) => string);
  /**
   * When true AND `errorMessage` is set, the parsed fault code is dropped from
   * the failure patch — for callers whose override message already embeds
   * whatever code it wants surfaced (see `SettleConfig.dropCodeOnOverride`).
   * When false/omitted, the parsed code is kept alongside an override
   * (this runner's default).
   */
  dropCodeOnOverride?: boolean;
  /**
   * Title on failure — the grammar's error form ("Failed to create Instance
   * web-1"). When omitted the pending title is kept.
   */
  errorTitle?: string | ((err: unknown) => string);
  /** When provided, the error toast carries a Retry action invoking this. */
  retry?: () => void;
  /**
   * Side effect the moment `run` resolves and the resource exists — before
   * `poll` starts. Use it to refresh a list the caller is about to navigate to;
   * see `SettleConfig.onAccepted`. Never fails the operation.
   */
  onAccepted?: (data: T) => void;
  /** Side effect after a terminal success (e.g. invalidate queries). */
  onSuccess?: (data: T) => void;
  /** Side effect after a terminal failure. */
  onError?: (err: unknown) => void;
}

export interface TrackedOperationHandle<T> {
  /** The store operation id. */
  id: string;
  /** Resolves with the run data on success; rejects on failure. */
  result: Promise<T>;
}

/**
 * Start a tracked operation and run it to a terminal state, detached from any
 * React lifecycle. Returns synchronously with the op id + a result promise.
 */
export function trackOperation<T>(
  config: TrackOperationConfig<T>,
  store: TrackStore = useOperationsStore.getState(),
): TrackedOperationHandle<T> {
  const id = store.start({
    title: config.title,
    description: config.description,
    resource: config.resource,
  });

  let resolved: { successTitle?: string; successDescription?: string; successAction?: Operation["action"] } = {};
  const result = settleOperation(store, id, {
    run: async () => {
      const data = await config.run((percent) => store.setProgress(id, percent));
      resolved = {
        successTitle: resolve(config.successTitle, data),
        successDescription: resolve(config.successDescription, data),
        successAction: resolve(config.successAction, data),
      };
      return data;
    },
    poll: config.poll ? (data) => config.poll!(data) : undefined,
    terminal: config.terminal,
    get successTitle() { return resolved.successTitle; },
    get successDescription() { return resolved.successDescription; },
    get successAction() { return resolved.successAction; },
    errorMessage: config.errorMessage,
    dropCodeOnOverride: config.dropCodeOnOverride,
    errorTitle: config.errorTitle,
    retry: config.retry,
    onAccepted: config.onAccepted,
    onSuccess: config.onSuccess,
    onError: config.onError,
  });

  return { id, result };
}
