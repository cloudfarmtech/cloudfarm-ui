/**
 * poll.ts — generic `pollUntilReady`, the shared polling loop behind
 * `pollUntil` in `src/hooks/use-server-actions.ts` and `pollUntilGone` in
 * `use-server-param-actions.ts`. The caller supplies the `fetch` + `isReady`
 * predicate; everything else — fast/slow cadence, hard timeout cap,
 * transient-error tolerance, and the terminal-failure-rejects-immediately
 * distinction — is provided here.
 *
 * Two failure classes are handled differently:
 *  - TRANSIENT fetch failure (5xx / network) — tolerated up to
 *    `maxConsecutiveErrors` so a single blip never aborts a long operation.
 *  - TERMINAL failure — a SUCCESSFUL read returning a settled-bad state
 *    (Cinder `error_*`, Nova `ERROR`). This is a real outcome: reject at once
 *    with the surfaced fault (`TerminalFailureError`), bypassing the transient
 *    tolerance. Without it the toast would spin for the full timeout and the
 *    real fault would never surface.
 */

/**
 * A terminal-FAILURE detected on a SUCCESSFUL read (the resource landed in an
 * error state). Distinct from a transient GET failure: it aborts the poll
 * immediately and carries the surfaced fault message.
 */
export class TerminalFailureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TerminalFailureError";
  }
}

export interface PollUntilReadyOptions<T> {
  /** Read the current resource state (e.g. GET /volumes/{id}). */
  fetch: () => Promise<T>;
  /** Resolve the poll when this returns true for a successful read. */
  isReady: (value: T) => boolean;
  /**
   * Inspect a SUCCESSFUL read for a settled-bad state. Return the fault message
   * to reject immediately with a `TerminalFailureError`; return a falsy value
   * to keep polling.
   */
  isTerminalFailure?: (value: T) => string | false | null | undefined;
  /**
   * Classify a fetch REJECTION as success (e.g. a 404 after a delete means the
   * resource is gone). Return true to resolve the poll.
   */
  isGoneSuccess?: (err: unknown) => boolean;
  /** Abort the loop early; resolves (does not reject) when aborted. */
  signal?: AbortSignal;
  /** Poll interval during the fast phase (default 3 s). */
  fastIntervalMs?: number;
  /** Poll interval after the fast phase (default 5 s). */
  slowIntervalMs?: number;
  /** Duration of the fast phase from start (default 60 s). */
  fastPhaseMs?: number;
  /** Hard cap before rejecting with a timeout (default 10 min). */
  timeoutMs?: number;
  /** Consecutive transient failures tolerated before rejecting (default 5). */
  maxConsecutiveErrors?: number;
  /**
   * Message for the `Error` thrown when `timeoutMs` elapses. Defaults to the
   * generic "Timed out waiting for the operation to complete." Callers with
   * their own user-visible timeout copy (e.g. `pollUntil` in
   * `use-server-actions.ts`) pass it here instead of letting the generic string
   * leak into a toast.
   */
  timeoutMessage?: string;
}

const DEFAULTS = {
  fastIntervalMs: 3_000,
  slowIntervalMs: 5_000,
  fastPhaseMs: 60_000,
  timeoutMs: 10 * 60 * 1_000,
  maxConsecutiveErrors: 5,
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Poll `fetch` until `isReady` (resolve), a terminal failure (reject), the
 * transient-error cap is exceeded (reject), or the timeout elapses (reject).
 * An aborted signal resolves silently.
 */
export async function pollUntilReady<T>(opts: PollUntilReadyOptions<T>): Promise<void> {
  const {
    fetch,
    isReady,
    isTerminalFailure,
    isGoneSuccess,
    signal,
    fastIntervalMs = DEFAULTS.fastIntervalMs,
    slowIntervalMs = DEFAULTS.slowIntervalMs,
    fastPhaseMs = DEFAULTS.fastPhaseMs,
    timeoutMs = DEFAULTS.timeoutMs,
    maxConsecutiveErrors = DEFAULTS.maxConsecutiveErrors,
    timeoutMessage,
  } = opts;

  const start = Date.now();
  let consecutiveErrors = 0;

  for (;;) {
    if (signal?.aborted) return;

    const elapsed = Date.now() - start;
    if (elapsed >= timeoutMs) {
      throw new Error(timeoutMessage ?? "Timed out waiting for the operation to complete.");
    }
    const interval = elapsed < fastPhaseMs ? fastIntervalMs : slowIntervalMs;

    try {
      const value = await fetch();
      consecutiveErrors = 0;

      // Terminal FAILURE runs FIRST on the success branch: a settled-bad read is
      // a real outcome, so reject immediately. Rethrown past the transient catch.
      const fault = isTerminalFailure?.(value);
      if (fault) throw new TerminalFailureError(fault);

      if (isReady(value)) return;
    } catch (err) {
      // A terminal failure is never transient — propagate it unchanged.
      if (err instanceof TerminalFailureError) throw err;
      // A "gone" read can mean success (delete settled).
      if (isGoneSuccess?.(err)) return;
      consecutiveErrors += 1;
      if (consecutiveErrors >= maxConsecutiveErrors) throw err;
    }

    await sleep(interval);
  }
}
