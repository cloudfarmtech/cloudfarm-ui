/**
 * @vitest-environment node
 */
/**
 * security-groups-detail-view.test.ts — unit tests for the detail page's PURE
 * view helpers (no React, no network):
 *  - `portRangeLabel`  min–max / single / "Any", and "Type T / Code C" for ICMP
 *    (the two fields carry type/code, NEVER ports).
 *  - `ruleActionSummary`  the row-identity token folded into the Delete rule
 *    accessible label.
 */

import { describe, it, expect } from "vitest";

import { portRangeLabel, protocolLabel, ruleActionSummary, type SecurityGroupRule, MOCK_SECURITY_GROUP } from "./security-groups-detail-view";

type Range = Pick<SecurityGroupRule, "protocol" | "portMin" | "portMax">;
const rng = (over: Partial<Range>): Range => ({ protocol: "tcp", portMin: null, portMax: null, ...over });

describe("portRangeLabel", () => {
  it("renders a single port when min === max", () => {
    expect(portRangeLabel(rng({ portMin: 22, portMax: 22 }))).toBe("22");
  });

  it("renders min–max for a real range", () => {
    expect(portRangeLabel(rng({ portMin: 1, portMax: 65535 }))).toBe("1–65535");
  });

  it("renders 'Any' when both ports are null", () => {
    expect(portRangeLabel(rng({ portMin: null, portMax: null }))).toBe("Any");
  });

  it("renders ICMP type/code (never 'port') for icmp", () => {
    expect(portRangeLabel(rng({ protocol: "icmp", portMin: 8, portMax: 0 }))).toBe("Type 8 / Code 0");
  });

  it("renders ICMPv6 type/code, with Any for absent fields", () => {
    expect(portRangeLabel(rng({ protocol: "icmpv6", portMin: 128, portMax: null }))).toBe("Type 128 / Code Any");
    expect(portRangeLabel(rng({ protocol: "icmpv6", portMin: null, portMax: null }))).toBe("Type Any / Code Any");
  });

  it("renders type/code for the `ipv6-icmp` Neutron stores and returns for ICMPv6", () => {
    expect(portRangeLabel(rng({ protocol: "ipv6-icmp", portMin: 128, portMax: 0 }))).toBe("Type 128 / Code 0");
    expect(portRangeLabel(rng({ protocol: "ipv6-icmp", portMin: null, portMax: null }))).toBe("Type Any / Code Any");
  });

  it("never says 'port' for an ICMP rule", () => {
    expect(portRangeLabel(rng({ protocol: "icmp", portMin: 8, portMax: 0 })).toLowerCase()).not.toContain("port");
  });
});

describe("protocolLabel — the table says what the dialog offered", () => {
  it.each([
    [null, "Any"],
    ["tcp", "TCP"],
    ["udp", "UDP"],
    ["sctp", "SCTP"],
    ["icmp", "ICMP"],
    ["ipv6-icmp", "ICMPv6"],
    ["icmpv6", "ICMPv6"],
    ["47", "Protocol 47"],
    ["vrrp", "VRRP"],
  ])("renders %s as %s", (stored, expected) => {
    expect(protocolLabel(stored as string | null)).toBe(expected);
  });
});

type Identity = Pick<SecurityGroupRule, "direction" | "ether" | "protocol" | "portMin" | "portMax" | "remote">;
const identity = (over: Partial<Identity>): Identity => ({
  direction: "ingress",
  ether: "IPv4",
  protocol: null,
  portMin: null,
  portMax: null,
  remote: { kind: "any" },
  ...over,
});

describe("ruleActionSummary", () => {
  it("reads direction + ether when there is no protocol", () => {
    expect(ruleActionSummary(identity({ direction: "egress", ether: "IPv4" }))).toBe("Egress IPv4 from anywhere");
  });

  it("distinguishes the IPv4/IPv6 twin of an otherwise-identical any/any rule", () => {
    const v4 = ruleActionSummary(identity({ direction: "egress", ether: "IPv4" }));
    const v6 = ruleActionSummary(identity({ direction: "egress", ether: "IPv6" }));
    expect(v4).not.toBe(v6);
  });

  it("appends the protocol and port for a bound rule", () => {
    expect(ruleActionSummary(identity({ protocol: "tcp", portMin: 80, portMax: 80 }))).toBe("Ingress IPv4 TCP 80 from anywhere");
  });

  it("omits the port when the protocol allows any port", () => {
    expect(ruleActionSummary(identity({ protocol: "tcp" }))).toBe("Ingress IPv4 TCP from anywhere");
  });

  it("every MOCK_SECURITY_GROUP rule gets a unique summary", () => {
    const summaries = MOCK_SECURITY_GROUP.rules.map(ruleActionSummary);
    expect(new Set(summaries).size).toBe(MOCK_SECURITY_GROUP.rules.length);
  });
});

describe("ruleActionSummary names the remote", () => {
  const base = { direction: "ingress", ether: "IPv4", protocol: "tcp", portMin: 80, portMax: 80 } as const;

  it("names a CIDR remote", () => {
    expect(ruleActionSummary({ ...base, remote: { kind: "cidr", cidr: "0.0.0.0/0" } })).toBe(
      "Ingress IPv4 TCP 80 from 0.0.0.0/0",
    );
  });

  it("distinguishes two rules that differ only by remote", () => {
    const a = ruleActionSummary({ ...base, remote: { kind: "cidr", cidr: "0.0.0.0/0" } });
    const b = ruleActionSummary({ ...base, remote: { kind: "cidr", cidr: "198.51.100.0/24" } });
    expect(a).not.toBe(b);
  });

  it("names a peer group", () => {
    expect(
      ruleActionSummary({ ...base, remote: { kind: "group", group: "cache-tier", groupId: "c1" } }),
    ).toBe("Ingress IPv4 TCP 80 from cache-tier");
  });

  it("names an intra-group rule as this group", () => {
    expect(
      ruleActionSummary({ ...base, remote: { kind: "group", group: "web-tier", self: true } }),
    ).toBe("Ingress IPv4 TCP 80 from this group");
  });

  it("names an unrestricted remote as anywhere", () => {
    expect(ruleActionSummary({ ...base, remote: { kind: "any" } })).toBe(
      "Ingress IPv4 TCP 80 from anywhere",
    );
  });

  it("reads direction and ether alone for a protocol-less rule", () => {
    expect(
      ruleActionSummary({
        direction: "egress",
        ether: "IPv6",
        protocol: null,
        portMin: null,
        portMax: null,
        remote: { kind: "any" },
      }),
    ).toBe("Egress IPv6 from anywhere");
  });
});
