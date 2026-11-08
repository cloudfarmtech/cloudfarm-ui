/**
 * @vitest-environment node
 */
/**
 * add-rule-validate.test.ts — unit tests for the Add-Rule dialog's PURE
 * preset + port-range parser + client-side validation logic (no React, no network).
 * These constraints mirror what Neutron 400s, caught BEFORE submit:
 *  - `RULE_PRESETS` / `findPreset`            preset prefill table
 *  - `parsePortRange`                         single / list / range / mixed → entries
 *  - `validateAddRule`  port range, custom proto 0–255, CIDR ↔ ether type
 *  - `hasErrors` / `initialDraft`
 */

import { describe, it, expect } from "vitest";

import {
  RULE_PRESETS,
  PORT_PROTOCOLS,
  ICMP_PROTOCOLS,
  type AddRuleDraft,
  findPreset,
  parsePortRange,
  validateAddRule,
  hasErrors,
  initialDraft,
} from "./add-rule-validate";

const draft = (over: Partial<AddRuleDraft> = {}): AddRuleDraft => ({
  ...initialDraft(),
  ...over,
});

const PORT_SHAPE_ERROR = "Use a port (80), a list (80,443), or a range (8000-8080)";
const PORT_BOUNDS_ERROR = "Ports run from 1 to 65535";
const PORT_ORDER_ERROR = "The start of a range must not be higher than its end";

/* ===========================================================================
 * Presets — label-only options that prefill protocol + a Port-range string.
 * ========================================================================= */

describe("RULE_PRESETS / findPreset", () => {
  it("exposes the preset list in order", () => {
    expect(RULE_PRESETS.map((p) => p.key)).toEqual([
      "allproto", "alltcp", "alludp", "icmp", "web", "ssh", "custom",
    ]);
  });

  it("prefills SSH / Web as TCP with the documented port string", () => {
    expect(findPreset("ssh")).toMatchObject({ proto: "tcp", ports: "22" });
    expect(findPreset("web")).toMatchObject({ proto: "tcp", ports: "80,443" });
  });

  it("prefills All TCP / All UDP as the full 1-65535 range", () => {
    expect(findPreset("alltcp")).toMatchObject({ proto: "tcp", ports: "1-65535" });
    expect(findPreset("alludp")).toMatchObject({ proto: "udp", ports: "1-65535" });
  });

  it("prefills All Proto as any and ICMP as icmp, both with no port string", () => {
    expect(findPreset("allproto")).toMatchObject({ proto: "any", ports: "" });
    expect(findPreset("icmp")).toMatchObject({ proto: "icmp", ports: "" });
  });

  it("Custom carries no protocol and no ports (configured manually)", () => {
    expect(findPreset("custom")).toMatchObject({ proto: null, ports: "" });
  });

  it("findPreset falls back to Custom for an unknown key", () => {
    expect(findPreset("nope").key).toBe("custom");
  });

  it("the port-protocol set is TCP/UDP/SCTP/DCCP/UDP-Lite; ICMP set is icmp/icmpv6", () => {
    expect([...PORT_PROTOCOLS].sort()).toEqual(["dccp", "sctp", "tcp", "udp", "udplite"]);
    expect([...ICMP_PROTOCOLS].sort()).toEqual(["icmp", "icmpv6"]);
  });
});

/* ===========================================================================
 * parsePortRange — the single Port-range field → normalized entries (the
 * source of the per-entry rule fan-out).
 * ========================================================================= */

