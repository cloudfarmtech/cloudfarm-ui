/**
 * @vitest-environment node
 */
/**
 * network-create-validate.test.ts — unit tests for the Network-create (Neutron)
 * pure validators and the `validateNetworkCreate` resolver.
 *
 * Pure functions only: no render, no API. Asserts every validator branch and the
 * full resolver matrix (name / MTU / subnet name / CIDR / gateway / DNS),
 * including that a shallow `999.999.999.999/99` is REJECTED.
 *
 * The rules themselves come from `src/lib/validation/field-rules.ts`; what is
 * asserted here is this form's COMPOSITION of them — which rule guards which
 * field, in which order, and with exactly which string. Four behaviours matter
 * on this surface:
 *
 *  - an unvalidated DNS nameserver would reach Neutron, whose `400 Invalid input
 *    for dns_nameservers` would come back to the operator as "CIDR overlap /
 *    quota";
 *  - an empty CIDR must produce a message while Create is blocked;
 *  - the gateway hint promises containment inside the CIDR, so the address shape
 *    alone is not enough — an unreachable gateway would otherwise be created;
 *  - a very long subnet name would be shortened with nothing said.
 */

import { describe, it, expect } from "vitest";

import {
  MTU_MIN,
  SUBNET_NAME_MAX,
  type NetworkCreateForm,
  isValidIpv4,
  isValidIpv6,
  isValidIp,
  dnsEntries,
  validateNetworkCreate,
} from "./network-create-validate";
import { isValidCidr } from "@/lib/validation/field-rules";

// ─── isValidIpv4 ──────────────────────────────────────────────────────────────

describe("isValidIpv4", () => {
  it("accepts canonical dotted-quad addresses", () => {
    expect(isValidIpv4("10.0.0.0")).toBe(true);
    expect(isValidIpv4("192.168.1.254")).toBe(true);
    expect(isValidIpv4("0.0.0.0")).toBe(true);
    expect(isValidIpv4("255.255.255.255")).toBe(true);
  });

  it("trims surrounding whitespace before validating", () => {
    expect(isValidIpv4("  10.0.0.1  ")).toBe(true);
  });

  it("rejects octets above 255", () => {
    expect(isValidIpv4("256.0.0.1")).toBe(false);
    expect(isValidIpv4("999.999.999.999")).toBe(false);
    expect(isValidIpv4("10.0.0.300")).toBe(false);
  });

  it("rejects the wrong number of octets", () => {
    expect(isValidIpv4("10.0.0")).toBe(false); // missing octet
    expect(isValidIpv4("10.0.0.0.0")).toBe(false); // too many
    expect(isValidIpv4("10")).toBe(false);
    expect(isValidIpv4("")).toBe(false);
  });

  it("rejects empty octets and non-digits", () => {
    expect(isValidIpv4("10..0.1")).toBe(false);
    expect(isValidIpv4("10.0.0.a")).toBe(false);
    expect(isValidIpv4("ten.0.0.1")).toBe(false);
    expect(isValidIpv4("10.0.0.-1")).toBe(false);
  });

  it("rejects an octet wider than 3 digits even if <= 255", () => {
    // `0255` is 4 chars → fails the /^\d{1,3}$/ width guard.
    expect(isValidIpv4("10.0.0.0255")).toBe(false);
  });

  it("accepts leading-zero octets as implemented (numeric <= 255, width <= 3)", () => {
    // The guard is /^\d{1,3}$/ + Number(p) <= 255, so "010" is accepted.
    expect(isValidIpv4("10.0.0.010")).toBe(true);
    expect(isValidIpv4("010.000.000.001")).toBe(true);
  });
});

// ─── isValidIpv6 ──────────────────────────────────────────────────────────────

