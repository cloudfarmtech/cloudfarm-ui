/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import type { Cluster, Nodegroup, ClusterTemplate } from "@/lib/openstack/magnum";
import {
  toK8sDetailView,
  emptyK8sDetailView,
  upgradeCandidates,
  looksLikeUuid,
  findCapiNetwork,
  CAPI_NETWORK_PREFIX,
} from "./k8s-detail-view";

/* ------------------------------- fixtures --------------------------------- */

function cluster(over: Partial<Cluster> = {}): Cluster {
  return {
    uuid: "c-1",
    name: "k8s-prod-eu",
    status: "CREATE_COMPLETE",
    health_status: "HEALTHY",
    cluster_template_id: "tmpl-134",
    coe_version: "v1.34.4",
    master_count: 3,
    node_count: 3,
    keypair: "ops",
    flavor_id: "m1.large",
    master_flavor_id: "m1.medium",
    api_address: "https://10.0.0.5:6443",
    labels: {},
    created_at: "2026-05-12T09:20:00Z",
    updated_at: "2026-05-13T09:20:00Z",
    ...over,
  };
}

function ng(over: Partial<Nodegroup> = {}): Nodegroup {
  return {
    uuid: "ng-1",
    name: "default-worker",
    role: "worker",
    node_count: 3,
    min_node_count: 3,
    max_node_count: 6,
    flavor_id: "m1.large",
    image_id: null,
    status: "CREATE_COMPLETE",
    is_default: true,
    stack_id: null,
    ...over,
  };
}

/* -------------------------------- status ---------------------------------- */

describe("toK8sDetailView — status → badge taxonomy", () => {
  it("maps CREATE_COMPLETE → success/Ready", () => {
    const v = toK8sDetailView(cluster({ status: "CREATE_COMPLETE" }), []);
    expect(v.statusKind).toBe("success");
    expect(v.statusLabel).toBe("Ready");
  });

  it("maps CREATE_IN_PROGRESS → progress/Creating", () => {
    const v = toK8sDetailView(cluster({ status: "CREATE_IN_PROGRESS" }), []);
    expect(v.statusKind).toBe("progress");
    expect(v.statusLabel).toBe("Creating");
  });

  it("maps CREATE_FAILED → error", () => {
    const v = toK8sDetailView(cluster({ status: "CREATE_FAILED" }), []);
    expect(v.statusKind).toBe("error");
  });

  it("falls back to neutral + raw label for an unknown status", () => {
    const v = toK8sDetailView(cluster({ status: "WEIRD_STATE" }), []);
    expect(v.statusKind).toBe("neutral");
    expect(v.statusLabel).toBe("WEIRD_STATE");
  });

  it("carries status_reason verbatim for the failed-state fault panel", () => {
    const reason = "The control-plane stack did not converge";
    const v = toK8sDetailView(cluster({ status: "CREATE_FAILED", status_reason: reason }), []);
    expect(v.statusReason).toBe(reason);
    expect(toK8sDetailView(cluster({ status_reason: null }), []).statusReason).toBe("");
  });
});

describe("toK8sDetailView — overall health badge", () => {
  it("HEALTHY → success / Healthy", () => {
    const v = toK8sDetailView(cluster({ health_status: "HEALTHY" }), []);
    expect(v.healthKind).toBe("success");
    expect(v.healthLabel).toBe("Healthy");
  });

  // "Degraded" is the CLUSTER-level warning state (never danger "Unhealthy"): the cluster is
  // still serving, some nodes are sick.
  it("UNHEALTHY → warning / Degraded", () => {
    const v = toK8sDetailView(cluster({ health_status: "UNHEALTHY" }), []);
    expect(v.healthKind).toBe("warning");
    expect(v.healthLabel).toBe("Degraded");
  });

  it("missing → neutral / Health unknown", () => {
    const v = toK8sDetailView(cluster({ health_status: null }), []);
    expect(v.healthKind).toBe("neutral");
    expect(v.healthLabel).toBe("Health unknown");
  });
});

/* ------------------------------- health dict ------------------------------ */

