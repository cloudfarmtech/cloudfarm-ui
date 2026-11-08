/**
 * @vitest-environment node
 */
/**
 * use-floating-ips.test.ts — unit tests for the Floating IPs list's pure
 * name-resolution transforms. No render, no network.
 *
 *  - fmtFipDate       ISO → "12 Jun 2026, 09:30", graceful on bad/empty
 *  - toFloatingIpRow  Neutron FloatingIp → FloatingIpRow:
 *      · port_id → instance name, preferring `port_details` over the ports map
 *      · /servers/{id} link ONLY for compute-owned ports; router/VIP → no link
 *      · router_id / floating_network_id / qos_policy_id → names via id→name maps
 *      · free FIP (port_id == null) → assoc null
 *      · unresolved ids fall back to the raw id (no crash)
 *      · project_id resolved for the admin column
 *
 * Expectations are transcribed from the documented contract on toFloatingIpRow.
 */

import { describe, it, expect } from "vitest";

import type { FloatingIp, Port } from "@/lib/openstack/neutron";
import {
  fmtFipDate,
  toFloatingIpRow,
  type FipResolveContext,
} from "./use-floating-ips";

/* --------------------------------- fixtures ------------------------------- */

function ctx(over: Partial<FipResolveContext> = {}): FipResolveContext {
  return {
    extNetNameById: { "ext-1": "ext-public" },
    routerNameById: { "rtr-1": "prod-router" },
    qosNameById: { "qos-1": "gold" },
    serverNameById: { "srv-1": "web-prod-01" },
    portById: {},
    projectNameById: { "proj-1": "platform-team" },
    ...over,
  };
}

function fip(over: Partial<FloatingIp> = {}): FloatingIp {
  return {
    id: "fip-1",
    floating_ip_address: "203.0.113.7",
    floating_network_id: "ext-1",
    port_id: null,
    fixed_ip_address: null,
    status: "DOWN",
    ...over,
  };
}

function port(over: Partial<Port> = {}): Port {
  return {
    id: "port-1",
    name: "",
    status: "ACTIVE",
    network_id: "net-1",
    mac_address: "fa:16:3e:00:00:01",
    fixed_ips: [{ subnet_id: "sub-1", ip_address: "10.10.0.21" }],
    device_id: "",
    device_owner: "",
    security_groups: [],
    admin_state_up: true,
    ...over,
  };
}

/* --------------------------------- fmtFipDate ----------------------------- */

describe("fmtFipDate", () => {
  // Date AND time — the local clock is the runner's zone, so it is matched by
  // shape and the day literally.
  it("formats an ISO timestamp as an en-GB date and time", () => {
    expect(fmtFipDate("2026-06-12T09:30:00Z")).toMatch(/^12 Jun 2026, \d{2}:\d{2}$/);
  });

  it("returns an em-dash for null / undefined / empty", () => {
    expect(fmtFipDate(null)).toBe("—");
    expect(fmtFipDate(undefined)).toBe("—");
    expect(fmtFipDate("")).toBe("—");
  });

  it("returns an em-dash for an unparseable timestamp (no crash)", () => {
    expect(fmtFipDate("not-a-date")).toBe("—");
  });
});

/* ------------------------------- toFloatingIpRow -------------------------- */

