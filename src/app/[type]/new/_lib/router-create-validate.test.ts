/**
 * @vitest-environment node
 */
/**
 * router-create-validate.test.ts — unit tests for the Router create-form
 * + detail static-route validators. Pure, side-effect-free (no browser/backend).
 *
 *  - `validateRouterCreate`      Name-required resolver for the create CTA
 *  - `validateExternalFixedIps`  comma-separated IPv4/IPv6 list (blank = auto)
 *  - `validateExtraRoute`        destination CIDR + reachable next hop
 *  - `ipv4InCidr` / `isValidAnyIp` + re-exported isValidIp/Ipv4/Ipv6
 */

import { describe, it, expect } from "vitest";

import {
  validateRouterCreate,
  validateExternalFixedIps,
  validateExtraRoute,
  ipv4InCidr,
  isValidAnyIp,
  isValidIp,
  isValidIpv4,
  isValidIpv6,
  type RouterCreateForm,
  isDuplicateRoute,
} from "./router-create-validate";
import { isValidCidr } from "@/lib/validation/field-rules";

const form = (over: Partial<RouterCreateForm> = {}): RouterCreateForm => ({
  name: "edge-router",
  externalNetwork: "",
  setFixedIps: false,
  fixedIps: "",
  ...over,
});

/* ===========================================================================
 * validateRouterCreate — Name required.
 * ========================================================================= */

describe("validateRouterCreate", () => {
  it("is valid when a name is present", () => {
    const v = validateRouterCreate(form({ name: "prod-router" }));
    expect(v.nameBad).toBe(false);
    expect(v.formInvalid).toBe(false);
    expect(v.ctaReason).toBe("");
  });

  it("is invalid + reports a Name reason when the name is empty", () => {
    const v = validateRouterCreate(form({ name: "" }));
    expect(v.nameBad).toBe(true);
    expect(v.formInvalid).toBe(true);
    expect(v.ctaReason).toBe("Name is required");
  });

  it("treats whitespace-only as empty", () => {
    expect(validateRouterCreate(form({ name: "   " })).nameBad).toBe(true);
  });

  it("flags malformed external fixed IPs only when a gateway + disclosure are on", () => {
    // Bad IPs but disclosure off → not evaluated.
    expect(
      validateRouterCreate(form({ externalNetwork: "net", setFixedIps: false, fixedIps: "nope" }))
        .fixedIpsBad,
    ).toBe(false);
    // Gateway + disclosure on + malformed → blocked.
    const bad = validateRouterCreate(
      form({ externalNetwork: "net", setFixedIps: true, fixedIps: "999.1.1.1" }),
    );
    expect(bad.fixedIpsBad).toBe(true);
    expect(bad.formInvalid).toBe(true);
    expect(bad.ctaReason).toBe("Fix the external fixed IPs");
  });

  it("does not flag fixed IPs when blank (auto-assign) even with the disclosure on", () => {
    expect(
      validateRouterCreate(form({ externalNetwork: "net", setFixedIps: true, fixedIps: "  " }))
        .fixedIpsBad,
    ).toBe(false);
  });

  it("does not evaluate fixed IPs when no gateway network is picked", () => {
    expect(
      validateRouterCreate(form({ externalNetwork: "", setFixedIps: true, fixedIps: "bad" }))
        .fixedIpsBad,
    ).toBe(false);
  });
});

/* ===========================================================================
 * validateExternalFixedIps — comma-separated IPv4/IPv6.
 * ========================================================================= */

