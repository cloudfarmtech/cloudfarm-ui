/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import { assembleLoadBalancerDetailView, resolveMemberInstanceId, type DetailReads } from "./load-balancers-detail-view";
import type * as octavia from "@/lib/openstack/octavia";
import type { Port, FloatingIp } from "@/lib/openstack/neutron";

function baseLb(overrides: Partial<octavia.LoadBalancer> = {}): octavia.LoadBalancer {
  return {
    id: "lb-1",
    name: "lb-prod-web",
    description: "Primary ingress",
    operating_status: "ONLINE",
    provisioning_status: "ACTIVE",
    vip_address: "10.0.4.40",
    vip_subnet_id: "subnet-1",
    vip_network_id: "net-1",
    vip_port_id: "port-1",
    vip_sg_ids: ["sg-web", "sg-health"],
    provider: "amphora",
    admin_state_up: true,
    availability_zone: "fra1-a",
    flavor_id: "flavor-1",
    tags: ["production"],
    project_id: "proj-1",
    created_at: "2025-01-15T09:30:00Z",
    updated_at: "2025-01-16T10:00:00Z",
    listeners: [{ id: "ls-1" }],
    pools: [{ id: "pl-1" }],
    ...overrides,
  };
}

function fullReads(overrides: Partial<DetailReads> = {}): DetailReads {
  return {
    lb: baseLb(),
    statusTree: {
      id: "lb-1",
      operating_status: "ONLINE",
      provisioning_status: "ACTIVE",
      listeners: [
        {
          id: "ls-1",
          name: "https-listener",
          operating_status: "ONLINE",
          provisioning_status: "ACTIVE",
          pools: [
            {
              id: "pl-1",
              name: "web-pool",
              operating_status: "ONLINE",
              provisioning_status: "ACTIVE",
              members: [
                { id: "m-1", name: "web-01", operating_status: "ONLINE", provisioning_status: "ACTIVE" },
              ],
              health_monitor: { id: "hm-1", name: "hm-http", type: "HTTP", provisioning_status: "ACTIVE" },
            },
          ],
          l7policies: [
            { id: "l7-1", name: "to-api-pool", provisioning_status: "ACTIVE" },
          ],
        },
      ],
    },
    stats: { bytes_in: 100, bytes_out: 200, active_connections: 3, total_connections: 40, request_errors: 0 },
    listeners: [
      { id: "ls-1", name: "https-listener", protocol: "HTTPS", protocol_port: 443, default_pool_id: "pl-1", connection_limit: 2000 },
    ],
    pools: [
      { id: "pl-1", name: "web-pool", protocol: "HTTP", lb_algorithm: "ROUND_ROBIN", members: [{ id: "m-1" }], healthmonitor_id: "hm-1" },
    ],
    membersByPool: { "pl-1": [{ id: "m-1", name: "web-01", address: "10.0.4.11", protocol_port: 8080, weight: 1, backup: false }] },
    healthMonitors: [{ id: "hm-1", name: "hm-http", type: "HTTP", delay: 5, timeout: 3, max_retries: 3 }],
    l7PoliciesByListener: { "ls-1": [{ id: "l7-1", name: "to-api-pool", action: "REDIRECT_TO_POOL", position: 1, redirect_pool_id: "pl-1", rules: [{ id: "r-1" }, { id: "r-2" }] }] },
    l7RulesByPolicy: {
      "l7-1": [
        { id: "r-1", type: "PATH", compare_type: "STARTS_WITH", value: "/api", key: null, invert: false, admin_state_up: true, provisioning_status: "ACTIVE", operating_status: "ONLINE" },
        { id: "r-2", type: "HEADER", compare_type: "EQUAL_TO", value: "canary", key: "X-Env", invert: true, admin_state_up: true, provisioning_status: "ACTIVE", operating_status: "ONLINE" },
      ],
    },
    floatingIp: { id: "fip-1", floating_ip_address: "203.0.113.50", floating_network_id: "net-1", port_id: "port-1", fixed_ip_address: "10.0.4.40", status: "ACTIVE" },
    vipSubnetName: "web-vip-subnet",
    vipNetworkName: "web-vip-net",
    ports: [],
    allFloatingIps: [],
    subnets: [],
    ...overrides,
  };
}