describe("toFloatingIpRow — name-resolution projection", () => {
  it("projects a free FIP (port_id == null) with assoc null", () => {
    const row = toFloatingIpRow(fip({ port_id: null, status: "DOWN" }), ctx(), true);
    expect(row.assoc).toBeNull();
    expect(row.port_id).toBeNull();
  });

  it("resolves a compute port via port_details to an instance + /servers link", () => {
    const row = toFloatingIpRow(
      fip({
        port_id: "port-1",
        status: "ACTIVE",
        fixed_ip_address: "10.10.0.21",
        port_details: {
          device_id: "srv-1",
          device_owner: "compute:nova",
          fixed_ips: [{ subnet_id: "sub-1", ip_address: "10.10.0.21" }],
        },
      }),
      ctx(),
      true,
    );
    expect(row.assoc).toEqual({
      name: "web-prod-01",
      instanceId: "srv-1",
      fixedIp: "10.10.0.21",
    });
  });

  it("PREFERS port_details over the batched ports map", () => {
    const row = toFloatingIpRow(
      fip({
        port_id: "port-1",
        port_details: { device_id: "srv-1", device_owner: "compute:nova" },
      }),
      ctx({
        // The fallback ports map points elsewhere — port_details must win.
        portById: { "port-1": port({ device_id: "other", device_owner: "compute:nova" }) },
      }),
      true,
    );
    expect(row.assoc?.instanceId).toBe("srv-1");
    expect(row.assoc?.name).toBe("web-prod-01");
  });

  it("falls back to the batched ports map when port_details is absent", () => {
    const row = toFloatingIpRow(
      fip({ port_id: "port-1" }),
      ctx({
        portById: {
          "port-1": port({ device_id: "srv-1", device_owner: "compute:nova" }),
        },
      }),
      true,
    );
    expect(row.assoc).toEqual({
      name: "web-prod-01",
      instanceId: "srv-1",
      fixedIp: "10.10.0.21",
    });
  });

  it("names a router-interface port WITHOUT a /servers link (instanceId null)", () => {
    const row = toFloatingIpRow(
      fip({
        port_id: "port-1",
        port_details: {
          name: "router-gw",
          device_id: "rtr-1",
          device_owner: "network:router_interface",
        },
      }),
      ctx(),
      true,
    );
    expect(row.assoc?.instanceId).toBeNull();
    expect(row.assoc?.name).toBe("router-gw");
  });

  it("does NOT link a compute port whose server can't be named", () => {
    const row = toFloatingIpRow(
      fip({
        port_id: "port-1",
        port_details: { name: "p", device_id: "unknown", device_owner: "compute:nova" },
      }),
      ctx({ serverNameById: {} }),
      true,
    );
    expect(row.assoc?.instanceId).toBeNull();
  });

  it("resolves router / external-network / qos ids to names", () => {
    const row = toFloatingIpRow(
      fip({
        router_id: "rtr-1",
        floating_network_id: "ext-1",
        qos_policy_id: "qos-1",
      }),
      ctx(),
      true,
    );
    expect(row.router).toBe("prod-router");
    expect(row.extNet).toBe("ext-public");
    expect(row.qos).toBe("gold");
  });

  it("falls back to the raw id when a lookup misses (no crash)", () => {
    const row = toFloatingIpRow(
      fip({
        router_id: "rtr-missing",
        floating_network_id: "ext-missing",
        qos_policy_id: "qos-missing",
      }),
      ctx(),
      true,
    );
    expect(row.router).toBe("rtr-missing");
    expect(row.extNet).toBe("ext-missing");
    expect(row.qos).toBe("qos-missing");
  });

  it("leaves router / qos null when the FIP carries no such id", () => {
    const row = toFloatingIpRow(fip({ router_id: null, qos_policy_id: null }), ctx(), true);
    expect(row.router).toBeNull();
    expect(row.qos).toBeNull();
  });

  it("exposes the raw router_id as routerId (deep-links the Router cell to /routers/{id})", () => {
    const row = toFloatingIpRow(fip({ router_id: "rtr-1" }), ctx(), true);
    expect(row.routerId).toBe("rtr-1");
    // The raw id is threaded even when the name lookup misses (link still deep-links).
    const unresolved = toFloatingIpRow(fip({ router_id: "rtr-missing" }), ctx(), true);
    expect(unresolved.routerId).toBe("rtr-missing");
  });

  it("leaves routerId null when the FIP carries no router_id", () => {
    const row = toFloatingIpRow(fip({ router_id: null }), ctx(), true);
    expect(row.routerId).toBeNull();
  });

  it("resolves project_id to the project name (admin column)", () => {
    const row = toFloatingIpRow(fip({ project_id: "proj-1" }), ctx(), true);
    expect(row.project).toEqual({ name: "platform-team", id: "proj-1" });
  });

  it("leaves project undefined when the FIP has no project_id", () => {
    const row = toFloatingIpRow(fip({ project_id: undefined }), ctx(), true);
    expect(row.project).toBeUndefined();
  });

  it("projects a non-empty inlined port_forwardings onto forwardsPorts", () => {
    const row = toFloatingIpRow(
      fip({ port_id: null, port_forwardings: [{ id: "pf-1", protocol: "tcp" }] }),
      ctx(),
      true,
    );
    expect(row.forwardsPorts).toBe(true);
    expect(row.forwardingsKnown).toBe(true);
  });

  it("reads an empty array and a missing one the same way — existence only", () => {
    expect(toFloatingIpRow(fip({ port_forwardings: [] }), ctx(), true).forwardsPorts).toBe(false);
    expect(toFloatingIpRow(fip({ port_forwardings: null }), ctx(), true).forwardsPorts).toBe(false);
    expect(toFloatingIpRow(fip({}), ctx(), true).forwardsPorts).toBe(false);
  });

  it("records that a false reading proves nothing without the extension", () => {
    // `expose-port-forwarding-in-fip` absent. The array is missing because the
    // cloud does not inline it, not because there are no forwardings, and the
    // cell must not claim the address is free on that basis.
    const row = toFloatingIpRow(fip({ port_id: null, port_forwardings: null }), ctx(), false);
    expect(row.forwardsPorts).toBe(false);
    expect(row.forwardingsKnown).toBe(false);
  });
});
