/**
 * @vitest-environment node
 */
/**
 * use-security-groups.test.ts — unit tests for the Security Groups LIST
 * data layer's PURE mappers (no network):
 *  - `protocolLabel`          tcp/udp/… → "TCP"; null → "Any"
 *  - `portsLabel`             min–max / single / "Any" / ICMP "Type T / Code C"
 *  - `remoteLabel`            CIDR / remote_group_id→name / intra-group / "Any"
 *  - `toRuleLite`             Neutron rule → compact lite row
 *  - `securityGroupNameMap`   id→name map (name falls back to id)
 *  - `toSecurityGroupRow`     Neutron group → status-free list row
 *  - `fmtDate`                ISO → "07 Jun 2026, HH:MM" (date and time)
 */

import { describe, it, expect } from "vitest";

import type * as neutron from "@/lib/openstack/neutron";
import {
  protocolLabel,
  portsLabel,
  remoteLabel,
  toRuleLite,
  securityGroupNameMap,
  toSecurityGroupRow,
  fmtDate,
} from "./use-security-groups";

function mkRule(over: Partial<neutron.SecurityGroupRule> = {}): neutron.SecurityGroupRule {
  return {
    id: "r-1",
    direction: "ingress",
    protocol: "tcp",
    port_range_min: 80,
    port_range_max: 80,
    remote_ip_prefix: null,
    remote_group_id: null,
    ethertype: "IPv4",
    ...over,
  };
}

function mkGroup(over: Partial<neutron.SecurityGroup> = {}): neutron.SecurityGroup {
  return {
    id: "sg-web",
    name: "web-tier",
    description: "public ingress",
    security_group_rules: [],
    shared: false,
    project_id: "proj-1",
    created_at: "2026-06-07T09:14:00Z",
    ...over,
  };
}

/* -------------------------------- protocolLabel --------------------------- */

describe("protocolLabel", () => {
  it("upper-cases a known protocol", () => {
    expect(protocolLabel("tcp")).toBe("TCP");
    expect(protocolLabel("icmpv6")).toBe("ICMPV6");
  });

  it("maps null / undefined → 'Any'", () => {
    expect(protocolLabel(null)).toBe("Any");
    expect(protocolLabel(undefined)).toBe("Any");
  });
});

/* -------------------------------- portsLabel ------------------------------ */

describe("portsLabel", () => {
  it("single port when min === max", () => {
    expect(portsLabel(mkRule({ port_range_min: 443, port_range_max: 443 }))).toBe("443");
  });

  it("renders a range min–max", () => {
    expect(portsLabel(mkRule({ port_range_min: 1, port_range_max: 65535 }))).toBe("1–65535");
  });

  it("'Any' when both are null", () => {
    expect(portsLabel(mkRule({ port_range_min: null, port_range_max: null }))).toBe("Any");
  });

  it("ICMP renders Type/Code, not ports", () => {
    expect(portsLabel(mkRule({ protocol: "icmp", port_range_min: 8, port_range_max: 0 }))).toBe("Type 8 / Code 0");
    expect(portsLabel(mkRule({ protocol: "icmpv6", port_range_min: null, port_range_max: null }))).toBe("Type Any / Code Any");
  });

  it("ICMPv6 as Neutron returns it (`ipv6-icmp`) renders Type/Code, not ports", () => {
    expect(portsLabel(mkRule({ protocol: "ipv6-icmp", port_range_min: 128, port_range_max: 0 }))).toBe("Type 128 / Code 0");
  });
});

/* -------------------------------- remoteLabel ----------------------------- */