describe("isValidIpv6", () => {
  it("accepts a full 8-group address", () => {
    expect(isValidIpv6("2001:0db8:0000:0000:0000:0000:0000:0001")).toBe(true);
    expect(isValidIpv6("fe80:0:0:0:0:0:0:1")).toBe(true);
  });

  it("accepts a single `::` compression run", () => {
    expect(isValidIpv6("fd00::")).toBe(true);
    expect(isValidIpv6("::1")).toBe(true);
    expect(isValidIpv6("::")).toBe(true);
    expect(isValidIpv6("2001:db8::1")).toBe(true);
    expect(isValidIpv6("2606:4700:4700::1111")).toBe(true);
  });

  it("accepts 1–4 hex digits per group, case-insensitive", () => {
    expect(isValidIpv6("ABCD::ef01")).toBe(true);
    expect(isValidIpv6("a::b")).toBe(true);
  });

  it("rejects a double `::` run", () => {
    expect(isValidIpv6("2001::db8::1")).toBe(false);
    expect(isValidIpv6("::1::")).toBe(false);
  });

  it("rejects a non-compressed address that is not exactly 8 groups", () => {
    expect(isValidIpv6("2001:db8:1:2:3")).toBe(false); // 5 groups, no ::
    expect(isValidIpv6("1:2:3:4:5:6:7:8:9")).toBe(false); // 9 groups
  });

  it("rejects a compressed address that already fills > 7 groups", () => {
    // `::` must stand for >= 1 zero group, so head+tail must be <= 7.
    expect(isValidIpv6("1:2:3:4:5:6:7::8")).toBe(false); // 8 explicit + ::
  });

  it("rejects bad hex and over-wide groups", () => {
    expect(isValidIpv6("2001:db8::xyz")).toBe(false);
    expect(isValidIpv6("2001:db8::12345")).toBe(false); // 5 hex digits
    expect(isValidIpv6("2001:gggg::1")).toBe(false);
  });

  it("rejects values with no colon at all", () => {
    expect(isValidIpv6("2001")).toBe(false);
    expect(isValidIpv6("")).toBe(false);
    expect(isValidIpv6("   ")).toBe(false);
  });
});

// ─── isValidIp router ─────────────────────────────────────────────────────────

describe("isValidIp", () => {
  it("routes to the v4 validator for ipVersion '4'", () => {
    expect(isValidIp("10.0.0.1", "4")).toBe(true);
    expect(isValidIp("fd00::1", "4")).toBe(false); // a v6 addr is not valid v4
  });

  it("routes to the v6 validator for ipVersion '6'", () => {
    expect(isValidIp("fd00::1", "6")).toBe(true);
    expect(isValidIp("10.0.0.1", "6")).toBe(false); // a v4 addr is not valid v6
  });
});

// ─── isValidCidr ──────────────────────────────────────────────────────────────

describe("isValidCidr (v4)", () => {
  it("accepts a valid address with an in-range prefix", () => {
    expect(isValidCidr("10.0.0.0/24", "4")).toBe(true);
    expect(isValidCidr("0.0.0.0/0", "4")).toBe(true);
    expect(isValidCidr("192.168.1.0/32", "4")).toBe(true);
  });

  it("rejects a prefix above 32", () => {
    expect(isValidCidr("10.0.0.0/33", "4")).toBe(false);
  });

  it("rejects a shallow-accept CIDR such as `999.999.999.999/99`", () => {
    expect(isValidCidr("999.999.999.999/99", "4")).toBe(false);
  });

  it("rejects a missing prefix or missing slash", () => {
    expect(isValidCidr("10.0.0.0", "4")).toBe(false);
    expect(isValidCidr("10.0.0.0/", "4")).toBe(false);
    expect(isValidCidr("10.0.0.0/24/8", "4")).toBe(false);
  });

  it("rejects a non-numeric or over-wide prefix", () => {
    expect(isValidCidr("10.0.0.0/ab", "4")).toBe(false);
    expect(isValidCidr("10.0.0.0/240", "4")).toBe(false); // > 3 digits guard
  });

  it("rejects a malformed address even with a valid prefix", () => {
    expect(isValidCidr("10.0.0/24", "4")).toBe(false);
  });

  it("rejects a zero-padded prefix, which a plain `/^\d{1,3}$/` check accepts", () => {
    // A plain `/^\d{1,3}$/` lets `/024` through because `Number("024") === 24`.
    // The shared prefix rule is no-leading-zero, so it is refused. The two
    // importers of this predicate (`router-create-validate`,
    // `port-create-validate`) inherit the tightening.
    expect(isValidCidr("10.0.0.0/024", "4")).toBe(false);
    expect(isValidCidr("10.0.0.0/0", "4")).toBe(true); // a bare 0 is still fine
  });

  it("accepts host bits set — Neutron normalises them", () => {
    expect(isValidCidr("10.78.0.1/24", "4")).toBe(true);
  });

  it("is false for a blank value, so it keeps its predicate meaning", () => {
    // The shared rule is blank-TOLERANT by contract (emptiness is
    // `requiredError`'s message), so this wrapper has to screen blank itself or
    // every caller would read an empty field as a valid CIDR.
    expect(isValidCidr("", "4")).toBe(false);
    expect(isValidCidr("   ", "4")).toBe(false);
    expect(isValidCidr("", "6")).toBe(false);
  });
});

