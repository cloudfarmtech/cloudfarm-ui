/**
 * @vitest-environment node
 */
/**
 * neutron.request-shape.test.ts — pins the wire request every request-issuing
 * function in `neutron.ts` sends: path and query string, HTTP method, JSON body
 * and the absence of any extra options. `listNetworkAvailabilityZones` is
 * pinned in `neutron.test.ts`.
 *
 * Mocks `apiFetch` and `serviceBase` so tests run without a browser or network.
 */

import { vi, describe, it, expect, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(async () => ({})) };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: vi.fn(() => "/api/openstack/RegionOne/neutron/v2.0"),
}));

import { apiFetch } from "@/lib/api";
import { serviceBase } from "@/lib/openstack/catalog";
import { resetCoalesceForTests } from "./coalesce";
import {
  addExtraRoutes,
  addRouterInterface,
  associateFloatingIp,
  createFloatingIp,
  createFloatingIpPortForwarding,
  createNetwork,
  createPort,
  createRouter,
  createSecurityGroup,
  createSecurityGroupRule,
  createSubnet,
  deleteFloatingIp,
  deleteFloatingIpPortForwarding,
  deleteNetwork,
  deletePort,
  deleteRouter,
  deleteSecurityGroup,
  deleteSecurityGroupRule,
  deleteSubnet,
  disassociateFloatingIp,
  getFloatingIp,
  getNetwork,
  getPort,
  getQosPolicy,
  getQuotaDetails,
  getRouter,
  getSecurityGroup,
  listExtensions,
  listExternalNetworks,
  listFloatingIpPortForwardings,
  listFloatingIps,
  listNetworkDhcpAgents,
  listNetworks,
  listPorts,
  listQosPolicies,
  listRouters,
  listSecurityGroups,
  listSubnets,
  removeExtraRoutes,
  removeRouterInterface,
  replaceFloatingIpTags,
  replaceNetworkTags,
  replacePortTags,
  replaceRouterTags,
  updateFloatingIp,
  updateFloatingIpPortForwarding,
  updateNetwork,
  updatePort,
  updateRouter,
  updateSecurityGroup,
  updateSubnet,
} from "./neutron";

const mockApiFetch = vi.mocked(apiFetch);
const mockServiceBase = vi.mocked(serviceBase);
const BASE = "/api/openstack/RegionOne/neutron/v2.0";

const NET_ID = "6f1c2d3e-0a1b-4c5d-8e9f-a0b1c2d3e4f5";
const SUBNET_ID = "7a2b3c4d-1e2f-4a3b-9c4d-b1c2d3e4f5a6";
const PORT_ID = "8b3c4d5e-2f3a-4b4c-8d5e-c2d3e4f5a6b7";
const SG_ID = "9c4d5e6f-3a4b-4c5d-9e6f-d3e4f5a6b7c8";
const RULE_ID = "0d5e6f7a-4b5c-4d6e-8f7a-e4f5a6b7c8d9";
const FIP_ID = "1e6f7a8b-5c6d-4e7f-9a8b-f5a6b7c8d9e0";
const PF_ID = "2f7a8b9c-6d7e-4f8a-8b9c-a6b7c8d9e0f1";
const ROUTER_ID = "3a8b9c0d-7e8f-4a9b-9c0d-b7c8d9e0f1a2";
const QOS_ID = "4b9c0d1e-8f9a-4b0c-8d1e-c8d9e0f1a2b3";
const PROJECT_ID = "5c0d1e2f9a0b4c1d9e2fd9e0f1a2b3c4";
const EXT_NET_ID = "ac1d2e3f-0b1c-4d2e-9f3a-e0f1a2b3c4d5";

beforeEach(() => {
  mockApiFetch.mockReset();
  mockApiFetch.mockResolvedValue({});
  mockServiceBase.mockClear();
  resetCoalesceForTests();
});

/** The `[path, options]` of the n-th apiFetch call. */
function call(n = 0): [string, RequestInit | undefined] {
  const args = mockApiFetch.mock.calls[n] as unknown as [string, RequestInit?];
  return [args[0], args[1]];
}

/** The JSON body of the n-th apiFetch call, parsed back. */
function body(n = 0): unknown {
  const [, opts] = call(n);
  return JSON.parse(String(opts?.body));
}

/** Asserts a bare GET: exactly one call, path only, no options argument. */
function expectGet(path: string) {
  expect(mockApiFetch).toHaveBeenCalledTimes(1);
  expect(mockApiFetch.mock.calls[0]).toEqual([path]);
}

/** Asserts a write: exactly one call, the path, and only `method` + `body`. */
function expectWrite(path: string, method: string, expectedBody: unknown) {
  expect(mockApiFetch).toHaveBeenCalledTimes(1);
  const [p, opts] = call();
  expect(p).toBe(path);
  expect(Object.keys(opts ?? {}).sort()).toEqual(["body", "method"]);
  expect(opts?.method).toBe(method);
  expect(typeof opts?.body).toBe("string");
  expect(body()).toEqual(expectedBody);
}

