"use client";

/**
 * use-server-actions.ts — the instance action loop for `/servers/[id]`.
 *
 * Wires the parameter-less, reversible Nova lifecycle actions surfaced by the
 * detail action bar to direct OpenStack-proxy calls, with an
 * action → optimistic → poll → settle cycle:
 *
 *   1. action  — POST the Nova action (202 Accepted, async).
 *   2. optimistic — expose `pending` (the in-flight action name) so the screen
 *      immediately forces the status badge to "transitioning" and the gate
 *      disables every mutating control. No cache surgery — the UI reads the
 *      optimistic flag directly.
 *   3. poll    — GET /servers/{id} every 3 s (first 60 s) then 5 s until the
 *      per-action terminal status is reached AND task_state clears to null
 *      (or, for delete, until the instance 404s). 10 min hard cap.
 *   4. settle  — on ANY terminal outcome (success OR failure) invalidate the
 *      ["server-detail", …] query tree so the header and every section
 *      reconcile from the authoritative read; clear `pending`. A poll that
 *      terminates in failure (status=ERROR / TerminalFailureError) thus still
 *      flips the badge to Error and reveals the Fault panel on the next fetch.
 *
 * Parameter-collecting actions (snapshot, resize, rebuild, attach-*, manage
 * security groups, modify tags) and the console panel are NOT handled here.
 *
 * Lock/unlock are synchronous (no status transition) — call + refetch, no poll.
 */

