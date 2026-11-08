// Builds POST /v1/clusters payloads. Deltas only: template-inherited values are
// omitted; labels carry only user deviations, with merge_labels=true so the
// template's baked label set survives.
import type { ClusterTemplate, CreateClusterPayload } from "@/lib/openstack/magnum";

export interface K8sCreateInput {
  name: string;
  template: ClusterTemplate;
  masterCount: 1 | 3;
  nodeCount: number;
  /** Flavor NAME (not UUID). The CAPI/Helm Magnum driver forwards this verbatim
   *  to CAPO, which resolves flavors by name — a UUID never matches. */
  masterFlavor: string;
  workerFlavor: string;
  keypair: string;
  autoscale: boolean;
  minNodes: number;
  maxNodes: number;
  autoheal: boolean;
  /** Allowed source ranges for the public API endpoint. Empty = unrestricted. */
  cidrs: string[];
  netMode: "auto" | "existing";
  networkId: string;
  subnetId: string;
  subnetCidr: string;
  extraNetwork: string;
  octaviaProvider: string;
  bootSize: number;
  bootType: string;
  etcdDedicated: boolean;
  etcdSize: number;
  etcdType: string;
  csiReclaim: "Delete" | "Retain";
  csiFstype: "ext4" | "xfs";
}

const DEFAULT_SUBNET_CIDR = "10.0.0.0/24"; // driver default (driver.py fixed_subnet_cidr)

export function buildClusterCreateBody(input: K8sCreateInput): CreateClusterPayload {
  const t = input.template;
  const labels: Record<string, string> = {};

  if (input.autoscale) {
    labels.auto_scaling_enabled = "true";
    labels.min_node_count = String(input.minNodes);
    labels.max_node_count = String(input.maxNodes);
  }
  if (!input.autoheal) labels.auto_healing_enabled = "false";
  // The API floating IP is NEVER disabled, so `master_lb_floating_ip_enabled`
  // is never sent and the driver default (enabled) stands. In a deployment where the
  // management cluster has no route into tenant subnets, it reaches a workload
  // cluster's API only over that floating IP: without it CAPO writes the Octavia
  // VIP — an address inside the cluster's own tenant subnet — into the endpoint,
  // the management cluster never sees ControlPlaneInitialized and the cluster hangs
  // in CREATE_IN_PROGRESS (upstream source; not observed).
  // API exposure is narrowed with `api_master_lb_allowed_cidrs` instead, which
  // Octavia does honour.
  if (input.cidrs.length > 0) {
    labels.api_master_lb_allowed_cidrs = input.cidrs.join(",");
  }
  if (input.netMode === "auto") {
    const templateDefault = t.labels?.fixed_subnet_cidr ?? DEFAULT_SUBNET_CIDR;
    if (input.subnetCidr && input.subnetCidr !== templateDefault) {
      labels.fixed_subnet_cidr = input.subnetCidr;
    }
  }
  if (input.extraNetwork) labels.extra_network_name = input.extraNetwork;
  if (input.octaviaProvider && input.octaviaProvider !== (t.labels?.octavia_provider ?? "amphora")) {
    labels.octavia_provider = input.octaviaProvider;
  }
  if (String(input.bootSize) !== (t.labels?.boot_volume_size ?? "")) {
    labels.boot_volume_size = String(input.bootSize);
  }
  if (input.bootType) labels.boot_volume_type = input.bootType;
  if (input.etcdDedicated) {
    labels.etcd_blockdevice_size = String(input.etcdSize);
    if (input.etcdType) labels.etcd_blockdevice_volume_type = input.etcdType;
  }
  if (input.csiReclaim !== "Delete") labels.csi_cinder_reclaim_policy = input.csiReclaim;
  if (input.csiFstype !== "ext4") labels.csi_cinder_fstype = input.csiFstype;

  const payload: CreateClusterPayload = {
    name: input.name.trim(),
    cluster_template_id: t.uuid,
    master_count: input.masterCount,
    node_count: input.nodeCount,
  };
  if (input.keypair && input.keypair !== (t.keypair_id ?? "")) payload.keypair = input.keypair;
  if (input.workerFlavor && input.workerFlavor !== (t.flavor_id ?? "")) payload.flavor_id = input.workerFlavor;
  if (input.masterFlavor && input.masterFlavor !== (t.master_flavor_id ?? "")) {
    payload.master_flavor_id = input.masterFlavor;
  }
  if (input.netMode === "existing") {
    payload.fixed_network = input.networkId;
    payload.fixed_subnet = input.subnetId;
  }
  if (Object.keys(labels).length > 0) {
    payload.labels = labels;
    payload.merge_labels = true;
  }
  return payload;
}
