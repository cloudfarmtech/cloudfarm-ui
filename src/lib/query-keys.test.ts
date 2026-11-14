/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";
import { qk, STALE } from "./query-keys";

describe("qk — key shapes (locks the split roots)", () => {
  it("keeps the split roots exactly", () => {
    expect(qk.vms.all).toEqual(["vms"]);
    expect(qk.vms.list("p", "r")).toEqual(["vms", "list", "p", "r"]);
    expect(qk.serverDetail.detail("p", "r", "s1")).toEqual(["server-detail", "p", "r", "s1"]);
    expect(qk.serverDetail.sub("volumes", "p", "r", "s1")).toEqual(["server-detail", "volumes", "p", "r", "s1"]);
    expect(qk.serverDetail.security("p", "r", "s1", "nk")).toEqual(["server-detail", "security", "p", "r", "s1", "nk"]);
    expect(qk.serverPicker.sub("subnets", "p", "r", "n1")).toEqual(["server-picker", "subnets", "p", "r", "n1"]);
    expect(qk.createPicker("flavors", "p", "r")).toEqual(["create-picker", "flavors", "p", "r"]);
    expect(qk.volumes.list("p", "r")).toEqual(["volumes", "list", "p", "r"]);
    expect(qk.volumes.lists).toEqual(["volumes", "list"]);
    expect(qk.volumes.all).toEqual(["volumes"]);
    expect(qk.volumeDetail.detail("p", "r", "v1")).toEqual(["volume-detail", "p", "r", "v1"]);
    expect(qk.volumeDetail.servers("p", "r", "v1")).toEqual(["volume-detail", "servers", "p", "r", "v1"]);
    expect(qk.volumeDetail.snapshots("p", "r", "v1")).toEqual(["volume-detail", "snapshots", "p", "r", "v1"]);
    expect(qk.volumeDetail.backups("p", "r", "v1")).toEqual(["volume-detail", "backups", "p", "r", "v1"]);
    expect(qk.volumeDetail.encryption("p", "r", "v1")).toEqual(["volume-detail", "encryption", "p", "r", "v1"]);
    expect(qk.volumeDetail.all).toEqual(["volume-detail"]);
    expect(qk.volumePicker.sub("types", "p", "r")).toEqual(["volume-picker", "types", "p", "r"]);
    expect(qk.volumePicker.all).toEqual(["volume-picker"]);
    expect(qk.volumeActionOpts("servers", "p", "r")).toEqual(["volume-action-opts", "servers", "p", "r"]);
    expect(qk.snapshots.list("p", "r")).toEqual(["snapshots", "list", "p", "r"]);
    expect(qk.snapshots.lists).toEqual(["snapshots", "list"]);
    expect(qk.backups.list("p", "r")).toEqual(["backups", "list", "p", "r"]);
    expect(qk.backups.lists).toEqual(["backups", "list"]);
    expect(qk.buckets.list("p", "r")).toEqual(["buckets", "list", "p", "r"]);
    expect(qk.buckets.lists).toEqual(["buckets", "list"]);
    expect(qk.buckets.all).toEqual(["buckets"]);
    // Region-scoped only — the S3 endpoint is a deployment fact, not a
    // project one.
    expect(qk.objectStoreEndpoint("r")).toEqual(["object-store-endpoint", "r"]);
    expect(qk.networkDetail.detail("p", "r", "n1")).toEqual(["network-detail", "p", "r", "n1"]);
    expect(qk.networkDetail.subnets("p", "r", "n1")).toEqual(["network-detail", "subnets", "p", "r", "n1"]);
    expect(qk.networkDetail.ports("p", "r", "n1")).toEqual(["network-detail", "ports", "p", "r", "n1"]);
    expect(qk.networkDetail.dhcp("p", "r", "n1")).toEqual(["network-detail", "dhcp", "p", "r", "n1"]);
    expect(qk.networkDetail.routerNames("p", "r")).toEqual(["network-detail", "router-names", "p", "r"]);
    expect(qk.networkDetail.all).toEqual(["network-detail"]);
    expect(qk.imageImportMethods).toEqual(["image", "import-methods"]);
    expect(qk.imageDetailTasks("p", "r", "i1")).toEqual(["image-detail-tasks", "p", "r", "i1"]);
    expect(qk.imageDetail.detail("p", "r", "i1")).toEqual(["image-detail", "p", "r", "i1"]);
    expect(qk.imageDetail.all).toEqual(["image-detail"]);
    expect(qk.images.list("p", "r")).toEqual(["images", "list", "p", "r"]);
    expect(qk.images.lists).toEqual(["images", "list"]);
    expect(qk.networks.list("p", "r")).toEqual(["networks", "list", "p", "r"]);
    expect(qk.networks.lists).toEqual(["networks", "list"]);
    expect(qk.routers.list("p", "r")).toEqual(["routers", "list", "p", "r"]);
    expect(qk.routers.lists).toEqual(["routers", "list"]);
    expect(qk.routers.externalNetworks("p", "r")).toEqual(["routers", "external-networks", "p", "r"]);
    expect(qk.routers.subnets("p", "r")).toEqual(["routers", "subnets", "p", "r"]);
    expect(qk.routerDetail.detail("p", "r", "rt1")).toEqual(["router-detail", "p", "r", "rt1"]);
    expect(qk.routerDetail.ports("p", "r", "rt1")).toEqual(["router-detail", "ports", "p", "r", "rt1"]);
    expect(qk.routerDetail.subnets("p", "r", "rt1")).toEqual(["router-detail", "subnets", "p", "r", "rt1"]);
    expect(qk.routerDetail.floatingIps("p", "r", "rt1")).toEqual(["router-detail", "floating-ips", "p", "r", "rt1"]);
    expect(qk.routerDetail.extNets("p", "r", "rt1")).toEqual(["router-detail", "ext-nets", "p", "r", "rt1"]);
    expect(qk.routerDetail.all).toEqual(["router-detail"]);
    expect(qk.floatingIps.list("p", "r")).toEqual(["floating-ips", "list", "p", "r"]);
    expect(qk.floatingIps.all).toEqual(["floating-ips"]);
    expect(qk.floatingIps.qosFip("r")).toEqual(["floating-ips", "qos-fip", "r"]);
    expect(qk.floatingIps.externalNetworks("p", "r")).toEqual(["floating-ips", "external-networks", "p", "r"]);
    expect(qk.floatingIps.qosPolicies("p", "r")).toEqual(["floating-ips", "qos-policies", "p", "r"]);
    expect(qk.floatingIps.associable("p", "r")).toEqual(["floating-ips", "associable", "p", "r"]);
    expect(qk.securityGroups.list("p", "r")).toEqual(["security-groups", "list", "p", "r"]);
    expect(qk.securityGroups.lists).toEqual(["security-groups", "list"]);
    expect(qk.securityGroupDetail.detail("p", "r", "sg1")).toEqual(["security-group-detail", "p", "r", "sg1"]);
    expect(qk.securityGroupDetail.all).toEqual(["security-group-detail"]);
    expect(qk.securityGroupPorts.detail("p", "r", "sg1")).toEqual(["security-group-ports", "p", "r", "sg1"]);
    expect(qk.securityGroupPorts.all).toEqual(["security-group-ports"]);
    expect(qk.overview.sub("servers", "p", "r")).toEqual(["overview", "servers", "p", "r"]);
    expect(qk.userName("r", "u1")).toEqual(["user-name", "r", "u1"]);
    expect(qk.serverDirectory.scoped("p", "r")).toEqual(["server-directory", "p", "r"]);
    expect(qk.serverDirectory.all).toEqual(["server-directory"]);
    expect(qk.lbMemberSources.scoped("p", "r")).toEqual(["lb-member-sources", "p", "r"]);
    expect(qk.serverDetail.all).toEqual(["server-detail"]);
    expect(qk.serverPicker.all).toEqual(["server-picker"]);
    expect(qk.bootVolumes("p", "r")).toEqual(["boot-volumes", "p", "r"]);
    expect(qk.bootVolumeSnapshots("p", "r")).toEqual(["boot-volume-snapshots", "p", "r"]);
    expect(qk.serverGroups.list("p", "r")).toEqual(["server-groups", "list", "p", "r"]);
    expect(qk.serverGroups.all).toEqual(["server-groups"]);
    expect(qk.keyPairs.list("p", "r")).toEqual(["key-pairs", "list", "p", "r"]);
    expect(qk.keyPairs.all).toEqual(["key-pairs"]);
    expect(qk.flavors.list("p", "r")).toEqual(["flavors", "list", "p", "r"]);
    expect(qk.overview.regions).toEqual(["overview", "regions"]);
    expect(qk.regions).toEqual(["regions"]);
    expect(qk.vms.lists).toEqual(["vms", "list"]);
  });

  it("list prefixes are prefixes of their full list keys", () => {
    expect(qk.volumes.list("p", "r").slice(0, 2)).toEqual([...qk.volumes.lists]);
    expect(qk.securityGroups.list("p", "r").slice(0, 2)).toEqual([...qk.securityGroups.lists]);
  });

  it("accepts the null projectId/region useScope() returns pre-session", () => {
    expect(qk.volumes.list(null, null)).toEqual(["volumes", "list", null, null]);
    expect(qk.volumeDetail.detail(null, null, "v1")).toEqual(["volume-detail", null, null, "v1"]);
  });

  it("stale tiers hold their literal values", () => {
    expect(STALE).toEqual({ realtime: 5_000, short: 30_000, medium: 60_000, long: 300_000 });
  });
});
