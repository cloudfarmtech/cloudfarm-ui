/**
 * @vitest-environment node
 */
/**
 * use-network-detail.test.ts — unit tests for the PURE Neutron → view-model
 * transforms behind the Network detail screen (`/networks/[id]`). No React, no
 * network.
 *
 * Coverage:
 *  - `mapPortOwner`   raw Neutron `device_owner` → one of the friendly buckets
 *                     (instance · router interface · router gateway · router
 *                     SNAT · DHCP · floating IP · load balancer), with
 *                     unknown owners falling to the neutral Other bucket.
 *  - `assembleView`   network + subnets + ports + agents → NetworkDetailView.
 *                     Asserts provider/AZ/project are NEVER fabricated (left "—"/
 *                     blank when Neutron omits them), subnet count, tags, port
 *                     owner mapping + device/SG fallback, and — critically — that
 *                     the delete-blocking `blockerPorts` list is computed from the
 *                     RAW device_owner (isBlockingPort), independent of the display
 *                     coercion used by `mapPortOwner`.
 */

import { describe, it, expect } from "vitest";

import { mapPortOwner, assembleView } from "./use-network-detail";
import type * as neutron from "@/lib/openstack/neutron";

/* ========================================================================== *
 * mapPortOwner — friendly device_owner buckets
 * ========================================================================== */

describe("mapPortOwner", () => {
  it("compute:nova → Instance bucket", () => {
    expect(mapPortOwner("compute:nova")).toBe("compute:nova");
  });

  it("any compute:<az> → Instance bucket (AZ-specific owner)", () => {
    expect(mapPortOwner("compute:fra1-a")).toBe("compute:nova");
    expect(mapPortOwner("compute:")).toBe("compute:nova");
  });

  it("network:router_interface → Router interface bucket", () => {
    expect(mapPortOwner("network:router_interface")).toBe("network:router_interface");
  });

  // The three router owners are DISTINCT concepts, not one bucket: collapsing
  // them would tell the operator a gateway port is an interface.
  it("the router INTERFACE variants share the interface bucket", () => {
    expect(mapPortOwner("network:router_interface_distributed")).toBe(
      "network:router_interface",
    );
    expect(mapPortOwner("network:router_ha_interface")).toBe("network:router_interface");
    expect(mapPortOwner("network:ha_router_replicated_interface")).toBe(
      "network:router_interface",
    );
  });

  it("network:router_gateway → its OWN Router gateway bucket", () => {
    expect(mapPortOwner("network:router_gateway")).toBe("network:router_gateway");
  });

  it("network:router_centralized_snat → its OWN Router SNAT bucket", () => {
    expect(mapPortOwner("network:router_centralized_snat")).toBe(
      "network:router_centralized_snat",
    );
  });

  it("load-balancer owners → the Load balancer bucket", () => {
    expect(mapPortOwner("Octavia")).toBe("octavia");
    expect(mapPortOwner("neutron:LOADBALANCERV2")).toBe("octavia");
  });

  it("network:floatingip → Floating IP bucket", () => {
    expect(mapPortOwner("network:floatingip")).toBe("network:floatingip");
  });

  it("network:dhcp → DHCP bucket", () => {
    expect(mapPortOwner("network:dhcp")).toBe("network:dhcp");
  });

  it("falls unmapped owners to the neutral Other bucket", () => {
    // anything outside the painted buckets → other (raw owner kept on the row)
    expect(mapPortOwner("network:dhcp_something_else")).toBe("other");
    expect(mapPortOwner("network:local_ip")).toBe("other");
    expect(mapPortOwner("some:unknown_owner")).toBe("other");
  });

  it("falls empty / null / undefined owner to the Other bucket", () => {
    expect(mapPortOwner("")).toBe("other");
    expect(mapPortOwner("   ")).toBe("other");
    expect(mapPortOwner(null)).toBe("other");
    expect(mapPortOwner(undefined)).toBe("other");
  });

  it("is case-insensitive and trims surrounding whitespace", () => {
    expect(mapPortOwner("  COMPUTE:Nova ")).toBe("compute:nova");
    expect(mapPortOwner("Network:Router_Interface")).toBe("network:router_interface");
  });
});

/* ========================================================================== *
 * assembleView — Neutron reads → view-model
 * ========================================================================== */

/** A minimal valid Neutron network; spread overrides on top. */
function makeNetwork(over: Partial<neutron.Network> = {}): neutron.Network {
  return {
    id: "net-1",
    name: "prod-vpc",
    status: "ACTIVE",
    admin_state_up: true,
    shared: false,
    "router:external": false,
    subnets: [],
    ...over,
  };
}

