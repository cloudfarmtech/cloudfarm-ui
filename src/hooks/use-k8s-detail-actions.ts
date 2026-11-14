"use client";

/**
 * use-k8s-detail-actions.ts — maps every Kubernetes (Magnum) cluster
 * detail-page dialog/action submit to its Magnum call as a TRACKED sonner
 * operation (pending → accepted | error), mirroring
 * use-load-balancer-detail-actions.ts.
 *
 * Transport: all writes go DIRECT to Magnum via the proxy + X-Auth-Token. Every
 * mutation invalidates the whole `k8s` query prefix (list + detail + nodegroups
 * + template) so the detail poll and the list both refresh. Mutation errors
 * surface VERBATIM — useTrackedMutation extracts the Pecan `{errors:[{detail}]}`
 * message via errors.ts; no friendly wrapper is added (CONTRIBUTING.md,
 * "Required states").
 *
 * capi-helm immutability: only resize (worker + control
 * plane), upgrade, and nodegroup CRUD are offered — `update_cluster` raises, so
 * name / flavor / keypair / labels are never editable here.
 *
 * Settle model: every write here is accept-and-return. `POST .../actions/resize`
 * (and upgrade, and nodegroup create) is a fire-and-forget RPC cast — Magnum's
 * 202 means only "accepted," never "done," and a CAPI-driven reconcile runs for
 * minutes afterwards. So each operation ends at acceptance with a state-report
 * title (`Kubernetes Cluster “prod” is being resized`) and the cluster's own
 * status — which every mutation here invalidates — carries the reconcile.
 *
 * This is also the only claim the API can support. Under the capi-helm driver
 * `node_count` is Magnum's DESIRED state (written before the driver runs),
 * neither `node_addresses` nor `master_addresses` is ever populated, and on an
 * autoscaled nodegroup the MachineDeployment's replica count is autoscaler-owned
 * — so even a nodegroup that settles to UPDATE_COMPLETE is not proof that real
 * worker nodes changed. A toast that only reports acceptance says exactly as much as Magnum knows.
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";

import * as magnum from "@/lib/openstack/magnum";
import { buildClusterKubeconfig, kubeconfigFileName } from "@/lib/openstack/kubeconfig";
import { saveTextFile } from "@/lib/download";
import {
  useTrackedMutation,
  beingDeletedTitle,
  opTitle,
  propertyTitle,
  stateReportTitle,
  propertyStateReportTitle,
  VERBS,
  type OpState,
  type Verb,
} from "@/lib/notifications";
import type { K8sDetailView } from "@/app/[type]/[id]/_components/k8s-detail-view";
import { markReconciling } from "@/lib/k8s-reconcile";
import { qk } from "@/lib/query-keys";

/** No `upgrade` verb exists in the shared VERBS lexicon; this is the local
 *  conjugation for the cluster-upgrade toast (opTitle accepts any Verb). */
const UPGRADE: Verb = { base: "upgrade", gerund: "Upgrading", past: "Upgraded" };

const NG_TYPE = "Node Group";

/** Nor a `download` verb; same local-conjugation treatment as UPGRADE. */
const DOWNLOAD: Verb = { base: "download", gerund: "Downloading", past: "Downloaded" };

/** A nodegroup reference passed from a table row. */
export interface NodegroupRef {
  uuid: string;
  name: string;
}

/** Add-node-group dialog values → `createNodegroup` payload. */
export interface AddNodegroupValues {
  name: string;
  /** Flavor NAME, not the picker's UUID — the CAPI/Helm driver forwards it
   *  verbatim to CAPO, which resolves flavors by name (`k8s-flavors.ts`). */
  flavor?: string;
  nodeCount: number;
  autoscale: boolean;
  minNodes?: number;
  maxNodes?: number;
}

export interface UseK8sDetailActionsResult {
  deleteCluster: () => Promise<void>;
  /** Signs a client certificate and saves `<cluster>-kubeconfig.yaml`. */
  downloadKubeconfig: () => void;
  /** Drives the dialog's pending state — the flow takes a second or two. */
  kubeconfigPending: boolean;
  resizeControlPlane: (size: number) => void;
  upgrade: (templateId: string) => void;
  addNodegroup: (values: AddNodegroupValues) => void;
  resizeNodegroup: (ng: NodegroupRef, nodeCount: number) => void;
  deleteNodegroup: (ng: NodegroupRef) => void;
}

/** Every k8s action invalidates the same key. Module scope so the six actions
 *  below share one array instead of rebuilding it on every render. */
const invalidateKeys = [qk.k8s.all];

