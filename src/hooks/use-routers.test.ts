/**
 * @vitest-environment node
 */
/**
 * use-routers.test.ts — unit tests for the Routers list data layer.
 * Pure functions only (no network):
 *  - `toRouterRow`              raw neutron.Router → RouterRow projection
 *  - `toRouterGateway`          external_gateway_info → RouterGateway | null
 *  - `externalNetworkNameMap`   networks list → id→name map
 *  - `anyRouterTransitioning`   the BUILD predicate driving the transition poll
 *  - `attachableSubnetOptions`  which subnets a router interface can be made on
 *  - `ROUTER_POLL_INTERVAL_MS`  the documented poll cadence
 */

import { describe, it, expect } from "vitest";

import type * as neutron from "@/lib/openstack/neutron";
import {
  ROUTER_POLL_INTERVAL_MS,
  toRouterRow,
  toRouterGateway,
  externalNetworkNameMap,
  anyRouterTransitioning,
  attachableSubnetOptions,
} from "./use-routers";

function mkRouter(over: Partial<neutron.Router> = {}): neutron.Router {
  return {
    id: "a1f7c93e-2b04-4f51-9c2a-7e1f0a4b6d33",
    name: "prod-router",
    status: "ACTIVE",
    admin_state_up: true,
    external_gateway_info: {
      network_id: "ext-public",
      enable_snat: true,
      external_fixed_ips: [{ ip_address: "203.0.113.4" }],
    },
    routes: [{ destination: "10.50.0.0/16", nexthop: "10.20.0.5" }],
    availability_zones: ["fra1-a"],
    tags: ["production"],
    description: "Primary router.",
    project_id: "proj-1",
    ...over,
  } as neutron.Router;
}

/* ===========================================================================
 * toRouterGateway — external_gateway_info projection.
 * ========================================================================= */

describe("toRouterGateway", () => {
  it("returns null when there is no gateway info", () => {
    expect(toRouterGateway(null)).toBeNull();
    expect(toRouterGateway(undefined)).toBeNull();
  });

  it("returns null when the gateway info carries no network_id", () => {
    expect(toRouterGateway({ network_id: "" } as neutron.ExternalGatewayInfo)).toBeNull();
  });

  it("resolves the network name from the id→name map", () => {
    const gw = toRouterGateway(
      { network_id: "net-1", enable_snat: true, external_fixed_ips: [{ ip_address: "1.1.1.1" }] },
      { "net-1": "public-eu" },
    );
    expect(gw).toEqual({
      networkId: "net-1",
      networkName: "public-eu",
      snat: true,
      fixedIps: ["1.1.1.1"],
    });
  });

  it("falls back to the raw network_id when the map has no entry", () => {
    expect(toRouterGateway({ network_id: "net-x" })!.networkName).toBe("net-x");
  });

  it("defaults snat to true when enable_snat is omitted", () => {
    expect(toRouterGateway({ network_id: "n" })!.snat).toBe(true);
    expect(toRouterGateway({ network_id: "n", enable_snat: false })!.snat).toBe(false);
  });

  it("collects only the non-empty fixed-IP addresses", () => {
    const gw = toRouterGateway({
      network_id: "n",
      external_fixed_ips: [{ ip_address: "1.1.1.1" }, { ip_address: "" }, {} as never],
    });
    expect(gw!.fixedIps).toEqual(["1.1.1.1"]);
  });
});

/* ===========================================================================
 * toRouterRow — full Router → RouterRow projection.
 * ========================================================================= */

describe("toRouterRow", () => {
  it("projects the core fields and resolves the gateway name from the map", () => {
    const row = toRouterRow(mkRouter(), { "ext-public": "public-eu" });
    expect(row.id).toBe("a1f7c93e-2b04-4f51-9c2a-7e1f0a4b6d33");
    expect(row.name).toBe("prod-router");
    expect(row.status).toBe("ACTIVE");
    expect(row.admin_state_up).toBe(true);
    expect(row.gateway?.networkName).toBe("public-eu");
    expect(row.availabilityZones).toEqual(["fra1-a"]);
    expect(row.tags).toEqual(["production"]);
    expect(row.description).toBe("Primary router.");
    expect(row.project).toEqual({ name: "", id: "proj-1" });
  });

  it("name falls back to the id when blank/whitespace, and is trimmed otherwise", () => {
    expect(toRouterRow(mkRouter({ name: "   " })).name).toBe(
      "a1f7c93e-2b04-4f51-9c2a-7e1f0a4b6d33",
    );
    expect(toRouterRow(mkRouter({ name: "  edge  " })).name).toBe("edge");
  });

  it("maps static routes destination/nexthop → destination/nextHop", () => {
    const row = toRouterRow(mkRouter());
    expect(row.routes).toEqual([{ destination: "10.50.0.0/16", nextHop: "10.20.0.5" }]);
  });

  it("leaves interfaces and floatingIps EMPTY (single-GET list; pre-flight fills them)", () => {
    const row = toRouterRow(mkRouter());
    expect(row.interfaces).toEqual([]);
    expect(row.floatingIps).toEqual([]);
  });

  it("carries a null gateway through", () => {
    expect(toRouterRow(mkRouter({ external_gateway_info: null })).gateway).toBeNull();
  });

  it("omits project when project_id is absent; routes default to [] when omitted", () => {
    const r = mkRouter({ project_id: undefined, routes: undefined });
    const row = toRouterRow(r);
    expect(row.project).toBeUndefined();
    expect(row.routes).toEqual([]);
  });
});

