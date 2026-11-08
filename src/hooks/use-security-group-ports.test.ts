/**
 * @vitest-environment node
 */
/**
 * use-security-group-ports.test.ts — unit tests for the Associated-Ports
 * source classification + deep-link PURE logic (no network):
 *  - `classifyPortSource`  device_owner → instance / router / loadbalancer / other
 *  - `sourceHref`          resolved type + device id → deep-link (or null)
 *  - `toAssociatedPorts`   ports + resolved name maps → view rows (link kept even
 *                          when the name lookup failed; falls back to the id)
 */

import { describe, it, expect } from "vitest";

import type * as neutron from "@/lib/openstack/neutron";
import { classifyPortSource, sourceHref, toAssociatedPorts } from "./use-security-group-ports";

function mkPort(over: Partial<neutron.Port> = {}): neutron.Port {
  return {
    id: "p-1",
    name: "",
    status: "ACTIVE",
    network_id: "net-1",
    mac_address: "fa:16:3e:00:00:01",
    fixed_ips: [],
    device_id: "dev-1",
    device_owner: "compute:nova",
    security_groups: ["sg-web"],
    admin_state_up: true,
    ...over,
  };
}

/* ------------------------------ classifyPortSource ------------------------ */

describe("classifyPortSource", () => {
  it("compute:* → instance (incl. an AZ suffix)", () => {
    expect(classifyPortSource("compute:nova")).toBe("instance");
    expect(classifyPortSource("compute:az1")).toBe("instance");
    expect(classifyPortSource("compute:")).toBe("instance");
  });

  it("network:router* and HA-router interface → router", () => {
    expect(classifyPortSource("network:router_interface")).toBe("router");
    expect(classifyPortSource("network:router_gateway")).toBe("router");
    expect(classifyPortSource("network:router_interface_distributed")).toBe("router");
    expect(classifyPortSource("network:ha_router_replicated_interface")).toBe("router");
  });

  it("anything containing 'loadbalancer' / Octavia → loadbalancer", () => {
    expect(classifyPortSource("neutron:LOADBALANCERV2")).toBe("loadbalancer");
    expect(classifyPortSource("Octavia")).toBe("loadbalancer");
  });

  it("unknown / DHCP / blank / null → other", () => {
    expect(classifyPortSource("network:dhcp")).toBe("other");
    expect(classifyPortSource("")).toBe("other");
    expect(classifyPortSource(null)).toBe("other");
    expect(classifyPortSource(undefined)).toBe("other");
  });

  it("is case- and whitespace-insensitive", () => {
    expect(classifyPortSource("  Compute:Nova  ")).toBe("instance");
  });
});

/* ---------------------------------- sourceHref ---------------------------- */

describe("sourceHref", () => {
  it("links each known source type by device id", () => {
    expect(sourceHref("instance", "srv-1")).toBe("/servers/srv-1");
    expect(sourceHref("router", "rtr-1")).toBe("/routers/rtr-1");
    expect(sourceHref("loadbalancer", "lb-1")).toBe("/load-balancers/lb-1");
  });

  it("returns null for an unlinkable 'other' source", () => {
    expect(sourceHref("other", "x-1")).toBeNull();
  });

  it("returns null when there is no device id", () => {
    expect(sourceHref("instance", "")).toBeNull();
  });
});

/* ------------------------------ toAssociatedPorts ------------------------- */

describe("toAssociatedPorts", () => {
  it("resolves an instance port's name + deep-link from the server map", () => {
    const [row] = toAssociatedPorts(
      [mkPort({ device_owner: "compute:az1", device_id: "srv-1" })],
      { servers: { "srv-1": "web-01" }, routers: {} },
    );
    expect(row.source).toEqual({ type: "instance", name: "web-01", href: "/servers/srv-1" });
  });

  it("resolves a router port via the router map", () => {
    const [row] = toAssociatedPorts(
      [mkPort({ device_owner: "network:router_interface", device_id: "rtr-9" })],
      { servers: {}, routers: { "rtr-9": "edge-router" } },
    );
    expect(row.source).toEqual({ type: "router", name: "edge-router", href: "/routers/rtr-9" });
  });

  it("keeps the deep-link even when the name lookup failed (falls back to the id)", () => {
    const [row] = toAssociatedPorts(
      [mkPort({ device_owner: "compute:nova", device_id: "srv-unknown" })],
      { servers: {}, routers: {} },
    );
    expect(row.source.name).toBe("srv-unknown");
    expect(row.source.href).toBe("/servers/srv-unknown");
  });

  it("a load balancer uses the port name and a deep-link to /load-balancers", () => {
    const [row] = toAssociatedPorts(
      [mkPort({ name: "lb-vip", device_owner: "neutron:LOADBALANCERV2", device_id: "lb-7" })],
      { servers: {}, routers: {} },
    );
    expect(row.source).toEqual({ type: "loadbalancer", name: "lb-vip", href: "/load-balancers/lb-7" });
  });

  it("an unknown source keeps the raw device_owner in ownerRaw, never as visible copy", () => {
    const [row] = toAssociatedPorts(
      [mkPort({ name: "", device_owner: "network:dhcp", device_id: "" })],
      { servers: {}, routers: {} },
    );
    expect(row.source.type).toBe("other");
    // Raw enum is NOT surfaced as the visible name (docs/UI-CONVENTIONS.md,
    // "Copy, casing and terminology") — it rides in the cell title via ownerRaw instead.
    expect(row.source.name).toBe("—");
    expect(row.source.ownerRaw).toBe("network:dhcp");
    expect(row.source.href).toBeNull();
  });

  it("an unknown source with a port name shows the port name, raw owner in ownerRaw", () => {
    const [row] = toAssociatedPorts(
      [mkPort({ name: "orphan-port", device_owner: "baremetal:ironic", device_id: "" })],
      { servers: {}, routers: {} },
    );
    expect(row.source.type).toBe("other");
    expect(row.source.name).toBe("orphan-port");
    expect(row.source.ownerRaw).toBe("baremetal:ironic");
  });
});