/** Build the DetailReads arg for assembleView (DetailReads is not exported). */
function reads(over: {
  network?: Partial<neutron.Network>;
  subnets?: neutron.Subnet[];
  ports?: unknown[];
  agents?: neutron.DhcpAgent[];
}) {
  return {
    network: makeNetwork(over.network),
    subnets: over.subnets ?? [],
    // ExtPort is an internal type; pass structural literals.
    ports: (over.ports ?? []) as never,
    agents: over.agents ?? [],
  };
}

describe("assembleView — provider / project / AZ are NEVER fabricated", () => {
  it("leaves networkType '—' when Neutron omits provider type", () => {
    const v = assembleView(reads({ network: {} }));
    expect(v.networkType).toBe("—");
  });

  it("renders provider type + segment when present (colon-prefixed wire keys)", () => {
    const v = assembleView(
      reads({
        network: {
          "provider:network_type": "vxlan",
          "provider:segmentation_id": 1042,
        },
      }),
    );
    expect(v.networkType).toBe("vxlan · seg 1042");
  });

  it("renders provider type alone when segment id is absent (never invents a seg)", () => {
    const v = assembleView(
      reads({ network: { "provider:network_type": "flat" } }),
    );
    expect(v.networkType).toBe("flat");
  });

  it("project NAME is left blank (Neutron has only project_id) — id passes through", () => {
    const v = assembleView(reads({ network: { project_id: "proj-9" } }));
    expect(v.project).toEqual({ name: "", id: "proj-9" });
  });

  it("project id falls back to '' when project_id is absent", () => {
    const v = assembleView(reads({ network: {} }));
    expect(v.project).toEqual({ name: "", id: "" });
  });

  // The hook never manufactures a "—" sentinel — an absent value leaves the
  // slot empty and `ValueAZ` / `MissDash` draws the dash at render time.
  it("AZ is '' when availability_zones is empty / omitted, joined when present", () => {
    expect(assembleView(reads({ network: {} })).az).toBe("");
    expect(
      assembleView(reads({ network: { availability_zones: [] } })).az,
    ).toBe("");
    expect(
      assembleView(reads({ network: { availability_zones: ["fra1-a", "fra1-b"] } }))
        .az,
    ).toBe("fra1-a, fra1-b");
  });

  it("description is '' when blank / omitted, trimmed when present", () => {
    expect(assembleView(reads({ network: {} })).description).toBe("");
    expect(
      assembleView(reads({ network: { description: "  EU web tier  " } }))
        .description,
    ).toBe("EU web tier");
  });
});

describe("assembleView — scalar fields, subnet count, tags", () => {
  it("subnetsCount reflects the network's subnet-id array length", () => {
    expect(assembleView(reads({ network: { subnets: [] } })).subnetsCount).toBe(0);
    expect(
      assembleView(reads({ network: { subnets: ["s-1", "s-2", "s-3"] } }))
        .subnetsCount,
    ).toBe(3);
  });

  it("tags pass through, defaulting to [] when omitted", () => {
    expect(assembleView(reads({ network: {} })).tags).toEqual([]);
    expect(
      assembleView(reads({ network: { tags: ["production", "pci"] } })).tags,
    ).toEqual(["production", "pci"]);
  });

  it("flags coerce to booleans; mtu defaults to 0 when omitted", () => {
    const v = assembleView(
      reads({
        network: {
          shared: true,
          "router:external": true,
          admin_state_up: false,
          port_security_enabled: true,
        },
      }),
    );
    expect(v.shared).toBe(true);
    expect(v.external).toBe(true);
    expect(v.adminStateUp).toBe(false);
    expect(v.portSecurity).toBe(true);
    expect(v.mtu).toBe(0);
    expect(assembleView(reads({ network: { mtu: 1500 } })).mtu).toBe(1500);
  });

  it("name falls back to the id when blank", () => {
    expect(assembleView(reads({ network: { id: "net-x", name: "   " } })).name).toBe(
      "net-x",
    );
  });

  // Timestamps ride the view as RAW ISO — formatting and the absent-value dash
  // belong to `ValueDateTime` at render time, not to this mapper.
  it("created / updated are '' when the timestamps are absent, raw ISO when present", () => {
    const v = assembleView(reads({ network: {} }));
    expect(v.created).toBe("");
    expect(v.updated).toBe("");
    const withTs = assembleView(
      reads({ network: { created_at: "2026-06-05T12:34:00Z", updated_at: "2026-06-06T08:00:00Z" } }),
    );
    expect(withTs.created).toBe("2026-06-05T12:34:00Z");
    expect(withTs.updated).toBe("2026-06-06T08:00:00Z");
  });
});

