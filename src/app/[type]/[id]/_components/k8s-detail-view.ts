// View-model for the Kubernetes (Magnum) cluster detail screen `/k8s/[id]`.
// The presentational client renders purely from `K8sDetailView` so the hook
// (`use-k8s-detail.ts`) owns every live read. API facts: src/lib/openstack/magnum.ts.
//
// Every field ties to a real `GET /clusters/{id}` key, a `getNodegroups` key,
// or the resolved template — or it is dropped (AZ has no cluster-level source
// and is omitted). Pure + exported for TDD.

import type { StatusKind } from "@/components/patterns/status-indicator";
import { K8S_STATUS } from "@/app/[type]/_components/k8s-config";
import {
  type Cluster,
  type Nodegroup,
  type ClusterTemplate,
  templateKubeVersion,
  sortTemplatesNewestFirst,
} from "@/lib/openstack/magnum";

import type { PageState } from "@/lib/async-state";
export type { PageState };


/** True when a Magnum `fixed_network` value is a raw Neutron UUID rather than
 *  a name — Magnum accepts either at cluster-create, so the field must be
 *  resolved before it becomes visible copy (never a raw UUID as a label,
 *  docs/UI-CONVENTIONS.md, "Copy, casing and terminology"). Pure — exported for
 *  TDD and hook reuse. */
export function looksLikeUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

/* --------------------------------- types ---------------------------------- */

export interface K8sHealthComponent {
  key: "cluster" | "controlplane" | "infrastructure" | "nodegroup";
  label: string;
  kind: StatusKind;
  statusLabel: string;
  /** The raw per-component reason string ("" when absent). */
  reason: string;
  /** Static one-line description shown when the component is Ready (in place of
   *  the redundant "Ready" reason). */
  hint: string;
}

export interface K8sNodegroupRow {
  uuid: string;
  name: string;
  role: string;
  flavor: string;
  nodeCount: number;
  minNodes: number | null;
  maxNodes: number | null;
  status: string;
  statusKind: StatusKind;
  statusLabel: string;
  /** Magnum's own diagnostic for this node group ("" when absent). The render
   *  paints it only under a `*_FAILED` status, in the same fault panel the
   *  cluster's `statusReason` uses — otherwise the cause of a failed add/resize
   *  exists only in the transient toast and is lost once it dismisses. */
  statusReason: string;
  isDefault: boolean;
  /** Default node groups can't be deleted (is_default === true). */
  deleteProtected: boolean;
  /** Cluster-level master/worker addresses for the hover tooltip; [] otherwise. */
  addresses: string[];
}

export interface K8sUpgradeCandidate {
  id: string;
  /** Normalised kube version, e.g. "1.35.2". */
  version: string;
}

export interface K8sLabelRow {
  key: string;
  value: string;
}

export interface K8sDetailView {
  id: string;
  name: string;
  /** Raw Magnum status — drives per-action gating in the client. */
  status: string;
  statusKind: StatusKind;
  statusLabel: string;
  /** Diagnostic shown in the failed-state fault panel ("" when absent). The
   *  render paints it only under a *_FAILED status. */
  statusReason: string;
  /** Raw Magnum health_status. */
  health: string;
  healthKind: StatusKind;
  healthLabel: string;
  apiAddress: string;

  /* overview */
  version: string;
  templateId: string;
  templateName: string;
  templateVersion: string;
  keypair: string;
  /** Raw ISO timestamp — formatted by `ValueCell type="datetime"`. */
  createdAt: string;
  /** Raw ISO timestamp — formatted by `ValueCell type="datetime"`. */
  updatedAt: string;
  masterCount: number;
  masterFlavor: string;
  /** master_count === 3. */
  ha: boolean;
  nodeCount: number;
  /** The flavor every worker group shares; "" when they differ (see
   *  `workerFlavorMixed`) or when nothing resolves it. */
  workerFlavor: string;
  /** True when the cluster's worker groups do NOT all run the same flavor, so
   *  no single flavor may be attributed to the worker total. */
  workerFlavorMixed: boolean;
  /**
   * The worker flavor the CLUSTER itself declares (`flavor_id`), undiluted by
   * what its groups actually run.
   *
   * Separate from `workerFlavor` because the two answer different questions.
   * `workerFlavor` is for display and blanks itself on a mixed cluster, since
   * attributing one flavor to every worker node would be wrong.
   * This one is for seeding a NEW node group, where a mixed cluster still has a
   * perfectly good answer — the flavor it was created with — and blanking it
   * only pushes the picker onto an arbitrary first option.
   */
  declaredWorkerFlavor: string;
  autoScaling: string;
  autoHealing: string;
  /** Cluster-wide `boot_volume_size` label, in GB. Every node group boots from
   *  a volume of this size, so it is one cluster fact, not a per-group one.
   *  "" when the cluster boots from the flavor's own root disk instead. */
  bootVolumeSize: string;

