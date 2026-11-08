"use client";

/**
 * use-create-k8s.ts — the Create-Kubernetes-Cluster flow as a BACKGROUND
 * tracked op, mirroring use-create-load-balancer.ts. On submit the client
 * navigates to /k8s immediately and the create runs as ONE global toast:
 *
 *   POST {magnum}/clusters  (one call)
 *     → tracked op "Creating Kubernetes Cluster {name}"  (pending)
 *     → `Kubernetes Cluster “{name}” is being created`  (accepted) | fault (error)
 *
 * Cluster creation is slow (8-15+ min, magnum-capi-helm driver) — which is
 * exactly why the operation ends at acceptance instead of parking a spinner on
 * screen for the whole build. Progress belongs
 * to the Kubernetes Clusters table's status column.
 *
 * Transport: direct to Magnum via the proxy + X-Auth-Token. The op is detached
 * (survives this page unmounting on navigation). Magnum mutation faults surface
 * verbatim on the error toast (trackOperation carries the raw fault through the
 * notification store, same as the detail-page actions).
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";

import * as magnum from "@/lib/openstack/magnum";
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
  buildClusterCreateBody,
  type K8sCreateInput,
} from "@/app/[type]/new/_lib/k8s-create-body";

/**
 * Start the create as a detached tracked op (POST → accepted|fail). Pure
 * of React — safe to call right before navigating away. The store is injectable
 * for unit tests; production uses the real global store.
 */
export function startClusterCreate(
  input: K8sCreateInput,
  store?: TrackStore,
  successAction?: (id: string) => { label: string; onClick: () => void },
): TrackedOperationHandle<string> {
  const name = input.name?.trim() ?? "";
  const body = buildClusterCreateBody(input);

  return trackOperation<string>(
    {
      title: opTitle("pending", { verb: VERBS.create, type: "k8s", name }),
      resource: { type: "k8s", name },
      run: async () => {
        const res = await magnum.createCluster(body);
        return res.uuid;
      },
      // Magnum returns the cluster in CREATE_IN_PROGRESS and a CAPI-driven build
      // takes 8–15 minutes. Acceptance is the terminal outcome; the Kubernetes
      // Clusters table's status column carries the build.
      terminal: "accepted",
      successTitle: stateReportTitle(VERBS.create, { type: "k8s", name }),
      errorTitle: opTitle("error", { verb: VERBS.create, type: "k8s", name }),
      // Frame the VERBATIM Magnum fault (or the poll-terminal failed-state
      // reason, whose bare sentence becomes the fault clause) in the
      // create-error voice.
      errorMessage: (err) => createErrorBody("k8s", parseOpenStackError(err).message),
      dropCodeOnOverride: true,
      successAction,
      onSuccess: () => {
        void getQueryClient().invalidateQueries({ queryKey: qk.k8s.lists });
      },
    },
    store,
  );
}

/**
 * The Create-Kubernetes-Cluster launcher the form uses. Returns a `launch(input)`
 * that starts the detached tracked op and navigates to the list — no
 * provisioning screen (the toast carries the in-flight feedback).
 */
export function useClusterCreateLauncher(): (input: K8sCreateInput) => void {
  const router = useRouter();
  return useCallback(
    (input: K8sCreateInput) => {
      startClusterCreate(input, undefined, (id) => ({
        label: "Open Kubernetes",
        onClick: () => router.push(`/k8s/${id}`),
      })).result.catch(() => {
        /* failure is surfaced on the error toast; nothing to do here */
      });
      router.push("/k8s");
    },
    [router],
  );
}
