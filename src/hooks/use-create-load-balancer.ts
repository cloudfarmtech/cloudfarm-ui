"use client";

/**
 * use-create-load-balancer.ts — the Create-Load-Balancer flow as a BACKGROUND
 * tracked op, mirroring use-create-volume.ts. On submit the client navigates to
 * /load-balancers immediately and the create runs as ONE global toast:
 *
 *   POST {octavia}/lbaas/loadbalancers  (the nested graph — one call)
 *     → tracked op "Creating Load Balancer {name}"  (pending)
 *     → `Load Balancer “{name}” is being created`  (accepted) | fault (error)
 *
 * Octavia answers 202 with the LB in PENDING_CREATE, so acceptance is all the
 * response confirms and the operation ends there.
 * Provisioning progress belongs to the Load Balancers table's status column.
 *
 * Transport: direct to Octavia via the proxy + X-Auth-Token. The op is detached
 * (survives this page unmounting on navigation). Octavia mutation faults surface
 * verbatim on the error toast (useTrackedMutation/trackOperation carry the raw
 * fault through the notification store, same as the detail-page actions).
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";

import * as octavia from "@/lib/openstack/octavia";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { getQueryClient } from "@/lib/query-client";
import {
  opTitle,
  stateReportTitle,
  trackOperation,
  VERBS,
  createErrorBody,
  type TrackStore,
  type TrackedOperationHandle,
} from "@/lib/notifications";
import { qk } from "@/lib/query-keys";
import {
  buildLoadBalancerCreateBody,
  type LbCreateInput,
} from "@/app/[type]/new/_lib/lb-create-body";


/**
 * Start the create as a detached tracked op (POST → poll → succeed|fail). Pure
 * of React — safe to call right before navigating away. The store is injectable
 * for unit tests; production uses the real global store.
 */
export function startLoadBalancerCreate(
  input: LbCreateInput,
  store?: TrackStore,
  successAction?: (id: string) => { label: string; onClick: () => void },
): TrackedOperationHandle<string> {
  const name = input.name?.trim() ?? "";
  const { loadbalancer } = buildLoadBalancerCreateBody(input);

  return trackOperation<string>(
    {
      title: opTitle("pending", { verb: VERBS.create, type: "load-balancers", name }),
      resource: { type: "load-balancers", name },
      run: async () => {
        const res = await octavia.createLoadBalancer(loadbalancer);
        return res.loadbalancer.id;
      },
      // Octavia returns 202 with the load balancer in PENDING_CREATE. The
      // operation ends there: the toast reports acceptance and the Load
      // Balancers table's own status column carries the provisioning window.
      terminal: "accepted",
      successTitle: stateReportTitle(VERBS.create, { type: "load-balancers", name }),
      errorTitle: opTitle("error", { verb: VERBS.create, type: "load-balancers", name }),
      // Frame the VERBATIM Octavia fault (or the poll-terminal error state, whose
      // bare sentence becomes the fault clause) in the create-error voice.
      errorMessage: (err) => createErrorBody("load-balancers", parseOpenStackError(err).message),
      dropCodeOnOverride: true,
      successAction,
      // The launcher navigates to the list in the same tick as this op starts,
      // so the list's own mount-refetch can land BEFORE the backend accepted the
      // POST. Refresh the moment it has, or the new row stays absent until the
      // list's own transition-poll happens to catch it. Acceptance IS the
      // terminal outcome, so this single hook covers the whole operation.
      onSuccess: () => {
        void getQueryClient().invalidateQueries({ queryKey: qk.loadBalancers.lists });
      },
    },
    store,
  );
}

/**
 * The Create-Load-Balancer launcher the form uses. Returns a `launch(input)`
 * that starts the detached tracked op and navigates to the list — no
 * provisioning screen (the toast carries the in-flight feedback).
 */
export function useLoadBalancerCreateLauncher(): (input: LbCreateInput) => void {
  const router = useRouter();
  return useCallback(
    (input: LbCreateInput) => {
      startLoadBalancerCreate(input, undefined, (id) => ({
        label: "Open load balancer",
        onClick: () => router.push(`/load-balancers/${id}`),
      })).result.catch(() => {
        /* failure is surfaced on the error toast; nothing to do here */
      });
      router.push("/load-balancers");
    },
    [router],
  );
}