describe("isValidCidr (v6)", () => {
  it("accepts a valid v6 address with an in-range prefix", () => {
    expect(isValidCidr("fd00::/64", "6")).toBe(true);
    expect(isValidCidr("2001:db8::/0", "6")).toBe(true);
    expect(isValidCidr("2001:db8::/128", "6")).toBe(true);
  });

  it("rejects a prefix above 128", () => {
    expect(isValidCidr("fd00::/129", "6")).toBe(false);
  });

  it("rejects a v4 address under v6 mode", () => {
    expect(isValidCidr("10.0.0.0/24", "6")).toBe(false);
  });
});

// ─── validateNetworkCreate resolver ───────────────────────────────────────────

function form(over: Partial<NetworkCreateForm> = {}): NetworkCreateForm {
  return {
    name: "prod-vpc",
    mtu: "",
    skipSubnet: false,
    subnetName: "",
    ipVersion: "4",
    cidr: "10.0.0.0/24",
    gateway: "10.0.0.1",
    dns: "1.1.1.1",
    ...over,
  };
}

describe("validateNetworkCreate — name", () => {
  it("a fully valid form is not invalid and has no ctaReason", () => {
    const v = validateNetworkCreate(form());
    expect(v.nameBad).toBe(false);
    expect(v.formInvalid).toBe(false);
    expect(v.ctaReason).toBe("");
    expect(v.errorGroups).toEqual({ network: false, subnet: false });
  });

  it("empty/whitespace name → nameBad + 'Name is required' + formInvalid", () => {
    const v = validateNetworkCreate(form({ name: "   " }));
    expect(v.nameBad).toBe(true);
    expect(v.formInvalid).toBe(true);
    expect(v.ctaReason).toBe("Name is required");
    expect(v.errorGroups.network).toBe(true);
  });
});

describe("validateNetworkCreate — MTU", () => {
  it("blank MTU is OK (backend default)", () => {
    expect(validateNetworkCreate(form({ mtu: "" })).mtuBad).toBe(false);
  });

  it("the floor 68 is OK, and so is any value above it", () => {
    expect(validateNetworkCreate(form({ mtu: String(MTU_MIN) })).mtuBad).toBe(false);
    expect(validateNetworkCreate(form({ mtu: "1500" })).mtuBad).toBe(false);
  });

  it("below 68 → mtuBad", () => {
    expect(validateNetworkCreate(form({ mtu: "67" })).mtuBad).toBe(true);
  });

  it("has NO invented ceiling — the real maximum is Neutron's to state", () => {
    // A fixed 68-9000 range would be fiction: the real cap depends on the
    // underlay, so everything above it would be offered and then rejected
    // anyway, while every value below the true maximum would be accepted in
    // silence. Neutron names the real number in its 400 and the create flow
    // surfaces that verbatim.
    expect(validateNetworkCreate(form({ mtu: "9001" })).mtuBad).toBe(false);
    expect(validateNetworkCreate(form({ mtu: "68000" })).mtuBad).toBe(false);
  });

  it("non-numeric MTU → mtuBad (parseInt non-finite branch)", () => {
    expect(validateNetworkCreate(form({ mtu: "abc" })).mtuBad).toBe(true);
  });

  it("refuses a fractional MTU rather than rounding it", () => {
    const v = validateNetworkCreate(form({ mtu: "1500.5" }));
    expect(v.mtuBad).toBe(true);
    expect(v.messages.mtu).toBe("MTU must be an integer");
  });

  it("mtuBad surfaces in the network error group and the CTA reason", () => {
    const v = validateNetworkCreate(form({ mtu: "10" }));
    expect(v.errorGroups.network).toBe(true);
    expect(v.formInvalid).toBe(true);
    expect(v.ctaReason).toBe(`MTU must be at least ${MTU_MIN}`);
  });

  it("parseInt-leading-number quirk: '70abc' parses to 70 and is accepted as implemented", () => {
    // parseInt("70abc", 10) === 70 → in range. Documents the implemented behavior.
    expect(validateNetworkCreate(form({ mtu: "70abc" })).mtuBad).toBe(true);
  });
});