  /* networking */
  /** Owning project — admin-only detail. Magnum carries only the
   * id, no resolvable name — same as Neutron/Nova/Cinder. */
  project: { name: string; id: string };
  /**
   * The cluster's own Neutron network — what Networking links to.
   *
   * Two sources, in order. The operator may have PASSED a network at create
   * time, in which case Magnum records it in `fixed_network`. On the default
   * path they did not: CAPI creates the network after the cluster POST returns,
   * and Magnum never learns its id — so it is DERIVED from the CAPI naming
   * convention, gated on a single match (see `findCapiNetwork`). Null when
   * neither source produces exactly one answer, and the field is then the em
   * dash it has always been.
   */
  clusterNetwork: { id: string; name: string } | null;
  /** Raw `cluster.fixed_network` (a name OR a UUID — Magnum accepts either). */
  fixedNetwork: string;
  fixedSubnet: string;
  lbProvider: string;
  /** floating_ip_enabled → "Enabled" / "Disabled". */
  publicApi: string;
  /** Template network_driver, Capitalized (e.g. "Calico"); "" when absent —
   *  every absent Overview value renders through MissDash, not a sentinel. */
  networkDriver: string;
  /** The CNI's own version, from the driver's `<driver>_tag` cluster label
   *  (e.g. `calico_tag` → "v3.28.0"). "" when the label is absent — the driver
   *  name then stands alone. */
  networkDriverVersion: string;

  /* health */
  healthComponents: K8sHealthComponent[];

  /* nodegroups */
  nodegroups: K8sNodegroupRow[];

  /* labels / addresses */
  labels: K8sLabelRow[];
  masterAddresses: string[];
  nodeAddresses: string[];
}

/* ------------------------------- helpers ---------------------------------- */

function statusKindLabel(status: string): { kind: StatusKind; label: string } {
  const p = K8S_STATUS[status];
  return p ? { kind: p.kind, label: p.label } : { kind: "neutral", label: status };
}

/**
 * The NODE-GROUP status vocabulary — deliberately separate from the cluster's
 * `K8S_STATUS`. Rows are LIFECYCLE-PURE: the
 * chip renders only the node group's own `status` (ClusterStatus enum) and
 * nothing else — Ready / Creating / Updating / Deleting / Failed. "Degraded"
 * must NEVER appear on a row; it is a CLUSTER-level state (driven by
 * `health_status` / `health_status_reason`), rendered on the cluster health
 * chip and the Health section (see `HEALTH_MAP` below).
 *
 * Magnum exposes no per-node-group health signal: the nodegroup object
 * carries lifecycle only (no `health_status`, no `ready_replicas`), and
 * `health_status_reason` is a single aggregate `nodegroup` key covering every
 * worker group at once and excluding master groups entirely — so a per-row
 * Degraded chip could only misattribute a cluster-scoped condition onto one
 * row (and could never appear on a master row at all). `UPDATE_FAILED`
 * therefore reads "Failed", same as `CREATE_FAILED`/`DELETE_FAILED`: it means
 * the last operation on this group did not complete — it claims nothing about
 * whether the group's existing nodes are still serving.
 */
const NG_STATUS: Record<string, { kind: StatusKind; label: string }> = {
  CREATE_IN_PROGRESS: { kind: "progress", label: "Creating" },
  CREATE_COMPLETE: { kind: "success", label: "Ready" },
  CREATE_FAILED: { kind: "error", label: "Failed" },
  UPDATE_IN_PROGRESS: { kind: "progress", label: "Updating" },
  UPDATE_COMPLETE: { kind: "success", label: "Ready" },
  UPDATE_FAILED: { kind: "error", label: "Failed" },
  DELETE_IN_PROGRESS: { kind: "progress", label: "Deleting" },
  DELETE_FAILED: { kind: "error", label: "Failed" },
};