describe("validateExternalFixedIps", () => {
  it("accepts a blank value (auto-assign)", () => {
    expect(validateExternalFixedIps("")).toBe(true);
    expect(validateExternalFixedIps("   ")).toBe(true);
  });

  it("accepts a single valid IPv4", () => {
    expect(validateExternalFixedIps("203.0.113.4")).toBe(true);
  });

  it("accepts a mixed IPv4 + IPv6 comma list (with stray spaces)", () => {
    expect(validateExternalFixedIps("203.0.113.4, 2001:db8:1::4")).toBe(true);
  });

  it("rejects when any entry is malformed", () => {
    expect(validateExternalFixedIps("203.0.113.4, 999.1.1.1")).toBe(false);
    expect(validateExternalFixedIps("not-an-ip")).toBe(false);
  });

  it("tolerates trailing/empty segments from a dangling comma", () => {
    expect(validateExternalFixedIps("203.0.113.4,")).toBe(true);
  });
});

/* ===========================================================================
 * ipv4InCidr — boundary containment.
 * ========================================================================= */

describe("ipv4InCidr", () => {
  it("matches an address inside the prefix", () => {
    expect(ipv4InCidr("10.20.0.5", "10.20.0.0/24")).toBe(true);
    expect(ipv4InCidr("10.20.0.255", "10.20.0.0/24")).toBe(true);
  });

  it("rejects an address outside the prefix", () => {
    expect(ipv4InCidr("10.20.1.0", "10.20.0.0/24")).toBe(false);
    expect(ipv4InCidr("10.21.0.5", "10.20.0.0/24")).toBe(false);
  });

  it("/32 requires an exact host match", () => {
    expect(ipv4InCidr("10.20.0.5", "10.20.0.5/32")).toBe(true);
    expect(ipv4InCidr("10.20.0.6", "10.20.0.5/32")).toBe(false);
  });

  it("/0 contains every address", () => {
    expect(ipv4InCidr("8.8.8.8", "0.0.0.0/0")).toBe(true);
  });

  it("returns false for a malformed address, network, or prefix", () => {
    expect(ipv4InCidr("nope", "10.0.0.0/24")).toBe(false);
    expect(ipv4InCidr("10.0.0.1", "bad/24")).toBe(false);
    expect(ipv4InCidr("10.0.0.1", "10.0.0.0/33")).toBe(false);
  });
});

/* ===========================================================================
 * isValidAnyIp + re-exported primitives.
 * ========================================================================= */

describe("isValidAnyIp", () => {
  it("infers v4 vs v6 from the literal", () => {
    expect(isValidAnyIp("10.0.0.1")).toBe(true);
    expect(isValidAnyIp("2001:db8::1")).toBe(true);
    expect(isValidAnyIp(" 203.0.113.4 ")).toBe(true);
  });
  it("rejects malformed literals", () => {
    expect(isValidAnyIp("999.1.1.1")).toBe(false);
    expect(isValidAnyIp("xyz")).toBe(false);
  });
});

describe("re-exported address/CIDR primitives", () => {
  it("isValidIpv4 / isValidIpv6 boundary cases", () => {
    expect(isValidIpv4("0.0.0.0")).toBe(true);
    expect(isValidIpv4("255.255.255.255")).toBe(true);
    expect(isValidIpv4("256.0.0.1")).toBe(false);
    expect(isValidIpv4("10.0.0")).toBe(false);
    expect(isValidIpv6("2001:db8::1")).toBe(true);
    expect(isValidIpv6("::1")).toBe(true);
    expect(isValidIpv6("10.0.0.1")).toBe(false);
  });

  it("isValidIp dispatches on ip_version", () => {
    expect(isValidIp("10.0.0.1", "4")).toBe(true);
    expect(isValidIp("10.0.0.1", "6")).toBe(false);
    expect(isValidIp("2001:db8::1", "6")).toBe(true);
  });

  it("isValidCidr enforces the protocol's prefix range", () => {
    expect(isValidCidr("10.0.0.0/24", "4")).toBe(true);
    expect(isValidCidr("10.0.0.0/33", "4")).toBe(false);
    expect(isValidCidr("2001:db8::/64", "6")).toBe(true);
    expect(isValidCidr("2001:db8::/129", "6")).toBe(false);
    expect(isValidCidr("10.0.0.0", "4")).toBe(false); // no prefix
  });
});

/* ===========================================================================
 * validateExtraRoute — destination CIDR + reachable next hop.
 * ========================================================================= */

