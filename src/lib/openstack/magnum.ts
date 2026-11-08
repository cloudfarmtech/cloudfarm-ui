/**
 * Magnum (container-infra) — Managed Kubernetes clusters.
 *
 * The driver of record is magnum-capi-helm (Cluster API + Helm), not Heat.
 * Anything about Magnum that assumes a Heat stack is wrong for this driver.
 *
 * ALMOST NOTHING IS EDITABLE. The driver's `update_cluster` raises
 * `NotImplementedError`, so there is no generic update path at all. Only these
 * change, each through its own call: the default worker `node_count`
 * (`resizeCluster`), a nodegroup's count/min/max (nodegroup create, resize and
 * delete), the Kubernetes version (`upgradeCluster`) and `master_count` 1 ↔ 3
 * (control-plane resize). `name`, `keypair`, `flavor_id`, `master_flavor_id`,
 * `labels`, `networks` and `cluster_template_id` are immutable — never render
 * them as editable (upstream: magnum-capi-helm, magnum_capi_helm/driver.py).
 *
 * Heat-era fields are vestigial under this driver: `discovery_url`,
 * `master_lb_enabled`, `docker_volume_size` and `create_timeout` are Heat
 * leftovers or ignored, and showing them misleads.
 * `faults` is worth showing only under a FAILED status. `stack_id` is the
 * exception — see `Cluster.stack_id`.
 *
 * Action gating: delete is accepted from any status, including FAILED. Resize,
 * upgrade and nodegroup mutation require a `*_COMPLETE` status — and under
 * capi-helm a resize or nodegroup create reports no transitional status at
 * all, so status alone cannot tell that one is still reconciling. Kubeconfig
 * needs `api_address`, which exists from `CREATE_COMPLETE` on and survives on
 * the record for the whole of a delete. Poll `getCluster` plus
 * `getNodegroups` while any `*_IN_PROGRESS` is set. `health_status` can lag —
 * never block actions on it.
 */
import { apiFetch } from "@/lib/api";
import { serviceBase } from "@/lib/openstack/catalog";

export type ClusterStatus =
  | "CREATE_IN_PROGRESS" | "CREATE_COMPLETE" | "CREATE_FAILED"
  | "UPDATE_IN_PROGRESS" | "UPDATE_COMPLETE" | "UPDATE_FAILED"
  | "DELETE_IN_PROGRESS" | "DELETE_FAILED"
  | "ROLLBACK_IN_PROGRESS" | "ROLLBACK_COMPLETE" | "ROLLBACK_FAILED";