import { useCallback, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as nova from "@/lib/openstack/nova";
import {
  useOperationsStore,
  settleOperation,
  VERBS,
  opTitle,
  pollUntilReady,
  TerminalFailureError,
  type Verb,
} from "@/lib/notifications";
import { qk } from "@/lib/query-keys";

// Re-exported: `use-server-actions.test.tsx` imports `TerminalFailureError`
// from this module (asserting `err.constructor.name`); it is the shared class
// from `@/lib/notifications` (poll.ts), not a local reimplementation.
export { TerminalFailureError };

// ─── action catalog ────────────────────────────────────────────────────────────

/** The parameter-less lifecycle actions wired on this screen. */
export type LifecycleAction =
  | "start"
  | "stop"
  | "reboot"
  | "hardReboot"
  | "pause"
  | "unpause"
  | "suspend"
  | "resume"
  | "shelve"
  | "unshelve"
  | "lock"
  | "unlock"
  | "delete";

export type Terminal =
  | { kind: "status"; states: string[] } // settle when status ∈ states & task null
  | { kind: "gone" } // settle on 404 (delete)
  | { kind: "sync" }; // no transition — refetch only (lock/unlock)

interface ActionSpec {
  call: (id: string) => Promise<unknown>;
  terminal: Terminal;
  /** Label shown on the transitioning badge while in flight. */
  busyLabel: string;
}

export const SPECS: Record<LifecycleAction, ActionSpec> = {
  start: { call: nova.startServer, terminal: { kind: "status", states: ["ACTIVE"] }, busyLabel: "Starting" },
  stop: { call: nova.stopServer, terminal: { kind: "status", states: ["SHUTOFF"] }, busyLabel: "Stopping" },
  reboot: { call: (id) => nova.rebootServer(id, "SOFT"), terminal: { kind: "status", states: ["ACTIVE"] }, busyLabel: "Rebooting" },
  hardReboot: { call: (id) => nova.rebootServer(id, "HARD"), terminal: { kind: "status", states: ["ACTIVE"] }, busyLabel: "Rebooting" },
  pause: { call: nova.pauseServer, terminal: { kind: "status", states: ["PAUSED"] }, busyLabel: "Pausing" },
  unpause: { call: nova.unpauseServer, terminal: { kind: "status", states: ["ACTIVE"] }, busyLabel: "Resuming" },
  suspend: { call: nova.suspendServer, terminal: { kind: "status", states: ["SUSPENDED"] }, busyLabel: "Suspending" },
  resume: { call: nova.resumeServer, terminal: { kind: "status", states: ["ACTIVE"] }, busyLabel: "Resuming" },
  shelve: { call: nova.shelveServer, terminal: { kind: "status", states: ["SHELVED", "SHELVED_OFFLOADED"] }, busyLabel: "Shelving" },
  unshelve: { call: nova.unshelveServer, terminal: { kind: "status", states: ["ACTIVE"] }, busyLabel: "Unshelving" },
  lock: { call: nova.lockServer, terminal: { kind: "sync" }, busyLabel: "Locking" },
  unlock: { call: nova.unlockServer, terminal: { kind: "sync" }, busyLabel: "Unlocking" },
  delete: { call: nova.deleteServer, terminal: { kind: "gone" }, busyLabel: "Deleting" },
};

// ─── tracked-toast copy ────────────────────────────────────────────────────────

/**
 * The grammar verb for each lifecycle action (the resource type is always
 * Instance). The toast title is built from this via the shared `opTitle` grammar
 * — gerund while pending, simple-past on success, "Failed to <verb>" on error.
 */
export const LIFECYCLE_VERB: Record<LifecycleAction, Verb> = {
  start: VERBS.start,
  stop: VERBS.stop,
  reboot: VERBS.reboot,
  hardReboot: VERBS.hardReboot,
  pause: VERBS.pause,
  unpause: VERBS.resume,
  suspend: VERBS.suspend,
  resume: VERBS.resume,
  shelve: VERBS.shelve,
  unshelve: VERBS.unshelve,
  lock: VERBS.lock,
  unlock: VERBS.unlock,
  delete: VERBS.delete,
};

/** Lifecycle toast copy (gerund pending + past success + "Failed to …" error). */
export function lifecycleMessages(
  action: LifecycleAction,
  name: string,
): { pending: string; success: string; failure: string } {
  const parts = { verb: LIFECYCLE_VERB[action], type: "servers", name };
  return {
    pending: opTitle("pending", parts),
    success: opTitle("success", parts),
    failure: opTitle("error", parts),
  };
}

/** The minimal Nova-server read shape the tracked predicates inspect. */
interface ServerReadFacts {
  status: string;
  "OS-EXT-STS:task_state"?: string | null;
  fault?: { message?: string } | null;
}

/**
 * Has the instance reached the action's terminal state on this read? Ready =
 * `status ∈ terminal.states && OS-EXT-STS:task_state == null`.
 * `gone` / `sync` terminals are never "ready" on a successful read.
 */
export function isServerReady(terminal: Terminal, server: ServerReadFacts): boolean {
  if (terminal.kind !== "status") return false;
  const task = server["OS-EXT-STS:task_state"];
  return terminal.states.includes(server.status) && task == null;
}

/**
 * A settled-bad Nova status (`ERROR` / `UNKNOWN`) → the surfaced fault message
 * (or false to keep polling). ERROR carries the Nova `fault.message`; UNKNOWN
 * (and a faultless ERROR) fall back to the default.
 */
export function serverFault(server: ServerReadFacts): string | false {
  return server.status === "ERROR" || server.status === "UNKNOWN"
    ? server.fault?.message ?? DEFAULT_FAULT_MESSAGE
    : false;
}

// ─── poll helper ────────────────────────────────────────────────────────────────

export function isGone(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}

const DEFAULT_FAULT_MESSAGE = "The instance entered an error state.";

/**
 * Poll GET /servers/{id} until `terminal` is satisfied. `sync` terminals never
 * poll. Delegates the fast/slow cadence, transient-error tolerance, and
 * terminal-failure-rejects-immediately semantics to the shared
 * `pollUntilReady` (@/lib/notifications/poll.ts) — 3s/5s cadence, 60s fast
 * phase, 10 min cap, 5 tolerated transient errors.
 *
 *  - `isTerminalFailure` runs before `isReady` inside `pollUntilReady` (an
 *    ERROR/UNKNOWN read rejects immediately with the Nova fault, bypassing the
 *    transient-error tolerance).
 *  - `isGoneSuccess` maps a 404 GET to a resolved poll (the delete path).
 *  - On timeout this rejects with "…the instance to settle (10 minutes)." via
 *    `timeoutMessage` — that copy reaches the toast verbatim (catch →
 *    `fail(opId, err.message)`), so it is pinned rather than left to
 *    `pollUntilReady`'s generic default.
 */
export async function pollUntil(id: string, terminal: Terminal, signal?: AbortSignal): Promise<void> {
  if (terminal.kind === "sync") return;
  await pollUntilReady({
    fetch: async () => (await nova.getServer(id)).server,
    isReady: (server) => isServerReady(terminal, server),
    isTerminalFailure: (server) => serverFault(server),
    isGoneSuccess: (err) => isGone(err),
    timeoutMessage: "Timed out waiting for the instance to settle (10 minutes).",
    signal,
  });
}

// ─── hook ────────────────────────────────────────────────────────────────────────

export interface ServerActionError {
  action: LifecycleAction;
  message: string;
}

export interface UseServerActionsResult {
  /** Dispatch a wired lifecycle action. No-op (returns false) for unwired names. */
  run: (name: string) => boolean;
  /** In-flight action name → drives the optimistic transitioning badge. */
  pending: LifecycleAction | null;
  /** Human-friendly label for the in-flight action (e.g. "Stopping"). */
  pendingLabel: string | null;
  /** Last fatal action error (Nova rejection / poll timeout). */
  error: ServerActionError | null;
  /** Clear the surfaced error. */
  clearError: () => void;
}

/**
 * @param id          Nova server UUID.
 * @param displayName Instance name for the tracked-toast copy (falls back to the
 *                    id when empty). The toast reads "Stopping web-prod-01" etc.
 * @param onDeleted   Called once a delete settles (404) — the screen navigates
 *                    back to the list. Kept out of the hook so routing stays in
 *                    the component.
 */
export function useServerActions(
  id: string,
  displayName?: string,
  onDeleted?: () => void,
): UseServerActionsResult {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<LifecycleAction | null>(null);
  const [error, setError] = useState<ServerActionError | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const name = displayName?.trim() || id;

  const mutation = useMutation({
    // Each dispatched action ALSO drives one global tracked toast (low-level
    // store): pending ("Stopping web-prod-01") → processing (the existing poll)
    // → success ("web-prod-01 stopped") | error (the surfaced Nova fault). This
    // runs ALONGSIDE the optimistic transitioning badge + abort below.
    mutationFn: async (action: LifecycleAction) => {
      const spec = SPECS[action];
      const copy = lifecycleMessages(action, name);
      const store = useOperationsStore.getState();
      const opId = store.start({
        title: copy.pending,
        resource: { type: "instance", id, name },
      });
      abortRef.current = new AbortController();
      await settleOperation(store, opId, {
        run: () => spec.call(id),
        // sync actions (lock/unlock) have no poll → settleOperation skips
        // setProcessing, and no "toast leads badge" gap to close (run()
        // resolving already IS the terminal state) — they invalidate from
        // onSuccess below instead.
        //
        // Every other action invalidates the MOMENT the poll certifies the
        // terminal Nova state — before settleOperation shows the success toast
        // (`store.succeed`), closing the gap that let the badge (e.g. a
        // shelved instance) read one poll behind the toast.
        // `onSuccess` below must NOT invalidate again for these: a second
        // invalidation would refetch the whole ["server-detail"] tree TWICE —
        // the shared detail queryFn takes no abort signal, so the discarded
        // first fetch would still complete on the wire for nothing.
        poll:
          spec.terminal.kind === "sync"
            ? undefined
            : async () => {
                await pollUntil(id, spec.terminal, abortRef.current!.signal);
                void queryClient.invalidateQueries({ queryKey: qk.serverDetail.all });
              },
        successTitle: copy.success,
        errorTitle: copy.failure,
        // The surfaced text is the thrown message as-is (no parser on this path).
        errorMessage: (err) => (err instanceof Error ? err.message : "The action could not be completed."),
        // No errorCode suffix is surfaced on this path.
        dropCodeOnOverride: true,
      });
      return action;
    },
    onSuccess: (action) => {
      if (action === "delete") {
        onDeleted?.();
        return;
      }
      // Sync actions (lock/unlock) have no poll step to invalidate from above,
      // so this is their only invalidation. Every other action already
      // invalidated at poll-time inside `settleOperation`; invalidating again
      // here would double the network request.
      if (SPECS[action].terminal.kind === "sync") {
        void queryClient.invalidateQueries({ queryKey: qk.serverDetail.all });
      }
    },
    onError: (err: Error, action) => {
      setError({ action, message: err.message });
      // Neither the poll-time invalidation above nor onSuccess's sync-action
      // invalidation runs on a failure, so this is the only invalidation on
      // this path. It's what flips the header badge + reveals the Fault panel
      // when a poll terminates in failure (status=ERROR / TerminalFailureError),
      // which otherwise leaves the badge stale at its pre-action value.
      void queryClient.invalidateQueries({ queryKey: qk.serverDetail.all });
    },
    onSettled: () => {
      setPending(null);
    },
  });

  const run = useCallback(
    (actionName: string): boolean => {
      if (!(actionName in SPECS)) return false;
      const action = actionName as LifecycleAction;
      setError(null);
      setPending(action);
      mutation.mutate(action);
      return true;
    },
    [mutation],
  );

  return {
    run,
    pending,
    pendingLabel: pending ? SPECS[pending].busyLabel : null,
    error,
    clearError: () => setError(null),
  };
}