describe("parsePortRange", () => {
  it("a single port → one entry with min === max", () => {
    expect(parsePortRange("80", "tcp")).toEqual({ entries: [{ min: 80, max: 80 }] });
  });

  it("a comma list → one entry per value", () => {
    expect(parsePortRange("80,443", "tcp")).toEqual({ entries: [{ min: 80, max: 80 }, { min: 443, max: 443 }] });
  });

  it("a range → a single {min,max} entry", () => {
    expect(parsePortRange("1-50000", "tcp")).toEqual({ entries: [{ min: 1, max: 50000 }] });
  });

  it("a mixed list of a port and a range is allowed", () => {
    expect(parsePortRange("80,1000-2000", "tcp")).toEqual({ entries: [{ min: 80, max: 80 }, { min: 1000, max: 2000 }] });
  });

  it("tolerates surrounding whitespace in tokens", () => {
    expect(parsePortRange(" 80 , 1000 - 2000 ", "tcp")).toEqual({ entries: [{ min: 80, max: 80 }, { min: 1000, max: 2000 }] });
  });

  it("rejects an inverted range (min > max)", () => {
    expect(parsePortRange("443-1", "tcp")).toEqual({ entries: [], error: PORT_ORDER_ERROR });
  });

  it("rejects a non-numeric token", () => {
    expect(parsePortRange("abc", "tcp")).toEqual({ entries: [], error: PORT_SHAPE_ERROR });
  });

  it("rejects out-of-range ports (0, 65536, 70000)", () => {
    expect(parsePortRange("0", "tcp").error).toBe(PORT_BOUNDS_ERROR);
    expect(parsePortRange("65536", "tcp").error).toBe(PORT_BOUNDS_ERROR);
    expect(parsePortRange("70000", "tcp")).toEqual({ entries: [], error: PORT_BOUNDS_ERROR });
  });

  it("rejects a negative token ('-5' is neither a port nor a range)", () => {
    expect(parsePortRange("-5", "tcp")).toEqual({ entries: [], error: PORT_BOUNDS_ERROR });
  });

  it("a trailing comma drops the empty token rather than erroring ('80,' → [80])", () => {
    // Contract: tokens are trimmed and empties filtered, so a dangling comma is
    // tolerated. An interior empty token (',,') is likewise dropped, not an error.
    expect(parsePortRange("80,", "tcp")).toEqual({ entries: [{ min: 80, max: 80 }] });
    expect(parsePortRange("80,,443", "tcp")).toEqual({ entries: [{ min: 80, max: 80 }, { min: 443, max: 443 }] });
  });

  it("a lone comma / all-empty tokens contribute nothing (no entries, no error)", () => {
    expect(parsePortRange(",", "tcp")).toEqual({ entries: [] });
  });

  it("accepts the 1 and 65535 boundaries", () => {
    expect(parsePortRange("1,65535", "tcp")).toEqual({ entries: [{ min: 1, max: 1 }, { min: 65535, max: 65535 }] });
  });

  it("a blank field contributes no entries", () => {
    expect(parsePortRange("", "tcp")).toEqual({ entries: [] });
  });

  it("ICMP and 'any' protocols contribute no port (field is disabled)", () => {
    expect(parsePortRange("80", "icmp")).toEqual({ entries: [] });
    expect(parsePortRange("80", "any")).toEqual({ entries: [] });
  });
});

describe("parsePortRange — the message names the fault", () => {
  it.each(["0", "65536", "-1"])("reports bounds for %s", (input) => {
    expect(parsePortRange(input, "tcp").error).toBe("Ports run from 1 to 65535");
  });

  it("reports order for a reversed range", () => {
    expect(parsePortRange("8080-80", "tcp").error).toBe(
      "The start of a range must not be higher than its end",
    );
  });

  // "80,,443" is deliberately omitted here: parsePortRange splits on commas and
  // filters empty tokens, so it parses cleanly as [80, 443] rather than
  // producing a shape error.
  it.each(["abc", "80-", "80-90-100"])("reports shape for %s", (input) => {
    expect(parsePortRange(input, "tcp").error).toBe(
      "Use a port (80), a list (80,443), or a range (8000-8080)",
    );
  });

  it("still parses the valid shapes", () => {
    expect(parsePortRange("22", "tcp").entries).toEqual([{ min: 22, max: 22 }]);
    expect(parsePortRange("80,443", "tcp").entries).toEqual([
      { min: 80, max: 80 },
      { min: 443, max: 443 },
    ]);
    expect(parsePortRange("8000-8080", "tcp").entries).toEqual([{ min: 8000, max: 8080 }]);
    expect(parsePortRange("", "tcp")).toEqual({ entries: [] });
    expect(parsePortRange("22", "icmp")).toEqual({ entries: [] });
  });
});

/* ===========================================================================
 * validateAddRule — Port-range field (port protocols only).
 * ========================================================================= */