/** Asserts a DELETE: exactly one call, the path, and only `method`. */
function expectDelete(path: string) {
  expect(mockApiFetch).toHaveBeenCalledTimes(1);
  expect(mockApiFetch.mock.calls[0]).toEqual([path, { method: "DELETE" }]);
}

describe("serviceBase", () => {
  it("every request resolves its base from the `neutron` catalog entry", async () => {
    await getNetwork(NET_ID);
    expect(mockServiceBase).toHaveBeenCalledWith("neutron");
  });
});

// ---------------------------------------------------------------------------
// Quotas
// ---------------------------------------------------------------------------

describe("getQuotaDetails", () => {
  it("GETs /quotas/{project}/details.json", async () => {
    await getQuotaDetails(PROJECT_ID);
    expectGet(`${BASE}/quotas/${PROJECT_ID}/details.json`);
  });

  it("URI-encodes the project id", async () => {
    await getQuotaDetails("a/b c");
    expectGet(`${BASE}/quotas/a%2Fb%20c/details.json`);
  });
});

// ---------------------------------------------------------------------------
// Networks
// ---------------------------------------------------------------------------

describe("listNetworks", () => {
  it("GETs /networks with no query string when called without params", async () => {
    await listNetworks();
    expectGet(`${BASE}/networks`);
  });

  it("appends params as a URLSearchParams query in insertion order", async () => {
    await listNetworks({ shared: "false", name: "net a", "router:external": "true" });
    expectGet(`${BASE}/networks?shared=false&name=net+a&router%3Aexternal=true`);
  });

  it("GETs /networks? with a bare `?` when params is an empty object", async () => {
    await listNetworks({});
    expectGet(`${BASE}/networks?`);
  });

  it("issues ONE request for two identical in-flight reads", async () => {
    await Promise.all([listNetworks(), listNetworks()]);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });

  it("issues separate requests for in-flight reads with different queries", async () => {
    await Promise.all([listNetworks(), listNetworks({ "router:external": "true" })]);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    expect(mockApiFetch.mock.calls.map((c) => c[0])).toEqual([
      `${BASE}/networks`,
      `${BASE}/networks?router%3Aexternal=true`,
    ]);
  });

  it("issues a fresh request once the earlier read has settled", async () => {
    await listNetworks();
    await listNetworks();
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });
});

describe("getNetwork", () => {
  it("GETs /networks/{id}", async () => {
    await getNetwork(NET_ID);
    expectGet(`${BASE}/networks/${NET_ID}`);
  });

  it("URI-encodes the id", async () => {
    await getNetwork("x/y");
    expectGet(`${BASE}/networks/x%2Fy`);
  });
});

describe("listNetworkDhcpAgents", () => {
  it("GETs /networks/{id}/dhcp-agents", async () => {
    await listNetworkDhcpAgents(NET_ID);
    expectGet(`${BASE}/networks/${NET_ID}/dhcp-agents`);
  });
});

describe("updateNetwork", () => {
  it("PUTs only the given fields under `network`", async () => {
    await updateNetwork(NET_ID, { name: "renamed", admin_state_up: false });
    expectWrite(`${BASE}/networks/${NET_ID}`, "PUT", {
      network: { name: "renamed", admin_state_up: false },
    });
  });

  it("PUTs every mutable field verbatim, the colon key included", async () => {
    await updateNetwork(NET_ID, {
      name: "n",
      description: null,
      admin_state_up: true,
      mtu: 1450,
      port_security_enabled: false,
      shared: true,
      "router:external": true,
    });
    expectWrite(`${BASE}/networks/${NET_ID}`, "PUT", {
      network: {
        name: "n",
        description: null,
        admin_state_up: true,
        mtu: 1450,
        port_security_enabled: false,
        shared: true,
        "router:external": true,
      },
    });
  });

  it("drops keys whose value is undefined and PUTs an empty `network` for an empty patch", async () => {
    await updateNetwork(NET_ID, { name: undefined });
    expectWrite(`${BASE}/networks/${NET_ID}`, "PUT", { network: {} });
  });
});

describe("replaceNetworkTags", () => {
  it("PUTs the full tag list to /networks/{id}/tags", async () => {
    await replaceNetworkTags(NET_ID, ["env:prod", "team:core"]);
    expectWrite(`${BASE}/networks/${NET_ID}/tags`, "PUT", { tags: ["env:prod", "team:core"] });
  });

  it("PUTs an empty list to clear every tag", async () => {
    await replaceNetworkTags(NET_ID, []);
    expectWrite(`${BASE}/networks/${NET_ID}/tags`, "PUT", { tags: [] });
  });
});