describe("toK8sDetailView — per-component health taxonomy", () => {
  it("renders the fixed 4 components in canonical order", () => {
    const v = toK8sDetailView(cluster(), []);
    expect(v.healthComponents.map((c) => c.key)).toEqual([
      "cluster",
      "controlplane",
      "infrastructure",
      "nodegroup",
    ]);
  });

  it("carries a static per-component hint", () => {
    const v = toK8sDetailView(cluster(), []);
    expect(v.healthComponents.find((c) => c.key === "cluster")!.hint).toBe(
      "Overall control-plane and API reachability",
    );
    expect(v.healthComponents.find((c) => c.key === "nodegroup")!.hint).toBe(
      "Worker readiness across all node groups",
    );
  });

  // Read-only detail-page field labels are Title Case, so "Node groups" would contradict this
  // same page's own "Node Groups" section header.
  it("component labels are Title Case, matching every other detail-page field label", () => {
    const v = toK8sDetailView(cluster(), []);
    expect(v.healthComponents.map((c) => c.label)).toEqual([
      "Cluster",
      "Control Plane",
      "Infrastructure",
      "Node Groups",
    ]);
  });

  it('"Ready" → success/Ready', () => {
    const v = toK8sDetailView(
      cluster({ health_status_reason: { cluster: "Ready" } }),
      [],
    );
    const c = v.healthComponents.find((x) => x.key === "cluster")!;
    expect(c.kind).toBe("success");
    expect(c.statusLabel).toBe("Ready");
  });

  it("absent/empty → neutral/Unknown", () => {
    const v = toK8sDetailView(
      cluster({ health_status_reason: { cluster: "Ready" } }),
      [],
    );
    // infrastructure key is absent from the dict entirely
    const infra = v.healthComponents.find((x) => x.key === "infrastructure")!;
    expect(infra.kind).toBe("neutral");
    expect(infra.statusLabel).toBe("Unknown");
  });

  it("a null health_status_reason dict yields all-Unknown", () => {
    const v = toK8sDetailView(cluster({ health_status_reason: null }), []);
    expect(v.healthComponents.every((c) => c.statusLabel === "Unknown")).toBe(true);
  });

  it("a non-Ready reason on a settled (non-UNHEALTHY) cluster → error/Not ready and preserves the reason string", () => {
    const reason = "etcd quorum not established";
    const v = toK8sDetailView(
      cluster({ health_status: "HEALTHY", health_status_reason: { controlplane: reason } }),
      [],
    );
    const cp = v.healthComponents.find((x) => x.key === "controlplane")!;
    expect(cp.kind).toBe("error");
    expect(cp.statusLabel).toBe("Not ready");
    expect(cp.reason).toBe(reason);
  });

  // The SAME non-ready reason string reads
  // Degraded (warning) when the cluster's own health_status is UNHEALTHY
  // (still serving, this subsystem is sick) and stays danger "Not ready" on
  // any other overall status (a failed cluster's own lifecycle failure).
  it("a non-Ready reason on an UNHEALTHY cluster → warning/Degraded, preserving the reason string", () => {
    const reason = "default-worker: node k8s-prod-eu-worker-2 NotReady for 6m (kubelet PIDPressure)";
    const v = toK8sDetailView(
      cluster({ health_status: "UNHEALTHY", health_status_reason: { nodegroup: reason } }),
      [],
    );
    const ng = v.healthComponents.find((x) => x.key === "nodegroup")!;
    expect(ng.kind).toBe("warning");
    expect(ng.statusLabel).toBe("Degraded");
    expect(ng.reason).toBe(reason);
  });

  it('literal "Unknown" reason → neutral/Unknown', () => {
    const v = toK8sDetailView(
      cluster({ health_status_reason: { nodegroup: "Unknown" } }),
      [],
    );
    const n = v.healthComponents.find((x) => x.key === "nodegroup")!;
    expect(n.statusLabel).toBe("Unknown");
  });
});

/* ------------------------- auto-scaling / auto-healing -------------------- */

describe("toK8sDetailView — auto-scaling / auto-healing labels", () => {
  it('label === "true" → Enabled', () => {
    const v = toK8sDetailView(
      cluster({ labels: { auto_scaling_enabled: "true", auto_healing_enabled: "true" } }),
      [],
    );
    expect(v.autoScaling).toBe("Enabled");
    expect(v.autoHealing).toBe("Enabled");
  });

  it("label absent → Disabled (must not blank or crash)", () => {
    const v = toK8sDetailView(cluster({ labels: {} }), []);
    expect(v.autoScaling).toBe("Disabled");
    expect(v.autoHealing).toBe("Disabled");
  });

  it("labels undefined entirely → Disabled", () => {
    const v = toK8sDetailView(cluster({ labels: undefined }), []);
    expect(v.autoScaling).toBe("Disabled");
    expect(v.autoHealing).toBe("Disabled");
  });
});

/* -------------------------------- overview -------------------------------- */