describe("validateAddRule — port range", () => {
  it("the default (Custom · TCP · blank ports) draft has no errors", () => {
    expect(validateAddRule(initialDraft())).toEqual({});
    expect(hasErrors(validateAddRule(initialDraft()))).toBe(false);
  });

  it("accepts a valid single port, list, and range", () => {
    expect(validateAddRule(draft({ protocol: "tcp", portRange: "22" }))).toEqual({});
    expect(validateAddRule(draft({ protocol: "tcp", portRange: "80,443" }))).toEqual({});
    expect(validateAddRule(draft({ protocol: "tcp", portRange: "1-65535" }))).toEqual({});
  });

  it("flags an inverted range, a non-numeric, and an out-of-range port", () => {
    expect(validateAddRule(draft({ protocol: "tcp", portRange: "443-1" })).portRange).toBe(PORT_ORDER_ERROR);
    expect(validateAddRule(draft({ protocol: "tcp", portRange: "abc" })).portRange).toBe(PORT_SHAPE_ERROR);
    expect(validateAddRule(draft({ protocol: "tcp", portRange: "0" })).portRange).toBe(PORT_BOUNDS_ERROR);
  });

  it("does NOT validate the Port-range field for ICMP or 'any'", () => {
    expect(validateAddRule(draft({ protocol: "icmp", portRange: "0" }))).toEqual({});
    expect(validateAddRule(draft({ protocol: "any", portRange: "0" }))).toEqual({});
  });
});

/* ===========================================================================
 * validateAddRule — custom protocol number 0–255.
 * ========================================================================= */

describe("validateAddRule — custom protocol number", () => {
  const customProto = (n: string) => draft({ protocol: "custom", customProto: n });

  it("accepts the 0 and 255 boundaries", () => {
    expect(validateAddRule(customProto("0")).customProto).toBeUndefined();
    expect(validateAddRule(customProto("255")).customProto).toBeUndefined();
  });

  it("flags 256 (above 255)", () => {
    expect(validateAddRule(customProto("256")).customProto).toBe("Protocol number must be between 0 and 255");
  });

  it("flags a blank / non-numeric custom protocol", () => {
    expect(validateAddRule(customProto("")).customProto).toBe("Protocol number is required");
    expect(validateAddRule(customProto("xx")).customProto).toBe("Protocol number must be a whole number");
  });

  it("does NOT check the custom-proto number when the protocol is a named one", () => {
    expect(validateAddRule(draft({ protocol: "tcp", customProto: "999" })).customProto).toBeUndefined();
  });
});

describe("validateAddRule — description length", () => {
  it("errors past 255 characters", () => {
    expect(validateAddRule(draft({ desc: "x".repeat(256) })).desc).toBe(
      "Description must be 255 characters or fewer",
    );
  });

  it("accepts exactly 255", () => {
    expect(validateAddRule(draft({ desc: "x".repeat(255) })).desc).toBeUndefined();
  });

  it("counts the trimmed value, since the builder trims before sending", () => {
    expect(validateAddRule(draft({ desc: `  ${"x".repeat(255)}  ` })).desc).toBeUndefined();
  });
});

describe("validateAddRule — custom protocol number uses the shared grammar", () => {
  it("reports the range", () => {
    expect(validateAddRule(draft({ protocol: "custom", customProto: "256" })).customProto).toBe(
      "Protocol number must be between 0 and 255",
    );
  });

  it("reports emptiness separately", () => {
    expect(validateAddRule(draft({ protocol: "custom", customProto: "" })).customProto).toBe(
      "Protocol number is required",
    );
  });

  it("accepts 47", () => {
    expect(validateAddRule(draft({ protocol: "custom", customProto: "47" })).customProto).toBeUndefined();
  });
});

/* ===========================================================================
 * validateAddRule — CIDR well-formed AND family must match the ether type.
 * ========================================================================= */

describe("validateAddRule — CIDR ↔ ether type", () => {
  it("accepts a matching IPv4 CIDR with IPv4 ether type", () => {
    expect(validateAddRule(draft({ remoteKind: "cidr", cidr: "10.0.0.0/24", ethertype: "IPv4" })).cidr).toBeUndefined();
  });

  it("accepts a matching IPv6 CIDR with IPv6 ether type", () => {
    expect(validateAddRule(draft({ remoteKind: "cidr", cidr: "2001:db8::/32", ethertype: "IPv6" })).cidr).toBeUndefined();
  });

  it("rejects an IPv4 CIDR when the ether type is IPv6", () => {
    expect(validateAddRule(draft({ remoteKind: "cidr", cidr: "10.0.0.0/24", ethertype: "IPv6" })).cidr)
      .toBe("This is an IPv4 CIDR: set Ether type to IPv4, or use an IPv6 CIDR");
  });

  it("rejects an IPv6 CIDR when the ether type is IPv4", () => {
    expect(validateAddRule(draft({ remoteKind: "cidr", cidr: "2001:db8::/32", ethertype: "IPv4" })).cidr)
      .toBe("This is an IPv6 CIDR: set Ether type to IPv6, or use an IPv4 CIDR");
  });

  it("rejects a malformed CIDR", () => {
    expect(validateAddRule(draft({ remoteKind: "cidr", cidr: "not-a-cidr", ethertype: "IPv4" })).cidr)
      .toBe("CIDR must be a valid IPv4 CIDR");
  });

  it("does not validate the CIDR when the remote is a peer group or Any", () => {
    expect(validateAddRule(draft({ remoteKind: "group", cidr: "garbage" })).cidr).toBeUndefined();
    expect(validateAddRule(draft({ remoteKind: "any", cidr: "garbage" })).cidr).toBeUndefined();
  });

  it("requires a CIDR when Remote is CIDR (a blank field is an error)", () => {
    expect(validateAddRule(draft({ remoteKind: "cidr", cidr: "   ", ethertype: "IPv4" })).cidr)
      .toBe("Enter a CIDR, or set Remote to Any for any source");
  });
});

