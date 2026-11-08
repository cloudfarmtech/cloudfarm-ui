/**
 * use-security-group-detail-actions.test.ts — unit tests for the PURE
 * Neutron rule-body builders behind the Add-Rule submit (no React, no network):
 *  - `buildRuleBody`    validated draft + owning group id → single POST body
 *  - `buildRuleBodies`  fan-out: the single Port-range field naming several port
 *                       groups ("80,443" / "80,1000-2000") → N bodies, one per entry
 *
 * Contracts asserted: direction/ethertype/protocol mapped from the CURRENT draft
 * fields (a preset is only a prefill); ports come from the single Port-range
 * field via the parser (single-POST seam = the FIRST entry); ICMP type/code ride
 * in the two port fields; EXACTLY one of remote_ip_prefix / remote_group_id /
 * none; `remote_address_group_id` is NEVER sent; `security_group_id` is injected.
 * The fan-out emits ONE body per parsed port group with EVERY non-port field
 * identical across bodies (same shape as the single-POST path; only count +
 * port_range_min/max differ).
 *
 * The `addRule` outcome section below drives the REAL hook (Neutron mocked,
 * `trackBulkOperation` kept real — mirrors use-database-list-actions.test.ts)
 * to assert what `addRule` RESOLVES with, so the dialog can decide whether to
 * stay open on a rejection. The toast/copy grammar itself is not asserted
 * here.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";

/* Partial mock: only `createSecurityGroupRule` is replaced — everything else
 * (incl. the pure builders under test above) keeps hitting the real module. */