describe("toK8sDetailView — overview fields", () => {
  it("HA badge true only when master_count === 3", () => {
    expect(toK8sDetailView(cluster({ master_count: 3 }), []).ha).toBe(true);
    expect(toK8sDetailView(cluster({ master_count: 1 }), []).ha).toBe(false);
  });

  it("kubernetes version from coe_version (v-stripped), else kube_tag, else empty", () => {
    expect(toK8sDetailView(cluster({ coe_version: "v1.34.4" }), []).version).toBe("1.34.4");
    expect(
      toK8sDetailView(cluster({ coe_version: null, labels: { kube_tag: "v1.33.1" } }), []).version,
    ).toBe("1.33.1");
    expect(
      toK8sDetailView(cluster({ coe_version: null, labels: {} }), []).version,
    ).toBe("");
  });

  it("LB provider from octavia_provider label, Capitalized, else empty", () => {
    expect(
      toK8sDetailView(cluster({ labels: { octavia_provider: "amphora" } }), []).lbProvider,
    ).toBe("Amphora");
    expect(toK8sDetailView(cluster({ labels: {} }), []).lbProvider).toBe("");
  });

  it("Public API from floating_ip_enabled → Enabled/Disabled (absent → Disabled)", () => {
    expect(toK8sDetailView(cluster({ floating_ip_enabled: true }), []).publicApi).toBe("Enabled");
    expect(toK8sDetailView(cluster({ floating_ip_enabled: false }), []).publicApi).toBe("Disabled");
    expect(toK8sDetailView(cluster({ floating_ip_enabled: null }), []).publicApi).toBe("Disabled");
    expect(toK8sDetailView(cluster(), []).publicApi).toBe("Disabled");
  });

  it("Network driver from the template, Capitalized, else empty", () => {
    const tmpl: ClusterTemplate = {
      uuid: "tmpl-134",
      name: "k8s-1.34.4",
      hidden: false,
      network_driver: "calico",
    };
    expect(toK8sDetailView(cluster(), [], tmpl).networkDriver).toBe("Calico");
    expect(toK8sDetailView(cluster(), []).networkDriver).toBe("");
  });

  // The CNI version is a PER-DRIVER cluster label (`calico_tag`, `cilium_tag`),
  // so the key is built from the RAW template driver. Building it from the
  // Capitalized `networkDriver` the screen shows would look up `Calico_tag` and
  // silently find nothing.
  it("Network driver version from the driver's own <driver>_tag label", () => {
    const calico: ClusterTemplate = {
      uuid: "tmpl-134", name: "k8s-1.34.4", hidden: false, network_driver: "calico",
    };
    const v = toK8sDetailView(cluster({ labels: { calico_tag: "v3.28.0" } }), [], calico);
    expect(v.networkDriver).toBe("Calico");
    expect(v.networkDriverVersion).toBe("v3.28.0");
  });

  it("Network driver version is EMPTY when the tag label, the driver or the template is absent", () => {
    const calico: ClusterTemplate = {
      uuid: "tmpl-134", name: "k8s-1.34.4", hidden: false, network_driver: "calico",
    };
    // A different driver never picks up another driver's tag.
    const cilium: ClusterTemplate = {
      uuid: "tmpl-134", name: "k8s-1.34.4", hidden: false, network_driver: "cilium",
    };
    expect(toK8sDetailView(cluster({ labels: {} }), [], calico).networkDriverVersion).toBe("");
    expect(
      toK8sDetailView(cluster({ labels: { calico_tag: "v3.28.0" } }), [], cilium).networkDriverVersion,
    ).toBe("");
    expect(
      toK8sDetailView(cluster({ labels: { calico_tag: "v3.28.0" } }), []).networkDriverVersion,
    ).toBe("");
  });

  it("fixed network/subnet stay EMPTY when null — the value cell renders MissDash", () => {
    const v = toK8sDetailView(cluster({ fixed_network: null, fixed_subnet: null }), []);
    expect(v.fixedNetwork).toBe("");
    expect(v.fixedSubnet).toBe("");
  });

  // Magnum's `fixed_network` is a name OR a UUID; a UUID must never be the
  // visible Cluster Network label — it is resolved (by the hook) to the Neutron
  // name, and the resolved pair is what the field renders.
  it("pairs the raw fixed_network id with its resolved name", () => {
    const v = toK8sDetailView(
      cluster({ fixed_network: "9c1e4f0a-3b2d-4e61-8a7f-0d5c6b7a8e91" }),
      [],
      undefined,
      "k8s-clusterapi-net",
    );
    expect(v.fixedNetwork).toBe("9c1e4f0a-3b2d-4e61-8a7f-0d5c6b7a8e91");
    expect(v.clusterNetwork).toEqual({ id: "9c1e4f0a-3b2d-4e61-8a7f-0d5c6b7a8e91", name: "k8s-clusterapi-net" });
  });

  // A UUID with nothing to resolve it produces NO network at all, rather than a
  // link labelled with the raw id.
  it("resolves no network when a UUID fixed_network has no name", () => {
    expect(toK8sDetailView(cluster({ fixed_network: "9c1e4f0a-3b2d-4e61-8a7f-0d5c6b7a8e91" }), []).clusterNetwork).toBeNull();
  });

  // A `fixed_network` that is already a NAME needs no resolution — Magnum
  // accepts either, and a name is its own label.
  it("takes a name-shaped fixed_network as both id and label", () => {
    const v = toK8sDetailView(cluster({ fixed_network: "ops-net" }), []);
    expect(v.clusterNetwork).toEqual({ id: "ops-net", name: "ops-net" });
  });

  // Node Subnet is a CIDR-shaped field. `fixed_subnet` is a subnet UUID that
  // Magnum only sets when the operator supplied an existing subnet; on the
  // default path Magnum creates the subnet and leaves it empty, which would render
  // an em dash while the CIDR sits in the Labels table on the same page.
  it("Node Subnet falls back to the fixed_subnet_cidr label when Magnum created the subnet", () => {
    const v = toK8sDetailView(
      cluster({ fixed_subnet: null, labels: { fixed_subnet_cidr: "10.88.20.0/24" } }),
      [],
    );
    expect(v.fixedSubnet).toBe("10.88.20.0/24");
  });

  // The owning project appears on every detail page. `project_id` is already on the response
  // the page makes, so this is a mapper field, not a new read.
  it("carries the owning project id, empty when absent", () => {
    expect(toK8sDetailView(cluster({ project_id: "00000000111142228333444444444444" }), []).project).toEqual({
      name: "",
      id: "00000000111142228333444444444444",
    });
    expect(toK8sDetailView(cluster({ project_id: null }), []).project).toEqual({
      name: "",
      id: "",
    });
  });

  it("Node Subnet still resolves when NEITHER source is present", () => {
    expect(toK8sDetailView(cluster({ fixed_subnet: null, labels: {} }), []).fixedSubnet).toBe("");
  });

  it("template name resolves from the fetched template, raw id when absent", () => {
    const tmpl: ClusterTemplate = {
      uuid: "tmpl-134",
      name: "k8s-1.34.4",
      hidden: false,
      labels: { kube_tag: "v1.34.4" },
    };
    expect(toK8sDetailView(cluster(), [], tmpl).templateName).toBe("k8s-1.34.4");
    expect(toK8sDetailView(cluster({ cluster_template_id: "tmpl-134" }), []).templateName).toBe(
      "tmpl-134",
    );
  });
});