/* ===========================================================================
 * externalNetworkNameMap — id→name map.
 * ========================================================================= */

describe("externalNetworkNameMap", () => {
  const net = (id: string, name: string): neutron.Network =>
    ({ id, name }) as neutron.Network;

  it("builds an id→name map from a networks list", () => {
    const map = externalNetworkNameMap([net("n1", "public"), net("n2", "shared-ext")]);
    expect(map).toEqual({ n1: "public", n2: "shared-ext" });
  });

  it("falls back to the id when a network name is blank/whitespace", () => {
    expect(externalNetworkNameMap([net("n1", "   ")])).toEqual({ n1: "n1" });
  });

  it("returns an empty map for undefined or empty input", () => {
    expect(externalNetworkNameMap(undefined)).toEqual({});
    expect(externalNetworkNameMap([])).toEqual({});
  });
});

/* ===========================================================================
 * anyRouterTransitioning — BUILD drives the always-on transition poll.
 * ========================================================================= */

describe("anyRouterTransitioning", () => {
  it("true when ANY router is BUILD (provisioning)", () => {
    expect(
      anyRouterTransitioning([mkRouter({ status: "ACTIVE" }), mkRouter({ status: "BUILD" })]),
    ).toBe(true);
  });
  it("false when every router is settled (ACTIVE / DOWN / ERROR)", () => {
    expect(
      anyRouterTransitioning([
        mkRouter({ status: "ACTIVE" }),
        mkRouter({ status: "DOWN" }),
        mkRouter({ status: "ERROR" }),
      ]),
    ).toBe(false);
  });
  it("false for an empty list and for undefined", () => {
    expect(anyRouterTransitioning([])).toBe(false);
    expect(anyRouterTransitioning(undefined)).toBe(false);
  });
});

describe("ROUTER_POLL_INTERVAL_MS", () => {
  it("is the documented 5s transition cadence", () => {
    expect(ROUTER_POLL_INTERVAL_MS).toBe(5000);
  });
});

/* ─── attachableSubnetOptions: only offer subnets Neutron will accept ─────── */

describe("attachableSubnetOptions", () => {
  const sub = (id: string, network_id: string, name: string, cidr: string) =>
    ({ id, network_id, name, cidr, ip_version: 4 }) as neutron.Subnet;

  const net = (id: string, external: boolean) =>
    ({ id, name: id, "router:external": external, subnets: [] }) as unknown as neutron.Network;

  const routerPort = (subnetId: string, owner = "network:router_interface") =>
    ({
      id: `port-${subnetId}`,
      device_owner: owner,
      fixed_ips: [{ subnet_id: subnetId, ip_address: "10.0.0.1" }],
    }) as unknown as neutron.Port;

  const subnets = [
    sub("s-free", "n-project", "free-subnet", "192.168.77.0/24"),
    sub("s-mine", "n-project", "mine-subnet", "10.1.0.0/24"),
    sub("s-external", "n-ext", "public-subnet", "203.0.113.176/28"),
    sub("s-other-router", "n-project2", "internal-subnet", "10.10.10.0/24"),
  ];
  const networks = [net("n-project", false), net("n-project2", false), net("n-ext", true)];

  it("offers a free project subnet", () => {
    const out = attachableSubnetOptions(subnets, networks, [], []);
    expect(out.map((o) => o.id)).toContain("s-free");
  });

  it("labels an option as 'name · cidr'", () => {
    const out = attachableSubnetOptions([subnets[0]], networks, [], []);
    expect(out[0]).toEqual({ id: "s-free", label: "free-subnet · 192.168.77.0/24" });
  });

  it("excludes a subnet already attached to THIS router", () => {
    const out = attachableSubnetOptions(subnets, networks, [], ["s-mine"]);
    expect(out.map((o) => o.id)).not.toContain("s-mine");
  });

  it("excludes a subnet on an EXTERNAL network — Neutron 400s, it is not project-owned", () => {
    const out = attachableSubnetOptions(subnets, networks, [], []);
    expect(out.map((o) => o.id)).not.toContain("s-external");
  });

  it("excludes a subnet already carrying ANOTHER router's interface", () => {
    const out = attachableSubnetOptions(subnets, networks, [routerPort("s-other-router")], []);
    expect(out.map((o) => o.id)).not.toContain("s-other-router");
  });

  it("recognises DVR and HA router interface owners, not just the plain one", () => {
    for (const owner of [
      "network:router_interface_distributed",
      "network:ha_router_replicated_interface",
    ]) {
      const out = attachableSubnetOptions(subnets, networks, [routerPort("s-free", owner)], []);
      expect(out.map((o) => o.id)).not.toContain("s-free");
    }
  });

  it("leaves a subnet available when its only port is an INSTANCE port", () => {
    const out = attachableSubnetOptions(subnets, networks, [routerPort("s-free", "compute:az1")], []);
    expect(out.map((o) => o.id)).toContain("s-free");
  });

  it("applies every exclusion at once", () => {
    const out = attachableSubnetOptions(
      subnets,
      networks,
      [routerPort("s-other-router")],
      ["s-mine"],
    );
    expect(out.map((o) => o.id)).toEqual(["s-free"]);
  });

  it("returns nothing rather than throwing when the reads are still empty", () => {
    expect(attachableSubnetOptions([], [], [], [])).toEqual([]);
  });
});
