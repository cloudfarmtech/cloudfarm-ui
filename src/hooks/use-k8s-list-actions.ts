"use client";

/**
 * use-k8s-list-actions.ts — the bulk delete behind the Kubernetes
 * clusters list (`/k8s`). DIRECT to Magnum via the proxy + X-Auth-Token
 * (CONTRIBUTING.md, "API and transport"): `DELETE /clusters/{id}` has no batch
 * form, so a "bulk" delete is a client-side fan-out with PARTIAL SUCCESS as a
 * first-class outcome, mirroring `use-backup-actions.ts`'s `removeBackups`.
 * Magnum accepts the DELETE and returns immediately while the cluster is still
 * DELETE_IN_PROGRESS, so every terminal here is `"accepted"`, never
 * `"success"` — the same as the detail page's own `deleteCluster`
 * (`use-k8s-detail-actions.ts`), which reports "is being deleted" too.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import * as magnum from "@/lib/openstack/magnum";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { runBulkDelete } from "@/lib/notifications";
import type { ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { qk } from "@/lib/query-keys";

const K8S_TYPE = "k8s";

/** Delete one or many clusters; see `runBulkDelete` for the outcome matrix. */
function runClusterDelete(targets: ConfirmTarget[], invalidate: () => void): Promise<void> {
  return runBulkDelete(targets, {
    type: K8S_TYPE,
    deleteOne: (t) => magnum.deleteCluster(t.id),
    fault: (err) => parseOpenStackError(err).message,
    describe: (n) => (n === 1 ? "Removing the cluster…" : `Removing ${n} clusters…`),
    invalidate,
  });
}

export interface UseK8sListActionsResult {
  /** Delete one or many clusters (fan-out DELETE by id). Never throws. */
  removeClusters: (targets: ConfirmTarget[]) => Promise<void>;
}

export function useK8sListActions(): UseK8sListActionsResult {
  const queryClient = useQueryClient();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.k8s.lists });
  }, [queryClient]);

  const removeClusters = useCallback(
    (targets: ConfirmTarget[]): Promise<void> => runClusterDelete(targets, invalidate),
    [invalidate],
  );

  return { removeClusters };
}