describe("looksLikeUuid", () => {
  it("recognizes a Neutron-shaped UUID", () => {
    expect(looksLikeUuid("a1f7c93e-2b04-4f51-8d6a-9c1e44b0e2f7")).toBe(true);
  });

  it("rejects a plain network name", () => {
    expect(looksLikeUuid("k8s-clusterapi-net")).toBe(false);
    expect(looksLikeUuid("prod-vpc")).toBe(false);
  });
});

/* ------------------------------- nodegroups ------------------------------- */

describe("toK8sDetailView — nodegroup rows", () => {
  it("is_default → deleteProtected", () => {
    const v = toK8sDetailView(cluster(), [ng({ is_default: true }), ng({ uuid: "ng-2", name: "gpu", is_default: false })]);
    expect(v.nodegroups[0].deleteProtected).toBe(true);
    expect(v.nodegroups[1].deleteProtected).toBe(false);
  });

  it("cluster master_addresses ride on the default-master row", () => {
    const masters = ["10.0.0.1", "10.0.0.2", "10.0.0.3"];
    const v = toK8sDetailView(
      cluster({ master_addresses: masters }),
      [ng({ uuid: "ng-m", name: "default-master", role: "master", is_default: true })],
    );
    expect(v.nodegroups[0].addresses).toEqual(masters);
  });

  it("cluster node_addresses ride on the default-worker row", () => {
    const workers = ["10.100.0.21", "10.100.0.22"];
    const v = toK8sDetailView(
      cluster({ node_addresses: workers }),
      [ng({ uuid: "ng-w", name: "default-worker", role: "worker", is_default: true })],
    );
    expect(v.nodegroups[0].addresses).toEqual(workers);
  });

  it("additional (non-default) node groups carry no addresses", () => {
    const v = toK8sDetailView(
      cluster({ node_addresses: ["10.100.0.21"] }),
      [ng({ uuid: "ng-x", name: "gpu-pool", role: "worker", is_default: false })],
    );
    expect(v.nodegroups[0].addresses).toEqual([]);
  });

  it("maps flavor/status/min/max through the node-group vocabulary", () => {
    const v = toK8sDetailView(cluster(), [ng({ status: "UPDATE_IN_PROGRESS", flavor_id: "m1.xlarge", min_node_count: 3, max_node_count: 6 })]);
    const row = v.nodegroups[0];
    expect(row.flavor).toBe("m1.xlarge");
    expect(row.statusKind).toBe("progress");
    expect(row.statusLabel).toBe("Updating");
    expect(row.minNodes).toBe(3);
    expect(row.maxNodes).toBe(6);
  });

  // An absent flavor_id resolves to "" (never a local DASH literal), so the shared
  // SubResourceTable empty-cell fallback renders the ONE em dash (MissDash), not a locally
  // constructed mono dash that would inherit the cell's mono font.
  it("resolves an absent flavor_id to the empty string, not a local dash literal", () => {
    const v = toK8sDetailView(cluster(), [ng({ flavor_id: undefined })]);
    expect(v.nodegroups[0].flavor).toBe("");
  });

  // A nodegroup's raw CREATE_COMPLETE reads "Ready" only once the PARENT cluster is
  // CREATE_COMPLETE; while the parent is still CREATE_IN_PROGRESS the chip is gated to
  // "Creating" (the CAPI/Helm driver completes the nodegroup object before any node exists).
  it("gates a nodegroup CREATE_COMPLETE to Creating while the parent cluster is *_IN_PROGRESS", () => {
    const v = toK8sDetailView(cluster({ status: "CREATE_IN_PROGRESS" }), [ng({ status: "CREATE_COMPLETE" })]);
    const row = v.nodegroups[0];
    expect(row.statusKind).toBe("progress");
    expect(row.statusLabel).toBe("Creating");
    expect(row.status).toBe("CREATE_COMPLETE"); // raw status preserved for reference
  });

  it("reads Ready once the parent cluster reaches CREATE_COMPLETE", () => {
    const v = toK8sDetailView(cluster({ status: "CREATE_COMPLETE" }), [ng({ status: "CREATE_COMPLETE" })]);
    const row = v.nodegroups[0];
    expect(row.statusKind).toBe("success");
    expect(row.statusLabel).toBe("Ready");
  });

  it("does not gate a non-CREATE_COMPLETE nodegroup status under an in-progress parent", () => {
    const v = toK8sDetailView(cluster({ status: "UPDATE_IN_PROGRESS" }), [ng({ status: "UPDATE_COMPLETE" })]);
    // UPDATE_COMPLETE is not the object-lifecycle trap the gate targets → unchanged.
    expect(v.nodegroups[0].statusLabel).toBe("Ready");
  });

  // The gate above exists for ONE trap: during initial cluster creation the
  // driver marks a nodegroup CREATE_COMPLETE before any node exists. It must not
  // reach across unrelated later operations. Deleting one node group flips the
  // cluster to UPDATE_IN_PROGRESS, and that must not repaint the untouched
  // control plane as "Creating…" — while a sibling worker group that had merely
  // been resized once (so it carries UPDATE_COMPLETE) kept reading Ready. Two
  // healthy groups, two different states, decided by operation history alone.
  it("leaves an existing CREATE_COMPLETE nodegroup Ready while the cluster is UPDATE_IN_PROGRESS", () => {
    const v = toK8sDetailView(cluster({ status: "UPDATE_IN_PROGRESS" }), [
      ng({ name: "default-master", role: "master", status: "CREATE_COMPLETE" }),
    ]);
    const row = v.nodegroups[0];
    expect(row.statusKind).toBe("success");
    expect(row.statusLabel).toBe("Ready");
  });

  it("leaves an existing CREATE_COMPLETE nodegroup Ready while the cluster is DELETE_IN_PROGRESS", () => {
    const v = toK8sDetailView(cluster({ status: "DELETE_IN_PROGRESS" }), [
      ng({ status: "CREATE_COMPLETE" }),
    ]);
    expect(v.nodegroups[0].statusLabel).toBe("Ready");
  });
});