describe("validateNetworkCreate — skip-subnet TRUE suppresses subnet validation", () => {
  it("garbage CIDR / gateway / empty DNS are all suppressed when subnet skipped", () => {
    const v = validateNetworkCreate(
      form({
        skipSubnet: true,
        cidr: "not-a-cidr",
        gateway: "not-an-ip",
        dns: "",
      }),
    );
    expect(v.cidrBad).toBe(false);
    expect(v.gatewayBad).toBe(false);
    expect(v.dnsWarning).toBe(false);
    expect(v.errorGroups.subnet).toBe(false);
    expect(v.formInvalid).toBe(false);
    expect(v.ctaReason).toBe("");
  });

  it("an EMPTY CIDR is not required when the subnet is skipped (OFF)", () => {
    // CIDR is only required when "Create subnet" is ON. With skipSubnet=true an
    // empty CIDR must NOT mark cidrEmpty/cidrBad nor block submit.
    const v = validateNetworkCreate(form({ skipSubnet: true, cidr: "" }));
    expect(v.cidrEmpty).toBe(true); // the raw field is empty…
    expect(v.cidrBad).toBe(false); // …but it is NOT a blocking error when skipped
    expect(v.formInvalid).toBe(false);
    expect(v.errorGroups.subnet).toBe(false);
    expect(v.ctaReason).toBe("");
  });

  it("when subnet skipped, formInvalid is driven only by name/mtu", () => {
    const nameOnly = validateNetworkCreate(
      form({ skipSubnet: true, name: "", cidr: "junk" }),
    );
    expect(nameOnly.formInvalid).toBe(true);
    expect(nameOnly.ctaReason).toBe("Name is required");

    const mtuOnly = validateNetworkCreate(
      form({ skipSubnet: true, mtu: "5", cidr: "junk" }),
    );
    expect(mtuOnly.formInvalid).toBe(true);
    expect(mtuOnly.ctaReason).toBe(`MTU must be at least ${MTU_MIN}`);
  });
});