function ngStatusKindLabel(status: string): { kind: StatusKind; label: string } {
  const p = NG_STATUS[status];
  return p ? { kind: p.kind, label: p.label } : { kind: "neutral", label: status };
}

const HEALTH_ORDER = ["cluster", "controlplane", "infrastructure", "nodegroup"] as const;
// Title Case — these are read-only detail-page field labels (field labels, column headers and
// panel titles), the same rule "Node Groups" (this page's own section header) follows.
const HEALTH_LABELS: Record<K8sHealthComponent["key"], string> = {
  cluster: "Cluster",
  controlplane: "Control Plane",
  infrastructure: "Infrastructure",
  nodegroup: "Node Groups",
};
const HEALTH_HINTS: Record<K8sHealthComponent["key"], string> = {
  cluster: "Overall control-plane and API reachability",
  controlplane: "Core Kubernetes services: kube-apiserver, scheduler, controller-manager, and etcd",
  infrastructure: "OpenStack resources that support the cluster",
  nodegroup: "Worker readiness across all node groups",
};

/** "amphora" → "Amphora"; "" stays "". */
function cap(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** Per-component health taxonomy — FOUR outcomes: "Ready" → success; absent/empty or literal
 *  "unknown" → neutral/Unknown; anything else depends on the CLUSTER's overall
 *  `health_status` (`overallHealth`): `=== "UNHEALTHY"` → warning/Degraded, rather than
 *  being re-derived from `cluster.status`. Any other overall value (HEALTHY never reaches
 *  this branch — a HEALTHY cluster's own 4 probes are all "Ready" by construction;
 *  missing/UNKNOWN is what a failed or not-yet-polled cluster carries) falls to error/Not
 *  ready. The raw reason is preserved for display either way.
 *  NOTE: reconciling/rolling/provisioning reasons read as a *transitioning* chip, but
 *  `StatusKind` here carries only success|neutral|warning|error, so this mapper cannot show
 *  that state on its own — `K8sDetailClient.tsx`'s `healthDisplay` re-derives it from the
 *  preserved `reason` string, so no data is lost. */
function healthComponent(
  key: K8sHealthComponent["key"],
  raw: string | undefined | null,
  overallHealth: string,
): K8sHealthComponent {
  const reason = (raw ?? "").trim();
  let kind: StatusKind;
  let statusLabel: string;
  if (reason === "Ready") {
    kind = "success";
    statusLabel = "Ready";
  } else if (!reason || reason.toLowerCase() === "unknown") {
    kind = "neutral";
    statusLabel = "Unknown";
  } else if (overallHealth === "UNHEALTHY") {
    kind = "warning";
    statusLabel = "Degraded";
  } else {
    kind = "error";
    statusLabel = "Not ready";
  }
  return { key, label: HEALTH_LABELS[key], kind, statusLabel, reason, hint: HEALTH_HINTS[key] };
}

/**
 * Does the cluster's aggregate node-group health reason NAME this group, and is
 * what it says about it a mid-provisioning state?
 *
 * `health_status_reason.nodegroup` is a single aggregate across every worker
 * group (masters are excluded outright), which is why "Degraded" stays
 * on the cluster chip and off the rows: attributing an aggregate to a row
 * misattributes the moment a second worker group exists. But Magnum usually
 * writes that aggregate as "<group>: <detail>" — and when it does, ONE group is
 * named and the attribution is no longer a guess. That is the only case this
 * fires on; a reason that names nobody changes nothing.
 *
 * The name has to match as a whole token, not a substring: a group called
 * `worker` must not soak up a reason about `default-worker`.
 */
function reasonNamesGroupAsProvisioning(reason: string, name: string): boolean {
  if (!reason || !name) return false;
  const i = reason.indexOf(name);
  if (i < 0) return false;
  // A node-group name is DNS-shaped, so anything outside [a-z0-9-] is a boundary.
  const boundary = (c: string | undefined) => c === undefined || !/[a-z0-9-]/i.test(c);
  if (!boundary(reason[i - 1]) || !boundary(reason[i + name.length])) return false;
  return PROVISIONING_REASON_RE.test(reason);
}

/**
 * The vocabulary that means "this is still coming up", not "this broke". Shared
 * with the Health section's own transitional chip so one reason string cannot
 * read as provisioning in one place and as a fault in the other.
 */
export const PROVISIONING_REASON_RE =
  /creating|provisioning|pending|reconciling|rolling|not ready|notready|0\s*\/|no nodes/i;

/**
 * The prefix cluster-api-provider-openstack gives every network it creates:
 * `getNetworkName` is `"k8s-clusterapi" + "-cluster-" + <namespace>-<name>`.
 */
export const CAPI_NETWORK_PREFIX = "k8s-clusterapi-cluster-";

/**
 * The Neutron network CAPI created for this cluster, found by name.
 *
 * Magnum is blind to it: the capi-helm driver writes back only `stack_id` and
 * `api_address`, and `fixed_network` stays null unless the OPERATOR supplied a
 * network at create time. CAPO applies no
 * Neutron tags under this chart, so there is no tag query to make instead.
 *
 * What is left is the name, and it is enough: it ends in the cluster's own
 * `stack_id`, which is the Helm release name — a sanitized cluster name plus
 * twelve random characters. Matching on that suffix has no false-positive mode.
 *
 * Deliberately a SUFFIX match rather than reconstructing the full name. The
 * middle segment is `<namespace>-<project id>`, which drags in an
 * operator-configurable `namespace_prefix` and byte-exact replication of
 * Magnum's project-id sanitising — and it is the part CAPO's naming has
 * changed across versions. The suffix never reads it.
 *
 * Exactly one match answers; zero or several answer nothing. That gate is what
 * makes this honest: a derivation with a defined failure mode — the em dash —
 * rather than a guess that sometimes links the operator to the wrong network.
 */
export function findCapiNetwork<T extends { id: string; name: string }>(
  networks: readonly T[],
  stackId: string | null | undefined,
): T | null {
  const id = stackId?.trim();
  if (!id) return null;
  const suffix = `-${id}`;
  const hits = networks.filter(
    (n) => n.name.startsWith(CAPI_NETWORK_PREFIX) && n.name.endsWith(suffix),
  );
  return hits.length === 1 ? hits[0] : null;
}

/**
 * Which network the Cluster Network field points at, and what it is called.
 *
 * `fixed_network` wins when Magnum has it, because that is recorded fact. It is
 * a name OR a UUID; a UUID is only usable once Neutron resolved it, since the
 * raw id may never be the visible label.
 */
function resolveClusterNetwork(
  cluster: Cluster,
  fixedNetworkName: string | undefined,
  derivedNetwork: { id: string; name: string } | null | undefined,
): { id: string; name: string } | null {
  const fixed = cluster.fixed_network?.trim() || "";
  if (fixed) {
    if (!looksLikeUuid(fixed)) return { id: fixed, name: fixed };
    const name = fixedNetworkName?.trim();
    return name ? { id: fixed, name } : null;
  }
  return derivedNetwork ?? null;
}

/** "v1.34.4" | "1.34.4" → "1.34.4"; unparseable → "". */
function normVersion(v: string | null | undefined): string {
  const m = (v ?? "").match(/v?(\d+\.\d+\.\d+)/);
  return m ? m[1] : "";
}

function versionTuple(v: string | null | undefined): number[] | null {
  const norm = normVersion(v);
  return norm ? norm.split(".").map((n) => Number(n) || 0) : null;
}

function isEnabled(labels: Record<string, string> | undefined, key: string): boolean {
  return labels?.[key] === "true";
}

/**
 * The labels the DRIVER actually sees: the cluster template's, with the
 * cluster's own merged over them. Magnum copies template labels onto a cluster
 * at create time, so the two usually agree — but when they do not, the driver
 * takes the cluster's, and a key present only on the template is still live.
 */
function effectiveLabels(
  clusterLabels: Record<string, string> | undefined,
  templateLabels: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!templateLabels) return clusterLabels;
  if (!clusterLabels) return templateLabels;
  return { ...templateLabels, ...clusterLabels };
}