describe("assembleLoadBalancerDetailView", () => {
  it("composes the root fields, including the FIP (root-level, not per-listener)", () => {
    const view = assembleLoadBalancerDetailView(fullReads());
    expect(view.id).toBe("lb-1");
    expect(view.name).toBe("lb-prod-web");
    expect(view.provider).toBe("amphora");
    expect(view.vipAddress).toBe("10.0.4.40");
    expect(view.vipSubnetName).toBe("web-vip-subnet");
    expect(view.floatingIp).toBe("203.0.113.50");
    expect(view.tags).toEqual(["production"]);
    expect(view.operatingStatus).toBe("ONLINE");
    expect(view.provisioningStatus).toBe("ACTIVE");
  });

  /* ---- the VIP's Neutron identities ------------------------------------ */

  it("routes VIP Network and VIP Port by id, labelled with their resolved names", () => {
    const view = assembleLoadBalancerDetailView(
      fullReads({
        ports: [
          { id: "port-1", name: "octavia-lb-vrrp-web", network_id: "net-1", device_owner: "Octavia", device_id: "", fixed_ips: [], status: "ACTIVE", admin_state_up: true, security_groups: [], mac_address: "fa:16:3e:00:00:01" } as unknown as Port,
        ],
      }),
    );
    expect(view.vipNetworkId).toBe("net-1");
    expect(view.vipNetworkName).toBe("web-vip-net");
    expect(view.vipPortId).toBe("port-1");
    expect(view.vipPortName).toBe("octavia-lb-vrrp-web");
  });

  it("falls back to the raw id when a name did not resolve — never a fabricated one", () => {
    // The network read degraded, and the VIP port is not in the project-visible
    // list (an admin-owned port). Both must stay honest rather than
    // reconstructing Octavia's `octavia-lb-<id>` convention from a pattern.
    const view = assembleLoadBalancerDetailView(fullReads({ vipNetworkName: null, ports: [] }));
    expect(view.vipNetworkName).toBe("net-1");
    expect(view.vipPortName).toBe("port-1");
  });

  it("leaves both blank when the load balancer carries no VIP network/port id at all", () => {
    const view = assembleLoadBalancerDetailView(
      fullReads({ lb: baseLb({ vip_network_id: undefined, vip_port_id: undefined }), vipNetworkName: null }),
    );
    expect(view.vipNetworkId).toBe("");
    expect(view.vipNetworkName).toBe("");
    expect(view.vipPortId).toBe("");
    expect(view.vipPortName).toBe("");
  });

  it("carries vip_sg_ids through verbatim, in order", () => {
    expect(assembleLoadBalancerDetailView(fullReads()).vipSgIds).toEqual(["sg-web", "sg-health"]);
  });

  it("an absent vip_sg_ids key becomes an empty list, not undefined — OVN and any pre-2.29 answer take this path", () => {
    const view = assembleLoadBalancerDetailView(fullReads({ lb: baseLb({ vip_sg_ids: undefined }) }));
    expect(view.vipSgIds).toEqual([]);
  });

  it("nests the tree: listener -> pool -> member, enriched with full attributes", () => {
    const view = assembleLoadBalancerDetailView(fullReads());
    const ls = view.listeners[0];
    expect(ls.name).toBe("https-listener");
    expect(ls.protocol).toBe("HTTPS");
    expect(ls.port).toBe(443);
    const pl = ls.pools[0];
    expect(pl.name).toBe("web-pool");
    expect(pl.algorithm).toBe("ROUND_ROBIN");
    const m = pl.members[0];
    expect(m.address).toBe("10.0.4.11");
    expect(m.port).toBe(8080);
    expect(m.operatingStatus).toBe("ONLINE");
  });

  it("health monitor and l7 policy carry ONLY provisioningStatus (no operating_status field on the type)", () => {
    const view = assembleLoadBalancerDetailView(fullReads());
    const hm = view.listeners[0].pools[0].healthMonitor;
    expect(hm).not.toBeNull();
    expect(hm?.provisioningStatus).toBe("ACTIVE");
    expect(Object.keys(hm ?? {})).not.toContain("operatingStatus");

    const pol = view.listeners[0].l7policies[0];
    expect(pol.provisioningStatus).toBe("ACTIVE");
    expect(Object.keys(pol)).not.toContain("operatingStatus");
    expect(pol.rules).toHaveLength(2);
  });

  it("assembles L7 rules with the dual operating/provisioning chip pair, unlike the policy itself", () => {
    const view = assembleLoadBalancerDetailView(fullReads());
    const rules = view.listeners[0].l7policies[0].rules;
    expect(rules[0]).toMatchObject({
      id: "r-1",
      type: "PATH",
      compareType: "STARTS_WITH",
      value: "/api",
      key: null,
      invert: false,
      adminStateUp: true,
      operatingStatus: "ONLINE",
      provisioningStatus: "ACTIVE",
    });
    expect(rules[1]).toMatchObject({ key: "X-Env", invert: true });
  });

  it("a disabled rule reports operatingStatus OFFLINE regardless of what the API's own field says", () => {
    const reads = fullReads({
      l7RulesByPolicy: {
        "l7-1": [
          { id: "r-1", type: "PATH", compare_type: "STARTS_WITH", value: "/api", key: null, invert: false, admin_state_up: false, provisioning_status: "ACTIVE", operating_status: "ONLINE" },
        ],
      },
    });
    const view = assembleLoadBalancerDetailView(reads);
    expect(view.listeners[0].l7policies[0].rules[0].operatingStatus).toBe("OFFLINE");
  });

  it("carries redirect_http_code through to redirectHttpCode on the assembled l7 policy", () => {
    const reads = fullReads({
      l7PoliciesByListener: {
        "ls-1": [
          {
            id: "l7-1",
            name: "to-external",
            action: "REDIRECT_TO_URL",
            position: 1,
            redirect_url: "https://example.com",
            redirect_http_code: 301,
            rules: [],
          },
        ],
      },
    });
    const view = assembleLoadBalancerDetailView(reads);
    expect(view.listeners[0].l7policies[0].redirectHttpCode).toBe(301);
  });

  /* The Octavia status tree can omit the `l7policies` key under a listener.
     Building the list from the tree would then render "No L7 policies" over an
     ACTIVE policy: it could not be seen, edited or deleted, and `Add rule` lives
     on the policy row, so no rule could be created at all. The flat
     `?listener_id=` read carries every policy, so that is the source of truth;
     the tree only enriches. */
  it("lists policies the status tree omits entirely — the flat read is the source", () => {
    const reads = fullReads({
      statusTree: {
        id: "lb-1",
        operating_status: "ONLINE",
        provisioning_status: "ACTIVE",
        listeners: [
          {
            id: "ls-1",
            name: "https-listener",
            operating_status: "ONLINE",
            provisioning_status: "ACTIVE",
            pools: [],
            // no `l7policies` key at all — a shape the status tree can have
          },
        ],
      },
      l7PoliciesByListener: {
        "ls-1": [
          {
            id: "l7-1",
            name: "to-external",
            action: "REDIRECT_TO_URL",
            position: 1,
            redirect_url: "https://example.com",
            redirect_http_code: 302,
            provisioning_status: "ACTIVE",
            rules: [],
          },
        ],
      },
      l7RulesByPolicy: {},
    });
    const view = assembleLoadBalancerDetailView(reads);
    expect(view.listeners[0].l7policies).toHaveLength(1);
    expect(view.listeners[0].l7policies[0]).toMatchObject({
      id: "l7-1",
      name: "to-external",
      action: "REDIRECT_TO_URL",
      provisioningStatus: "ACTIVE",
    });
  });

  it("still orders by position when the tree omits the policies", () => {
    const reads = fullReads({
      statusTree: {
        id: "lb-1",
        operating_status: "ONLINE",
        provisioning_status: "ACTIVE",
        listeners: [
          { id: "ls-1", name: "https-listener", operating_status: "ONLINE", provisioning_status: "ACTIVE", pools: [] },
        ],
      },
      l7PoliciesByListener: {
        "ls-1": [
          { id: "l7-b", name: "second", action: "REJECT", position: 2, provisioning_status: "ACTIVE", rules: [] },
          { id: "l7-a", name: "first", action: "REJECT", position: 1, provisioning_status: "ACTIVE", rules: [] },
        ],
      },
      l7RulesByPolicy: {},
    });
    const view = assembleLoadBalancerDetailView(reads);
    expect(view.listeners[0].l7policies.map((p) => p.name)).toEqual(["first", "second"]);
  });

  it("prefers the status tree's provisioning status when it does carry the policy", () => {
    const reads = fullReads({
      l7PoliciesByListener: {
        "ls-1": [
          { id: "l7-1", name: "to-api-pool", action: "REDIRECT_TO_POOL", position: 1, redirect_pool_id: "pl-1", provisioning_status: "ACTIVE", rules: [] },
        ],
      },
      l7RulesByPolicy: {},
    });
    // the shared fixture's tree carries l7-1 as ACTIVE
    const view = assembleLoadBalancerDetailView(reads);
    expect(view.listeners[0].l7policies[0].provisioningStatus).toBe("ACTIVE");
  });

  it("falls back to the status-tree id when a node's name is blank, and to the raw vip_subnet_id when the subnet read didn't resolve", () => {
    const reads = fullReads({
      vipSubnetName: null,
      statusTree: {
        id: "lb-1",
        operating_status: "ONLINE",
        provisioning_status: "ACTIVE",
        listeners: [
          {
            id: "ls-1",
            operating_status: "ONLINE",
            provisioning_status: "ACTIVE",
            pools: [],
            l7policies: [],
          },
        ],
      },
      listeners: [],
    });
    const view = assembleLoadBalancerDetailView(reads);
    expect(view.listeners[0].name).toBe("ls-1");
    expect(view.vipSubnetName).toBe("subnet-1");
  });

  it("tolerates empty/rejected sub-reads — the tree still renders from statusTree alone", () => {
    const view = assembleLoadBalancerDetailView(
      fullReads({
        listeners: [],
        pools: [],
        membersByPool: {},
        healthMonitors: [],
        l7PoliciesByListener: {},
        floatingIp: null,
        vipSubnetName: null,
      }),
    );
    expect(view.listeners[0].protocol).toBe("");
    expect(view.listeners[0].pools[0].algorithm).toBe("");
    expect(view.listeners[0].pools[0].members[0].address).toBe("");
    expect(view.floatingIp).toBeNull();
  });

  /* `DELETE /listeners/{id}` detaches the listener's default pool — Octavia
     keeps the pool and its members alive with an empty `listeners` array. A
     screen that nests pools under listeners would show neither, so they could not
     be inspected, edited or deleted. A pool created with only `loadbalancer_id` —
     the shared pool an L7 redirect needs — starts in exactly the same state. */
  it("keeps a pool that no listener routes to, and marks it unattached", () => {
    const reads = fullReads({
      pools: [
        { id: "pl-1", name: "web-pool", protocol: "HTTP", lb_algorithm: "ROUND_ROBIN", members: [{ id: "m-1" }], healthmonitor_id: "hm-1", listeners: [{ id: "ls-1" }] },
        { id: "pl-orphan", name: "api-pool", protocol: "HTTP", lb_algorithm: "LEAST_CONNECTIONS", members: [], listeners: [], provisioning_status: "ACTIVE", operating_status: "ONLINE" },
      ],
    });
    const view = assembleLoadBalancerDetailView(reads);
    expect(view.pools.map((p) => p.id).sort()).toEqual(["pl-1", "pl-orphan"]);
    expect(view.unattachedPools.map((p) => p.id)).toEqual(["pl-orphan"]);
    expect(view.unattachedPools[0]).toMatchObject({
      name: "api-pool",
      algorithm: "LEAST_CONNECTIONS",
    });
  });

  it("treats a pool with listeners as attached, so it is not listed twice", () => {
    const view = assembleLoadBalancerDetailView(
      fullReads({
        pools: [
          { id: "pl-1", name: "web-pool", protocol: "HTTP", lb_algorithm: "ROUND_ROBIN", members: [{ id: "m-1" }], healthmonitor_id: "hm-1", listeners: [{ id: "ls-1" }] },
        ],
      }),
    );
    expect(view.unattachedPools).toEqual([]);
    expect(view.pools).toHaveLength(1);
  });

  it("resolves a shared pool reachable from a default_pool_id without duplicating the pool", () => {
    const view = assembleLoadBalancerDetailView(fullReads());
    expect(view.listeners[0].defaultPoolId).toBe("pl-1");
    expect(view.listeners[0].pools).toHaveLength(1);
  });

  it("does not crash when the status tree omits an empty child-array key entirely (rather than sending [])", () => {
    const reads = fullReads({
      statusTree: {
        id: "lb-1",
        operating_status: "ONLINE",
        provisioning_status: "ACTIVE",
        listeners: [
          {
            id: "ls-1",
            name: "fresh-listener",
            operating_status: "ONLINE",
            provisioning_status: "ACTIVE",
            // pools / l7policies keys omitted entirely — the Octavia shape for a
            // listener with nothing under it yet.
          },
        ],
      },
      // A listener with nothing under it has nothing in the flat reads either.
      // (The l7 list does not come from the tree — that key can be missing on
      // every listener node, not just empty ones — so emptiness has to come from
      // the flat read to mean anything.)
      l7PoliciesByListener: {},
      l7RulesByPolicy: {},
    });
    expect(() => assembleLoadBalancerDetailView(reads)).not.toThrow();
    const view = assembleLoadBalancerDetailView(reads);
    expect(view.listeners[0].pools).toEqual([]);
    expect(view.listeners[0].l7policies).toEqual([]);
  });

  it("a pool whose status-tree entry omits `members` does not crash", () => {
    const reads = fullReads();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- deliberately malformed to match the shape Octavia returns
    delete (reads.statusTree.listeners![0].pools![0] as any).members;
    expect(() => assembleLoadBalancerDetailView(reads)).not.toThrow();
    expect(assembleLoadBalancerDetailView(reads).listeners[0].pools[0].members).toEqual([]);
  });

  it("a status tree that omits `listeners` entirely (a brand-new LB) does not crash", () => {
    const reads = fullReads({
      statusTree: { id: "lb-1", operating_status: "OFFLINE", provisioning_status: "ACTIVE" },
    });
    expect(() => assembleLoadBalancerDetailView(reads)).not.toThrow();
    expect(assembleLoadBalancerDetailView(reads).listeners).toEqual([]);
  });

  it("resolves a member's owning instance end-to-end via the ports enrichment read", () => {
    const port: Port = {
      id: "port-web-01",
      name: "",
      status: "ACTIVE",
      network_id: "net-1",
      mac_address: "fa:16:3e:00:00:01",
      fixed_ips: [{ subnet_id: "subnet-1", ip_address: "10.0.4.11" }],
      device_id: "srv-web-01",
      device_owner: "compute:fra1-a",
      security_groups: [],
      admin_state_up: true,
    };
    const view = assembleLoadBalancerDetailView(fullReads({ ports: [port] }));
    expect(view.listeners[0].pools[0].members[0].instanceId).toBe("srv-web-01");
  });

  it("leaves instanceId null when no port matches (routed/external member) — never a wrong link", () => {
    const view = assembleLoadBalancerDetailView(fullReads({ ports: [] }));
    expect(view.listeners[0].pools[0].members[0].instanceId).toBeNull();
  });
});