describe("createNetwork", () => {
  it("POSTs a name-only body under `network`", async () => {
    await createNetwork({ name: "net-a" });
    expectWrite(`${BASE}/networks`, "POST", { network: { name: "net-a" } });
  });

  it("POSTs every field verbatim, the admin colon keys included", async () => {
    await createNetwork({
      name: "net-a",
      admin_state_up: true,
      port_security_enabled: true,
      description: "d",
      mtu: 9000,
      availability_zone_hints: ["az-1", "az-2"],
      shared: false,
      "router:external": false,
      "provider:network_type": "vxlan",
    });
    expectWrite(`${BASE}/networks`, "POST", {
      network: {
        name: "net-a",
        admin_state_up: true,
        port_security_enabled: true,
        description: "d",
        mtu: 9000,
        availability_zone_hints: ["az-1", "az-2"],
        shared: false,
        "router:external": false,
        "provider:network_type": "vxlan",
      },
    });
  });
});

describe("deleteNetwork", () => {
  it("DELETEs /networks/{id} and resolves to undefined", async () => {
    await expect(deleteNetwork(NET_ID)).resolves.toBeUndefined();
    expectDelete(`${BASE}/networks/${NET_ID}`);
  });
});

// ---------------------------------------------------------------------------
// Subnets
// ---------------------------------------------------------------------------

describe("createSubnet", () => {
  it("POSTs the required fields only under `subnet`", async () => {
    await createSubnet({ network_id: NET_ID, ip_version: 4, cidr: "10.0.4.0/24" });
    expectWrite(`${BASE}/subnets`, "POST", {
      subnet: { network_id: NET_ID, ip_version: 4, cidr: "10.0.4.0/24" },
    });
  });

  it("POSTs `gateway_ip: null` (no gateway) and every optional field verbatim", async () => {
    await createSubnet({
      network_id: NET_ID,
      ip_version: 6,
      cidr: "fd00::/64",
      name: "v6",
      gateway_ip: null,
      enable_dhcp: true,
      dns_nameservers: ["fd00::53"],
      allocation_pools: [{ start: "fd00::10", end: "fd00::ff" }],
      host_routes: [{ destination: "fd01::/64", nexthop: "fd00::1" }],
      ipv6_address_mode: "slaac",
      ipv6_ra_mode: "slaac",
    });
    expectWrite(`${BASE}/subnets`, "POST", {
      subnet: {
        network_id: NET_ID,
        ip_version: 6,
        cidr: "fd00::/64",
        name: "v6",
        gateway_ip: null,
        enable_dhcp: true,
        dns_nameservers: ["fd00::53"],
        allocation_pools: [{ start: "fd00::10", end: "fd00::ff" }],
        host_routes: [{ destination: "fd01::/64", nexthop: "fd00::1" }],
        ipv6_address_mode: "slaac",
        ipv6_ra_mode: "slaac",
      },
    });
  });
});

describe("updateSubnet", () => {
  it("PUTs only the given fields under `subnet`", async () => {
    await updateSubnet(SUBNET_ID, { name: "s2", enable_dhcp: false });
    expectWrite(`${BASE}/subnets/${SUBNET_ID}`, "PUT", {
      subnet: { name: "s2", enable_dhcp: false },
    });
  });

  it("PUTs `gateway_ip: null`, empty lists and replacement pools/routes verbatim", async () => {
    await updateSubnet(SUBNET_ID, {
      gateway_ip: null,
      dns_nameservers: [],
      allocation_pools: [{ start: "10.0.4.10", end: "10.0.4.200" }],
      host_routes: [],
    });
    expectWrite(`${BASE}/subnets/${SUBNET_ID}`, "PUT", {
      subnet: {
        gateway_ip: null,
        dns_nameservers: [],
        allocation_pools: [{ start: "10.0.4.10", end: "10.0.4.200" }],
        host_routes: [],
      },
    });
  });
});

describe("deleteSubnet", () => {
  it("DELETEs /subnets/{id} and resolves to undefined", async () => {
    await expect(deleteSubnet(SUBNET_ID)).resolves.toBeUndefined();
    expectDelete(`${BASE}/subnets/${SUBNET_ID}`);
  });
});