describe("assembleView — subnet rows", () => {
  function subnet(over: Partial<neutron.Subnet> = {}): neutron.Subnet {
    return {
      id: "s-1",
      name: "prod-v4",
      cidr: "10.10.0.0/24",
      network_id: "net-1",
      ip_version: 4,
      ...over,
    };
  }

  it("maps ip_version 4 → IPv4 and 6 → IPv6", () => {
    expect(assembleView(reads({ subnets: [subnet({ ip_version: 4 })] })).subnets[0].ipVersion).toBe("IPv4");
    expect(assembleView(reads({ subnets: [subnet({ ip_version: 6 })] })).subnets[0].ipVersion).toBe("IPv6");
  });

  it("gateway '—' when null/blank; dns '—' when no nameservers, joined otherwise", () => {
    const noGw = assembleView(reads({ subnets: [subnet({ gateway_ip: null, dns_nameservers: [] })] })).subnets[0];
    expect(noGw.gateway).toBe("—");
    expect(noGw.dns).toBe("—");

    const full = assembleView(
      reads({ subnets: [subnet({ gateway_ip: "10.10.0.1", dns_nameservers: ["1.1.1.1", "9.9.9.9"] })] }),
    ).subnets[0];
    expect(full.gateway).toBe("10.10.0.1");
    expect(full.dns).toBe("1.1.1.1, 9.9.9.9");
  });

  it("enable_dhcp defaults to false when omitted", () => {
    expect(assembleView(reads({ subnets: [subnet({})] })).subnets[0].dhcp).toBe(false);
    expect(assembleView(reads({ subnets: [subnet({ enable_dhcp: true })] })).subnets[0].dhcp).toBe(true);
  });

  it("subnet name falls back to its id when blank", () => {
    expect(assembleView(reads({ subnets: [subnet({ id: "s-z", name: "" })] })).subnets[0].name).toBe("s-z");
  });
});

describe("assembleView — port rows (owner / device / security groups)", () => {
  it("compute port: owner=compute bucket, device=server_name, deviceId set, ip from ipv4", () => {
    const p = assembleView(
      reads({
        ports: [
          {
            id: "p-1",
            device_owner: "compute:nova",
            server_name: "web-prod-01",
            device_id: "srv-7",
            ipv4: ["10.10.0.21"],
            mac_address: "fa:16:3e:aa:11:22",
            status: "ACTIVE",
            origin_data: { security_groups: ["default", "web"] },
          },
        ],
      }),
    ).ports[0];
    expect(p.owner).toBe("compute:nova");
    expect(p.device).toBe("web-prod-01");
    expect(p.deviceId).toBe("srv-7");
    expect(p.ip).toBe("10.10.0.21");
    expect(p.status).toBe("active");
    expect(p.securityGroups).toBe("default, web");
  });

  it("router-interface port: routerId set, deviceId null; device falls back to the router id when no name map", () => {
    const p = assembleView(
      reads({
        ports: [
          {
            id: "p-2",
            device_owner: "network:router_interface",
            device_id: "router-1",
            ipv4: ["10.10.0.1"],
            status: "ACTIVE",
            origin_data: { security_groups: [] },
          },
        ],
      }),
    ).ports[0];
    expect(p.owner).toBe("network:router_interface");
    // No routerNames supplied → the Attached-device link text falls back to the id.
    expect(p.device).toBe("router-1");
    expect(p.routerId).toBe("router-1");
    expect(p.deviceId).toBeNull();
    expect(p.securityGroups).toBe("—");
  });

  it("router-interface port: device shows the router's display name when the name map resolves it", () => {
    const p = assembleView({
      ...reads({
        ports: [
          {
            id: "p-2",
            device_owner: "network:router_interface",
            device_id: "router-1",
            ipv4: ["10.10.0.1"],
            status: "ACTIVE",
          },
        ],
      }),
      routerNames: { "router-1": "prod-router" },
    }).ports[0];
    expect(p.device).toBe("prod-router");
    expect(p.routerId).toBe("router-1");
    expect(p.deviceId).toBeNull();
  });

  it("security groups fall back to the raw ids when present, '—' when none", () => {
    // Neutron port security_groups are ids; the row shows them verbatim (no name
    // resolution), so an unresolved group reads as its id rather than blank.
    const withIds = assembleView(
      reads({ ports: [{ id: "p", device_owner: "compute:nova", origin_data: { security_groups: ["sg-1111", "sg-2222"] } }] }),
    ).ports[0];
    expect(withIds.securityGroups).toBe("sg-1111, sg-2222");

    const none = assembleView(
      reads({ ports: [{ id: "p", device_owner: "compute:nova", origin_data: { security_groups: [] } }] }),
    ).ports[0];
    expect(none.securityGroups).toBe("—");
  });

  it("unmapped owner: owner=other, ownerRaw keeps the raw device_owner for the title", () => {
    const p = assembleView(
      reads({ ports: [{ id: "p", device_owner: "network:some_unmapped_owner" }] }),
    ).ports[0];
    expect(p.owner).toBe("other");
    expect(p.ownerRaw).toBe("network:some_unmapped_owner");
  });

  it("primary IP prefers ipv4, then ipv6, then raw fixed_ips, else '—'", () => {
    const v6 = assembleView(reads({ ports: [{ id: "p", device_owner: "network:dhcp", ipv6: ["fd00::5"] }] })).ports[0];
    expect(v6.ip).toBe("fd00::5");

    const raw = assembleView(
      reads({ ports: [{ id: "p", device_owner: "network:dhcp", origin_data: { fixed_ips: [{ ip_address: "10.0.0.9" }] } }] }),
    ).ports[0];
    expect(raw.ip).toBe("10.0.0.9");

    const none = assembleView(reads({ ports: [{ id: "p", device_owner: "network:dhcp" }] })).ports[0];
    expect(none.ip).toBe("—");
  });

  it("mac falls back to origin_data.mac_address then '—'; non-ACTIVE status reads 'down'", () => {
    const fallback = assembleView(
      reads({ ports: [{ id: "p", device_owner: "network:dhcp", origin_data: { mac_address: "fa:16:3e:99:00:11" }, status: "DOWN" }] }),
    ).ports[0];
    expect(fallback.mac).toBe("fa:16:3e:99:00:11");
    expect(fallback.status).toBe("down");

    const noMac = assembleView(reads({ ports: [{ id: "p", device_owner: "network:dhcp" }] })).ports[0];
    expect(noMac.mac).toBe("—");
  });
});