describe("resolveMemberInstanceId", () => {
  const computePort: Port = {
    id: "port-1",
    name: "",
    status: "ACTIVE",
    network_id: "net-1",
    mac_address: "fa:16:3e:00:00:01",
    fixed_ips: [{ subnet_id: "subnet-a", ip_address: "10.0.0.5" }],
    device_id: "srv-1",
    device_owner: "compute:fra1-a",
    security_groups: [],
    admin_state_up: true,
  };

  it("matches on the exact (subnet_id, ip_address) pair against a compute-owned port", () => {
    expect(resolveMemberInstanceId("10.0.0.5", "subnet-a", [computePort], [])).toBe("srv-1");
  });

  it("does NOT match the same IP in a different subnet — never a wrong link across subnets", () => {
    expect(resolveMemberInstanceId("10.0.0.5", "subnet-b", [computePort], [])).toBeNull();
  });

  it("does not match a non-compute port (e.g. a DHCP/router port reusing the address)", () => {
    const dhcpPort: Port = { ...computePort, id: "port-2", device_id: "dhcp-1", device_owner: "network:dhcp" };
    expect(resolveMemberInstanceId("10.0.0.5", "subnet-a", [dhcpPort], [])).toBeNull();
  });

  it("falls back to the floating-IP path when the member address is a bound FIP", () => {
    const fip: FloatingIp = {
      id: "fip-1",
      floating_ip_address: "203.0.113.9",
      floating_network_id: "net-ext",
      port_id: "port-1",
      fixed_ip_address: "10.0.0.5",
      status: "ACTIVE",
    };
    expect(resolveMemberInstanceId("203.0.113.9", null, [computePort], [fip])).toBe("srv-1");
  });

  it("returns null for an unresolvable member (no subnet match, not a known FIP) — the safe miss", () => {
    expect(resolveMemberInstanceId("198.51.100.1", "subnet-a", [computePort], [])).toBeNull();
  });
});
