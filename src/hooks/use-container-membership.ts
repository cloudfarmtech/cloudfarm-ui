"use client";

/**
 * use-container-membership.ts — the two writes behind the Secrets section of
 * `/secret-containers/[id]`.
 *
 * Transport: DIRECT to Barbican.
 *   - add    → POST   /v1/containers/{id}/secrets   {name, secret_ref}
 *   - remove → DELETE /v1/containers/{id}/secrets   {name, secret_ref}
 *
 * BOTH ARE THE WHOLE MUTATION SURFACE OF A CONTAINER, and that is an API fact
 * rather than a slice boundary: `PATCH` and `PUT` on a container are both 405,
 * so name and type can never change. Only membership moves.
 *
 * GENERIC ONLY — enforced by the CALLER, which does not render either
 * affordance on a `certificate` or `rsa` container. The service enforces half
 * of that itself: `POST` is refused outright ("Only 'generic' containers can
 * be modified."), but `DELETE` carries NO type check at all and would happily
 * strip the `certificate` out of a `certificate` container, leaving it
 * unrepairable. The console's rule is the wider of the two on purpose.
 *
 * Same tracked-toast shape as `use-secret-container-actions`, and the same
 * simple-past tense, because both calls are synchronous: the 201/204 means it
 * is done. Neither returns the updated container, so both invalidate the
 * detail read rather than patching a cache entry from a response that does not
 * carry one.
 */

import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import {
  addContainerSecret,
  removeContainerSecret,
  formatBarbicanError,
  type BarbicanSecretRef,
} from "@/lib/openstack/barbican";
import { opTitle, VERBS, trackOperation, createErrorBody, type Verb } from "@/lib/notifications";
import { formatFault, parseOpenStackError } from "@/lib/openstack/errors";
import { ApiError } from "@/lib/api";
import { qk } from "@/lib/query-keys";

/** What the toast calls the reference: its name, or the secret's short id when
 *  the reference is unnamed. A lone reference may legally have no name. */
export function referenceLabel(refName: string, secretId: string): string {
  return refName || secretId.slice(0, 8) || "secret";
}

export interface MembershipOptions {
  /** Fired once the write is ACCEPTED. The Add dialog closes from here, never
   *  from submit — a rejection has to land on the form the operator filled in
   *  (`docs/UI-CONVENTIONS.md`), and the faults this call can return are all
   *  correctable: a stale secret, a duplicate name, a non-generic container. */
  onSuccess?: () => void;
  /** Fired with the verbatim backend fault when the write is REJECTED, so the
   *  dialog can show it inline as well as on the toast. */
  onFault?: (message: string) => void;
}

export interface UseContainerMembershipResult {
  /** Add one reference. Never throws — the toast carries every outcome, and
   *  `opts` is how a dialog learns which one it was. */
  addReference: (ref: BarbicanSecretRef, label: string, opts?: MembershipOptions) => Promise<void>;
  /** Remove one reference. Never throws. */
  removeReference: (
    ref: BarbicanSecretRef,
    label: string,
    opts?: MembershipOptions,
  ) => Promise<void>;
  /** True while either write is in flight — drives the dialog's own lock. */
  isPending: boolean;
}

export function useContainerMembership(containerId: string): UseContainerMembershipResult {
  const queryClient = useQueryClient();
  const [isPending, setIsPending] = useState(false);
  // Synchronous re-entry guard: `isPending` only flips on the next render, so
  // a same-tick double submit would slip past it.
  const inFlight = useRef(false);

  const invalidate = useCallback(() => {
    // The detail read, because neither call returns the updated container.
    void queryClient.invalidateQueries({ queryKey: qk.secretContainerDetail.all });
    // And the list, whose Secrets count is the one column that reports this.
    void queryClient.invalidateQueries({ queryKey: qk.secretContainers.all });
  }, [queryClient]);

  const run = useCallback(
    async (
      verb: Verb,
      label: string,
      call: () => Promise<void>,
      description: string,
      opts?: MembershipOptions,
    ): Promise<void> => {
      if (inFlight.current) return;
      inFlight.current = true;
      setIsPending(true);

      const type = "secret-containers";
      const handle = trackOperation<void>({
        title: opTitle("pending", { verb, type, name: label }),
        description,
        resource: { type, name: label },
        run: call,
        successTitle: () => opTitle("success", { verb, type, name: label }),
        errorTitle: opTitle("error", { verb, type, name: label }),
        errorMessage: (err) => {
          // Barbican's own words, verbatim. The RAW fault feeds the caller's
          // inline region; the framed one feeds the toast.
          const message = formatBarbicanError(err);
          if (err instanceof ApiError) {
            opts?.onFault?.(formatFault(parseOpenStackError(err)));
          } else {
            opts?.onFault?.(message);
          }
          return createErrorBody(type, message);
        },
        dropCodeOnOverride: true,
        onSuccess: invalidate,
      });

      // The OUTCOME is surfaced rather than swallowed: a dialog that cannot
      // learn whether its write was accepted cannot stay open for a rejection.
      await handle.result.then(
        () => {
          inFlight.current = false;
          setIsPending(false);
          opts?.onSuccess?.();
        },
        () => {
          // The toast and `onFault` already carried the failure.
          inFlight.current = false;
          setIsPending(false);
        },
      );
    },
    [invalidate],
  );

  const addReference = useCallback(
    (ref: BarbicanSecretRef, label: string, opts?: MembershipOptions) =>
      run(
        VERBS.add,
        label,
        () => addContainerSecret(containerId, ref),
        "Adding the secret to this container…",
        opts,
      ),
    [containerId, run],
  );

  const removeReference = useCallback(
    (ref: BarbicanSecretRef, label: string, opts?: MembershipOptions) =>
      run(
        VERBS.remove,
        label,
        () => removeContainerSecret(containerId, ref),
        // Says what it does NOT do. Removing a reference looks like deleting
        // the secret, and it is not — the same assumption the container delete
        // confirm has to correct.
        "Removing the reference. The secret itself is not deleted.",
        opts,
      ),
    [containerId, run],
  );

  return { addReference, removeReference, isPending };
}