/**
 * The CNI's own version, which Magnum carries as a per-driver cluster label
 * (`calico_tag`, `cilium_tag`, `flannel_tag`) rather than in one field. The key
 * is built from the RAW template driver, not the Capitalized `networkDriver`
 * the screen shows — `Calico_tag` matches nothing.
 */
function driverTag(
  labels: Record<string, string> | undefined,
  driver: string | null | undefined,
): string {
  const key = driver?.trim().toLowerCase();
  return key ? labels?.[`${key}_tag`]?.trim() || "" : "";
}

/**
 * Summarise the worker plane's flavor across every worker node group.
 *
 * `cluster.flavor_id` is the DEFAULT worker group's flavor, not the cluster's —
 * pairing it with `cluster.node_count` (every worker node, across every group)
 * would assert one flavor for nodes that may not share it, and contradict the Node
 * Groups table on the same page. Once the groups disagree the
 * honest summary is how many groups there are; the table below carries the
 * per-group truth.
 *
 * The nodegroups read is a separate query that settles after the cluster, so an
 * empty list means "not loaded yet", not "no workers" — fall back to the
 * cluster's own flavor rather than blanking the field on first paint.
 */
function workerFlavorSummary(
  nodegroups: Nodegroup[],
  clusterFlavor: string,
): { workerFlavor: string; workerFlavorMixed: boolean } {
  const workers = nodegroups.filter((n) => n.role !== "master");
  if (workers.length === 0) {
    return { workerFlavor: clusterFlavor, workerFlavorMixed: false };
  }
  const flavors = new Set(workers.map((n) => n.flavor_id?.trim() || ""));
  const mixed = flavors.size > 1;
  return {
    workerFlavor: mixed ? "" : ([...flavors][0] || clusterFlavor),
    workerFlavorMixed: mixed,
  };
}

