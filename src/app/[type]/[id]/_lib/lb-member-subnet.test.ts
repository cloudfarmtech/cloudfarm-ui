/**
 * @vitest-environment node
 */
/**
 * lb-member-subnet.test.ts — unit tests for the Add Member `subnet_id`
 * derivation and IP-family gate. PURE, no DOM.
 */

import { describe, it, expect } from "vitest";

import type { Port } from "@/lib/openstack/neutron";
import {
  deriveMemberSubnetId,
  indexPortSubnetsByAddress,
  ipFamily,
  memberFamilyError,
  memberSubnetPicker,
} from "./lb-member-subnet";

/** Minimal port shaped only where the indexer reads it. */
function port(
  id: string,
  fixed: Array<{ ip_address: string; subnet_id: string }>,
  deviceOwner = "compute:nova",
): Port {
  return {
    id,
    name: id,
    fixed_ips: fixed,
    device_owner: deviceOwner,
  } as unknown as Port;
}

describe("indexPortSubnetsByAddress", () => {
  it("indexes every fixed IP of every port", () => {
    const index = indexPortSubnetsByAddress([
      port("p1", [{ ip_address: "10.0.0.5", subnet_id: "sub-a" }]),
      port("p2", [{ ip_address: "192.168.9.7", subnet_id: "sub-b" }]),
    ]);
    expect(index).toEqual({ "10.0.0.5": ["sub-a"], "192.168.9.7": ["sub-b"] });
  });

  it("indexes a port carrying several fixed IPs", () => {
    const index = indexPortSubnetsByAddress([
      port("p1", [
        { ip_address: "10.0.0.5", subnet_id: "sub-a" },
        { ip_address: "10.1.0.5", subnet_id: "sub-b" },
      ]),
    ]);
    expect(index["10.0.0.5"]).toEqual(["sub-a"]);
    expect(index["10.1.0.5"]).toEqual(["sub-b"]);
  });

  it("includes non-compute ports — a member need not be an instance", () => {
    // resolveMemberInstanceId filters to compute:* because it resolves an
    // INSTANCE; a subnet lookup must not inherit that narrowing.
    const index = indexPortSubnetsByAddress([
      port("p1", [{ ip_address: "10.0.0.1", subnet_id: "sub-a" }], "network:router_interface"),
      port("p2", [{ ip_address: "10.0.0.9", subnet_id: "sub-a" }], ""),
    ]);
    expect(index["10.0.0.1"]).toEqual(["sub-a"]);
    expect(index["10.0.0.9"]).toEqual(["sub-a"]);
  });

  it("dedupes two ports that share one address on ONE subnet", () => {
    const index = indexPortSubnetsByAddress([
      port("p1", [{ ip_address: "10.0.0.5", subnet_id: "sub-a" }]),
      port("p2", [{ ip_address: "10.0.0.5", subnet_id: "sub-a" }]),
    ]);
    expect(index["10.0.0.5"]).toEqual(["sub-a"]);
  });

  it("keeps both subnets when one address really is on two of them", () => {
    const index = indexPortSubnetsByAddress([
      port("p1", [{ ip_address: "10.0.0.5", subnet_id: "sub-a" }]),
      port("p2", [{ ip_address: "10.0.0.5", subnet_id: "sub-b" }]),
    ]);
    expect(index["10.0.0.5"]).toEqual(["sub-a", "sub-b"]);
  });

  it("skips entries missing an address or a subnet, and an empty port list", () => {
    const index = indexPortSubnetsByAddress([
      port("p1", [{ ip_address: "", subnet_id: "sub-a" }]),
      port("p2", [{ ip_address: "10.0.0.5", subnet_id: "" }]),
      { id: "p3", fixed_ips: undefined } as unknown as Port,
    ]);
    expect(index).toEqual({});
    expect(indexPortSubnetsByAddress([])).toEqual({});
  });
});