vi.mock("@/lib/openstack/neutron", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/neutron")>();
  return { ...actual, createSecurityGroupRule: vi.fn() };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

import {
  type AddRuleDraft,
  initialDraft,
} from "@/app/[type]/[id]/_components/add-rule-validate";
import type { SecurityGroupDetailView } from "@/app/[type]/[id]/_components/security-groups-detail-view";
import * as neutron from "@/lib/openstack/neutron";
import {
  buildRuleBody,
  buildRuleBodies,
  useSecurityGroupDetailActions,
} from "./use-security-group-detail-actions";

const SG = "sg-1111-2222";

const draft = (over: Partial<AddRuleDraft> = {}): AddRuleDraft => ({
  ...initialDraft(),
  ...over,
});

describe("buildRuleBody — base fields + injection", () => {
  it("always injects the owning security_group_id and maps direction + ethertype", () => {
    const body = buildRuleBody(draft({ direction: "egress", ethertype: "IPv6", remoteKind: "any" }), SG);
    expect(body.security_group_id).toBe(SG);
    expect(body.direction).toBe("egress");
    expect(body.ethertype).toBe("IPv6");
  });

  it("NEVER sends remote_address_group_id", () => {
    const body = buildRuleBody(draft(), SG);
    expect("remote_address_group_id" in body).toBe(false);
  });
});

describe("buildRuleBody — protocol + ports from the current fields", () => {
  it("TCP with a single port → port_range_min/max = that port", () => {
    const body = buildRuleBody(draft({ protocol: "tcp", portRange: "22", remoteKind: "any" }), SG);
    expect(body.protocol).toBe("tcp");
    expect(body.port_range_min).toBe(22);
    expect(body.port_range_max).toBe(22);
  });

  it("TCP with a range → ports ride in port_range_min/max", () => {
    const body = buildRuleBody(draft({ protocol: "tcp", portRange: "8000-8100", remoteKind: "any" }), SG);
    expect(body.protocol).toBe("tcp");
    expect(body.port_range_min).toBe(8000);
    expect(body.port_range_max).toBe(8100);
  });

  it("single-POST seam: a multi-group list emits the FIRST entry only", () => {
    const body = buildRuleBody(draft({ protocol: "tcp", portRange: "80,443", remoteKind: "any" }), SG);
    expect(body.port_range_min).toBe(80);
    expect(body.port_range_max).toBe(80);
  });

  it("TCP with blank ports → all ports (no range fields)", () => {
    const body = buildRuleBody(draft({ protocol: "tcp", portRange: "", remoteKind: "any" }), SG);
    expect(body.protocol).toBe("tcp");
    expect("port_range_min" in body).toBe(false);
    expect("port_range_max" in body).toBe(false);
  });

  it("ICMP → icmp with NO port range (min/max omitted)", () => {
    const body = buildRuleBody(draft({ protocol: "icmp", remoteKind: "any" }), SG);
    expect(body.protocol).toBe("icmp");
    expect("port_range_min" in body).toBe(false);
    expect("port_range_max" in body).toBe(false);
  });

  it("ICMPv6 → type rides in port_range_min, code in port_range_max", () => {
    const body = buildRuleBody(
      draft({ protocol: "icmpv6", icmpType: "128", icmpCode: "0", remoteKind: "any" }),
      SG,
    );
    expect(body.protocol).toBe("icmpv6");
    expect(body.port_range_min).toBe(128);
    expect(body.port_range_max).toBe(0);
  });

  it("'any' protocol → no protocol and no ports", () => {
    const body = buildRuleBody(draft({ protocol: "any", remoteKind: "any" }), SG);
    expect("protocol" in body).toBe(false);
    expect("port_range_min" in body).toBe(false);
    expect("port_range_max" in body).toBe(false);
  });

  it("custom protocol number → protocol is the number as a string, no ports", () => {
    const body = buildRuleBody(
      draft({ protocol: "custom", customProto: "47", remoteKind: "any" }),
      SG,
    );
    expect(body.protocol).toBe("47");
    expect("port_range_min" in body).toBe(false);
  });
});

describe("buildRuleBody — remote is exactly one of CIDR / group / none", () => {
  it("CIDR remote → remote_ip_prefix only, never remote_group_id", () => {
    const body = buildRuleBody(draft({ remoteKind: "cidr", cidr: "  10.8.0.0/16 " }), SG);
    expect(body.remote_ip_prefix).toBe("10.8.0.0/16");
    expect("remote_group_id" in body).toBe(false);
  });

  it("a blank CIDR sends neither remote field", () => {
    const body = buildRuleBody(draft({ remoteKind: "cidr", cidr: "   " }), SG);
    expect("remote_ip_prefix" in body).toBe(false);
    expect("remote_group_id" in body).toBe(false);
  });

  it("peer-group 'self' → remote_group_id = this group's own id", () => {
    const body = buildRuleBody(draft({ remoteKind: "group", peerGroup: "self" }), SG);
    expect(body.remote_group_id).toBe(SG);
    expect("remote_ip_prefix" in body).toBe(false);
  });

  it("a chosen peer-group id → remote_group_id = that id", () => {
    const body = buildRuleBody(draft({ remoteKind: "group", peerGroup: "peer-9999" }), SG);
    expect(body.remote_group_id).toBe("peer-9999");
    expect("remote_ip_prefix" in body).toBe(false);
  });

  it("'any' remote → neither remote field is sent", () => {
    const body = buildRuleBody(draft({ remoteKind: "any" }), SG);
    expect("remote_ip_prefix" in body).toBe(false);
    expect("remote_group_id" in body).toBe(false);
  });
});

describe("buildRuleBody — description trimming", () => {
  it("includes a trimmed non-empty description", () => {
    expect(buildRuleBody(draft({ desc: "  ssh from vpn " }), SG).description).toBe("ssh from vpn");
  });

  it("omits an empty / whitespace description", () => {
    expect("description" in buildRuleBody(draft({ desc: "   " }), SG)).toBe(false);
  });
});

/* ===========================================================================
 * buildRuleBodies — fan-out: ONE body per parsed port group. A port protocol
 * whose Port-range names several groups yields N bodies; everything else
 * collapses to exactly one body (identical to the single-POST path).
 * ========================================================================= */

/** Strip the per-entry port fields so the SHARED shape can be compared. */
function withoutPorts(body: neutron.CreateSecurityGroupRuleBody) {
  /* eslint-disable @typescript-eslint/no-unused-vars */
  const { port_range_min, port_range_max, ...rest } = body;
  /* eslint-enable @typescript-eslint/no-unused-vars */
  return rest;
}

describe("buildRuleBodies — single-body collapse (count === 1)", () => {
  it("a single port → exactly one body with min === max", () => {
    const bodies = buildRuleBodies(draft({ protocol: "tcp", portRange: "22", remoteKind: "any" }), SG);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ protocol: "tcp", port_range_min: 22, port_range_max: 22 });
  });

  it("a single range → exactly one {min,max} body", () => {
    const bodies = buildRuleBodies(draft({ protocol: "tcp", portRange: "1000-2000", remoteKind: "any" }), SG);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ port_range_min: 1000, port_range_max: 2000 });
  });

  it("blank ports → one body, no port fields", () => {
    const bodies = buildRuleBodies(draft({ protocol: "tcp", portRange: "", remoteKind: "any" }), SG);
    expect(bodies).toHaveLength(1);
    expect("port_range_min" in bodies[0]).toBe(false);
  });

  it("ICMP → exactly one body, no port fields from the Port-range path", () => {
    const bodies = buildRuleBodies(draft({ protocol: "icmp", remoteKind: "any" }), SG);
    expect(bodies).toHaveLength(1);
    expect("port_range_min" in bodies[0]).toBe(false);
  });

  it("'any' protocol → exactly one body, no protocol and no ports", () => {
    const bodies = buildRuleBodies(draft({ protocol: "any", remoteKind: "any" }), SG);
    expect(bodies).toHaveLength(1);
    expect("protocol" in bodies[0]).toBe(false);
    expect("port_range_min" in bodies[0]).toBe(false);
  });

  it("custom protocol → exactly one body (no Port-range fan-out for non-port protocols)", () => {
    const bodies = buildRuleBodies(draft({ protocol: "custom", customProto: "47", remoteKind: "any" }), SG);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].protocol).toBe("47");
  });

  it("collapsed body is byte-identical to the single-POST buildRuleBody", () => {
    const d = draft({ protocol: "tcp", portRange: "22", remoteKind: "cidr", cidr: "10.0.0.0/24", desc: "ssh" });
    expect(buildRuleBodies(d, SG)).toEqual([buildRuleBody(d, SG)]);
  });
});