describe("remoteLabel", () => {
  it("prefers the CIDR (remote_ip_prefix)", () => {
    expect(remoteLabel(mkRule({ remote_ip_prefix: "10.8.0.0/16" }))).toBe("10.8.0.0/16");
  });

  it("resolves remote_group_id to the peer group NAME via the map", () => {
    expect(remoteLabel(mkRule({ remote_group_id: "sg-db" }), { "sg-db": "db-tier" })).toBe("db-tier");
  });

  it("intra-group shows the group's own name with NO 'self ·' prefix", () => {
    const out = remoteLabel(mkRule({ remote_group_id: "sg-web" }), { "sg-web": "web-tier" });
    expect(out).toBe("web-tier");
    expect(out).not.toContain("self");
  });

  it("falls back to the raw id ONLY when the name is unknown", () => {
    expect(remoteLabel(mkRule({ remote_group_id: "sg-x" }), {})).toBe("sg-x");
  });

  it("'Any' when neither remote is set", () => {
    expect(remoteLabel(mkRule({ remote_ip_prefix: null, remote_group_id: null }))).toBe("Any");
  });
});

/* -------------------------------- toRuleLite ------------------------------ */

describe("toRuleLite", () => {
  it("projects direction / ether / humanised protocol / ports / remote", () => {
    const lite = toRuleLite(
      mkRule({ direction: "ingress", ethertype: "IPv4", protocol: "tcp", port_range_min: 22, port_range_max: 22, remote_group_id: "sg-bastion" }),
      { "sg-bastion": "bastion" },
    );
    expect(lite).toEqual({ direction: "ingress", ether: "IPv4", protocol: "TCP", ports: "22", remote: "bastion" });
  });
});

/* ---------------------------- securityGroupNameMap ------------------------ */

describe("securityGroupNameMap", () => {
  it("builds an id→name map", () => {
    const map = securityGroupNameMap([mkGroup({ id: "a", name: "web" }), mkGroup({ id: "b", name: "db" })]);
    expect(map).toEqual({ a: "web", b: "db" });
  });

  it("falls back to the id when the name is blank", () => {
    expect(securityGroupNameMap([mkGroup({ id: "a", name: "  " })])).toEqual({ a: "a" });
  });

  it("returns {} for undefined input", () => {
    expect(securityGroupNameMap(undefined)).toEqual({});
  });
});

/* ----------------------------- toSecurityGroupRow ------------------------- */

describe("toSecurityGroupRow", () => {
  it("counts rules from the embedded security_group_rules (no join)", () => {
    const row = toSecurityGroupRow(mkGroup({ security_group_rules: [mkRule(), mkRule(), mkRule()] }));
    expect(row.rules).toHaveLength(3);
  });

  it("flags the `default` group as un-deletable", () => {
    expect(toSecurityGroupRow(mkGroup({ name: "default" })).isDefault).toBe(true);
    expect(toSecurityGroupRow(mkGroup({ name: "web-tier" })).isDefault).toBe(false);
  });

  it("name falls back to the id when blank (never fabricated)", () => {
    expect(toSecurityGroupRow(mkGroup({ id: "sg-zz", name: "  " })).name).toBe("sg-zz");
  });

  it("carries NO status / admin-state field (status-free list — not fabricated)", () => {
    const row = toSecurityGroupRow(mkGroup());
    expect("status" in row).toBe(false);
    expect("adminStateUp" in row).toBe(false);
    expect("admin_state_up" in row).toBe(false);
  });

  it("resolves each embedded rule's remote via the name map", () => {
    const row = toSecurityGroupRow(
      mkGroup({ security_group_rules: [mkRule({ remote_group_id: "sg-db" })] }),
      { "sg-db": "db-tier" },
    );
    expect(row.rules[0].remote).toBe("db-tier");
  });
});

/* ---------------------------------- fmtDate ------------------------------- */

describe("fmtDate", () => {
  // Date AND time. The clock is the runner's local zone, so the time is
  // matched by shape and the day literally.
  it("formats an ISO timestamp as DD Mon YYYY plus the time", () => {
    expect(fmtDate("2026-06-07T09:14:00Z")).toMatch(/^07 Jun 2026, \d{2}:\d{2}$/);
  });

  it("returns a dash for null / undefined / unparseable input", () => {
    expect(fmtDate(null)).toBe("—");
    expect(fmtDate(undefined)).toBe("—");
    expect(fmtDate("not-a-date")).toBe("—");
  });
});
