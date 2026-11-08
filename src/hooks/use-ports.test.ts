/**
 * @vitest-environment node
 */
/**
 * use-ports.test.ts — unit tests for the Ports list data layer's PURE helpers
 * (no network — that lives behind TanStack Query):
 *  - `toPortRow`             raw neutron.Port → PortRow projection
 *  - `anyPortTransitioning`  the BUILD predicate driving the transition poll
 *  - `PORT_POLL_INTERVAL_MS` the documented poll cadence
 *
 * Mapping expectations are transcribed from the `toPortRow` contract (name kept
 * verbatim incl. empty; device_owner/device_id ride through raw; fixed_ips →
 * {ip, subnetId}; joined names passed in), NOT derived from the implementation.
 */

import { describe, it, expect } from "vitest";

import type * as neutron from "@/lib/openstack/neutron";
import {
  PORT_POLL_INTERVAL_MS,
  anyPortTransitioning,
  toPortRow,
} from "./use-ports";

function mkPort(over: Partial<neutron.Port> = {}): neutron.Port {
  return {
    id: "b1c2d3e4-1a2b-4c3d-8e4f-0a1b2c3d4e50",
    name: "web-01-eth0",
    status: "ACTIVE",
    network_id: "a1b2c3d4-1e2f-4a3b-8c4d-0f1a2b3c4d50",
    mac_address: "fa:16:3e:11:22:33",
    fixed_ips: [{ subnet_id: "sub-1", ip_address: "10.0.0.11" }],
    device_id: "d4e5f6a7-4b5c-4d6e-9f7a-3c4d5e6f7a83",
    device_owner: "compute:nova",
    security_groups: ["sg-default", "sg-web"],
    admin_state_up: true,
    port_security_enabled: true,
    "binding:vnic_type": "normal",
    project_id: "proj-1",
    tags: ["prod"],
    description: "primary NIC",
    created_at: "2026-07-01T00:00:00Z",
    updated_at: "2026-07-02T00:00:00Z",
    ...over,
  } as neutron.Port;
}

/* ===========================================================================
 * toPortRow — mapping fidelity.
 * ========================================================================= */

describe("toPortRow — mapping fidelity", () => {
  it("projects every field of a fully-populated port, joining the passed names", () => {
    const row = toPortRow(mkPort(), { networkName: "prod-vpc", serverName: "web-01" });
    expect(row).toEqual({
      id: "b1c2d3e4-1a2b-4c3d-8e4f-0a1b2c3d4e50",
      name: "web-01-eth0",
      networkId: "a1b2c3d4-1e2f-4a3b-8c4d-0f1a2b3c4d50",
      networkName: "prod-vpc",
      fixedIps: [{ ip: "10.0.0.11", subnetId: "sub-1" }],
      status: "ACTIVE",
      adminStateUp: true,
      macAddress: "fa:16:3e:11:22:33",
      deviceOwner: "compute:nova",
      deviceId: "d4e5f6a7-4b5c-4d6e-9f7a-3c4d5e6f7a83",
      serverName: "web-01",
      securityGroups: ["sg-default", "sg-web"],
      portSecurityEnabled: true,
      vnicType: "normal",
      projectId: "proj-1",
      tags: ["prod"],
      description: "primary NIC",
      createdAt: "2026-07-01T00:00:00Z",
      updatedAt: "2026-07-02T00:00:00Z",
    });
  });

  it("keeps an empty name VERBATIM (the name cell owns the short-id fallback)", () => {
    expect(toPortRow(mkPort({ name: "" })).name).toBe("");
  });

  it("names default to undefined when not passed (columns fall back to ids)", () => {
    const row = toPortRow(mkPort());
    expect(row.networkName).toBeUndefined();
    expect(row.serverName).toBeUndefined();
  });

  it("empty device_owner maps through as-is (the unattached signal)", () => {
    expect(toPortRow(mkPort({ device_owner: "" })).deviceOwner).toBe("");
  });

  it("maps fixed_ips[] to {ip, subnetId} rows, preserving order", () => {
    const row = toPortRow(
      mkPort({
        fixed_ips: [
          { subnet_id: "s1", ip_address: "10.0.0.5" },
          { subnet_id: "s2", ip_address: "10.0.1.5" },
        ],
      }),
    );
    expect(row.fixedIps).toEqual([
      { ip: "10.0.0.5", subnetId: "s1" },
      { ip: "10.0.1.5", subnetId: "s2" },
    ]);
  });

  it("tolerates a missing fixed_ips / security_groups / tags array → empty", () => {
    const p = mkPort();
    delete (p as unknown as Record<string, unknown>).fixed_ips;
    delete (p as unknown as Record<string, unknown>).security_groups;
    delete (p as unknown as Record<string, unknown>).tags;
    const row = toPortRow(p);
    expect(row.fixedIps).toEqual([]);
    expect(row.securityGroups).toEqual([]);
    expect(row.tags).toEqual([]);
  });

  it("port_security_enabled defaults to false when the wire omits it", () => {
    const p = mkPort();
    delete (p as unknown as Record<string, unknown>).port_security_enabled;
    expect(toPortRow(p).portSecurityEnabled).toBe(false);
  });

  it("falls back to tenant_id when project_id is absent", () => {
    const p = mkPort({ project_id: undefined, tenant_id: "tenant-9" });
    expect(toPortRow(p).projectId).toBe("tenant-9");
  });

  it("carries admin_state_up independently of status", () => {
    expect(toPortRow(mkPort({ admin_state_up: false, status: "ACTIVE" })).adminStateUp).toBe(false);
    expect(toPortRow(mkPort({ admin_state_up: true, status: "DOWN" })).adminStateUp).toBe(true);
  });
});

/* ===========================================================================
 * anyPortTransitioning — BUILD drives the always-on transition poll.
 * ========================================================================= */

describe("anyPortTransitioning", () => {
  it("true when ANY port is BUILD (provisioning)", () => {
    expect(anyPortTransitioning([mkPort({ status: "ACTIVE" }), mkPort({ status: "BUILD" })])).toBe(
      true,
    );
  });
  it("false when every port is settled (ACTIVE / DOWN / ERROR)", () => {
    expect(
      anyPortTransitioning([
        mkPort({ status: "ACTIVE" }),
        mkPort({ status: "DOWN" }),
        mkPort({ status: "ERROR" }),
      ]),
    ).toBe(false);
  });
  it("false for an empty list and for undefined input", () => {
    expect(anyPortTransitioning([])).toBe(false);
    expect(anyPortTransitioning(undefined)).toBe(false);
  });
});

describe("PORT_POLL_INTERVAL_MS", () => {
  it("is the documented 5s transition cadence", () => {
    expect(PORT_POLL_INTERVAL_MS).toBe(5000);
  });
});

/**
 * The router-name join. It rides `PortRowNames` exactly like the network and
 * server names do, and it is keyed by device id for EVERY port — `attachmentOf`
 * decides which ports are router-attached, so a non-router device id simply
 * misses the map rather than needing a second predicate here.
 */
describe("toPortRow — router name", () => {
  it("carries a resolved router name through", () => {
    const row = toPortRow(
      mkPort({ device_owner: "network:router_interface", device_id: "rtr-1" }),
      { routerName: "edge-router" },
    );
    expect(row.routerName).toBe("edge-router");
  });

  it("leaves it undefined when the best-effort read resolved nothing", () => {
    const row = toPortRow(mkPort({ device_owner: "network:router_interface", device_id: "rtr-1" }));
    expect(row.routerName).toBeUndefined();
  });
});
