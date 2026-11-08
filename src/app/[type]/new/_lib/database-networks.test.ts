/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  databaseNetworkOptions,
  networkPrecondition,
  routedNetworkIds,
  isRouterInterfacePort,
} from "./database-networks";
import type { Network } from "@/lib/openstack/neutron";

/**
 * A wrong filter here does not fail loudly — it produces a create that returns
 * 200 and then goes to ERROR minutes later. These cases model a project with
 * four visible networks, exactly one of them usable.
 */

const PROJECT = "00000000111142228333444444444444";

function net(over: Partial<Network> & { id: string; name: string }): Network {
  return {
    status: "ACTIVE",
    admin_state_up: true,
    shared: false,
    "router:external": false,
    project_id: PROJECT,
    ...over,
  } as Network;
}

function routerPort(networkId: string, owner = "network:router_interface") {
  return { device_owner: owner, network_id: networkId };
}

/** The visible set: only `app-net` is router-attached. */
const MIXED_NETWORKS: Network[] = [
  net({ id: "mgmt", name: "mgmt-net", "router:external": true }),
  net({ id: "pub", name: "public", "router:external": true, shared: true }),
  net({ id: "app", name: "app-net" }),
  net({ id: "pf", name: "scratch-net" }),
];

describe("isRouterInterfacePort — all three router types", () => {
  it("counts plain, distributed and HA-replicated interfaces", () => {
    // Missing any of these would report every network unrouted on a
    // distributed or HA deployment.
    expect(isRouterInterfacePort({ device_owner: "network:router_interface" })).toBe(true);
    expect(isRouterInterfacePort({ device_owner: "network:router_interface_distributed" })).toBe(true);
    expect(
      isRouterInterfacePort({ device_owner: "network:ha_router_replicated_interface" }),
    ).toBe(true);
  });

  it("does not count a gateway or an instance port", () => {
    expect(isRouterInterfacePort({ device_owner: "network:router_gateway" })).toBe(false);
    expect(isRouterInterfacePort({ device_owner: "compute:nova" })).toBe(false);
    expect(isRouterInterfacePort({ device_owner: "" })).toBe(false);
  });
});

describe("routedNetworkIds", () => {
  it("collects only networks carrying a router interface", () => {
    const ids = routedNetworkIds([
      routerPort("app"),
      { device_owner: "compute:nova", network_id: "pf" },
      routerPort("legacy", "network:ha_router_replicated_interface"),
    ]);
    expect([...ids].sort()).toEqual(["app", "legacy"]);
  });
});

describe("databaseNetworkOptions — a mixed network set", () => {
  const opts = () =>
    databaseNetworkOptions(MIXED_NETWORKS, [routerPort("app")], {
      projectId: PROJECT,
      managementNetworkIds: ["mgmt"],
    });

  it("drops the management and external networks entirely", () => {
    expect(opts().map((o) => o.id).sort()).toEqual(["app", "pf"]);
  });

  it("offers the routed network and DISABLES the unrouted one with a reason", () => {
    // Never silently hidden — the operator must see why.
    const byId = Object.fromEntries(opts().map((o) => [o.id, o]));
    expect(byId.app.selectable).toBe(true);
    expect(byId.app.reason).toBeUndefined();
    expect(byId.pf.selectable).toBe(false);
    expect(byId.pf.reason).toBe("No router attached");
  });

  it("keeps a shared network from another project", () => {
    const shared = net({ id: "s", name: "shared-net", shared: true, project_id: "other" });
    const out = databaseNetworkOptions([shared], [routerPort("s")], { projectId: PROJECT });
    expect(out.map((o) => o.id)).toEqual(["s"]);
  });

  it("drops another project's non-shared network", () => {
    const foreign = net({ id: "f", name: "foreign", project_id: "other" });
    const out = databaseNetworkOptions([foreign], [routerPort("f")], { projectId: PROJECT });
    expect(out).toEqual([]);
  });
});

describe("networkPrecondition — two distinct blocking variants", () => {
  it("ok when at least one network is selectable", () => {
    expect(
      networkPrecondition([{ id: "a", name: "a", selectable: true }]),
    ).toBe("ok");
  });

  it("none-routed when networks exist but none is usable", () => {
    // Different copy and a different destination (Routers) from no-networks.
    expect(
      networkPrecondition([
        { id: "a", name: "a", selectable: false, reason: "No router attached" },
      ]),
    ).toBe("none-routed");
  });

  it("no-networks when the project has none at all", () => {
    expect(networkPrecondition([])).toBe("no-networks");
  });

  it("reports none-routed for the same set with the router interface removed", () => {
    const out = databaseNetworkOptions(MIXED_NETWORKS, [], {
      projectId: PROJECT,
      managementNetworkIds: ["mgmt"],
    });
    expect(networkPrecondition(out)).toBe("none-routed");
  });
});