describe("validateAddRule — Remote = CIDR requires a CIDR", () => {
  it("errors when the CIDR field is empty and Remote is CIDR", () => {
    const errs = validateAddRule(draft({ remoteKind: "cidr", cidr: "" }));
    expect(errs.cidr).toBe("Enter a CIDR, or set Remote to Any for any source");
    expect(hasErrors(errs)).toBe(true);
  });

  it("errors on whitespace only", () => {
    expect(validateAddRule(draft({ remoteKind: "cidr", cidr: "   " })).cidr).toBeDefined();
  });

  it("does NOT require a CIDR when Remote is Any or a security group", () => {
    expect(hasErrors(validateAddRule(draft({ remoteKind: "any", cidr: "" })))).toBe(false);
    expect(hasErrors(validateAddRule(draft({ remoteKind: "group", cidr: "" })))).toBe(false);
  });
});

describe("validateAddRule — CIDR shape uses the shared rule", () => {
  it("rejects an out-of-range IPv4 prefix", () => {
    expect(validateAddRule(draft({ cidr: "10.0.0.0/33" })).cidr).toBe("CIDR must be a valid IPv4 CIDR");
  });

  it("rejects an out-of-range octet", () => {
    expect(validateAddRule(draft({ cidr: "999.1.1.1/24" })).cidr).toBe("CIDR must be a valid IPv4 CIDR");
  });

  it("rejects malformed IPv6", () => {
    expect(validateAddRule(draft({ ethertype: "IPv6", cidr: ":::/64" })).cidr).toBe(
      "CIDR must be a valid IPv6 CIDR",
    );
  });

  it.each(["0.0.0.0/0", "10.0.0.0/8", "192.168.1.0/24", "10.10.10.10/32"])(
    "accepts the valid IPv4 CIDR %s",
    (cidr) => {
      expect(hasErrors(validateAddRule(draft({ ethertype: "IPv4", cidr })))).toBe(false);
    },
  );

  it.each(["::/0", "2001:db8::/32"])("accepts the valid IPv6 CIDR %s", (cidr) => {
    expect(hasErrors(validateAddRule(draft({ ethertype: "IPv6", cidr })))).toBe(false);
  });

  // Deliberate: `isValidIpv4` accepts octet leading zeros because the backend
  // does. Asserted so a future "tightening" has to argue with a test.
  it("accepts octet leading zeros, as the shared rule documents", () => {
    expect(hasErrors(validateAddRule(draft({ cidr: "010.0.0.1/24" })))).toBe(false);
  });

  it("still reports a family mismatch before shape", () => {
    expect(validateAddRule(draft({ ethertype: "IPv4", cidr: "::/0" })).cidr).toBe(
      "This is an IPv6 CIDR: set Ether type to IPv6, or use an IPv4 CIDR",
    );
    expect(validateAddRule(draft({ ethertype: "IPv6", cidr: "0.0.0.0/0" })).cidr).toBe(
      "This is an IPv4 CIDR: set Ether type to IPv4, or use an IPv6 CIDR",
    );
  });
});

describe("initialDraft", () => {
  it("defaults to a neutral Custom · ingress · IPv4 · TCP draft with an open CIDR", () => {
    expect(initialDraft()).toMatchObject({
      preset: "custom",
      direction: "ingress",
      ethertype: "IPv4",
      protocol: "tcp",
      portRange: "",
      remoteKind: "cidr",
      cidr: "0.0.0.0/0",
    });
  });
});