/* --------------------------------- mapper --------------------------------- */

/**
 * Templates strictly newer than `coeVersion`, newest first — the upgrade
 * picker's options. Empty when `coeVersion` is absent/unparseable so a cluster
 * with no known version never ranks every template as "newer than 0.0.0".
 * Exported (separate from `toK8sDetailView`) because the picker is fed by a
 * full `listClusterTemplates` read, not the single resolved template.
 */
export function upgradeCandidates(
  templates: ClusterTemplate[],
  coeVersion: string | null | undefined,
): K8sUpgradeCandidate[] {
  const base = versionTuple(coeVersion);
  if (!base) return [];
  const newer = templates.filter((t) => {
    const tt = versionTuple(templateKubeVersion(t));
    if (!tt) return false;
    for (let i = 0; i < 3; i++) if (tt[i] !== base[i]) return tt[i] > base[i];
    return false;
  });
  return sortTemplatesNewestFirst(newer).map((t) => ({
    id: t.uuid,
    version: templateKubeVersion(t),
  }));
}

function toNodegroupRow(
  n: Nodegroup,
  masterAddresses: string[],
  nodeAddresses: string[],
  clusterStatus: string,
  /** `health_status_reason.nodegroup` — the aggregate worker-readiness line. */
  nodegroupHealthReason: string,
): K8sNodegroupRow {
  // The chip reflects nodegroup READINESS, not the Magnum object lifecycle: under the
  // CAPI/Helm driver Magnum flips a nodegroup to CREATE_COMPLETE before any node exists, so
  // during the cluster's own CREATION a nodegroup's raw CREATE_COMPLETE is gated to
  // "Creating" (never green "Ready"). The raw `status` is preserved for reference.
  //
  // The first gate is scoped to a cluster in CREATE_IN_PROGRESS. Gating on any
  // `*_IN_PROGRESS` parent would reach across unrelated later operations: deleting one node
  // group flips the cluster to UPDATE_IN_PROGRESS and would repaint the untouched control
  // plane as "Creating…". A sibling worker group that had merely been resized would escape
  // it, because the gate only rewrites CREATE_COMPLETE and that group carries
  // UPDATE_COMPLETE — two healthy groups showing different states, decided by operation
  // history. The premature-completion trap only exists while the cluster itself is being
  // created, so that is the only parent status that gates here.
  //
  // The second gate covers a group added to a live cluster. It hits the same premature
  // completion — Magnum flips the new group to CREATE_COMPLETE before its node exists, and
  // under capi-helm the cluster never passes through UPDATE_IN_PROGRESS to be gated on — so
  // the row would go green "Ready" while the Health section said the node groups were not
  // ready: two readings of one fact, on one screen, disagreeing.
  //
  // The discriminator is that Magnum NAMES the group in its aggregate reason. That keeps the
  // gate attributable, which gating on the aggregate alone cannot be: with two worker groups
  // it would repaint the healthy one too, which the cluster-creation scoping above avoids.
  //
  // Only `*_COMPLETE` is rewritten, and only to the provisioning chip. A row that reports its
  // own `*_FAILED` or `*_IN_PROGRESS` keeps it — its lifecycle is the better fact — and
  // "Degraded" never reaches a row: a settled group whose nodes later went bad is the cluster
  // chip's business.
  const prematurelyComplete =
    n.status.endsWith("_COMPLETE") &&
    reasonNamesGroupAsProvisioning(nodegroupHealthReason, n.name);
  const gatedStatus =
    n.status === "CREATE_COMPLETE" && clusterStatus === "CREATE_IN_PROGRESS"
      ? "CREATE_IN_PROGRESS"
      : prematurelyComplete
        ? "CREATE_IN_PROGRESS"
        : n.status;
  const s = ngStatusKindLabel(gatedStatus);
  const addresses =
    n.is_default && n.role === "master"
      ? masterAddresses
      : n.is_default && n.role === "worker"
        ? nodeAddresses
        : [];
  return {
    uuid: n.uuid,
    name: n.name,
    role: n.role,
    // Absent → "" — the shared SubResourceTable empty-cell fallback renders the
    // ONE em dash (MissDash), never this file's own DASH literal inside a mono
    // cell.
    flavor: n.flavor_id?.trim() || "",
    nodeCount: n.node_count,
    minNodes: n.min_node_count ?? null,
    maxNodes: n.max_node_count ?? null,
    status: n.status,
    statusKind: s.kind,
    statusLabel: s.label,
    statusReason: n.status_reason?.trim() ?? "",
    isDefault: n.is_default === true,
    deleteProtected: n.is_default === true,
    addresses,
  };
}