/**
 * Wrap a cluster-changing call so a successful one opens the cluster's settling
 * window (`k8s-reconcile.ts`).
 *
 * The single invalidation `useTrackedMutation` fires on success races Magnum's
 * conductor and usually loses — it re-reads before anything has been written,
 * and nothing reads again, because the detail poll is gated on a status that
 * capi-helm never sets for resize or nodegroup create. The window is what keeps
 * the page reading afterwards, and what stops the action bar from advertising a
 * cluster as idle while its nodes are still being built.
 *
 * Only on success: a refused write changed nothing, so there is nothing to wait
 * for, and an open window would gate every action for minutes after a typo.
 */
function withSettlingWindow<TVars, TData>(
  clusterId: string,
  fn: (vars: TVars) => Promise<TData>,
): (vars: TVars) => Promise<TData> {
  return async (vars) => {
    const data = await fn(vars);
    markReconciling(clusterId);
    return data;
  };
}

export function useK8sDetailActions(view: K8sDetailView): UseK8sDetailActionsResult {
  const router = useRouter();
  const clusterId = view.id;
  const clusterName = view.name;
  const resource = { type: "k8s", id: clusterId, name: clusterName } as const;

  // "Downloading Kubeconfig of Kubernetes Cluster prod" — the kubeconfig is the
  // subject and the cluster is the target, so it takes the connector slot
  // rather than pretending the cluster's name names the file.
  const kubeconfigTitle = (state: OpState) =>
    opTitle(state, {
      verb: DOWNLOAD,
      type: "kubeconfig",
      connector: "of",
      targetType: "k8s",
      targetName: clusterName,
    });

  /* ---- Delete cluster (DELETE /clusters/{id}, then navigate to the list) ---- */
  const deleteMut = useTrackedMutation<void, void>({
    mutationFn: withSettlingWindow(clusterId, () => magnum.deleteCluster(clusterId)),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.delete, type: "k8s", name: clusterName }),
      // Magnum accepts the DELETE and returns immediately while the cluster is
      // still DELETE_IN_PROGRESS — the terminal toast reports acceptance, not
      // removal (see beingDeletedTitle).
      success: () => beingDeletedTitle("k8s", clusterName),
      failure: () => opTitle("error", { verb: VERBS.delete, type: "k8s", name: clusterName }),
    },
    terminal: "accepted",
    resource,
    invalidateKeys,
    retry: true,
  });
  const deleteCluster = useCallback(async () => {
    try {
      await deleteMut.mutateAsync();
      router.push("/k8s");
    } catch {
      // A rejected delete leaves the operator on the page; the tracked error
      // toast already surfaced the Magnum fault verbatim.
    }
  }, [deleteMut, router]);

  /* ---- Resize control plane (resize action targeting the master nodegroup) ---- */
  const resizeCpMut = useTrackedMutation<void, number>({
    mutationFn: withSettlingWindow(clusterId, (size: number) =>
      magnum.resizeCluster(clusterId, { node_count: size, nodegroup: magnum.MAGNUM_DEFAULT_MASTER_NODEGROUP })),
    // An HA flip (1→3) serializes etcd member joins across several minutes; the
    // op ends the moment Magnum takes the request.
    terminal: "accepted",
    messages: {
      pending: () => propertyTitle("pending", { verb: VERBS.resize, property: "Control plane", type: "k8s", name: clusterName }),
      success: () => propertyStateReportTitle(VERBS.resize, { property: "Control plane", type: "k8s", name: clusterName }),
      failure: () => propertyTitle("error", { verb: VERBS.resize, property: "Control plane", type: "k8s", name: clusterName }),
    },
    resource,
    invalidateKeys,
    retry: true,
  });

  /* ---- Upgrade (POST /clusters/{id}/actions/upgrade {cluster_template}) ---- */
  const upgradeMut = useTrackedMutation<void, string>({
    mutationFn: withSettlingWindow(clusterId, (templateId: string) =>
      magnum.upgradeCluster(clusterId, { cluster_template: templateId })),
    // Accept-and-return — Magnum 202s and rolls nodes for minutes.
    terminal: "accepted",
    messages: {
      pending: () => opTitle("pending", { verb: UPGRADE, type: "k8s", name: clusterName }),
      success: () => stateReportTitle(UPGRADE, { type: "k8s", name: clusterName }),
      failure: () => opTitle("error", { verb: UPGRADE, type: "k8s", name: clusterName }),
    },
    resource,
    invalidateKeys,
    retry: true,
  });

  /* ---- Add node group (POST /clusters/{id}/nodegroups) ---- */
  // capi-helm rejects ANY nodegroup with min_node_count < 1 (async,
  // conductor-side) — but Magnum's API layer defaults an omitted min_node_count
  // to 0, not to node_count. Omitting it (the natural reading of "autoscaling
  // off") always creates a CREATE_FAILED nodegroup that drags the whole cluster
  // to UPDATE_FAILED. So always send min_node_count, equal to node_count when
  // autoscaling is off — a fixed-size group. max_node_count stays omitted off;
  // Magnum's own default (None) is what makes the driver fall through to
  // max = node_count.
  const addNgMut = useTrackedMutation<magnum.Nodegroup, AddNodegroupValues>({
    mutationFn: withSettlingWindow(clusterId, (v: AddNodegroupValues) =>
      magnum.createNodegroup(clusterId, {
        name: v.name.trim(),
        role: "worker",
        // Magnum's field is called flavor_id, but the value it forwards must be
        // the flavor NAME (see AddNodegroupValues) — the create screen submits
        // the cluster's flavors the same way.
        flavor_id: v.flavor || undefined,
        node_count: v.nodeCount,
        min_node_count: v.autoscale ? v.minNodes : v.nodeCount,
        max_node_count: v.autoscale ? v.maxNodes : undefined,
      })),
    // 202 only means "accepted" — see the file header — so the toast says
    // exactly that rather than claiming a node group that is still
    // CREATE_IN_PROGRESS was added.
    terminal: "accepted",
    messages: {
      pending: (v) => opTitle("pending", { verb: VERBS.add, type: NG_TYPE, name: v.name }),
      success: (_d, v) => stateReportTitle(VERBS.add, { type: NG_TYPE, name: v.name }),
      failure: (_e, v) => opTitle("error", { verb: VERBS.add, type: NG_TYPE, name: v.name }),
    },
    resource,
    invalidateKeys,
    retry: true,
  });

  /* ---- Resize a node group (resize action + `nodegroup` param) ---- */
  const resizeNgMut = useTrackedMutation<void, { ng: NodegroupRef; nodeCount: number }>({
    // By UUID, never by name: Magnum's `NodeGroup.get` dispatches on the
    // string's SHAPE, so an integer-like group name would be resolved as a
    // database id — wrong group or 404.
    mutationFn: withSettlingWindow(clusterId, ({ ng, nodeCount }: { ng: NodegroupRef; nodeCount: number }) =>
      magnum.resizeNodegroup(clusterId, ng.uuid, { node_count: nodeCount })),
    terminal: "accepted",
    messages: {
      pending: ({ ng }) => opTitle("pending", { verb: VERBS.resize, type: NG_TYPE, name: ng.name }),
      success: (_d, { ng }) => stateReportTitle(VERBS.resize, { type: NG_TYPE, name: ng.name }),
      failure: (_e, { ng }) => opTitle("error", { verb: VERBS.resize, type: NG_TYPE, name: ng.name }),
    },
    resource,
    invalidateKeys,
    retry: true,
  });

  /* ---- Delete a node group (DELETE /clusters/{id}/nodegroups/{ng}) ---- */
  const deleteNgMut = useTrackedMutation<void, NodegroupRef>({
    mutationFn: withSettlingWindow(clusterId, (ng: NodegroupRef) =>
      magnum.deleteNodegroup(clusterId, ng.uuid)),
    messages: {
      pending: (ng) => opTitle("pending", { verb: VERBS.delete, type: NG_TYPE, name: ng.name }),
      // Async on Magnum's side exactly like the cluster delete above.
      success: (_d, ng) => beingDeletedTitle(NG_TYPE, ng.name),
      failure: (_e, ng) => opTitle("error", { verb: VERBS.delete, type: NG_TYPE, name: ng.name }),
    },
    terminal: "accepted",
    resource,
    invalidateKeys,
    retry: true,
  });

  /* ---- Download kubeconfig (GET + POST /certificates, then save the YAML) ---- */
  // The one operation on this page that genuinely FINISHES: two synchronous
  // certificate calls and a file written to disk, with nothing left
  // reconciling afterwards. So it is the one that keeps `terminal: "success"`
  // and reports in the past tense — tense follows confirmation. Nothing is
  // invalidated either: signing a client certificate changes no cluster state.
  const kubeconfigMut = useTrackedMutation<void, void>({
    mutationFn: async () => {
      const yaml = await buildClusterKubeconfig({
        clusterId,
        clusterName,
        apiAddress: view.apiAddress,
      });
      saveTextFile(yaml, kubeconfigFileName(clusterName), "text/yaml;charset=utf-8");
    },
    messages: {
      pending: () => kubeconfigTitle("pending"),
      success: () => kubeconfigTitle("success"),
      failure: () => kubeconfigTitle("error"),
    },
    resource,
    // No retry: a retried sign would mint a second admin certificate and drop a
    // second file. The operator re-runs it from the dialog if they want one.
    retry: false,
  });

  return {
    deleteCluster,
    downloadKubeconfig: kubeconfigMut.mutate,
    kubeconfigPending: kubeconfigMut.isPending,
    resizeControlPlane: resizeCpMut.mutate,
    upgrade: upgradeMut.mutate,
    addNodegroup: addNgMut.mutate,
    resizeNodegroup: (ng, nodeCount) => resizeNgMut.mutate({ ng, nodeCount }),
    deleteNodegroup: deleteNgMut.mutate,
  };
}