/* ---------------------------- boot volume size ----------------------------- */

// Every node in the cluster boots from a volume of this size — `boot_volume_size`
// is a cluster-wide label, so it is one cluster fact, not a per-group one. It is
// the Node Groups table's Boot disk column.
//
// There is deliberately no availability-zone member beside it: the capi-helm
// driver consumes no node-AZ label, so no cluster, template or node-group field
// states where the nodes run. A Heat-era template can still CARRY `availability_zone`,
// which is exactly why reading it would be worse than omitting it: the value
// exists and means nothing.
describe("toK8sDetailView — boot volume size", () => {
  it("reads it from the cluster labels", () => {
    const v = toK8sDetailView(cluster({ labels: { boot_volume_size: "80" } }), []);
    expect(v.bootVolumeSize).toBe("80");
  });

  // A cluster booting from the flavor's own root disk sets no `boot_volume_size`
  // at all — the column must render MissDash, never a bare " GB".
  it("stays EMPTY when the label is absent, blank or whitespace", () => {
    expect(toK8sDetailView(cluster({ labels: {} }), []).bootVolumeSize).toBe("");
    expect(toK8sDetailView(cluster({ labels: { boot_volume_size: "" } }), []).bootVolumeSize).toBe("");
    expect(toK8sDetailView(cluster({ labels: { boot_volume_size: "  " } }), []).bootVolumeSize).toBe("");
  });

  it("carries no availability zone — the driver has no node-AZ source at all", () => {
    const v = toK8sDetailView(cluster({ labels: { availability_zone: "fra1-a" } }), []);
    expect("availabilityZone" in v).toBe(false);
  });
});

/* ---------------------------- effective labels ----------------------------- */

// The capi-helm driver resolves every label it consumes as the TEMPLATE's labels
// with the CLUSTER's merged over them (`_label()` → `mergeconcat(...)`,
// magnum-capi-helm). Reading `cluster.labels` alone would report the default
// for any value the operator set on the template instead, which would silently
// mis-state Boot disk, the CNI version, the LB provider, the node subnet and
// both auto-* toggles.
describe("toK8sDetailView — labels resolve the way the driver resolves them", () => {
  const tmplWith = (labels: Record<string, string>): ClusterTemplate => ({
    uuid: "tmpl-134",
    name: "k8s-1.34.4",
    hidden: false,
    network_driver: "calico",
    labels,
  });

  it("takes a value present only on the TEMPLATE", () => {
    const v = toK8sDetailView(
      cluster({ labels: {} }),
      [],
      tmplWith({ boot_volume_size: "80", octavia_provider: "amphora", calico_tag: "v3.28.0" }),
    );
    expect(v.bootVolumeSize).toBe("80");
    expect(v.lbProvider).toBe("Amphora");
    expect(v.networkDriverVersion).toBe("v3.28.0");
  });

  it("lets the CLUSTER's own value win over the template's", () => {
    const v = toK8sDetailView(
      cluster({ labels: { boot_volume_size: "120" } }),
      [],
      tmplWith({ boot_volume_size: "80" }),
    );
    expect(v.bootVolumeSize).toBe("120");
  });

  it("resolves the auto-* toggles through the same merge", () => {
    const v = toK8sDetailView(
      cluster({ labels: { auto_healing_enabled: "false" } }),
      [],
      tmplWith({ auto_scaling_enabled: "true", auto_healing_enabled: "true" }),
    );
    expect(v.autoScaling).toBe("Enabled");
    // The cluster's explicit "false" overrides the template's "true".
    expect(v.autoHealing).toBe("Disabled");
  });

  // The Labels SECTION is the cluster's own record, not the effective set — a
  // template label shown there would read as something set on this cluster.
  it("keeps the Labels section on the cluster's OWN labels", () => {
    const v = toK8sDetailView(
      cluster({ labels: { kube_tag: "v1.34.4" } }),
      [],
      tmplWith({ boot_volume_size: "80" }),
    );
    expect(v.labels).toEqual([{ key: "kube_tag", value: "v1.34.4" }]);
    expect(v.bootVolumeSize).toBe("80");
  });
});