describe("deriveMemberSubnetId", () => {
  const index = indexPortSubnetsByAddress([
    port("p1", [{ ip_address: "10.0.0.5", subnet_id: "sub-a" }]),
    port("p2", [{ ip_address: "10.0.0.6", subnet_id: "sub-b" }]),
    port("p3", [{ ip_address: "10.0.0.6", subnet_id: "sub-c" }]),
  ]);

  it("a single match resolves to that subnet", () => {
    expect(deriveMemberSubnetId("10.0.0.5", index)).toBe("sub-a");
  });

  it("trims the entered address before matching", () => {
    expect(deriveMemberSubnetId("  10.0.0.5 ", index)).toBe("sub-a");
  });

  it("no match → null (the create proceeds without subnet_id)", () => {
    expect(deriveMemberSubnetId("172.16.0.1", index)).toBeNull();
  });

  it("an ambiguous address → null (the Subnet picker resolves it)", () => {
    expect(deriveMemberSubnetId("10.0.0.6", index)).toBeNull();
  });
});

describe("ipFamily", () => {
  it("reads v4 and v6", () => {
    expect(ipFamily("10.0.0.5")).toBe(4);
    expect(ipFamily("2001:db8::1")).toBe(6);
    expect(ipFamily("::1")).toBe(6);
  });

  it("returns null for anything it cannot read", () => {
    expect(ipFamily("")).toBeNull();
    expect(ipFamily("   ")).toBeNull();
    expect(ipFamily("not-an-ip")).toBeNull();
    expect(ipFamily("10.0.0")).toBeNull();
  });
});

describe("memberSubnetPicker", () => {
  const index = indexPortSubnetsByAddress([
    port("p1", [{ ip_address: "10.0.0.5", subnet_id: "sub-a" }]),
    port("p2", [{ ip_address: "10.0.0.6", subnet_id: "sub-b" }]),
    port("p3", [{ ip_address: "10.0.0.6", subnet_id: "sub-c" }]),
  ]);

  it("stays hidden for a unique match — the create proceeds silently", () => {
    expect(memberSubnetPicker("10.0.0.5", index)).toEqual({ revealed: false, candidateIds: ["sub-a"] });
  });

  it("reveals empty (no candidates) when no port carries the address yet", () => {
    expect(memberSubnetPicker("172.16.4.4", index)).toEqual({ revealed: true, candidateIds: [] });
  });

  it("reveals with every candidate when the address sits on more than one subnet", () => {
    expect(memberSubnetPicker("10.0.0.6", index)).toEqual({
      revealed: true,
      candidateIds: ["sub-b", "sub-c"],
    });
  });

  it("stays hidden while the address is empty or not yet a complete IPv4 shape — never pre-accuses mid-typing", () => {
    expect(memberSubnetPicker("", index)).toEqual({ revealed: false, candidateIds: [] });
    expect(memberSubnetPicker("10.0.0", index)).toEqual({ revealed: false, candidateIds: [] });
    expect(memberSubnetPicker("10.0.0.", index)).toEqual({ revealed: false, candidateIds: [] });
  });

  it("stays hidden for an IPv6 address — the fallback is IPv4-shaped only", () => {
    expect(memberSubnetPicker("2001:db8::5", index)).toEqual({ revealed: false, candidateIds: [] });
  });

  it("trims the entered address before matching", () => {
    expect(memberSubnetPicker("  10.0.0.5 ", index)).toEqual({ revealed: false, candidateIds: ["sub-a"] });
  });
});

describe("memberFamilyError", () => {
  it("blocks a v6 member on a v4 VIP", () => {
    expect(memberFamilyError("2001:db8::5", "10.0.0.10")).toBe(
      "Enter an IPv4 address. This load balancer’s VIP is IPv4.",
    );
  });

  it("blocks a v4 member on a v6 VIP", () => {
    expect(memberFamilyError("10.0.0.5", "2001:db8::10")).toBe(
      "Enter an IPv6 address. This load balancer’s VIP is IPv6.",
    );
  });

  it("passes a matching family in both directions", () => {
    expect(memberFamilyError("10.0.0.5", "10.0.0.10")).toBeUndefined();
    expect(memberFamilyError("2001:db8::5", "2001:db8::10")).toBeUndefined();
  });

  it("never blocks when either side is unreadable", () => {
    expect(memberFamilyError("", "10.0.0.10")).toBeUndefined();
    expect(memberFamilyError("10.0.0.5", "")).toBeUndefined();
    expect(memberFamilyError("nonsense", "10.0.0.10")).toBeUndefined();
  });
});
