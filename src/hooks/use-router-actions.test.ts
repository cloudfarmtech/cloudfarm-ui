/**
 * @vitest-environment node
 */
/**
 * use-router-actions.test.ts — unit tests for the Router delete pre-flight
 * classifiers + mappers. Pure functions only (no network):
 *  - `isRouterInterfaceOwner`  device_owner → router_interface blocker?
 *  - `mapRouterInterface`      ext port → RouterInterface (subnet join)
 *  - `mapRouterFloatingIp`     neutron FloatingIp → RouterFloatingIp cross-link
 *  - `failedDetail`            thrown error → friendly delete-failure detail
 */

import { describe, it, expect } from "vitest";

import { ApiError } from "@/lib/api";
import type * as neutron from "@/lib/openstack/neutron";
import {
  isRouterInterfaceOwner,
  mapRouterInterface,
  mapRouterFloatingIp,
  failedDetail,
} from "./use-router-actions";

/* ===========================================================================
 * isRouterInterfaceOwner — the router_interface blocker classifier.
 * ========================================================================= */

describe("isRouterInterfaceOwner", () => {
  it("true for the legacy, distributed and HA replicated interface owners", () => {
    expect(isRouterInterfaceOwner("network:router_interface")).toBe(true);
    expect(isRouterInterfaceOwner("network:router_interface_distributed")).toBe(true);
    expect(isRouterInterfaceOwner("network:ha_router_replicated_interface")).toBe(true);
  });

  it("false for the external GATEWAY port (auto-clears — not an interface blocker)", () => {
    expect(isRouterInterfaceOwner("network:router_gateway")).toBe(false);
  });

  it("false for unrelated owners (compute, dhcp)", () => {
    expect(isRouterInterfaceOwner("compute:nova")).toBe(false);
    expect(isRouterInterfaceOwner("compute:fra1-a")).toBe(false);
    expect(isRouterInterfaceOwner("network:dhcp")).toBe(false);
  });

  it("false for null / undefined / empty", () => {
    expect(isRouterInterfaceOwner(null)).toBe(false);
    expect(isRouterInterfaceOwner(undefined)).toBe(false);
    expect(isRouterInterfaceOwner("")).toBe(false);
  });

  it("is case- and whitespace-insensitive", () => {
    expect(isRouterInterfaceOwner("  Network:Router_Interface  ")).toBe(true);
  });
});

/* ===========================================================================
 * mapRouterInterface — ext port → RouterInterface.
 * ========================================================================= */

describe("mapRouterInterface", () => {
  const subnetById = { "sub-1": { name: "prod-web", cidr: "10.20.0.0/24" } };

  const port = {
    id: "if-1",
    network_name: "prod-net",
    network_id: "net-1",
    ipv4: ["10.20.0.1"],
    device_owner: "network:router_interface",
    status: "ACTIVE",
    admin_state_up: true,
    origin_data: { fixed_ips: [{ ip_address: "10.20.0.1", subnet_id: "sub-1" }] },
  };

  it("joins the subnet name + CIDR from the subnet map", () => {
    const iface = mapRouterInterface(port, subnetById);
    expect(iface.subnetId).toBe("sub-1");
    expect(iface.subnetName).toBe("prod-web");
    expect(iface.cidr).toBe("10.20.0.0/24");
    expect(iface.networkName).toBe("prod-net");
    expect(iface.networkId).toBe("net-1");
    expect(iface.fixedIp).toBe("10.20.0.1");
    expect(iface.portStatus).toBe("ACTIVE");
    expect(iface.adminStateUp).toBe(true);
  });

  it("falls back to the subnet id / dash when the subnet is unresolved (never fabricated)", () => {
    const iface = mapRouterInterface(port, {});
    expect(iface.subnetName).toBe("sub-1");
    expect(iface.cidr).toBe("—");
  });

  it("uses ipv6 then raw fixed_ips when no ipv4 is present", () => {
    const v6 = mapRouterInterface({
      ...port,
      ipv4: [],
      ipv6: ["2001:db8::1"],
    });
    expect(v6.fixedIp).toBe("2001:db8::1");
    const raw = mapRouterInterface({
      id: "p",
      origin_data: { fixed_ips: [{ ip_address: "10.0.0.9", subnet_id: "s" }] },
    });
    expect(raw.fixedIp).toBe("10.0.0.9");
  });

  it("normalises an unknown/empty status to ACTIVE, keeps DOWN/ERROR", () => {
    expect(mapRouterInterface({ id: "p", status: "weird" }).portStatus).toBe("ACTIVE");
    expect(mapRouterInterface({ id: "p", status: "down" }).portStatus).toBe("DOWN");
    expect(mapRouterInterface({ id: "p", status: "ERROR" }).portStatus).toBe("ERROR");
  });

  it("defaults adminStateUp to true and resolves network from origin_data when top-level is absent", () => {
    const iface = mapRouterInterface({
      id: "p",
      origin_data: { network_id: "net-orig", admin_state_up: false, fixed_ips: [] },
    });
    expect(iface.networkId).toBe("net-orig");
    expect(iface.networkName).toBe("net-orig");
    expect(iface.adminStateUp).toBe(false);
    expect(iface.fixedIp).toBe("—");
  });
});

