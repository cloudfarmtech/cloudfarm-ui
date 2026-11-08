/**
 * @vitest-environment node
 */
/**
 * subnet-reachability.test.ts — unit tests for the external-gateway
 * reachability derivation. PURE, no DOM.
 */

import { describe, it, expect } from "vitest";

import type { Port, Router } from "@/lib/openstack/neutron";
import { externallyRoutedSubnetIds } from "./subnet-reachability";

function router(id: string, gatewayNetworkId: string | null): Router {
  return {
    id,
    name: id,
    external_gateway_info: gatewayNetworkId ? { network_id: gatewayNetworkId } : null,
  } as unknown as Router;
}

function ifacePort(
  routerId: string | null,
  subnetIds: string[],
  deviceOwner = "network:router_interface",
): Port {
  return {
    id: `port-${routerId}-${subnetIds.join("-")}`,
    device_id: routerId,
    device_owner: deviceOwner,
    fixed_ips: subnetIds.map((subnet_id) => ({ subnet_id, ip_address: "10.0.0.1" })),
  } as unknown as Port;
}

describe("externallyRoutedSubnetIds", () => {
  it("a subnet on a gateway router is reachable", () => {
    const out = externallyRoutedSubnetIds(
      [router("r-1", "ext-net")],
      [ifacePort("r-1", ["sub-a"])],
    );
    expect([...out]).toEqual(["sub-a"]);
  });

  it("a subnet on a router with NO external gateway is not reachable", () => {
    // Routes between tenant subnets, but has no way out — exactly the case that
    // wedges a cluster in CREATE_IN_PROGRESS.
    const out = externallyRoutedSubnetIds(
      [router("r-1", null)],
      [ifacePort("r-1", ["sub-a"])],
    );
    expect(out.size).toBe(0);
  });

  it("a gateway router the subnet is NOT attached to does not make it reachable", () => {
    const out = externallyRoutedSubnetIds(
      [router("r-gw", "ext-net"), router("r-plain", null)],
      [ifacePort("r-plain", ["sub-a"])],
    );
    expect(out.size).toBe(0);
  });

  it("a subnet with no router-interface port at all is not reachable", () => {
    // A subnet with no router interface whatsoever has no path out.
    const out = externallyRoutedSubnetIds([router("r-1", "ext-net")], []);
    expect(out.size).toBe(0);
  });

  it("ignores non-router-interface ports on the same subnet", () => {
    const out = externallyRoutedSubnetIds(
      [router("r-1", "ext-net")],
      [
        ifacePort("r-1", ["sub-a"], "compute:nova"),
        ifacePort("r-1", ["sub-a"], "network:distributed"),
      ],
    );
    expect(out.size).toBe(0);
  });

  it("accepts the HA and distributed router-interface owners", () => {
    const out = externallyRoutedSubnetIds(
      [router("r-1", "ext-net")],
      [
        ifacePort("r-1", ["sub-ha"], "network:ha_router_replicated_interface"),
        ifacePort("r-1", ["sub-dvr"], "network:router_interface_distributed"),
      ],
    );
    expect([...out].sort()).toEqual(["sub-dvr", "sub-ha"]);
  });

  it("an empty-object gateway (no network_id) counts as no gateway", () => {
    const r = { id: "r-1", name: "r-1", external_gateway_info: {} } as unknown as Router;
    expect(externallyRoutedSubnetIds([r], [ifacePort("r-1", ["sub-a"])]).size).toBe(0);
  });

  it("collects every subnet a multi-interface router reaches, across routers", () => {
    const out = externallyRoutedSubnetIds(
      [router("r-1", "ext-net"), router("r-2", "ext-net")],
      [ifacePort("r-1", ["sub-a", "sub-b"]), ifacePort("r-2", ["sub-c"])],
    );
    expect([...out].sort()).toEqual(["sub-a", "sub-b", "sub-c"]);
  });

  it("a router-interface port with no device_id is ignored, not credited", () => {
    const out = externallyRoutedSubnetIds([router("r-1", "ext-net")], [ifacePort(null, ["sub-a"])]);
    expect(out.size).toBe(0);
  });

  it("no routers at all → nothing reachable", () => {
    expect(externallyRoutedSubnetIds([], [ifacePort("r-1", ["sub-a"])]).size).toBe(0);
    expect(externallyRoutedSubnetIds([], []).size).toBe(0);
  });
});