describe("validateExtraRoute", () => {
  const connected = ["10.20.0.0/24", "10.20.10.0/24"];

  it("accepts a valid CIDR + a next hop reachable on a connected prefix", () => {
    const v = validateExtraRoute("10.50.0.0/16", "10.20.0.5", connected);
    expect(v.invalid).toBe(false);
    expect(v.destinationBad).toBe(false);
    expect(v.nextHopBad).toBe(false);
    expect(v.nextHopUnreachable).toBe(false);
    expect(v.reason).toBe("");
  });

  it("rejects a malformed destination CIDR", () => {
    const v = validateExtraRoute("10.50.0.0/99", "10.20.0.5", connected);
    expect(v.destinationBad).toBe(true);
    expect(v.invalid).toBe(true);
    expect(v.reason).toBe("Enter a valid destination CIDR");
  });

  it("rejects an empty destination", () => {
    expect(validateExtraRoute("", "10.20.0.5", connected).destinationBad).toBe(true);
  });

  it("rejects a malformed next-hop address", () => {
    const v = validateExtraRoute("10.50.0.0/16", "999.1.1.1", connected);
    expect(v.nextHopBad).toBe(true);
    expect(v.invalid).toBe(true);
    expect(v.reason).toBe("Enter a valid next-hop address");
  });

  it("rejects a valid next hop that is NOT reachable on any connected prefix", () => {
    const v = validateExtraRoute("10.50.0.0/16", "192.168.99.1", connected);
    expect(v.nextHopBad).toBe(false);
    expect(v.nextHopUnreachable).toBe(true);
    expect(v.invalid).toBe(true);
    expect(v.reason).toBe("Next hop must be reachable on a connected subnet");
  });

  it("treats an IPv6 route as reachable when the connected list is non-empty", () => {
    const v = validateExtraRoute("2001:db8:50::/48", "2001:db8::1", ["2001:db8::/64"]);
    expect(v.invalid).toBe(false);
    expect(v.nextHopUnreachable).toBe(false);
  });

  it("an IPv6 route with NO connected prefixes is unreachable", () => {
    const v = validateExtraRoute("2001:db8:50::/48", "2001:db8::1", []);
    expect(v.nextHopUnreachable).toBe(true);
    expect(v.invalid).toBe(true);
  });
});

/* ===========================================================================
 * validateExtraRoute — SCOPED to the chosen Hop Subnet's CIDR.
 *
 * The detail "Add route" form validates the Next hop against ONLY the chosen
 * Hop Subnet's CIDR (Next hop is a validated input bound to the picked subnet) —
 * so the reachability set is the single `[chosenCidr]`, not the union of every
 * interface prefix. These cover the single-CIDR scoping the caller passes.
 * ========================================================================= */

describe("validateExtraRoute (scoped to the chosen Hop Subnet CIDR)", () => {
  const chosenCidr = "10.20.0.0/24";

  it("valid destination CIDR + next hop INSIDE the chosen subnet → valid", () => {
    const v = validateExtraRoute("10.50.0.0/16", "10.20.0.9", [chosenCidr]);
    expect(v.invalid).toBe(false);
    expect(v.destinationBad).toBe(false);
    expect(v.nextHopBad).toBe(false);
    expect(v.nextHopUnreachable).toBe(false);
    expect(v.reason).toBe("");
  });

  it("next hop OUTSIDE the chosen subnet → invalid with the reachability reason", () => {
    // 10.20.10.9 is a valid IP but NOT inside the single chosen 10.20.0.0/24 —
    // even though it might live on a different interface, scoping rejects it.
    const v = validateExtraRoute("10.50.0.0/16", "10.20.10.9", [chosenCidr]);
    expect(v.nextHopBad).toBe(false);
    expect(v.nextHopUnreachable).toBe(true);
    expect(v.invalid).toBe(true);
    expect(v.reason).toBe("Next hop must be reachable on a connected subnet");
  });

  it("malformed destination CIDR → invalid (destination reason wins)", () => {
    const v = validateExtraRoute("10.50.0.0/99", "10.20.0.9", [chosenCidr]);
    expect(v.destinationBad).toBe(true);
    expect(v.invalid).toBe(true);
    expect(v.reason).toBe("Enter a valid destination CIDR");
  });

  it("malformed next-hop IP → invalid (next-hop reason)", () => {
    const v = validateExtraRoute("10.50.0.0/16", "10.20.0.999", [chosenCidr]);
    expect(v.nextHopBad).toBe(true);
    expect(v.invalid).toBe(true);
    expect(v.reason).toBe("Enter a valid next-hop address");
  });
});