/* ========================================================================== *
 * CRITICAL — blockerPorts use RAW device_owner, NOT the display coercion.
 * ========================================================================== */

describe("assembleView — blockerPorts (delete pre-flight) vs display owner", () => {
  const PORTS = [
    { id: "p-inst", device_owner: "compute:fra1-a", server_name: "web-01", device_id: "srv-1", ipv4: ["10.0.0.21"] },
    { id: "p-router", device_owner: "network:router_interface", device_id: "router-1", ipv4: ["10.0.0.1"] },
    { id: "p-dhcp", device_owner: "network:dhcp", ipv4: ["10.0.0.10"] },
    { id: "p-meta", device_owner: "network:distributed", ipv4: ["10.0.0.11"] },
    { id: "p-fip", device_owner: "network:floatingip", ipv4: ["203.0.113.7"] },
    // displays as the gateway bucket; blocks, because Neutron does not cascade it
    { id: "p-gw", device_owner: "network:router_gateway", device_id: "router-1", ipv4: ["10.0.0.2"] },
    // an unattached user port from /ports
    { id: "p-loose", device_owner: "", name: "reserved-vip", ipv4: ["10.0.0.60"] },
  ];

  it("every port Neutron will not cascade becomes a blocker", () => {
    const v = assembleView(reads({ ports: PORTS }));
    expect(v.blockerPorts.map((b) => b.id).sort()).toEqual([
      "p-fip",
      "p-gw",
      "p-inst",
      "p-loose",
      "p-router",
    ]);
  });

  it("blocking is computed from the RAW device_owner, not the display bucket", () => {
    const v = assembleView(reads({ ports: PORTS }));
    const gw = v.ports.find((p) => p.id === "p-gw")!;
    // The gateway port shows its OWN bucket rather than claiming to be an
    // interface. blockerPorts is computed from the raw owner, so a change to
    // the display lexicon must never move a port in or out of the delete
    // pre-flight.
    expect(gw.owner).toBe("network:router_gateway");
    expect(v.blockerPorts.some((b) => b.id === "p-gw")).toBe(true);
  });

  it("only the ports Neutron cascades itself stay out of the pre-flight", () => {
    const v = assembleView(reads({ ports: PORTS }));
    expect(v.blockerPorts.some((b) => b.id === "p-dhcp")).toBe(false);
    expect(v.blockerPorts.some((b) => b.id === "p-meta")).toBe(false);
  });

  it("an unattached user port blocks as kind 'port', named and with its own remedy", () => {
    const v = assembleView(reads({ ports: PORTS }));
    const loose = v.blockerPorts.find((b) => b.id === "p-loose")!;
    expect(loose.kind).toBe("port");
    expect(loose.name).toBe("reserved-vip");
    expect(loose.detail).toBe("Port · 10.0.0.60");
    expect(loose.deviceId).toBeNull();
    expect(loose.routerId).toBeNull();
    expect(loose.remedy).toMatch(/delete this port first/i);
  });

  it("classifies a compute blocker as kind 'instance' (deviceId set) and a router as kind 'router' (routerId set)", () => {
    const v = assembleView(reads({ ports: PORTS }));
    const inst = v.blockerPorts.find((b) => b.id === "p-inst")!;
    const router = v.blockerPorts.find((b) => b.id === "p-router")!;
    expect(inst.kind).toBe("instance");
    expect(inst.deviceId).toBe("srv-1");
    expect(inst.routerId).toBeNull();
    expect(router.kind).toBe("router");
    expect(router.deviceId).toBeNull();
    // The router's device_id IS its own id — the same value the Ports table
    // joins against `GET /v2.0/routers` for its device link.
    expect(router.routerId).toBe("router-1");
  });

  it("blocker detail uses the friendly owner label — never the raw device_owner", () => {
    const v = assembleView(reads({ ports: PORTS }));
    const inst = v.blockerPorts.find((b) => b.id === "p-inst")!;
    const router = v.blockerPorts.find((b) => b.id === "p-router")!;
    // Compute blocker shows the "Instance" label, matching the ports table.
    expect(inst.detail).toBe("Instance · 10.0.0.21");
    // Router-interface blocker shows the "Router interface" label.
    expect(router.detail).toBe("Router interface · 10.0.0.1");
    // The raw Neutron device_owner token must not leak into the dialog copy.
    expect(inst.detail).not.toContain("compute:");
    expect(router.detail).not.toContain("network:");
  });

  it("no ports → no blockers (deletable network)", () => {
    expect(assembleView(reads({ ports: [] })).blockerPorts).toEqual([]);
  });
});