describe("buildRuleBodies — fan-out (count === N)", () => {
  it("a comma list '80,443' → 2 bodies, TCP 80 + TCP 443", () => {
    const bodies = buildRuleBodies(draft({ protocol: "tcp", portRange: "80,443", remoteKind: "any" }), SG);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ protocol: "tcp", port_range_min: 80, port_range_max: 80 });
    expect(bodies[1]).toMatchObject({ protocol: "tcp", port_range_min: 443, port_range_max: 443 });
  });

  it("the 'Web (80, 443)' preset path fans out the same — driven by the current fields, not the key", () => {
    // The preset only prefills protocol + portRange; the builder reads the
    // current fields, so preset:"web" with the prefilled values must fan out identically.
    const bodies = buildRuleBodies(
      draft({ preset: "web", protocol: "tcp", portRange: "80,443", remoteKind: "any" }),
      SG,
    );
    expect(bodies.map((b) => [b.port_range_min, b.port_range_max])).toEqual([
      [80, 80],
      [443, 443],
    ]);
  });

  it("a mixed list '80,1000-2000' → a single-port body + a range body", () => {
    const bodies = buildRuleBodies(draft({ protocol: "tcp", portRange: "80,1000-2000", remoteKind: "any" }), SG);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ port_range_min: 80, port_range_max: 80 });
    expect(bodies[1]).toMatchObject({ port_range_min: 1000, port_range_max: 2000 });
  });

  it("EVERY non-port field is identical across the fanned-out bodies", () => {
    const d = draft({
      direction: "egress",
      ethertype: "IPv6",
      protocol: "tcp",
      portRange: "80,443",
      remoteKind: "cidr",
      cidr: "2001:db8::/32",
      desc: "web tier",
    });
    const bodies = buildRuleBodies(d, SG);
    expect(bodies).toHaveLength(2);
    // Direction / ethertype / protocol / remote / description / security_group_id
    // must be byte-identical; only the ports differ.
    expect(withoutPorts(bodies[0])).toEqual(withoutPorts(bodies[1]));
    expect(withoutPorts(bodies[0])).toEqual({
      security_group_id: SG,
      direction: "egress",
      ethertype: "IPv6",
      protocol: "tcp",
      remote_ip_prefix: "2001:db8::/32",
      description: "web tier",
    });
  });

  it("fan-out body shape matches the single-POST builder (only the ports differ)", () => {
    const d = draft({ protocol: "tcp", portRange: "80,443", remoteKind: "group", peerGroup: "self", desc: "x" });
    const base = withoutPorts(buildRuleBody(d, SG));
    for (const b of buildRuleBodies(d, SG)) {
      expect(withoutPorts(b)).toEqual(base);
    }
  });

  it("a peer-group remote is carried identically into every fanned-out body", () => {
    const bodies = buildRuleBodies(
      draft({ protocol: "udp", portRange: "53,67,68", remoteKind: "group", peerGroup: "peer-77", desc: "dns/dhcp" }),
      SG,
    );
    expect(bodies).toHaveLength(3);
    for (const b of bodies) {
      expect(b.remote_group_id).toBe("peer-77");
      expect("remote_ip_prefix" in b).toBe(false);
      expect(b.description).toBe("dns/dhcp");
      expect(b.protocol).toBe("udp");
    }
    expect(bodies.map((b) => b.port_range_min)).toEqual([53, 67, 68]);
  });
});