describe("listSubnets", () => {
  it("GETs /subnets with no query string when called without params", async () => {
    await listSubnets();
    expectGet(`${BASE}/subnets`);
  });

  it("appends params as a query string", async () => {
    await listSubnets({ network_id: NET_ID, ip_version: "4" });
    expectGet(`${BASE}/subnets?network_id=${NET_ID}&ip_version=4`);
  });

  it("GETs /subnets? with a bare `?` when params is an empty object", async () => {
    await listSubnets({});
    expectGet(`${BASE}/subnets?`);
  });

  it("does not coalesce: two in-flight identical reads issue two requests", async () => {
    await Promise.all([listSubnets(), listSubnets()]);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// Security groups
// ---------------------------------------------------------------------------

describe("listSecurityGroups", () => {
  it("GETs /security-groups with no query string", async () => {
    await listSecurityGroups();
    expectGet(`${BASE}/security-groups`);
  });
});

describe("getSecurityGroup", () => {
  it("GETs /security-groups/{id}", async () => {
    await getSecurityGroup(SG_ID);
    expectGet(`${BASE}/security-groups/${SG_ID}`);
  });
});

describe("createSecurityGroup", () => {
  it("POSTs name + description under `security_group`, never `stateful`", async () => {
    await createSecurityGroup({ name: "web", description: "HTTP in" });
    expectWrite(`${BASE}/security-groups`, "POST", {
      security_group: { name: "web", description: "HTTP in" },
    });
  });

  it("POSTs a name-only body when no description is given", async () => {
    await createSecurityGroup({ name: "web" });
    expectWrite(`${BASE}/security-groups`, "POST", { security_group: { name: "web" } });
  });
});

describe("updateSecurityGroup", () => {
  it("PUTs only the given fields under `security_group`", async () => {
    await updateSecurityGroup(SG_ID, { description: "" });
    expectWrite(`${BASE}/security-groups/${SG_ID}`, "PUT", {
      security_group: { description: "" },
    });
  });

  it("PUTs name and description together", async () => {
    await updateSecurityGroup(SG_ID, { name: "web2", description: "d" });
    expectWrite(`${BASE}/security-groups/${SG_ID}`, "PUT", {
      security_group: { name: "web2", description: "d" },
    });
  });
});

describe("deleteSecurityGroup", () => {
  it("DELETEs /security-groups/{id} and resolves to undefined", async () => {
    await expect(deleteSecurityGroup(SG_ID)).resolves.toBeUndefined();
    expectDelete(`${BASE}/security-groups/${SG_ID}`);
  });
});

describe("createSecurityGroupRule", () => {
  it("POSTs a CIDR rule under `security_group_rule` verbatim", async () => {
    await createSecurityGroupRule({
      security_group_id: SG_ID,
      direction: "ingress",
      ethertype: "IPv4",
      protocol: "tcp",
      port_range_min: 443,
      port_range_max: 443,
      remote_ip_prefix: "0.0.0.0/0",
      description: "https",
    });
    expectWrite(`${BASE}/security-group-rules`, "POST", {
      security_group_rule: {
        security_group_id: SG_ID,
        direction: "ingress",
        ethertype: "IPv4",
        protocol: "tcp",
        port_range_min: 443,
        port_range_max: 443,
        remote_ip_prefix: "0.0.0.0/0",
        description: "https",
      },
    });
  });

  it("POSTs a remote-group rule with `protocol: null` and null port bounds kept", async () => {
    await createSecurityGroupRule({
      security_group_id: SG_ID,
      direction: "egress",
      ethertype: "IPv6",
      protocol: null,
      port_range_min: null,
      port_range_max: null,
      remote_group_id: SG_ID,
    });
    expectWrite(`${BASE}/security-group-rules`, "POST", {
      security_group_rule: {
        security_group_id: SG_ID,
        direction: "egress",
        ethertype: "IPv6",
        protocol: null,
        port_range_min: null,
        port_range_max: null,
        remote_group_id: SG_ID,
      },
    });
  });

  it("POSTs an Any rule with neither remote key", async () => {
    await createSecurityGroupRule({
      security_group_id: SG_ID,
      direction: "ingress",
      ethertype: "IPv4",
    });
    expectWrite(`${BASE}/security-group-rules`, "POST", {
      security_group_rule: { security_group_id: SG_ID, direction: "ingress", ethertype: "IPv4" },
    });
  });
});

describe("deleteSecurityGroupRule", () => {
  it("DELETEs /security-group-rules/{id} and resolves to undefined", async () => {
    await expect(deleteSecurityGroupRule(RULE_ID)).resolves.toBeUndefined();
    expectDelete(`${BASE}/security-group-rules/${RULE_ID}`);
  });
});

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

describe("listPorts", () => {
  it("GETs /ports with no query string when called without params", async () => {
    await listPorts();
    expectGet(`${BASE}/ports`);
  });

  it("appends params as a query string", async () => {
    await listPorts({ device_id: "srv-1", network_id: NET_ID });
    expectGet(`${BASE}/ports?device_id=srv-1&network_id=${NET_ID}`);
  });

  it("GETs /ports? with a bare `?` when params is an empty object", async () => {
    await listPorts({});
    expectGet(`${BASE}/ports?`);
  });

  it("issues ONE request for two identical in-flight reads", async () => {
    await Promise.all([listPorts({ device_id: "srv-1" }), listPorts({ device_id: "srv-1" })]);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });

  it("issues separate requests for in-flight reads with different queries", async () => {
    await Promise.all([listPorts({ device_id: "srv-1" }), listPorts({ device_id: "srv-2" })]);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });
});

describe("createPort", () => {
  it("POSTs a network-only body under `port`", async () => {
    await createPort({ network_id: NET_ID });
    expectWrite(`${BASE}/ports`, "POST", { port: { network_id: NET_ID } });
  });

  it("POSTs a subnet-pinned fixed IP without an address", async () => {
    await createPort({ network_id: NET_ID, fixed_ips: [{ subnet_id: SUBNET_ID }] });
    expectWrite(`${BASE}/ports`, "POST", {
      port: { network_id: NET_ID, fixed_ips: [{ subnet_id: SUBNET_ID }] },
    });
  });

  it("POSTs every optional field verbatim, the colon key included", async () => {
    await createPort({
      network_id: NET_ID,
      fixed_ips: [{ subnet_id: SUBNET_ID, ip_address: "10.0.4.7" }],
      name: "p1",
      description: "d",
      admin_state_up: true,
      security_groups: [SG_ID],
      port_security_enabled: true,
      allowed_address_pairs: [{ ip_address: "10.0.4.100", mac_address: "fa:16:3e:00:00:01" }],
      "binding:vnic_type": "normal",
    });
    expectWrite(`${BASE}/ports`, "POST", {
      port: {
        network_id: NET_ID,
        fixed_ips: [{ subnet_id: SUBNET_ID, ip_address: "10.0.4.7" }],
        name: "p1",
        description: "d",
        admin_state_up: true,
        security_groups: [SG_ID],
        port_security_enabled: true,
        allowed_address_pairs: [{ ip_address: "10.0.4.100", mac_address: "fa:16:3e:00:00:01" }],
        "binding:vnic_type": "normal",
      },
    });
  });
});

describe("getPort", () => {
  it("GETs /ports/{id}", async () => {
    await getPort(PORT_ID);
    expectGet(`${BASE}/ports/${PORT_ID}`);
  });
});

describe("updatePort", () => {
  it("PUTs only the given fields under `port`", async () => {
    await updatePort(PORT_ID, { name: "p2" });
    expectWrite(`${BASE}/ports/${PORT_ID}`, "PUT", { port: { name: "p2" } });
  });

  it("PUTs empty security groups and address pairs with port security disabled", async () => {
    await updatePort(PORT_ID, {
      security_groups: [],
      allowed_address_pairs: [],
      port_security_enabled: false,
    });
    expectWrite(`${BASE}/ports/${PORT_ID}`, "PUT", {
      port: { security_groups: [], allowed_address_pairs: [], port_security_enabled: false },
    });
  });

  it("PUTs replacement fixed IPs and the vnic type verbatim", async () => {
    await updatePort(PORT_ID, {
      fixed_ips: [{ subnet_id: SUBNET_ID, ip_address: "10.0.4.9" }],
      "binding:vnic_type": "direct",
      description: "",
      admin_state_up: false,
    });
    expectWrite(`${BASE}/ports/${PORT_ID}`, "PUT", {
      port: {
        fixed_ips: [{ subnet_id: SUBNET_ID, ip_address: "10.0.4.9" }],
        "binding:vnic_type": "direct",
        description: "",
        admin_state_up: false,
      },
    });
  });
});

describe("deletePort", () => {
  it("DELETEs /ports/{id} and resolves to undefined", async () => {
    await expect(deletePort(PORT_ID)).resolves.toBeUndefined();
    expectDelete(`${BASE}/ports/${PORT_ID}`);
  });
});

describe("replacePortTags", () => {
  it("PUTs the full tag list to /ports/{id}/tags", async () => {
    await replacePortTags(PORT_ID, ["a", "b"]);
    expectWrite(`${BASE}/ports/${PORT_ID}/tags`, "PUT", { tags: ["a", "b"] });
  });
});

// ---------------------------------------------------------------------------
// Floating IPs
// ---------------------------------------------------------------------------

describe("createFloatingIp", () => {
  it("wraps the caller's fields in a `floatingip` envelope with only the network", async () => {
    await createFloatingIp({ floating_network_id: EXT_NET_ID });
    expectWrite(`${BASE}/floatingips`, "POST", {
      floatingip: { floating_network_id: EXT_NET_ID },
    });
  });

  it("POSTs port, fixed IP and subnet when given", async () => {
    await createFloatingIp({
      floating_network_id: EXT_NET_ID,
      port_id: PORT_ID,
      fixed_ip_address: "10.0.4.7",
      subnet_id: SUBNET_ID,
    });
    expectWrite(`${BASE}/floatingips`, "POST", {
      floatingip: {
        floating_network_id: EXT_NET_ID,
        port_id: PORT_ID,
        fixed_ip_address: "10.0.4.7",
        subnet_id: SUBNET_ID,
      },
    });
  });
});

describe("listFloatingIps", () => {
  it("GETs /floatingips with no query string when called without params", async () => {
    await listFloatingIps();
    expectGet(`${BASE}/floatingips`);
  });

  it("appends params as a query string", async () => {
    await listFloatingIps({ port_id: PORT_ID });
    expectGet(`${BASE}/floatingips?port_id=${PORT_ID}`);
  });

  it("GETs /floatingips? with a bare `?` when params is an empty object", async () => {
    await listFloatingIps({});
    expectGet(`${BASE}/floatingips?`);
  });

  it("does not coalesce: two in-flight identical reads issue two requests", async () => {
    await Promise.all([listFloatingIps(), listFloatingIps()]);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });
});

describe("listFloatingIpPortForwardings", () => {
  it("GETs /floatingips/{id}/port_forwardings", async () => {
    await listFloatingIpPortForwardings(FIP_ID);
    expectGet(`${BASE}/floatingips/${FIP_ID}/port_forwardings`);
  });
});

describe("createFloatingIpPortForwarding", () => {
  it("POSTs a single-port rule under `port_forwarding`", async () => {
    await createFloatingIpPortForwarding(FIP_ID, {
      protocol: "tcp",
      internal_port_id: PORT_ID,
      internal_ip_address: "10.0.4.7",
      external_port: 8080,
      internal_port: 80,
    });
    expectWrite(`${BASE}/floatingips/${FIP_ID}/port_forwardings`, "POST", {
      port_forwarding: {
        protocol: "tcp",
        internal_port_id: PORT_ID,
        internal_ip_address: "10.0.4.7",
        external_port: 8080,
        internal_port: 80,
      },
    });
  });

  it("POSTs a range rule with colon-separated ranges and a description", async () => {
    await createFloatingIpPortForwarding(FIP_ID, {
      protocol: "udp",
      internal_port_id: PORT_ID,
      internal_ip_address: "10.0.4.7",
      external_port_range: "9000:9010",
      internal_port_range: "9000:9010",
      description: "game",
    });
    expectWrite(`${BASE}/floatingips/${FIP_ID}/port_forwardings`, "POST", {
      port_forwarding: {
        protocol: "udp",
        internal_port_id: PORT_ID,
        internal_ip_address: "10.0.4.7",
        external_port_range: "9000:9010",
        internal_port_range: "9000:9010",
        description: "game",
      },
    });
  });
});

describe("updateFloatingIpPortForwarding", () => {
  it("PUTs a partial body to /floatingips/{id}/port_forwardings/{pfId}", async () => {
    await updateFloatingIpPortForwarding(FIP_ID, PF_ID, { description: "renamed" });
    expectWrite(`${BASE}/floatingips/${FIP_ID}/port_forwardings/${PF_ID}`, "PUT", {
      port_forwarding: { description: "renamed" },
    });
  });

  it("PUTs the whole socket verbatim on a re-point", async () => {
    await updateFloatingIpPortForwarding(FIP_ID, PF_ID, {
      internal_port_id: PORT_ID,
      internal_ip_address: "10.0.4.8",
      protocol: "tcp",
      internal_port: 22,
    });
    expectWrite(`${BASE}/floatingips/${FIP_ID}/port_forwardings/${PF_ID}`, "PUT", {
      port_forwarding: {
        internal_port_id: PORT_ID,
        internal_ip_address: "10.0.4.8",
        protocol: "tcp",
        internal_port: 22,
      },
    });
  });

  it("URI-encodes both ids", async () => {
    await updateFloatingIpPortForwarding("f/1", "p 1", {});
    expectWrite(`${BASE}/floatingips/f%2F1/port_forwardings/p%201`, "PUT", {
      port_forwarding: {},
    });
  });
});

describe("deleteFloatingIpPortForwarding", () => {
  it("DELETEs /floatingips/{id}/port_forwardings/{pfId} and resolves to undefined", async () => {
    await expect(deleteFloatingIpPortForwarding(FIP_ID, PF_ID)).resolves.toBeUndefined();
    expectDelete(`${BASE}/floatingips/${FIP_ID}/port_forwardings/${PF_ID}`);
  });
});

describe("getFloatingIp", () => {
  it("GETs /floatingips/{id}", async () => {
    await getFloatingIp(FIP_ID);
    expectGet(`${BASE}/floatingips/${FIP_ID}`);
  });
});

describe("associateFloatingIp", () => {
  it("PUTs `{ floatingip: { port_id } }` and nothing else", async () => {
    await associateFloatingIp(FIP_ID, PORT_ID);
    expectWrite(`${BASE}/floatingips/${FIP_ID}`, "PUT", { floatingip: { port_id: PORT_ID } });
  });
});

describe("disassociateFloatingIp", () => {
  it("PUTs `{ floatingip: { port_id: null } }` and nothing else", async () => {
    await disassociateFloatingIp(FIP_ID);
    expectWrite(`${BASE}/floatingips/${FIP_ID}`, "PUT", { floatingip: { port_id: null } });
  });
});

describe("updateFloatingIp", () => {
  it("PUTs only the description under `floatingip`", async () => {
    await updateFloatingIp(FIP_ID, { description: "edge" });
    expectWrite(`${BASE}/floatingips/${FIP_ID}`, "PUT", { floatingip: { description: "edge" } });
  });

  it("PUTs `qos_policy_id: null` to clear the policy", async () => {
    await updateFloatingIp(FIP_ID, { qos_policy_id: null });
    expectWrite(`${BASE}/floatingips/${FIP_ID}`, "PUT", { floatingip: { qos_policy_id: null } });
  });

  it("PUTs a policy id together with the description", async () => {
    await updateFloatingIp(FIP_ID, { description: "", qos_policy_id: QOS_ID });
    expectWrite(`${BASE}/floatingips/${FIP_ID}`, "PUT", {
      floatingip: { description: "", qos_policy_id: QOS_ID },
    });
  });

  it("omits an undefined `qos_policy_id` entirely (leave unchanged)", async () => {
    await updateFloatingIp(FIP_ID, { description: "edge", qos_policy_id: undefined });
    expectWrite(`${BASE}/floatingips/${FIP_ID}`, "PUT", { floatingip: { description: "edge" } });
  });
});

describe("replaceFloatingIpTags", () => {
  it("PUTs the full tag list to /floatingips/{id}/tags", async () => {
    await replaceFloatingIpTags(FIP_ID, ["edge"]);
    expectWrite(`${BASE}/floatingips/${FIP_ID}/tags`, "PUT", { tags: ["edge"] });
  });
});

describe("deleteFloatingIp", () => {
  it("DELETEs /floatingips/{id} and resolves to undefined", async () => {
    await expect(deleteFloatingIp(FIP_ID)).resolves.toBeUndefined();
    expectDelete(`${BASE}/floatingips/${FIP_ID}`);
  });
});

// ---------------------------------------------------------------------------
// Extensions and QoS
// ---------------------------------------------------------------------------

describe("listExtensions", () => {
  it("GETs /extensions", async () => {
    await listExtensions();
    expectGet(`${BASE}/extensions`);
  });
});

describe("listQosPolicies", () => {
  it("GETs /qos/policies", async () => {
    await listQosPolicies();
    expectGet(`${BASE}/qos/policies`);
  });
});

describe("getQosPolicy", () => {
  it("GETs /qos/policies/{id}", async () => {
    await getQosPolicy(QOS_ID);
    expectGet(`${BASE}/qos/policies/${QOS_ID}`);
  });
});

// ---------------------------------------------------------------------------
// Routers
// ---------------------------------------------------------------------------

describe("listRouters", () => {
  it("GETs /routers with no query string when called without params", async () => {
    await listRouters();
    expectGet(`${BASE}/routers`);
  });

  it("appends params as a query string", async () => {
    await listRouters({ project_id: PROJECT_ID });
    expectGet(`${BASE}/routers?project_id=${PROJECT_ID}`);
  });

  it("GETs /routers? with a bare `?` when params is an empty object", async () => {
    await listRouters({});
    expectGet(`${BASE}/routers?`);
  });

  it("issues ONE request for two identical in-flight reads", async () => {
    await Promise.all([listRouters(), listRouters()]);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });
});

describe("getRouter", () => {
  it("GETs /routers/{id}", async () => {
    await getRouter(ROUTER_ID);
    expectGet(`${BASE}/routers/${ROUTER_ID}`);
  });
});

describe("createRouter", () => {
  it("POSTs a name-only body under `router` with no gateway key", async () => {
    await createRouter({ name: "r1" });
    expectWrite(`${BASE}/routers`, "POST", { router: { name: "r1" } });
  });

  it("POSTs the gateway and admin-only fields verbatim when given", async () => {
    await createRouter({
      name: "r1",
      admin_state_up: true,
      description: "d",
      external_gateway_info: {
        network_id: EXT_NET_ID,
        enable_snat: true,
        external_fixed_ips: [{ subnet_id: SUBNET_ID, ip_address: "203.0.113.5" }],
      },
      distributed: false,
      ha: true,
      flavor_id: "flv-1",
    });
    expectWrite(`${BASE}/routers`, "POST", {
      router: {
        name: "r1",
        admin_state_up: true,
        description: "d",
        external_gateway_info: {
          network_id: EXT_NET_ID,
          enable_snat: true,
          external_fixed_ips: [{ subnet_id: SUBNET_ID, ip_address: "203.0.113.5" }],
        },
        distributed: false,
        ha: true,
        flavor_id: "flv-1",
      },
    });
  });
});

describe("updateRouter", () => {
  it("PUTs only the given fields under `router`", async () => {
    await updateRouter(ROUTER_ID, { name: "r2", admin_state_up: false });
    expectWrite(`${BASE}/routers/${ROUTER_ID}`, "PUT", {
      router: { name: "r2", admin_state_up: false },
    });
  });

  it("PUTs `external_gateway_info: null` to clear the gateway", async () => {
    await updateRouter(ROUTER_ID, { external_gateway_info: null });
    expectWrite(`${BASE}/routers/${ROUTER_ID}`, "PUT", {
      router: { external_gateway_info: null },
    });
  });

  it("PUTs a gateway object to set it, and `description: null` verbatim", async () => {
    await updateRouter(ROUTER_ID, {
      description: null,
      external_gateway_info: { network_id: EXT_NET_ID, enable_snat: false },
    });
    expectWrite(`${BASE}/routers/${ROUTER_ID}`, "PUT", {
      router: {
        description: null,
        external_gateway_info: { network_id: EXT_NET_ID, enable_snat: false },
      },
    });
  });
});

describe("replaceRouterTags", () => {
  it("PUTs the full tag list to /routers/{id}/tags", async () => {
    await replaceRouterTags(ROUTER_ID, ["core"]);
    expectWrite(`${BASE}/routers/${ROUTER_ID}/tags`, "PUT", { tags: ["core"] });
  });
});

describe("addRouterInterface", () => {
  it("PUTs a bare `{ subnet_id }` body (no envelope) to add_router_interface", async () => {
    await addRouterInterface(ROUTER_ID, { subnet_id: SUBNET_ID });
    expectWrite(`${BASE}/routers/${ROUTER_ID}/add_router_interface`, "PUT", {
      subnet_id: SUBNET_ID,
    });
  });

  it("PUTs a bare `{ port_id }` body when attaching by port", async () => {
    await addRouterInterface(ROUTER_ID, { port_id: PORT_ID });
    expectWrite(`${BASE}/routers/${ROUTER_ID}/add_router_interface`, "PUT", {
      port_id: PORT_ID,
    });
  });
});

describe("removeRouterInterface", () => {
  it("PUTs a bare `{ subnet_id }` body (no envelope) to remove_router_interface", async () => {
    await removeRouterInterface(ROUTER_ID, { subnet_id: SUBNET_ID });
    expectWrite(`${BASE}/routers/${ROUTER_ID}/remove_router_interface`, "PUT", {
      subnet_id: SUBNET_ID,
    });
  });

  it("PUTs a bare `{ port_id }` body when detaching by port", async () => {
    await removeRouterInterface(ROUTER_ID, { port_id: PORT_ID });
    expectWrite(`${BASE}/routers/${ROUTER_ID}/remove_router_interface`, "PUT", {
      port_id: PORT_ID,
    });
  });
});

describe("addExtraRoutes", () => {
  it("PUTs `{ router: { routes } }` to add_extraroutes", async () => {
    const routes = [{ destination: "192.168.10.0/24", nexthop: "10.0.4.254" }];
    await addExtraRoutes(ROUTER_ID, routes);
    expectWrite(`${BASE}/routers/${ROUTER_ID}/add_extraroutes`, "PUT", { router: { routes } });
  });
});

describe("removeExtraRoutes", () => {
  it("PUTs `{ router: { routes } }` to remove_extraroutes", async () => {
    const routes = [
      { destination: "192.168.10.0/24", nexthop: "10.0.4.254" },
      { destination: "192.168.11.0/24", nexthop: "10.0.4.253" },
    ];
    await removeExtraRoutes(ROUTER_ID, routes);
    expectWrite(`${BASE}/routers/${ROUTER_ID}/remove_extraroutes`, "PUT", {
      router: { routes },
    });
  });
});

describe("deleteRouter", () => {
  it("DELETEs /routers/{id} and resolves to undefined", async () => {
    await expect(deleteRouter(ROUTER_ID)).resolves.toBeUndefined();
    expectDelete(`${BASE}/routers/${ROUTER_ID}`);
  });
});

describe("listExternalNetworks", () => {
  it("GETs /networks?router%3Aexternal=true", async () => {
    await listExternalNetworks();
    expectGet(`${BASE}/networks?router%3Aexternal=true`);
  });

  it("joins an in-flight `listNetworks({ router:external: true })` read", async () => {
    await Promise.all([listExternalNetworks(), listNetworks({ "router:external": "true" })]);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });
});