describe("assembleView — dhcp agents", () => {
  it("maps agent rows, coercing alive / admin_state_up to booleans", () => {
    const v = assembleView(
      reads({
        agents: [
          { id: "a-1", host: "net-agent-01", alive: true, admin_state_up: true },
          { id: "a-2", host: "  ", alive: false, admin_state_up: false },
        ] as neutron.DhcpAgent[],
      }),
    );
    expect(v.dhcpAgents[0]).toEqual({ id: "a-1", host: "net-agent-01", alive: true, adminUp: true });
    // blank host falls back to the id
    expect(v.dhcpAgents[1]).toEqual({ id: "a-2", host: "a-2", alive: false, adminUp: false });
  });
});

/* ========================================================================== *
 * assembleView — subnet rows carry their pools and routes
 * ========================================================================== */

describe("assembleView — subnet allocation pools and host routes", () => {
  const SUBNET = {
    id: "s-1",
    name: "prod-v4",
    cidr: "10.10.0.0/24",
    ip_version: 4,
    gateway_ip: "10.10.0.1",
    enable_dhcp: true,
    dns_nameservers: ["1.1.1.1"],
    allocation_pools: [
      { start: "10.10.0.10", end: "10.10.0.20" },
      { start: "10.10.0.100", end: "10.10.0.110" },
    ],
    host_routes: [{ destination: "10.99.0.0/16", nexthop: "10.10.0.1" }],
  } as unknown as neutron.Subnet;

  it("carries every allocation pool onto the row, in order", () => {
    // The Edit-subnet dialog prefills from this row; without the pools on it the
    // dialog would open empty and a save would replace the subnet's real pools
    // with whatever the user typed.
    const v = assembleView(reads({ subnets: [SUBNET] }));
    expect(v.subnets[0].allocationPools).toEqual([
      ["10.10.0.10", "10.10.0.20"],
      ["10.10.0.100", "10.10.0.110"],
    ]);
  });

  it("carries host routes as [destination, nexthop] pairs", () => {
    const v = assembleView(reads({ subnets: [SUBNET] }));
    expect(v.subnets[0].hostRoutes).toEqual([["10.99.0.0/16", "10.10.0.1"]]);
  });

  it("defaults both to [] when Neutron omits them", () => {
    const bare = { id: "s-2", cidr: "10.20.0.0/24", ip_version: 4 } as unknown as neutron.Subnet;
    const v = assembleView(reads({ subnets: [bare] }));
    expect(v.subnets[0].allocationPools).toEqual([]);
    expect(v.subnets[0].hostRoutes).toEqual([]);
  });
});