describe("validateNetworkCreate — subnet in play (skip FALSE)", () => {
  it("CIDR IS required when the subnet is ON (skipSubnet=false) — empty blocks", () => {
    // The paired half of the "not required when OFF" case: with skipSubnet=false a
    // missing CIDR is a genuine blocking error.
    const v = validateNetworkCreate(form({ skipSubnet: false, cidr: "" }));
    expect(v.cidrBad).toBe(true);
    expect(v.formInvalid).toBe(true);
  });

  it("a malformed IPv6 CIDR drives cidrBad through the resolver (v6 form)", () => {
    // Invalid CIDR rejection must hold for the IPv6 form via the resolver path, not
    // just the standalone isValidCidr unit. `fd00::/129` exceeds the v6 prefix max.
    const v = validateNetworkCreate(
      form({ ipVersion: "6", cidr: "fd00::/129", gateway: "" }),
    );
    expect(v.cidrEmpty).toBe(false);
    expect(v.cidrBad).toBe(true);
    expect(v.formInvalid).toBe(true);
    expect(v.ctaReason).toBe("CIDR must be a valid IPv6 CIDR");
    expect(v.errorGroups.subnet).toBe(true);
  });

  it("a valid IPv6 CIDR clears cidrBad through the resolver (v6 form)", () => {
    // The whole form has to be v6-consistent to be valid: Neutron refuses a
    // nameserver whose version does not match the subnet's, so the fixture's
    // default IPv4 resolver is swapped for a v6 one here.
    const v = validateNetworkCreate(
      form({ ipVersion: "6", cidr: "fd00::/64", gateway: "fd00::1", dns: "2606:4700:4700::1111" }),
    );
    expect(v.cidrBad).toBe(false);
    expect(v.formInvalid).toBe(false);
  });

  it("empty CIDR → cidrEmpty + cidrBad + the 'required' CTA reason", () => {
    const v = validateNetworkCreate(form({ cidr: "  " }));
    expect(v.cidrEmpty).toBe(true);
    expect(v.cidrBad).toBe(true);
    expect(v.formInvalid).toBe(true);
    expect(v.ctaReason).toBe("CIDR is required");
    expect(v.messages.cidr).toBe("CIDR is required");
    expect(v.errorGroups.subnet).toBe(true);
  });

  it("malformed (non-empty) CIDR → cidrBad + the shape message", () => {
    const v = validateNetworkCreate(form({ cidr: "10.0.0.0/33" }));
    expect(v.cidrEmpty).toBe(false);
    expect(v.cidrBad).toBe(true);
    expect(v.ctaReason).toBe("CIDR must be a valid IPv4 CIDR");
  });

  it("refuses malformed CIDR shapes, and accepts host bits", () => {
    for (const bad of [
      "not-a-cidr",
      "10.0.0.0/99",
      "999.999.999.999/24",
      "10.0.0.0",
      "<script>alert(1)</script>",
    ]) {
      const v = validateNetworkCreate(form({ cidr: bad }));
      expect(v.cidrBad, bad).toBe(true);
      expect(v.messages.cidr, bad).toBe("CIDR must be a valid IPv4 CIDR");
    }
    // Neutron normalises host bits, so this must NOT be refused.
    expect(validateNetworkCreate(form({ cidr: "10.78.0.1/24", gateway: "" })).cidrBad).toBe(false);
  });

  it("a blank gateway is allowed (no gateway)", () => {
    expect(validateNetworkCreate(form({ gateway: "" })).gatewayBad).toBe(false);
    expect(validateNetworkCreate(form({ gateway: "   " })).gatewayBad).toBe(false);
  });

  it("a non-blank malformed gateway → gatewayBad, and the message is shape-only", () => {
    const v = validateNetworkCreate(form({ gateway: "10.0.0.999" }));
    expect(v.gatewayBad).toBe(true);
    expect(v.errorGroups.subnet).toBe(true);
    expect(v.ctaReason).toBe("Gateway IP must be a valid IPv4 address");
    // A malformed address says nothing about the CIDR, so the message never
    // claims containment.
    expect(v.messages.gateway).not.toContain("CIDR");
  });

  it("gateway is validated against the chosen ip_version", () => {
    const v6 = validateNetworkCreate(
      form({ ipVersion: "6", cidr: "fd00::/64", gateway: "fd00::1" }),
    );
    expect(v6.gatewayBad).toBe(false);

    const mixed = validateNetworkCreate(
      form({ ipVersion: "6", cidr: "fd00::/64", gateway: "10.0.0.1" }),
    );
    expect(mixed.gatewayBad).toBe(true);
    expect(mixed.messages.gateway).toBe("Gateway IP must be a valid IPv6 address");
  });
});