/* --------------------------- overview worker summary ---------------------- */

// `cluster.flavor_id` is the default group's flavor alone, while the cluster's node count
// covers every worker node. Pairing them would label a cluster with two differently-flavored
// worker groups "2 nodes · std.4vcpu.8gb", asserting both nodes were the larger flavor and
// contradicting the Node Groups table on the same page. Node sizing therefore lives per group
// in the Node Groups table. The summary stays under test because Add-node-group's flavor seed
// reads it.
describe("toK8sDetailView — worker flavor summary", () => {
  it("uses the single worker group's flavor", () => {
    const v = toK8sDetailView(cluster(), [ng({ flavor_id: "std.4vcpu.8gb" })]);
    expect(v.workerFlavor).toBe("std.4vcpu.8gb");
    expect(v.workerFlavorMixed).toBe(false);
  });

  it("keeps the flavor when every worker group agrees", () => {
    const v = toK8sDetailView(cluster(), [
      ng({ uuid: "a", name: "default-worker", flavor_id: "std.4vcpu.8gb" }),
      ng({ uuid: "b", name: "extra", flavor_id: "std.4vcpu.8gb", is_default: false }),
    ]);
    expect(v.workerFlavor).toBe("std.4vcpu.8gb");
    expect(v.workerFlavorMixed).toBe(false);
  });

  it("reports mixed and asserts no flavor when worker groups differ", () => {
    const v = toK8sDetailView(cluster(), [
      ng({ uuid: "a", name: "default-worker", flavor_id: "std.4vcpu.8gb" }),
      ng({ uuid: "b", name: "ui-test-workers", flavor_id: "std.2vcpu.4gb", is_default: false }),
    ]);
    expect(v.workerFlavorMixed).toBe(true);
    expect(v.workerFlavor).toBe("");
  });

  it("keeps the cluster's OWN declared worker flavor even when the groups are mixed", () => {
    // `workerFlavor` blanks on mixed on purpose — no single flavor may be
    // attributed to the worker total. But the cluster still states one in
    // `flavor_id`, and Add-node-group seeds from it: reading the blanked summary
    // instead would make that seed fall through to whatever flavor the picker
    // happens to list first, which can be the control-plane one.
    const v = toK8sDetailView({ ...cluster(), flavor_id: "std.4vcpu.8gb" }, [
      ng({ uuid: "a", name: "default-worker", flavor_id: "std.4vcpu.8gb" }),
      ng({ uuid: "b", name: "ui-test-workers", flavor_id: "std.2vcpu.4gb", is_default: false }),
    ]);
    expect(v.workerFlavor).toBe("");
    expect(v.declaredWorkerFlavor).toBe("std.4vcpu.8gb");
  });

  it("ignores the control-plane group when deciding whether workers are mixed", () => {
    const v = toK8sDetailView(cluster(), [
      ng({ uuid: "m", name: "default-master", role: "master", flavor_id: "std.2vcpu.4gb" }),
      ng({ uuid: "w", name: "default-worker", role: "worker", flavor_id: "std.4vcpu.8gb" }),
    ]);
    expect(v.workerFlavorMixed).toBe(false);
    expect(v.workerFlavor).toBe("std.4vcpu.8gb");
  });

  // The nodegroups read is a SEPARATE query that resolves after the cluster, so
  // the field must not blank out on first paint.
  it("falls back to the cluster flavor while node groups are still loading", () => {
    const v = toK8sDetailView(cluster({ flavor_id: "m1.large" }), []);
    expect(v.workerFlavor).toBe("m1.large");
    expect(v.workerFlavorMixed).toBe(false);
  });

  // Rows are lifecycle-pure: "Degraded" never appears on a node-group row (Magnum exposes no
  // per-node-group health signal). UPDATE_FAILED reads "Failed", same as
  // CREATE_FAILED/DELETE_FAILED.
  it("reads UPDATE_FAILED as Failed — rows are lifecycle-pure, Degraded is cluster-level only", () => {
    const v = toK8sDetailView(cluster({ status: "UPDATE_FAILED" }), [ng({ status: "UPDATE_FAILED" })]);
    const row = v.nodegroups[0];
    expect(row.statusLabel).toBe("Failed");
    expect(row.statusKind).toBe("error");
  });

  it("collapses every *_FAILED node-group status to the same Failed label/kind", () => {
    const v = toK8sDetailView(cluster({ status: "UPDATE_FAILED" }), [
      ng({ uuid: "ng-c", status: "CREATE_FAILED" }),
      ng({ uuid: "ng-d", status: "DELETE_FAILED" }),
      ng({ uuid: "ng-u", status: "UPDATE_FAILED" }),
    ]);
    expect(v.nodegroups.map((r) => r.statusLabel)).toEqual(["Failed", "Failed", "Failed"]);
    expect(v.nodegroups.every((r) => r.statusKind === "error")).toBe(true);
  });

  it("leaves the CLUSTER vocabulary untouched — an UPDATE_FAILED cluster still reads Failed", () => {
    const v = toK8sDetailView(cluster({ status: "UPDATE_FAILED" }), []);
    expect(v.statusLabel).toBe("Failed");
  });

  it("passes an unknown node-group state through raw, like the cluster map", () => {
    const v = toK8sDetailView(cluster(), [ng({ status: "WEIRD_STATE" })]);
    expect(v.nodegroups[0].statusLabel).toBe("WEIRD_STATE");
    expect(v.nodegroups[0].statusKind).toBe("neutral");
  });

  // The failed row carries its real cause, so the fault survives the transient add/resize
  // toast.
  it("carries the node group's own status_reason, trimmed", () => {
    const v = toK8sDetailView(cluster(), [
      ng({ status: "CREATE_FAILED", status_reason: "  Min node count must be greater than or equal to 1 for all node groups.  " }),
    ]);
    expect(v.nodegroups[0].statusReason).toBe(
      "Min node count must be greater than or equal to 1 for all node groups.",
    );
  });

  it("resolves an absent status_reason to the empty string (the render owns the fallback copy)", () => {
    const v = toK8sDetailView(cluster(), [ng({ status: "CREATE_FAILED", status_reason: null })]);
    expect(v.nodegroups[0].statusReason).toBe("");
  });
});