export interface Cluster {
  uuid: string;
  name: string;
  status: ClusterStatus | string;
  status_reason?: string | null;
  health_status?: string | null;
  /** Owning project. Present on GET /clusters/{id}; feeds the admin Project field. */
  project_id?: string | null;
  cluster_template_id: string;
  coe_version?: string | null;
  master_count: number;
  node_count: number;
  keypair?: string | null;
  flavor_id?: string | null;
  master_flavor_id?: string | null;
  /**
   * The cluster's OWN labels. Every label the driver consumes is resolved as
   * the cluster template's labels with these merged over them (`_label()` →
   * `mergeconcat(cluster.cluster_template.labels, cluster.labels)`), so a value
   * set only on the template is still live and reading this map alone can
   * report the default for it — `boot_volume_size`, `octavia_provider`,
   * `fixed_subnet_cidr`, `kube_tag`, `auto_scaling_enabled`,
   * `auto_healing_enabled` and the `<driver>_tag` CNI version among them. A
   * section that shows a cluster's labels verbatim stays on this map.
   *
   * `availability_zone` has NO effect here: it is a Heat-driver label that this
   * driver never reads, yet a cluster from a Heat-era template can carry it and
   * echo it back. Nothing in the cluster, template or nodegroup states where
   * nodes run (the chart's failure-domain values are never set by Magnum), so
   * the zone is only knowable per node from Nova, and two nodes in one group
   * can differ. `csi_cinder_availability_zone` and `etcd_blockdevice_volume_az`
   * are storage zones, not node placement (upstream: magnum_capi_helm/driver.py).
   */
  labels?: Record<string, string>;
  api_address?: string | null;
  /** Per-component health dict {cluster, controlplane, infrastructure, nodegroup}. */
  health_status_reason?: Record<string, string> | null;
  /** Control-plane node IPs. EMPTY on every cluster under this driver, which
   *  writes back only `api_address` — anything built on it renders nothing in
   *  production, however well it reads in a fixture that supplies it. */
  master_addresses?: string[] | null;
  /** Default-worker node IPs. Empty under this driver, exactly like
   *  `master_addresses`. */
  node_addresses?: string[] | null;
  /**
   * Recorded only when the operator PASSED a network at create time. On the
   * default path Cluster API creates the network after `POST /clusters`
   * returns and Magnum never learns its id, so this is null. The network is
   * still findable by name: the OpenStack provider names it
   * `k8s-clusterapi-cluster-<namespace>-<release>`, and the release IS
   * `stack_id`. Match on that SUFFIX (the middle segment is operator-configurable
   * and has changed across provider versions), and only on exactly one match —
   * this is a derivation, not an API guarantee. The provider applies no Neutron
   * tags under this chart, so there is no tag query to use instead.
   */
  fixed_network?: string | null;
  fixed_subnet?: string | null;
  /**
   * NOT a Heat stack id under this driver — it is the Helm release / CAPI
   * cluster name, `<sanitized cluster name, 30 chars>-<12 random>`, which the
   * driver sets and saves on the create path. It is the only handle Magnum
   * keeps on the CAPI-created resources, and it is also the prefix Nova gives
   * the cluster's servers, so it is the join key to the cluster's Neutron
   * network (see `fixed_network`) and Nova servers (upstream:
   * magnum_capi_helm/driver.py; upstream source; not observed).
   */
  stack_id?: string | null;
  /** Whether a floating IP fronts the API (public API reachability). */
  floating_ip_enabled?: boolean | null;
  created_at?: string;
  updated_at?: string;
  faults?: unknown;
}

/** A Magnum nodegroup — `GET /clusters/{id}/nodegroups` (envelope-wrapped). */
export interface Nodegroup {
  uuid: string;
  name: string;
  role: string;
  node_count: number;
  min_node_count?: number | null;
  max_node_count?: number | null;
  flavor_id?: string | null;
  image_id?: string | null;
  status: string;
  /** Verbatim fault detail on a settled-bad (`*_FAILED`) nodegroup status. */
  status_reason?: string | null;
  is_default: boolean;
  stack_id?: string | null;
}

export interface CreateNodegroupPayload {
  name: string;
  role?: string;
  flavor_id?: string;
  node_count: number;
  min_node_count?: number;
  max_node_count?: number;
  labels?: Record<string, string>;
  merge_labels?: boolean;
}

export interface ClusterTemplate {
  uuid: string;
  name: string;
  hidden: boolean;
  coe?: string;
  network_driver?: string;
  image_id?: string;
  flavor_id?: string | null;
  master_flavor_id?: string | null;
  keypair_id?: string | null;
  external_network_id?: string | null;
  labels?: Record<string, string>;
}

export interface CreateClusterPayload {
  name: string;
  cluster_template_id: string;
  master_count: number;
  node_count: number;
  keypair?: string;
  flavor_id?: string;
  master_flavor_id?: string;
  fixed_network?: string;
  fixed_subnet?: string;
  labels?: Record<string, string>;
  merge_labels?: boolean;
}

export async function listClusters(): Promise<{ clusters: Cluster[] }> {
  const base = serviceBase("magnum");
  return apiFetch(`${base}/clusters`);
}

export async function getCluster(id: string): Promise<Cluster> {
  const base = serviceBase("magnum");
  return apiFetch(`${base}/clusters/${encodeURIComponent(id)}`);
}

export async function listClusterTemplates(): Promise<{ clustertemplates: ClusterTemplate[] }> {
  const base = serviceBase("magnum");
  return apiFetch(`${base}/clustertemplates`);
}