/* ─── address-family mismatch is its own failure ──────────────────────────── */

describe("validateExtraRoute — address family", () => {
  it("IPv4 next hop for an IPv6 destination is a FAMILY mismatch, not a malformed IP", () => {
    // A well-formed IPv4 literal must not be reported as "Enter a valid next-hop
    // address"; the family is what is wrong.
    const v = validateExtraRoute("2001:db8:abcd::/48", "192.168.77.9", ["192.168.77.0/24"]);
    expect(v.nextHopBad).toBe(false);
    expect(v.nextHopFamilyMismatch).toBe(true);
    expect(v.invalid).toBe(true);
    expect(v.reason).toBe("Next hop must be an IPv6 address to match the destination");
  });

  it("IPv6 next hop for an IPv4 destination is also a family mismatch", () => {
    const v = validateExtraRoute("10.50.0.0/16", "2001:db8::1", ["10.20.0.0/24"]);
    expect(v.nextHopBad).toBe(false);
    expect(v.nextHopFamilyMismatch).toBe(true);
    expect(v.reason).toBe("Next hop must be an IPv4 address to match the destination");
  });

  it("genuine garbage is still reported as a malformed address", () => {
    const v = validateExtraRoute("10.50.0.0/16", "abc", ["10.20.0.0/24"]);
    expect(v.nextHopBad).toBe(true);
    expect(v.nextHopFamilyMismatch).toBe(false);
    expect(v.reason).toBe("Enter a valid next-hop address");
  });

  it("a matching family still validates reachability", () => {
    const v = validateExtraRoute("10.50.0.0/16", "10.20.0.9", ["10.20.0.0/24"]);
    expect(v.nextHopFamilyMismatch).toBe(false);
    expect(v.invalid).toBe(false);
  });
});

/* ─── a verbatim duplicate route is a no-op, so refuse it ──────────────────── */

describe("isDuplicateRoute", () => {
  const existing = [
    { destination: "10.20.0.0/16", nextHop: "192.168.77.9" },
    { destination: "10.30.0.0/16", nextHop: "192.168.77.9" },
  ];

  it("detects an exact destination + next-hop repeat", () => {
    expect(isDuplicateRoute("10.20.0.0/16", "192.168.77.9", existing)).toBe(true);
  });

  it("ignores surrounding whitespace on both sides of the comparison", () => {
    expect(isDuplicateRoute("  10.20.0.0/16 ", " 192.168.77.9  ", existing)).toBe(true);
  });

  it("does NOT treat a different next hop as a duplicate — that is valid ECMP", () => {
    expect(isDuplicateRoute("10.20.0.0/16", "192.168.77.10", existing)).toBe(false);
  });

  it("does not treat a different destination via the same hop as a duplicate", () => {
    expect(isDuplicateRoute("10.40.0.0/16", "192.168.77.9", existing)).toBe(false);
  });

  it("is false while either field is still empty", () => {
    expect(isDuplicateRoute("", "192.168.77.9", existing)).toBe(false);
    expect(isDuplicateRoute("10.20.0.0/16", "", existing)).toBe(false);
  });

  it("is false on a router with no routes yet", () => {
    expect(isDuplicateRoute("10.20.0.0/16", "192.168.77.9", [])).toBe(false);
  });
});