/* ===========================================================================
 * mapRouterFloatingIp — FIP cross-link mapping.
 * ========================================================================= */

describe("mapRouterFloatingIp", () => {
  const fip = (over: Partial<neutron.FloatingIp> = {}): neutron.FloatingIp =>
    ({
      id: "fip-1",
      floating_ip_address: "203.0.113.30",
      floating_network_id: "ext-public",
      port_id: "port-1",
      fixed_ip_address: "10.20.0.21",
      status: "ACTIVE",
      ...over,
    }) as neutron.FloatingIp;

  it("maps the FIP id + addresses, leaving the instance unresolved (no fabrication)", () => {
    expect(mapRouterFloatingIp(fip())).toEqual({
      id: "fip-1",
      floatingIp: "203.0.113.30",
      fixedIp: "10.20.0.21",
      instance: "—",
      instanceId: null,
      portId: "port-1",
    });
  });

  it("carries the bound port through so the Port column is not permanently empty", () => {
    expect(mapRouterFloatingIp(fip()).portId).toBe("port-1");
  });

  it("reports no port for an unassociated floating IP", () => {
    expect(mapRouterFloatingIp(fip({ port_id: null })).portId).toBeNull();
    expect(mapRouterFloatingIp(fip({ port_id: "  " })).portId).toBeNull();
  });

  it("uses a dash when the FIP has no associated fixed IP", () => {
    expect(mapRouterFloatingIp(fip({ fixed_ip_address: null })).fixedIp).toBe("—");
    expect(mapRouterFloatingIp(fip({ fixed_ip_address: "  " })).fixedIp).toBe("—");
  });
});

/* ===========================================================================
 * failedDetail — never leaks a bare 409 / status to the user.
 * ========================================================================= */

describe("failedDetail", () => {
  it("maps a 409 (RouterInUse) to friendly in-use text WITHOUT a bare 409", () => {
    const detail = failedDetail(new ApiError("Conflict", 409, "unknown", "RouterInUse"));
    expect(detail).toBe("failed — in use (interfaces or floating IPs)");
    expect(detail).not.toContain("409");
  });

  it("surfaces other ApiError statuses with their message", () => {
    expect(failedDetail(new ApiError("Boom", 500))).toBe("failed — 500 Boom");
    expect(failedDetail(new ApiError("", 503))).toBe("failed — 503");
  });

  it("maps a generic Error to its message", () => {
    expect(failedDetail(new Error("network down"))).toBe("failed — network down");
  });

  it("falls back to a generic phrase for an empty/unknown throw", () => {
    expect(failedDetail(new Error(""))).toBe("failed — request failed");
    expect(failedDetail("weird")).toBe("failed — weird");
  });
});