export async function createCluster(payload: CreateClusterPayload): Promise<{ uuid: string }> {
  const base = serviceBase("magnum");
  return apiFetch(`${base}/clusters`, { method: "POST", body: JSON.stringify(payload) });
}

export async function deleteCluster(id: string): Promise<void> {
  const base = serviceBase("magnum");
  return apiFetch(`${base}/clusters/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** The nodegroups API (list/create/delete) requires Magnum microversion >= 1.9,
 *  and the resize/upgrade actions >= 1.7/1.8. Magnum negotiates to its MINIMUM
 *  (1.1) when no version header is sent, which **406s** every nodegroups call.
 *  Send 1.9 on each such
 *  call. The plain cluster/template GETs are 1.1-compatible and stay unheadered
 *  (their shapes are the same at the default microversion). */
const MAGNUM_VERSION_HEADERS = { "OpenStack-API-Version": "container-infra 1.9" } as const;

/** `GET /clusters/{id}/nodegroups` — envelope-wrapped; returns the array. */
export async function getNodegroups(clusterId: string): Promise<Nodegroup[]> {
  const base = serviceBase("magnum");
  const res = await apiFetch<{ nodegroups: Nodegroup[] }>(
    `${base}/clusters/${encodeURIComponent(clusterId)}/nodegroups`,
    { headers: MAGNUM_VERSION_HEADERS },
  );
  return res.nodegroups ?? [];
}

/** `GET /clustertemplates/{id}` — NOT envelope-wrapped. Template name resolution. */
export async function getClusterTemplate(id: string): Promise<ClusterTemplate> {
  const base = serviceBase("magnum");
  return apiFetch(`${base}/clustertemplates/${encodeURIComponent(id)}`);
}

/** A Magnum certificate record. `GET /certificates/{cluster}` returns the
 *  cluster CA's `pem`; `POST /certificates` echoes the submitted `csr` and
 *  returns the signed client certificate, also as `pem`. Some drivers instead
 *  hand back a ready-made kubeconfig under `files` — the capi-helm driver does
 *  not, but the reader tolerates it. */
export interface ClusterCertificate {
  cluster_uuid?: string;
  pem?: string;
  csr?: string;
  /** Driver-supplied files, e.g. `{ kubeconfig: "apiVersion: v1…" }`. */
  files?: Record<string, string>;
}

/** `GET /certificates/{cluster_uuid}` — the cluster CA certificate only.
 *  Answers at the default microversion, so it stays unheadered like the plain
 *  cluster GETs. `certificate:get` holds for the `member` role.
 *
 *  The driver seeds this CA so that `openstack coe cluster config` works; that
 *  command runs the CSR flow client-side in python-magnumclient, which is why
 *  kubeconfig is offered as a CLI command rather than a download.
 *
 *  CA ROTATION IS NOT SUPPORTED by this driver: it implements no rotation
 *  method, and cluster CAs are provisioned once into Cluster API-managed
 *  secrets. A 200 here is not evidence that rotation works (upstream:
 *  magnum_capi_helm/driver.py). */
export async function getClusterCertificate(clusterId: string): Promise<ClusterCertificate> {
  const base = serviceBase("magnum");
  return apiFetch(`${base}/certificates/${encodeURIComponent(clusterId)}`);
}

/** `POST /certificates {cluster_uuid, csr}` — has the cluster CA sign a client
 *  CSR and returns the certificate as `pem`. 201, synchronous, and allowed for
 *  the `member` role (`certificate:create`). */
export async function signClusterCertificate(
  clusterId: string,
  csr: string,
): Promise<ClusterCertificate> {
  const base = serviceBase("magnum");
  return apiFetch(`${base}/certificates`, {
    method: "POST",
    body: JSON.stringify({ cluster_uuid: clusterId, csr }),
  });
}

/** `POST /clusters/{id}/actions/resize` — resizes the default worker nodegroup,
 *  or a specific `nodegroup` (incl. the control plane) when supplied. Fire-and-
 *  forget RPC cast: the 202 returns before the conductor writes ANY status, and
 *  the TARGET nodegroup (not the cluster — the capi-helm driver ignores the
 *  `nodegroup` param and just re-renders every group's helm values, so the
 *  cluster flips to UPDATE_IN_PROGRESS regardless of which nodegroup was
 *  resized) is what settles the resize. Callers needing to know when a resize
 *  has actually finished must poll `getNodegroups` for the target — see
 *  `use-k8s-detail-actions.ts`'s `createResizeSettleWatcher`; this cluster-level
 *  UPDATE_IN_PROGRESS flip alone is NOT sufficient signal for that. */
export async function resizeCluster(
  clusterId: string,
  body: { node_count: number; nodegroup?: string },
): Promise<void> {
  const base = serviceBase("magnum");
  return apiFetch(`${base}/clusters/${encodeURIComponent(clusterId)}/actions/resize`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: MAGNUM_VERSION_HEADERS,
  });
}

/** `POST /clusters/{id}/actions/upgrade` — rolls the cluster (or a `nodegroup`)
 *  to a newer `cluster_template`. Async 202. */
export async function upgradeCluster(
  clusterId: string,
  body: { cluster_template: string; nodegroup?: string },
): Promise<void> {
  const base = serviceBase("magnum");
  return apiFetch(`${base}/clusters/${encodeURIComponent(clusterId)}/actions/upgrade`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: MAGNUM_VERSION_HEADERS,
  });
}

/** `POST /clusters/{id}/nodegroups` — create an additional worker nodegroup.
 *  Undefined payload keys are omitted from the wire body. */
export async function createNodegroup(
  clusterId: string,
  payload: CreateNodegroupPayload,
): Promise<Nodegroup> {
  const base = serviceBase("magnum");
  const body = Object.fromEntries(
    Object.entries(payload).filter(([, v]) => v !== undefined),
  );
  return apiFetch(`${base}/clusters/${encodeURIComponent(clusterId)}/nodegroups`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: MAGNUM_VERSION_HEADERS,
  });
}

/** Resize a specific nodegroup. capi-helm resizes a nodegroup through the
 *  cluster resize action with the `nodegroup` param, NOT a PATCH — the
 *  driver's `update_nodegroup` doesn't reconcile `node_count`.
 *
 *  Pass the nodegroup's UUID. Magnum's `NodeGroup.get` resolves this string by
 *  its SHAPE — integer-like as a database id, uuid-like as a uuid, anything
 *  else as a name — so an integer-like group NAME would address the wrong
 *  group or 404. */
export async function resizeNodegroup(
  clusterId: string,
  nodegroupId: string,
  body: { node_count: number },
): Promise<void> {
  return resizeCluster(clusterId, { node_count: body.node_count, nodegroup: nodegroupId });
}

/** `DELETE /clusters/{id}/nodegroups/{ng}`. Default groups can't be removed. */
export async function deleteNodegroup(clusterId: string, nodegroupId: string): Promise<void> {
  const base = serviceBase("magnum");
  return apiFetch(
    `${base}/clusters/${encodeURIComponent(clusterId)}/nodegroups/${encodeURIComponent(nodegroupId)}`,
    { method: "DELETE", headers: MAGNUM_VERSION_HEADERS },
  );
}

/** "v1.29.3" (kube_tag label) or "Kubernetes v1.29.3" (name) → "1.29.3". */
export function templateKubeVersion(t: ClusterTemplate): string {
  const fromLabel = t.labels?.kube_tag;
  const m = (fromLabel ?? t.name).match(/v?(\d+\.\d+\.\d+)/);
  return m ? m[1] : "";
}

export function sortTemplatesNewestFirst(templates: ClusterTemplate[]): ClusterTemplate[] {
  const key = (t: ClusterTemplate) =>
    templateKubeVersion(t).split(".").map((n) => Number(n) || 0);
  return [...templates].sort((a, b) => {
    const ka = key(a), kb = key(b);
    for (let i = 0; i < 3; i++) if (ka[i] !== kb[i]) return (kb[i] ?? 0) - (ka[i] ?? 0);
    return 0;
  });
}