// The gateway-inside-CIDR rule is enforced, not only stated: `10.99.99.99`
// against `10.77.0.0/24` is refused. Neutron accepts such a gateway, so the
// client is the ONLY guard against a working subnet with an unreachable gateway.
describe("validateNetworkCreate — gateway containment", () => {
  it("refuses a well-formed IPv4 gateway that sits outside the CIDR", () => {
    const v = validateNetworkCreate(form({ cidr: "10.77.0.0/24", gateway: "10.99.99.99" }));
    expect(v.gatewayBad).toBe(true);
    expect(v.formInvalid).toBe(true);
    expect(v.ctaReason).toBe("Gateway IP must be inside the CIDR, or blank for no gateway");
    expect(v.messages.gateway).toBe(v.ctaReason);
    expect(v.errorGroups.subnet).toBe(true);
  });

  it("accepts a gateway inside the CIDR, including the network and broadcast edges", () => {
    for (const gw of ["10.77.0.1", "10.77.0.0", "10.77.0.255", "10.77.0.254"]) {
      expect(validateNetworkCreate(form({ cidr: "10.77.0.0/24", gateway: gw })).gatewayBad, gw)
        .toBe(false);
    }
  });

  it("blank stays valid — it genuinely means 'no gateway'", () => {
    expect(validateNetworkCreate(form({ cidr: "10.77.0.0/24", gateway: "" })).gatewayBad).toBe(false);
  });

  it("says nothing about containment while the CIDR itself is unusable", () => {
    // Reporting the gateway here would put a second error on the wrong field.
    expect(validateNetworkCreate(form({ cidr: "", gateway: "10.99.99.99" })).gatewayBad).toBe(false);
    expect(validateNetworkCreate(form({ cidr: "junk", gateway: "10.99.99.99" })).gatewayBad)
      .toBe(false);
  });

  it("never claims containment on IPv6, where the rule is a no-op", () => {
    // `gatewayInCidrError` is IPv4-only and test-pinned as such. A v6 gateway
    // outside its CIDR is NOT refused, and — crucially — the v6 message never
    // promises a check that does not run.
    const v = validateNetworkCreate(
      form({ ipVersion: "6", cidr: "fd00:10:10::/64", gateway: "fd00:99:99::1" }),
    );
    expect(v.gatewayBad).toBe(false);
    expect(v.messages.gateway).toBeUndefined();
  });
});

// A 1000-character Subnet name is stored shortened by Neutron and the operator
// is never told, so the cap is enforced here.
describe("validateNetworkCreate — subnet name length", () => {
  it("accepts a name at the cap and refuses one character more", () => {
    expect(validateNetworkCreate(form({ subnetName: "a".repeat(SUBNET_NAME_MAX) })).subnetNameBad)
      .toBe(false);

    const v = validateNetworkCreate(form({ subnetName: "a".repeat(SUBNET_NAME_MAX + 1) }));
    expect(v.subnetNameBad).toBe(true);
    expect(v.formInvalid).toBe(true);
    expect(v.messages.subnetName).toBe(`Subnet name must be ${SUBNET_NAME_MAX} characters or fewer`);
    expect(v.errorGroups.subnet).toBe(true);
  });

  it("refuses a 1000-character name rather than shortening it", () => {
    expect(validateNetworkCreate(form({ subnetName: "x".repeat(1000) })).subnetNameBad).toBe(true);
  });

  it("is not checked when the subnet is skipped, and an absent field never fails", () => {
    expect(
      validateNetworkCreate(form({ skipSubnet: true, subnetName: "x".repeat(1000) })).subnetNameBad,
    ).toBe(false);
    const { subnetName: _drop, ...noSubnetName } = form();
    expect(validateNetworkCreate(noSubnetName as NetworkCreateForm).subnetNameBad).toBe(false);
  });
});