/* ===========================================================================
 * addRule outcome — the hook resolves what `addRule` did, so the dialog can
 * decide whether it may close. Drives the REAL `useSecurityGroupDetailActions`
 * hook with Neutron mocked; `trackBulkOperation` stays real (mirrors
 * use-database-list-actions.test.ts) — this section asserts the RESOLVED
 * outcome, not the toast copy.
 * ========================================================================= */

const mockCreateRule = vi.mocked(neutron.createSecurityGroupRule);

const VIEW: SecurityGroupDetailView = {
  id: SG,
  name: "web-tier",
  description: "",
  shared: false,
  isDefault: false,
  created: "2026-01-01T00:00:00Z",
  updated: "2026-01-01T00:00:00Z",
  project: { name: "platform-team", id: "proj-1" },
  rules: [],
};

function ruleCreated(id: string) {
  return { security_group_rule: { id } } as Awaited<ReturnType<typeof neutron.createSecurityGroupRule>>;
}

function duplicateRuleFault(message = "Security group rule already exists.") {
  return new ApiError(
    "conflict",
    409,
    "unknown",
    JSON.stringify({ NeutronError: { type: "SecurityGroupRuleExists", message } }),
  );
}

function setupActions() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
  return renderHook(() => useSecurityGroupDetailActions(VIEW), { wrapper: Wrapper }).result;
}

describe("addRule outcome", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resolves success when every body is created", async () => {
    mockCreateRule.mockResolvedValue(ruleCreated("r1"));
    const result = setupActions();

    let outcome: Awaited<ReturnType<typeof result.current.addRule>> | undefined;
    await act(async () => {
      outcome = await result.current.addRule(draft({ protocol: "tcp", portRange: "22" }));
    });

    expect(outcome).toEqual({ status: "success" });
  });

  it("resolves error with the verbatim fault when every body is rejected", async () => {
    mockCreateRule.mockRejectedValue(duplicateRuleFault());
    const result = setupActions();

    let outcome: Awaited<ReturnType<typeof result.current.addRule>> | undefined;
    await act(async () => {
      outcome = await result.current.addRule(draft({ protocol: "tcp", portRange: "22" }));
    });

    expect(outcome).toEqual({ status: "error", message: "Security group rule already exists." });
  });

  it("resolves partial when the fan-out is mixed", async () => {
    mockCreateRule
      .mockResolvedValueOnce(ruleCreated("r1"))
      .mockRejectedValueOnce(duplicateRuleFault("dupe"));
    const result = setupActions();

    let outcome: Awaited<ReturnType<typeof result.current.addRule>> | undefined;
    await act(async () => {
      outcome = await result.current.addRule(draft({ protocol: "tcp", portRange: "80,443" }));
    });

    expect(outcome).toEqual({ status: "partial" });
  });

  it("POSTs one body per port group", async () => {
    mockCreateRule.mockResolvedValue(ruleCreated("r1"));
    const result = setupActions();

    await act(async () => {
      await result.current.addRule(draft({ protocol: "tcp", portRange: "80,443" }));
    });

    expect(mockCreateRule).toHaveBeenCalledTimes(2);
  });
});
