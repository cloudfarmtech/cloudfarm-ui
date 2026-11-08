/**
 * @vitest-environment node
 */
/**
 * use-port-detail.test.ts — unit tests for the PURE Neutron → view-model
 * transforms behind the Port detail screen (`/ports/[id]`). No React, no network.
 *
 * Coverage:
 *  - `mapFixedIps`      join each fixed IP to its subnet name (undefined when the
 *                       subnets read hasn't resolved the id).
 *  - `mapAddressPairs`  IP + optional MAC; pairs carry no subnet.
 *  - `assemblePortView` raw port + name joins → PortDetailView: name / network /
 *                       owner-name fallbacks, serverName ONLY for instance owners,
 *                       port_security default-ON, and that raw device_owner /
 *                       device_id are carried for links but never as display copy.
 */

import { describe, it, expect } from "vitest";

import { assemblePortView, mapFixedIps, mapAddressPairs, type PortReads } from "./use-port-detail";
import type * as neutron from "@/lib/openstack/neutron";

/** A minimal valid Neutron port; spread overrides on top. */
function makePort(over: Partial<neutron.Port> = {}): neutron.Port {
  return {
    id: "port-1",
    name: "web-nic",
    status: "ACTIVE",
    network_id: "net-1",
    mac_address: "fa:16:3e:aa:bb:cc",
    fixed_ips: [],
    device_id: "",
    device_owner: "",
    security_groups: [],
    admin_state_up: true,
    ...over,
  };
}

function reads(over: Partial<PortReads> = {}): PortReads {
  return {
    port: over.port ?? makePort(),
    networkName: over.networkName,
    subnetNames: over.subnetNames ?? {},
    ownerName: over.ownerName,
  };
}

/* ========================================================================== *
 * mapFixedIps
 * ========================================================================== */

describe("mapFixedIps", () => {
  it("joins each fixed IP to its subnet name, undefined when unresolved", () => {
    const port = makePort({
      fixed_ips: [
        { ip_address: "10.0.0.5", subnet_id: "sub-a" },
        { ip_address: "10.0.0.6", subnet_id: "sub-x" },
      ],
    });
    const rows = mapFixedIps(port, { "sub-a": "prod-v4" });
    expect(rows[0]).toEqual({ ip: "10.0.0.5", subnetId: "sub-a", subnetName: "prod-v4" });
    expect(rows[1]).toEqual({ ip: "10.0.0.6", subnetId: "sub-x", subnetName: undefined });
  });

  it("empty fixed_ips → []", () => {
    expect(mapFixedIps(makePort({ fixed_ips: [] }), {})).toEqual([]);
  });
});

/* ========================================================================== *
 * mapAddressPairs
 * ========================================================================== */

describe("mapAddressPairs", () => {
  it("maps IP + MAC; MAC undefined when the pair has none", () => {
    const port = makePort({
      allowed_address_pairs: [
        { ip_address: "10.0.0.9", mac_address: "fa:16:3e:00:00:11" },
        { ip_address: "10.0.0.10" },
      ],
    });
    const pairs = mapAddressPairs(port);
    expect(pairs[0]).toEqual({ ip: "10.0.0.9", mac: "fa:16:3e:00:00:11" });
    expect(pairs[1]).toEqual({ ip: "10.0.0.10", mac: undefined });
  });

  it("absent allowed_address_pairs → []", () => {
    expect(mapAddressPairs(makePort())).toEqual([]);
  });
});

/* ========================================================================== *
 * assemblePortView
 * ========================================================================== */

describe("assemblePortView — identity + name fallbacks", () => {
  it("name is blank when the port is unnamed (client falls back to short id)", () => {
    expect(assemblePortView(reads({ port: makePort({ name: "  " }) })).name).toBe("");
  });

  it("networkName passes through, undefined when the network read failed", () => {
    expect(assemblePortView(reads({ networkName: "prod-vpc" })).networkName).toBe("prod-vpc");
    expect(assemblePortView(reads({ networkName: undefined })).networkName).toBeUndefined();
  });

  it("carries the network id for the link", () => {
    expect(assemblePortView(reads({ port: makePort({ network_id: "net-9" }) })).networkId).toBe("net-9");
  });
});