/* ----------------------------- upgrade filter ----------------------------- */

function tmpl(uuid: string, kubeTag: string): ClusterTemplate {
  return { uuid, name: `k8s-${kubeTag}`, hidden: false, labels: { kube_tag: kubeTag } };
}

describe("upgradeCandidates — newer-template filter", () => {
  it("returns only templates strictly newer than coe_version, newest first", () => {
    const templates = [
      tmpl("a", "v1.34.4"), // equal → excluded
      tmpl("b", "v1.35.2"), // newer
      tmpl("c", "v1.33.1"), // older → excluded
      tmpl("d", "v1.36.0"), // newest
    ];
    const out = upgradeCandidates(templates, "v1.34.4");
    expect(out.map((c) => c.id)).toEqual(["d", "b"]);
    expect(out[0].version).toBe("1.36.0");
  });

  it("empty when no template is newer (v1.34 cluster, no v1.35+ template)", () => {
    const templates = [tmpl("a", "v1.34.4"), tmpl("c", "v1.33.1")];
    expect(upgradeCandidates(templates, "v1.34.4")).toEqual([]);
  });

  it("empty when coe_version is absent (never ranks all as newer than 0.0.0)", () => {
    const templates = [tmpl("b", "v1.35.2")];
    expect(upgradeCandidates(templates, null)).toEqual([]);
  });
});

/* ------------------------------ empty view -------------------------------- */

describe("emptyK8sDetailView", () => {
  it("returns a crash-free skeleton keyed by id", () => {
    const v = emptyK8sDetailView("c-9");
    expect(v.id).toBe("c-9");
    expect(v.nodegroups).toEqual([]);
    expect(v.healthComponents).toHaveLength(4);
    expect(v.autoScaling).toBe("Disabled");
  });
});

/* ------------------- premature completion, named by health ----------------- */

// Magnum flips a node group to CREATE_COMPLETE before its node exists. Gating on
// the parent cluster only catches a group created WITH its cluster: add one to a
// live cluster and capi-helm never even passes through UPDATE_IN_PROGRESS, so the
// row would go green "Ready" while the Health section said the node groups were not
// ready — two readings of one fact disagreeing on one screen.
//
// The discriminator is that Magnum NAMES the group in its aggregate reason, which
// is what makes the per-group repaint attributable. Gating on the aggregate alone cannot be:
// with two worker groups it would repaint the healthy one too.
describe("toK8sDetailView — a node group the health reason names as still coming up", () => {
  const settled = { status: "UPDATE_COMPLETE", health_status: "HEALTHY" } as const;
  const withReason = (reason: string) =>
    cluster({
      ...settled,
      health_status_reason: {
        cluster: "Ready", controlplane: "Ready", infrastructure: "Ready", nodegroup: reason,
      },
    });
  const row = (v: ReturnType<typeof toK8sDetailView>, name: string) =>
    v.nodegroups.find((n) => n.name === name)!;

  const GROUPS = [
    ng({ uuid: "w", name: "default-worker", status: "CREATE_COMPLETE" }),
    ng({ uuid: "g", name: "gpu-pool", is_default: false, status: "CREATE_COMPLETE" }),
  ];

  it("shows the NAMED group as Creating and leaves its healthy sibling alone", () => {
    const v = toK8sDetailView(withReason("gpu-pool: 0/2 nodes ready"), GROUPS);
    expect(row(v, "gpu-pool").statusLabel).toBe("Creating");
    expect(row(v, "gpu-pool").statusKind).toBe("progress");
    // The healthy sibling must not be repainted.
    expect(row(v, "default-worker").statusLabel).toBe("Ready");
  });

  it("keeps the RAW Magnum status on the row, so nothing is lost", () => {
    const v = toK8sDetailView(withReason("gpu-pool: 0/2 nodes ready"), GROUPS);
    expect(row(v, "gpu-pool").status).toBe("CREATE_COMPLETE");
  });

  it("changes nothing when the reason names no group", () => {
    const v = toK8sDetailView(withReason("Some nodes are not ready"), GROUPS);
    expect(row(v, "gpu-pool").statusLabel).toBe("Ready");
    expect(row(v, "default-worker").statusLabel).toBe("Ready");
  });

  it("changes nothing when the reason is Ready", () => {
    const v = toK8sDetailView(withReason("Ready"), GROUPS);
    expect(row(v, "gpu-pool").statusLabel).toBe("Ready");
  });

  // A name must match as a whole token: a group called `worker` must not soak up
  // a reason about `default-worker`.
  it("does not match a group whose name is a SUBSTRING of the named one", () => {
    const v = toK8sDetailView(withReason("default-worker: pending"), [
      ng({ uuid: "w", name: "worker", status: "CREATE_COMPLETE" }),
      ng({ uuid: "d", name: "default-worker", is_default: false, status: "CREATE_COMPLETE" }),
    ]);
    expect(row(v, "worker").statusLabel).toBe("Ready");
    expect(row(v, "default-worker").statusLabel).toBe("Creating");
  });

  // A row that states its own failure or its own transition keeps it: its
  // lifecycle is the better fact, and "Degraded" still never reaches a row.
  it("never overrides a row's own FAILED or IN_PROGRESS status", () => {
    const v = toK8sDetailView(withReason("gpu-pool: pending"), [
      ng({ uuid: "g", name: "gpu-pool", is_default: false, status: "UPDATE_FAILED" }),
      ng({ uuid: "h", name: "hot-pool", is_default: false, status: "DELETE_IN_PROGRESS" }),
    ]);
    expect(row(v, "gpu-pool").statusLabel).toBe("Failed");
    expect(row(v, "hot-pool").statusLabel).toBe("Deleting");
  });

  it("also fires for a group settled at UPDATE_COMPLETE, not just CREATE_COMPLETE", () => {
    const v = toK8sDetailView(withReason("gpu-pool: reconciling"), [
      ng({ uuid: "g", name: "gpu-pool", is_default: false, status: "UPDATE_COMPLETE" }),
    ]);
    expect(row(v, "gpu-pool").statusLabel).toBe("Creating");
  });
});