// `DNS nameservers = not-an-ip` must not pass the client: Neutron's `400 Invalid
// input for dns_nameservers. Reason: 'not-an-ip' is not a valid IP address.`
// would otherwise come back framed as a "CIDR overlap / quota" failure.
describe("validateNetworkCreate — DNS nameserver entries", () => {
  it("refuses a malformed entry and BLOCKS the form", () => {
    const v = validateNetworkCreate(form({ dns: "not-an-ip" }));
    expect(v.dnsBad).toBe(true);
    expect(v.formInvalid).toBe(true);
    expect(v.ctaReason).toBe("DNS nameserver not-an-ip must be a valid IPv4 address");
    expect(v.messages.dns).toBe(v.ctaReason);
    expect(v.errorGroups.subnet).toBe(true);
  });

  it("names the OFFENDING entry, not the field, when the list is mixed", () => {
    const v = validateNetworkCreate(form({ dns: "1.1.1.1, 9.9.9.9, 999.1.1.1" }));
    expect(v.messages.dns).toBe("DNS nameserver 999.1.1.1 must be a valid IPv4 address");
  });

  it("accepts a well-formed comma-separated list, with stray whitespace and commas", () => {
    expect(validateNetworkCreate(form({ dns: "1.1.1.1, 9.9.9.9" })).dnsBad).toBe(false);
    expect(validateNetworkCreate(form({ dns: "1.1.1.1, " })).dnsBad).toBe(false);
    expect(validateNetworkCreate(form({ dns: " 1.1.1.1 ,, 8.8.8.8 " })).dnsBad).toBe(false);
  });

  it("validates against the chosen ip_version", () => {
    const v6ok = validateNetworkCreate(
      form({ ipVersion: "6", cidr: "fd00::/64", gateway: "", dns: "2606:4700:4700::1111" }),
    );
    expect(v6ok.dnsBad).toBe(false);

    const v6bad = validateNetworkCreate(
      form({ ipVersion: "6", cidr: "fd00::/64", gateway: "", dns: "nope" }),
    );
    expect(v6bad.dnsBad).toBe(true);
    expect(v6bad.messages.dns).toBe("DNS nameserver nope must be a valid IPv6 address");
  });

  it("is not checked when the subnet is skipped", () => {
    expect(validateNetworkCreate(form({ skipSubnet: true, dns: "not-an-ip" })).dnsBad).toBe(false);
  });

  it("splits exactly the way the submit body splits", () => {
    expect(dnsEntries(" 1.1.1.1 , 9.9.9.9 ,, ")).toEqual(["1.1.1.1", "9.9.9.9"]);
    expect(dnsEntries("")).toEqual([]);
  });
});

describe("validateNetworkCreate — DNS warning is advisory only", () => {
  it("empty DNS → dnsWarning true but NOT formInvalid", () => {
    const v = validateNetworkCreate(form({ dns: "" }));
    expect(v.dnsWarning).toBe(true);
    expect(v.formInvalid).toBe(false);
    expect(v.ctaReason).toBe("");
    expect(v.errorGroups.subnet).toBe(false);
  });

  it("non-empty DNS → no warning", () => {
    expect(validateNetworkCreate(form({ dns: "9.9.9.9" })).dnsWarning).toBe(false);
  });

  it("the DNS warning never gates the CTA even alongside a valid form", () => {
    const v = validateNetworkCreate(form({ dns: "   " }));
    expect(v.dnsWarning).toBe(true);
    expect(v.formInvalid).toBe(false);
  });
});

describe("validateNetworkCreate — skip-subnet advisory warns but never blocks submit", () => {
  // Unchecking "Create subnet" sets skipSubnet=true and surfaces the amber
  // "No subnet…" advisory in the create page. The advisory is purely
  // informational — it must NEVER contribute to formInvalid. With otherwise-valid
  // network fields (good name + MTU), a skipped subnet stays fully submittable.
  it("skipSubnet=true with otherwise-valid network fields stays submittable", () => {
    const v = validateNetworkCreate(
      form({ skipSubnet: true, name: "edge-net", mtu: "1500" }),
    );
    expect(v.formInvalid).toBe(false);
    expect(v.ctaReason).toBe("");
    expect(v.errorGroups).toEqual({ network: false, subnet: false });
  });

  it("toggling skipSubnet true↔false on a valid form never changes submittability", () => {
    // The advisory's own visibility tracks skipSubnet 1:1 (inline JSX), but the
    // submit gate is invariant under it: valid stays valid either way.
    const withSubnet = validateNetworkCreate(form({ skipSubnet: false }));
    const skipped = validateNetworkCreate(form({ skipSubnet: true }));
    expect(withSubnet.formInvalid).toBe(false);
    expect(skipped.formInvalid).toBe(false);
  });

  it("a still-blocking error (bad name) blocks even while the subnet is skipped", () => {
    // Sanity bound: skipping the subnet suppresses subnet errors only, not the
    // genuine network-field gates.
    const v = validateNetworkCreate(form({ skipSubnet: true, name: "  " }));
    expect(v.formInvalid).toBe(true);
    expect(v.ctaReason).toBe("Name is required");
  });
});

