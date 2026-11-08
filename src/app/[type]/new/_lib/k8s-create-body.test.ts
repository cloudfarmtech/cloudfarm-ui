/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { buildClusterCreateBody } from "./k8s-create-body";
import type { K8sCreateInput } from "./k8s-create-body";
import type { ClusterTemplate } from "@/lib/openstack/magnum";

const template: ClusterTemplate = {
  uuid: "00000000-1111-4222-8333-444444444444", name: "Kubernetes v1.30.0", hidden: false,
  flavor_id: "flavor-large", master_flavor_id: "flavor-small", keypair_id: null,
  labels: { boot_volume_size: "30", octavia_provider: "amphora", kube_tag: "v1.30.0" },
};

const base: K8sCreateInput = {
  name: "k8s-prod-eu", template, masterCount: 1, nodeCount: 3,
  masterFlavor: "flavor-small", workerFlavor: "flavor-large", keypair: "dev-key",
  autoscale: false, minNodes: 3, maxNodes: 6, autoheal: true,
  cidrs: [], netMode: "auto", networkId: "", subnetId: "",
  subnetCidr: "10.0.0.0/24", extraNetwork: "", octaviaProvider: "amphora",
  bootSize: 30, bootType: "", etcdDedicated: false, etcdSize: 20, etcdType: "",
  csiReclaim: "Delete", csiFstype: "ext4",
};

describe("buildClusterCreateBody", () => {
  it("minimal delta payload: no labels, no merge_labels, no flavor overrides", () => {
    expect(buildClusterCreateBody(base)).toEqual({
      name: "k8s-prod-eu", cluster_template_id: "00000000-1111-4222-8333-444444444444",
      master_count: 1, node_count: 3, keypair: "dev-key",
    });
  });
  it("sends flavor overrides only when they differ from the template", () => {
    const body = buildClusterCreateBody({ ...base, workerFlavor: "flavor-medium", masterFlavor: "flavor-medium" });
    expect(body.flavor_id).toBe("flavor-medium");
    expect(body.master_flavor_id).toBe("flavor-medium");
  });
  it("carries the flavor NAME verbatim into flavor_id/master_flavor_id — never a UUID (CAPO resolves flavors by name)", () => {
    // The client must resolve the picker id to the flavor name before building
    // the body; whatever string arrives here is forwarded verbatim to Magnum →
    // CAPO's by-name resolver. A UUID would fail ("no flavors were found").
    const body = buildClusterCreateBody({ ...base, workerFlavor: "flavor-xlarge", masterFlavor: "flavor-medium" });
    expect(body.flavor_id).toBe("flavor-xlarge");
    expect(body.master_flavor_id).toBe("flavor-medium");
    // The emitted values are human-readable flavor names, not UUIDs.
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    expect(body.flavor_id).not.toMatch(UUID_RE);
    expect(body.master_flavor_id).not.toMatch(UUID_RE);
  });
  it("autoscaling labels + merge_labels", () => {
    const body = buildClusterCreateBody({ ...base, autoscale: true, minNodes: 2, maxNodes: 8 });
    expect(body.labels).toEqual({
      auto_scaling_enabled: "true", min_node_count: "2", max_node_count: "8",
    });
    expect(body.merge_labels).toBe(true);
  });
  it("off-toggles emit explicit false labels", () => {
    const body = buildClusterCreateBody({ ...base, autoheal: false });
    expect(body.labels).toEqual({ auto_healing_enabled: "false" });
  });
  // The API floating IP is never disabled — the label that would disable it is
  // never sent at all, whatever else the form carries, so the driver default
  // (enabled) always stands. Off it, the management cluster cannot reach the
  // workload API and the cluster hangs in CREATE_IN_PROGRESS.
  it("never sends master_lb_floating_ip_enabled", () => {
    for (const body of [
      buildClusterCreateBody(base),
      buildClusterCreateBody({ ...base, autoheal: false, cidrs: ["10.0.0.0/8"] }),
      buildClusterCreateBody({ ...base, netMode: "existing", networkId: "n1", subnetId: "s1" }),
    ]) {
      // `labels` is omitted entirely when there is no delta, which is itself
      // the "never sent" case — hence the `?? {}` rather than a bare property read.
      expect(body.labels ?? {}).not.toHaveProperty("master_lb_floating_ip_enabled");
    }
  });
  it("public API CIDRs are comma-joined", () => {
    const body = buildClusterCreateBody({ ...base, cidrs: ["10.0.0.0/8", "192.168.0.0/16"] });
    expect(body.labels?.api_master_lb_allowed_cidrs).toBe("10.0.0.0/8,192.168.0.0/16");
  });
  it("existing network mode sends fixed_network/fixed_subnet, never fixed_subnet_cidr", () => {
    const body = buildClusterCreateBody({
      ...base, netMode: "existing", networkId: "net-1", subnetId: "sub-1", subnetCidr: "10.9.0.0/16",
    });
    expect(body.fixed_network).toBe("net-1");
    expect(body.fixed_subnet).toBe("sub-1");
    expect(body.labels?.fixed_subnet_cidr).toBeUndefined();
  });
  it("auto mode sends fixed_subnet_cidr only when it deviates from the default", () => {
    expect(buildClusterCreateBody(base).labels).toBeUndefined();
    const body = buildClusterCreateBody({ ...base, subnetCidr: "10.100.0.0/16" });
    expect(body.labels?.fixed_subnet_cidr).toBe("10.100.0.0/16");
  });
  it("storage and CSI deltas", () => {
    const body = buildClusterCreateBody({
      ...base, bootSize: 50, bootType: "ssd",
      etcdDedicated: true, etcdSize: 20, etcdType: "ssd",
      csiReclaim: "Retain", csiFstype: "xfs",
    });
    expect(body.labels).toEqual({
      boot_volume_size: "50", boot_volume_type: "ssd",
      etcd_blockdevice_size: "20", etcd_blockdevice_volume_type: "ssd",
      csi_cinder_reclaim_policy: "Retain", csi_cinder_fstype: "xfs",
    });
  });
  it("octavia provider label only when changed", () => {
    expect(buildClusterCreateBody({ ...base, octaviaProvider: "ovn" }).labels?.octavia_provider).toBe("ovn");
  });
  it("never emits driver-ignored keys", () => {
    const body = buildClusterCreateBody({ ...base, autoscale: true }) as unknown as Record<string, unknown>;
    for (const k of ["floating_ip_enabled", "master_lb_enabled", "docker_volume_size", "discovery_url"]) {
      expect(body[k]).toBeUndefined();
    }
    expect((body.labels as Record<string, string>).kube_tag).toBeUndefined();
  });
});