/* ------------------------- the CAPI-created network ------------------------ */

// The default path: the operator passed no network, CAPI created one after the
// cluster POST returned, and Magnum never learned its id — the driver writes
// back only `stack_id` and `api_address`. So the network is found by NAME, which
// ends in that `stack_id`. CAPO applies no
// Neutron tags under this chart, so there is no tag query to use instead.
describe("findCapiNetwork", () => {
  const net = (id: string, name: string) => ({ id, name });
  const STACK = "prod-eu-a1b2c3d4e5f6";
  const MATCH = net("n-1", `${CAPI_NETWORK_PREFIX}magnum-9f8e7d-${STACK}`);

  it("finds the one network whose name ends in the cluster's stack_id", () => {
    expect(findCapiNetwork([net("n-0", "public"), MATCH], STACK)).toBe(MATCH);
  });

  it("ignores a network with the right suffix but not the CAPI prefix", () => {
    expect(findCapiNetwork([net("n-2", `something-else-${STACK}`)], STACK)).toBeNull();
  });

  it("ignores a CAPI network belonging to a DIFFERENT cluster", () => {
    expect(
      findCapiNetwork([net("n-3", `${CAPI_NETWORK_PREFIX}magnum-9f8e7d-other-999999999999`)], STACK),
    ).toBeNull();
  });

  // The gate that makes this honest: ambiguity answers nothing rather than
  // guessing, so a miss costs the em dash we already had.
  it("answers nothing when two networks match", () => {
    expect(findCapiNetwork([MATCH, net("n-4", `${CAPI_NETWORK_PREFIX}other-${STACK}`)], STACK)).toBeNull();
  });

  it("answers nothing without a stack_id", () => {
    expect(findCapiNetwork([MATCH], "")).toBeNull();
    expect(findCapiNetwork([MATCH], null)).toBeNull();
    expect(findCapiNetwork([MATCH], undefined)).toBeNull();
  });

  // A partial suffix must not match: the hyphen is part of the boundary, so a
  // stack_id that is a tail-substring of another cluster's cannot collide.
  it("requires the full hyphen-delimited suffix", () => {
    expect(findCapiNetwork([MATCH], "b2c3d4e5f6")).toBeNull();
  });
});

describe("toK8sDetailView — the derived network reaches the view", () => {
  const derivedNet = { id: "n-1", name: "k8s-clusterapi-cluster-magnum-9f8e-prod-a1b2c3d4e5f6" };

  it("uses the derivation when Magnum recorded no fixed_network", () => {
    const v = toK8sDetailView(cluster({ fixed_network: null }), [], undefined, undefined, {
      network: derivedNet,
    });
    expect(v.clusterNetwork).toEqual(derivedNet);
  });

  // Magnum's own record is fact and outranks a derivation.
  it("prefers the operator's own fixed_network over the derivation", () => {
    const v = toK8sDetailView(cluster({ fixed_network: "ops-net" }), [], undefined, undefined, {
      network: derivedNet,
    });
    expect(v.clusterNetwork).toEqual({ id: "ops-net", name: "ops-net" });
  });

  it("stays null when the derivation found nothing", () => {
    const v = toK8sDetailView(cluster({ fixed_network: null }), [], undefined, undefined, {
      network: null,
    });
    expect(v.clusterNetwork).toBeNull();
  });
});