describe("validateNetworkCreate — ctaReason precedence (name → subnet name → CIDR → gateway → DNS → MTU)", () => {
  it("name wins over every other error", () => {
    const v = validateNetworkCreate(
      form({ name: "", cidr: "junk", gateway: "junk", mtu: "5" }),
    );
    expect(v.ctaReason).toBe("Name is required");
  });

  it("CIDR wins over gateway and MTU when name is OK", () => {
    const v = validateNetworkCreate(
      form({ cidr: "junk", gateway: "junk", mtu: "5" }),
    );
    expect(v.ctaReason).toBe("CIDR must be a valid IPv4 CIDR");
  });

  it("CIDR wins over gateway and DNS", () => {
    const v = validateNetworkCreate(
      form({ cidr: "junk", gateway: "junk", dns: "junk" }),
    );
    expect(v.ctaReason).toBe("CIDR must be a valid IPv4 CIDR");
  });

  it("gateway wins over DNS when name and CIDR are OK", () => {
    const v = validateNetworkCreate(form({ gateway: "junk", dns: "junk" }));
    expect(v.ctaReason).toBe("Gateway IP must be a valid IPv4 address");
  });

  it("DNS wins over MTU when every field above it is OK", () => {
    const v = validateNetworkCreate(form({ dns: "junk", mtu: "5" }));
    expect(v.ctaReason).toBe("DNS nameserver junk must be a valid IPv4 address");
  });

  it("MTU is the LAST reason, because its field is hidden while Advanced is collapsed", () => {
    // Every other message names a field the operator can see. MTU lives inside
    // the collapsible "Advanced" group, whose content is unmounted while
    // collapsed, so naming it ahead of a visible field would disable the CTA for
    // a reason that is nowhere on screen.
    const v = validateNetworkCreate(form({ mtu: "5" }));
    expect(v.ctaReason).toBe(`MTU must be at least ${MTU_MIN}`);
    expect(validateNetworkCreate(form({ mtu: "5", dns: "junk" })).ctaReason).not.toMatch(/^MTU/);
  });

  it("every ctaReason is the SAME STRING the field renders", () => {
    // docs/UI-CONVENTIONS.md, "Field validation": two renderings of one rule may
    // never differ in wording or punctuation.
    const cases: Array<Partial<NetworkCreateForm>> = [
      { name: "" },
      { mtu: "5" },
      { subnetName: "x".repeat(300) },
      { cidr: "" },
      { cidr: "junk" },
      { gateway: "junk" },
      { gateway: "10.99.99.99" },
      { dns: "junk" },
    ];
    for (const over of cases) {
      const v = validateNetworkCreate(form(over));
      const messages = Object.values(v.messages).filter(Boolean);
      expect(messages, JSON.stringify(over)).toContain(v.ctaReason);
    }
  });

  it("no message ends in a full stop", () => {
    const v = validateNetworkCreate(
      form({ name: "", mtu: "5", subnetName: "x".repeat(300), cidr: "junk", gateway: "junk", dns: "junk" }),
    );
    for (const m of Object.values(v.messages)) {
      expect(m?.endsWith("."), m).not.toBe(true);
    }
  });

  it("errorGroups split across network (name/mtu) and subnet (name/cidr/gateway/dns)", () => {
    const v = validateNetworkCreate(
      form({ mtu: "5", gateway: "junk" }),
    );
    expect(v.errorGroups).toEqual({ network: true, subnet: true });
    expect(validateNetworkCreate(form({ dns: "junk" })).errorGroups)
      .toEqual({ network: false, subnet: true });
    expect(validateNetworkCreate(form({ subnetName: "x".repeat(300) })).errorGroups)
      .toEqual({ network: false, subnet: true });
  });
});
