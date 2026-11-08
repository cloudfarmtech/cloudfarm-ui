/**
 * @vitest-environment node
 */
/**
 * router-config.test.ts — unit tests for the Routers (Neutron L3) list config's
 * pure business logic. No render, no network.
 *
 *  - `routerStatusLabel`     Neutron status → display label (unknown → raw)
 *  - `externalGatewayName`   gateway network_id → resolved external-network name
 *  - `routerInterfaceCount`  group ports by device_id, count this router's
 *  - `deleteEligibility`     the 3-axis delete verdict (interfaces/FIPs block,
 *                            gateway informational, BUILD never deletable)
 *
 * Expectations are transcribed from the documented contracts on each function,
 * not derived from the implementation.
 */

import { describe, it, expect } from "vitest";

import {
  type RouterGateway,
  type RouterRow,
  routerStatusLabel,
  externalGatewayName,
  routerInterfaceCount,
} from "./router-config";
import { deleteEligibility } from "./router-delete";

const gateway = (over: Partial<RouterGateway> = {}): RouterGateway => ({
  networkId: "ext-public",
  networkName: "ext-public",
  snat: true,
  fixedIps: ["203.0.113.4"],
  ...over,
});

/* ===========================================================================
 * routerStatusLabel — Neutron status bucket map.
 * ========================================================================= */

describe("routerStatusLabel", () => {
  it("maps every known Neutron router status to its friendly label", () => {
    expect(routerStatusLabel("ACTIVE")).toBe("Active");
    expect(routerStatusLabel("DOWN")).toBe("Down");
    expect(routerStatusLabel("ERROR")).toBe("Error");
    expect(routerStatusLabel("BUILD")).toBe("Building");
  });

  it("falls back to the raw label for an unknown status (never hides it)", () => {
    expect(routerStatusLabel("PENDING_CREATE")).toBe("PENDING_CREATE");
    expect(routerStatusLabel("")).toBe("");
  });
});

/* ===========================================================================
 * externalGatewayName — id→name resolution with carried-name fallback.
 * ========================================================================= */

describe("externalGatewayName", () => {
  it("resolves the gateway network_id via the id→name map when present", () => {
    const row = { gateway: gateway({ networkId: "net-1", networkName: "raw-id" }) };
    expect(externalGatewayName(row, { "net-1": "public-eu" })).toBe("public-eu");
  });

  it("falls back to the row's carried networkName when the id is NOT in the map", () => {
    // Documented contract: the row already carries the resolved name, so the map
    // is consulted first and the carried name is the fallback (not null).
    const row = { gateway: gateway({ networkId: "net-x", networkName: "ext-public" }) };
    expect(externalGatewayName(row, { "net-1": "public-eu" })).toBe("ext-public");
    expect(externalGatewayName(row)).toBe("ext-public"); // no map supplied
  });

  it("returns null (→ 'No gateway') when there is no gateway", () => {
    expect(externalGatewayName({ gateway: null })).toBeNull();
  });

  it("returns null only when the id misses the map AND no carried name exists", () => {
    const row = {
      gateway: gateway({ networkId: "net-x", networkName: "" as unknown as string }),
    };
    // map-miss + empty carried name → "" (the cell still resolves to no name);
    // a missing carried name (undefined) yields null.
    const undef = {
      gateway: gateway({ networkId: "net-x", networkName: undefined as unknown as string }),
    };
    expect(externalGatewayName(row, {})).toBe("");
    expect(externalGatewayName(undef, {})).toBeNull();
  });
});

/* ===========================================================================
 * routerInterfaceCount — group ports by device_id.
 * ========================================================================= */

describe("routerInterfaceCount", () => {
  const ports = [
    { deviceId: "r1" },
    { deviceId: "r1" },
    { deviceId: "r2" },
    { deviceId: null },
    { deviceId: "r1" },
  ];

  it("counts only the ports whose device_id is this router", () => {
    expect(routerInterfaceCount(ports, "r1")).toBe(3);
    expect(routerInterfaceCount(ports, "r2")).toBe(1);
  });

  it("returns 0 when no port belongs to the router", () => {
    expect(routerInterfaceCount(ports, "r9")).toBe(0);
  });

  it("returns 0 for an empty port list", () => {
    expect(routerInterfaceCount([], "r1")).toBe(0);
  });

  it("ignores ports with a null device_id (unbound)", () => {
    expect(routerInterfaceCount([{ deviceId: null }, { deviceId: null }], "r1")).toBe(0);
  });
});

/* ===========================================================================
 * deleteEligibility — the 3-axis verdict.
 * ========================================================================= */

describe("deleteEligibility", () => {
  const mkRow = (
    over: Partial<Pick<RouterRow, "status" | "gateway" | "interfaces" | "floatingIps">> = {},
  ): Pick<RouterRow, "status" | "gateway" | "interfaces" | "floatingIps"> => ({
    status: "ACTIVE",
    gateway: null,
    interfaces: [],
    floatingIps: [],
    ...over,
  });

  const iface = { portId: "p", subnetName: "s", cidr: "c", networkName: "n", networkId: "ni", fixedIp: "ip", portStatus: "ACTIVE" as const, adminStateUp: true };
  const fip = { id: "f", floatingIp: "1.1.1.1", fixedIp: "10.0.0.1", instance: "—", instanceId: null, portId: null };

  it("CAN delete a bare router (no interfaces, no FIPs, no gateway)", () => {
    const v = deleteEligibility(mkRow());
    expect(v.canDelete).toBe(true);
    expect(v.blockedByInterfaces).toBe(false);
    expect(v.blockedByFips).toBe(false);
  });

  it("CANNOT delete while interfaces are attached", () => {
    const v = deleteEligibility(mkRow({ interfaces: [iface] }));
    expect(v.canDelete).toBe(false);
    expect(v.blockedByInterfaces).toBe(true);
    expect(v.interfaces).toBe(1);
  });

  it("CANNOT delete while floating IPs are associated", () => {
    const v = deleteEligibility(mkRow({ floatingIps: [fip] }));
    expect(v.canDelete).toBe(false);
    expect(v.blockedByFips).toBe(true);
    expect(v.floatingIps).toBe(1);
  });

  it("a gateway ALONE never blocks the delete (informational — auto-clears)", () => {
    const v = deleteEligibility(mkRow({ gateway: gateway() }));
    expect(v.canDelete).toBe(true);
    expect(v.hasGateway).toBe(true);
    expect(v.gatewayInformational).toBe(true);
    expect(v.blockedByInterfaces).toBe(false);
    expect(v.blockedByFips).toBe(false);
  });

  it("CAN delete when interfaces AND FIPs are empty regardless of the gateway", () => {
    expect(deleteEligibility(mkRow({ gateway: gateway() })).canDelete).toBe(true);
    expect(deleteEligibility(mkRow({ gateway: null })).canDelete).toBe(true);
  });

  it("a BUILD (provisioning) router is never deletable, even when otherwise clear", () => {
    const v = deleteEligibility(mkRow({ status: "BUILD" }));
    expect(v.building).toBe(true);
    expect(v.canDelete).toBe(false);
  });

  it("surfaces both blockers together when interfaces AND FIPs are present", () => {
    const v = deleteEligibility(mkRow({ interfaces: [iface, iface], floatingIps: [fip] }));
    expect(v.interfaces).toBe(2);
    expect(v.floatingIps).toBe(1);
    expect(v.blockedByInterfaces).toBe(true);
    expect(v.blockedByFips).toBe(true);
    expect(v.canDelete).toBe(false);
  });
});
