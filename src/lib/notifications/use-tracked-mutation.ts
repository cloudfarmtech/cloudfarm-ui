"use client";

/**
 * use-tracked-mutation.ts — the ergonomic 90%-case entry point to the global
 * operation-notification system. Wraps TanStack `useMutation` so a single hook
 * call registers a tracked operation, drives its lifecycle through the Zustand
 * store (pending → processing → success | error), optionally polls the live
 * resource for readiness, and invalidates queries on terminal success.
 *
 * The store is the single source of truth; the `<OperationToaster/>` renders the
 * toast. Callers never touch sonner. The escape hatch (low-level store actions)
 * remains available via `@/lib/notifications` for the other 10%.
 */

import {
  useMutation,
  useQueryClient,
  type QueryKey,
  type UseMutationResult,
} from "@tanstack/react-query";

import type { Operation } from "./operations-store";
import { resolve, type Resolvable } from "./settle";
import { trackOperation } from "./track-operation";

export interface TrackedMessages<TData, TVars> {
  /** Title while pending/processing — e.g. "Creating volume". */
  pending: Resolvable<string, [TVars]>;
  /**
   * Title on the terminal good outcome — past-tense ("Volume created") when the
   * change is confirmed, the state-report form ("Volume “x” is being created")
   * when `terminal: "accepted"`. Defaults to the pending title.
   */
  success?: string | ((data: TData, vars: TVars) => string);
  /** Override the surfaced error message. Defaults to the extracted fault. */
  error?: string | ((err: unknown, vars: TVars) => string);
  /**
   * Title on failure — the grammar's error form ("Failed to delete Volume
   * vol-1"). When omitted the pending title is kept.
   */
  failure?: string | ((err: unknown, vars: TVars) => string);
  /** Optional supporting description line on the toast. */
  describe?: (vars: TVars) => string;
}

export interface UseTrackedMutationOptions<TData, TVars> {
  mutationFn: (vars: TVars) => Promise<TData>;
  messages: TrackedMessages<TData, TVars>;
  resource?: Resolvable<Operation["resource"], [TVars]>;
  /** Optional readiness poll run after the mutation resolves (→ processing). */
  pollUntilReady?: (data: TData, vars: TVars) => Promise<void>;
  /**
   * Which terminal outcome a completed mutation lands in — see
   * `SettleConfig.terminal`. An async 202-and-transition mutation passes
   * `"accepted"`, which also means the mutation resolves (and its dialog closes)
   * as soon as the backend takes the request, instead of holding the caller for
   * the whole provisioning window.
   */
  terminal?: "success" | "accepted";
  /** Query keys invalidated on the terminal good outcome (success or accepted). */
  invalidateKeys?: QueryKey[];
  /** Attach a Retry action to the error toast that re-runs the mutation. */
  retry?: boolean;
}

export type UseTrackedMutationResult<TData, TVars> = UseMutationResult<
  TData,
  unknown,
  TVars
>;

export function useTrackedMutation<TData, TVars>(
  opts: UseTrackedMutationOptions<TData, TVars>,
): UseTrackedMutationResult<TData, TVars> {
  const queryClient = useQueryClient();

  const mutation = useMutation<TData, unknown, TVars>({
    // Everything runs inside `mutationFn` so the operation id stays local to the
    // call — concurrent tracked mutations never clobber each other's id.
    mutationFn: async (vars) => {
      const { pollUntilReady } = opts;
      const { pending, success, error, failure, describe } = opts.messages;

      const { result } = trackOperation<TData>({
        title: resolve(pending, vars),
        description: describe?.(vars),
        resource: resolve(opts.resource, vars),
        run: () => opts.mutationFn(vars),
        poll: pollUntilReady ? (d) => pollUntilReady(d, vars) : undefined,
        terminal: opts.terminal,
        successTitle: success ? (d) => resolve(success, d, vars) : undefined,
        errorMessage: error ? (err) => resolve(error, err, vars) : undefined,
        // A caller-supplied error-message override never carries the parsed fault
        // code — only the unoverridden path surfaces it.
        dropCodeOnOverride: true,
        errorTitle: failure ? (err) => resolve(failure, err, vars) : undefined,
        retry: opts.retry ? () => mutation.mutate(vars) : undefined,
        onSuccess: () => {
          for (const queryKey of opts.invalidateKeys ?? []) void queryClient.invalidateQueries({ queryKey });
        },
      });
      return result;
    },
  });

  return mutation;
}