describe("assemblePortView — attachment: serverName only for instances, raw tokens carried not shown", () => {
  it("compute:nova → serverName set from ownerName; deviceOwner/deviceId carried", () => {
    const v = assemblePortView(
      reads({
        port: makePort({ device_owner: "compute:nova", device_id: "srv-7" }),
        ownerName: "web-prod-01",
      }),
    );
    expect(v.serverName).toBe("web-prod-01");
    expect(v.deviceOwner).toBe("compute:nova");
    expect(v.deviceId).toBe("srv-7");
  });

  it("router owner → serverName is NOT set (router name is surfaced out-of-band, not as 'Attached to')", () => {
    const v = assemblePortView(
      reads({
        port: makePort({ device_owner: "network:router_interface", device_id: "rtr-1" }),
        ownerName: "prod-router",
      }),
    );
    expect(v.serverName).toBeUndefined();
    expect(v.deviceOwner).toBe("network:router_interface");
    expect(v.deviceId).toBe("rtr-1");
  });

  it("unattached → serverName undefined, deviceOwner empty", () => {
    const v = assemblePortView(reads({ port: makePort({ device_owner: "" }) }));
    expect(v.serverName).toBeUndefined();
    expect(v.deviceOwner).toBe("");
    expect(v.deviceId).toBe("");
  });
});

describe("assemblePortView — flags, security, dns, timestamps", () => {
  it("port_security_enabled defaults to ON when the GET omits it (never silently disabled)", () => {
    expect(assemblePortView(reads({ port: makePort({ port_security_enabled: undefined }) })).portSecurityEnabled).toBe(true);
    expect(assemblePortView(reads({ port: makePort({ port_security_enabled: false }) })).portSecurityEnabled).toBe(false);
  });

  it("vnicType is undefined when blank/absent, passed through when set", () => {
    expect(assemblePortView(reads({ port: makePort() })).vnicType).toBeUndefined();
    expect(
      assemblePortView(reads({ port: makePort({ "binding:vnic_type": "direct" }) })).vnicType,
    ).toBe("direct");
  });

  it("security groups + tags pass through, defaulting to []", () => {
    expect(assemblePortView(reads({ port: makePort() })).securityGroups).toEqual([]);
    expect(assemblePortView(reads({ port: makePort() })).tags).toEqual([]);
    const v = assemblePortView(reads({ port: makePort({ security_groups: ["sg-1"], tags: ["prod"] }) }));
    expect(v.securityGroups).toEqual(["sg-1"]);
    expect(v.tags).toEqual(["prod"]);
  });

  it("dns fields undefined when blank, passed through when present", () => {
    const v = assemblePortView(reads({ port: makePort({ dns_name: "web", dns_domain: "example.org." }) }));
    expect(v.dnsName).toBe("web");
    expect(v.dnsDomain).toBe("example.org.");
    const none = assemblePortView(reads({ port: makePort({ dns_name: "  ", dns_domain: undefined }) }));
    expect(none.dnsName).toBeUndefined();
    expect(none.dnsDomain).toBeUndefined();
  });

  // Timestamps ride the view as RAW ISO — formatting and the absent-value dash
  // belong to `ValueDateTime` at render time, not to this mapper.
  it("created / updated are '' when timestamps absent, raw ISO when present", () => {
    const v = assemblePortView(reads({ port: makePort() }));
    expect(v.createdAt).toBe("");
    expect(v.updatedAt).toBe("");
    const withTs = assemblePortView(
      reads({ port: makePort({ created_at: "2026-05-12T09:14:00Z", updated_at: "2026-06-24T16:48:00Z" }) }),
    );
    expect(withTs.createdAt).toBe("2026-05-12T09:14:00Z");
    expect(withTs.updatedAt).toBe("2026-06-24T16:48:00Z");
  });

  it("fixed IPs and allowed pairs are assembled onto the view", () => {
    const v = assemblePortView(
      reads({
        port: makePort({
          fixed_ips: [{ ip_address: "10.0.0.5", subnet_id: "sub-a" }],
          allowed_address_pairs: [{ ip_address: "10.0.0.99" }],
        }),
        subnetNames: { "sub-a": "prod-v4" },
      }),
    );
    expect(v.fixedIps).toEqual([{ ip: "10.0.0.5", subnetId: "sub-a", subnetName: "prod-v4" }]);
    expect(v.allowedAddressPairs).toEqual([{ ip: "10.0.0.99", mac: undefined }]);
  });
});