const HEALTH_MAP: Record<string, { kind: StatusKind; label: string }> = {
  HEALTHY: { kind: "success", label: "Healthy" },
  // "Degraded" is a CLUSTER-level state, warning semantic (never danger): the cluster is
  // still serving, some nodes are sick, the remedy is drain/replace a node, not rebuild.
  UNHEALTHY: { kind: "warning", label: "Degraded" },
};

export function toK8sDetailView(
  cluster: Cluster,
  nodegroups: Nodegroup[],
  template?: ClusterTemplate,
  /** Neutron-resolved name for `cluster.fixed_network`, when it was a UUID
   *  (see `looksLikeUuid`) and the lookup succeeded. */
  fixedNetworkName?: string,
  /** The CAPI-created network, when the hook found exactly one — the default
   *  path, where Magnum records no `fixed_network`. */
  derived?: { network?: { id: string; name: string } | null },
): K8sDetailView {
  // EVERY derived label read goes through the effective view, not
  // `cluster.labels` alone. The capi-helm driver resolves each label it consumes
  // as the template's labels with the cluster's merged over them
  // (`_label()` → `mergeconcat(cluster.cluster_template.labels, cluster.labels)`,
  // magnum-capi-helm), so a value set only on the template is live on the
  // cluster — and reading the cluster alone would report the default for it.
  // That is what `boot_volume_size`,
  // `octavia_provider`, `fixed_subnet_cidr`, `kube_tag`, the `<driver>_tag` and
  // both auto-* toggles are all read from.
  //
  // The Labels SECTION below is deliberately not this: it shows the cluster's
  // own record verbatim, and folding the template's labels into it would
  // present them as the cluster's.
  const labels = effectiveLabels(cluster.labels, template?.labels);
  const health = cluster.health_status ?? "";
  const hb = HEALTH_MAP[health] ?? { kind: "neutral" as StatusKind, label: "Health unknown" };
  const s = statusKindLabel(cluster.status);

  const reasons = cluster.health_status_reason ?? {};
  const masterAddresses = cluster.master_addresses ?? [];
  const nodeAddresses = cluster.node_addresses ?? [];

  const templateVersion = template ? templateKubeVersion(template) : "";

  return {
    id: cluster.uuid,
    name: cluster.name,
    status: cluster.status,
    statusKind: s.kind,
    statusLabel: s.label,
    statusReason: cluster.status_reason?.trim() ?? "",
    health,
    healthKind: hb.kind,
    healthLabel: hb.label,
    apiAddress: cluster.api_address?.trim() ?? "",

    version: normVersion(cluster.coe_version ?? labels?.kube_tag) || "",
    templateId: cluster.cluster_template_id,
    templateName: template?.name?.trim() || cluster.cluster_template_id,
    templateVersion,
    keypair: cluster.keypair?.trim() || "",
    // Raw ISO — `ValueCell type="datetime"` owns the one timestamp format and
    // the MissDash empty state.
    createdAt: cluster.created_at ?? "",
    updatedAt: cluster.updated_at ?? "",
    masterCount: cluster.master_count,
    masterFlavor: cluster.master_flavor_id?.trim() || "",
    ha: cluster.master_count === 3,
    nodeCount: cluster.node_count,
    ...workerFlavorSummary(nodegroups, cluster.flavor_id?.trim() || ""),
    declaredWorkerFlavor: cluster.flavor_id?.trim() || "",
    autoScaling: isEnabled(labels, "auto_scaling_enabled") ? "Enabled" : "Disabled",
    autoHealing: isEnabled(labels, "auto_healing_enabled") ? "Enabled" : "Disabled",
    bootVolumeSize: labels?.boot_volume_size?.trim() || "",

    project: { name: "", id: cluster.project_id?.trim() || "" },
    // The operator's own network first — Magnum recorded it, so it is a fact
    // rather than a derivation. A UUID needs its resolved name to be a legal
    // label (docs/UI-CONVENTIONS.md, "Copy, casing and terminology"); a plain
    // name is already one. Only when Magnum holds nothing does the CAPI
    // derivation answer.
    clusterNetwork: resolveClusterNetwork(cluster, fixedNetworkName, derived?.network),
    fixedNetwork: cluster.fixed_network?.trim() || "",
    // Node Subnet renders as a CIDR. `cluster.fixed_subnet` is a subnet UUID and is only set
    // when the operator supplied an existing subnet; on the default path Magnum creates the
    // subnet itself and leaves it empty, so the field would show an em dash while the CIDR
    // sits in the Labels table on the same page (`fixed_subnet_cidr`). Prefer the label —
    // it is the CIDR the field shows, and the two are near-mutually exclusive. Same fallback
    // idiom as `version` above.
    fixedSubnet: labels?.fixed_subnet_cidr?.trim() || cluster.fixed_subnet?.trim() || "",
    lbProvider: labels?.octavia_provider?.trim() ? cap(labels.octavia_provider.trim()) : "",
    publicApi: cluster.floating_ip_enabled ? "Enabled" : "Disabled",
    networkDriver: template?.network_driver?.trim() ? cap(template.network_driver.trim()) : "",
    networkDriverVersion: driverTag(labels, template?.network_driver),

    healthComponents: HEALTH_ORDER.map((k) => healthComponent(k, reasons[k], health)),

    nodegroups: nodegroups.map((n) =>
      toNodegroupRow(n, masterAddresses, nodeAddresses, cluster.status, (reasons.nodegroup ?? "").trim()),
    ),

    labels: Object.entries(cluster.labels ?? {}).map(([key, value]) => ({ key, value })),
    masterAddresses,
    nodeAddresses,
  };
}

export function emptyK8sDetailView(id: string): K8sDetailView {
  return {
    id,
    name: "",
    status: "",
    statusKind: "neutral",
    statusLabel: "",
    statusReason: "",
    health: "",
    healthKind: "neutral",
    healthLabel: "Health unknown",
    apiAddress: "",
    version: "",
    templateId: "",
    templateName: "",
    templateVersion: "",
    keypair: "",
    createdAt: "",
    updatedAt: "",
    masterCount: 0,
    masterFlavor: "",
    ha: false,
    nodeCount: 0,
    workerFlavor: "",
    declaredWorkerFlavor: "",
    workerFlavorMixed: false,
    autoScaling: "Disabled",
    autoHealing: "Disabled",
    bootVolumeSize: "",
    project: { name: "", id: "" },
    fixedNetwork: "",
    fixedSubnet: "",
    lbProvider: "",
    publicApi: "Disabled",
    clusterNetwork: null,
    networkDriver: "",
    networkDriverVersion: "",
    healthComponents: HEALTH_ORDER.map((k) => healthComponent(k, undefined, "")),
    nodegroups: [],
    labels: [],
    masterAddresses: [],
    nodeAddresses: [],
  };
}
