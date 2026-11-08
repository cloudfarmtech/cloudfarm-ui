/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import {
  isValidMac,
  validatePortCreate,
  validateFixedIpRow,
  validateAddressPair,
} from "./port-create-validate";

describe("isValidMac", () => {
  it("accepts colon- and hyphen-separated 6-octet MACs, case-insensitive", () => {
    expect(isValidMac("fa:16:3e:aa:bb:cc")).toBe(true);
    expect(isValidMac("FA-16-3E-AA-BB-CC")).toBe(true);
  });
  it("rejects wrong length, bad separators, and non-hex", () => {
    expect(isValidMac("fa:16:3e:aa:bb")).toBe(false);
    expect(isValidMac("fa163eaabbcc")).toBe(false);
    expect(isValidMac("zz:16:3e:aa:bb:cc")).toBe(false);
    expect(isValidMac("")).toBe(false);
  });
});

describe("validatePortCreate — network required; specific IP optional but must parse", () => {
  it("blocks with no network", () => {
    const v = validatePortCreate({ networkId: "", fixedIp: "" });
    expect(v.networkBad).toBe(true);
    expect(v.formInvalid).toBe(true);
    expect(v.ctaReason).toMatch(/network/i);
  });
  it("passes with only a network selected (name/IP optional)", () => {
    const v = validatePortCreate({ networkId: "net-1", fixedIp: "" });
    expect(v.formInvalid).toBe(false);
    expect(v.ctaReason).toBe("");
  });
  it("passes a valid specific IP", () => {
    expect(validatePortCreate({ networkId: "net-1", fixedIp: "10.0.0.5" }).formInvalid).toBe(false);
    expect(validatePortCreate({ networkId: "net-1", fixedIp: "fd00::5" }).formInvalid).toBe(false);
  });
  it("blocks a malformed specific IP", () => {
    const v = validatePortCreate({ networkId: "net-1", fixedIp: "10.0.0.999" });
    expect(v.fixedIpBad).toBe(true);
    expect(v.formInvalid).toBe(true);
  });
});

// A blocked field must carry a message the dialog can render under it: marking
// the field `aria-invalid` and disabling Create with no text would leave the
// operator with no explanation.
describe("validatePortCreate — every blocked field carries its own message", () => {
  it("gives the IP field a message of its own for each malformed input", () => {
    for (const bad of ["not-an-ip", "999.1.1.1", "10.0.0.0/24"]) {
      const v = validatePortCreate({ networkId: "net-1", fixedIp: bad });
      expect(v.fixedIpBad, bad).toBe(true);
      expect(v.messages.fixedIp, bad).toBe("Enter a valid IP address");
      expect(v.ctaReason, bad).toBe(v.messages.fixedIp);
    }
  });

  it("keeps the IP message on the IP field when the network is ALSO missing", () => {
    // `ctaReason` is the FIRST blocking message, so a field that read it off
    // the CTA would print "Choose a network to create a port" under the IP.
    const v = validatePortCreate({ networkId: "", fixedIp: "not-an-ip" });
    expect(v.ctaReason).toBe("Choose a network to create a port");
    expect(v.messages.network).toBe("Choose a network to create a port");
    expect(v.messages.fixedIp).toBe("Enter a valid IP address");
  });

  it("carries no message while the optional IP is blank, or when the form is valid", () => {
    expect(validatePortCreate({ networkId: "net-1", fixedIp: "" }).messages)
      .toEqual({ network: undefined, fixedIp: undefined });
    expect(validatePortCreate({ networkId: "net-1", fixedIp: "  " }).messages.fixedIp)
      .toBeUndefined();
  });

  it("no message ends in a full stop", () => {
    const v = validatePortCreate({ networkId: "", fixedIp: "nope" });
    for (const m of Object.values(v.messages)) {
      expect(m?.endsWith("."), m).not.toBe(true);
    }
  });
});

describe("validateFixedIpRow — Add fixed IP dialog (need a subnet or an IP; IP must parse)", () => {
  it("requires at least a subnet or an IP", () => {
    expect(validateFixedIpRow({ subnetId: "", ip: "" }).invalid).toBe(true);
  });
  it("accepts a subnet with auto IP", () => {
    expect(validateFixedIpRow({ subnetId: "sub-1", ip: "" }).invalid).toBe(false);
  });
  it("accepts a subnet with a valid IP; rejects a bad IP", () => {
    expect(validateFixedIpRow({ subnetId: "sub-1", ip: "10.0.0.7" }).invalid).toBe(false);
    expect(validateFixedIpRow({ subnetId: "sub-1", ip: "nope" }).invalid).toBe(true);
  });
});

describe("validateAddressPair — Add allowed address pair (IP required+valid, MAC optional+valid)", () => {
  it("requires a valid IP", () => {
    expect(validateAddressPair({ ip: "", mac: "" }).invalid).toBe(true);
    expect(validateAddressPair({ ip: "bad", mac: "" }).invalid).toBe(true);
    expect(validateAddressPair({ ip: "10.0.0.9", mac: "" }).invalid).toBe(false);
  });
  it("accepts an optional valid MAC and rejects a bad one", () => {
    expect(validateAddressPair({ ip: "10.0.0.9", mac: "fa:16:3e:aa:bb:cc" }).invalid).toBe(false);
    expect(validateAddressPair({ ip: "10.0.0.9", mac: "xx" }).invalid).toBe(true);
  });
  it("accepts a CIDR sub-block (Neutron allows a routed range), rejects a malformed one", () => {
    expect(validateAddressPair({ ip: "10.0.0.0/24", mac: "" }).invalid).toBe(false);
    expect(validateAddressPair({ ip: "fd00::/64", mac: "" }).invalid).toBe(false);
    expect(validateAddressPair({ ip: "10.0.0.0/99", mac: "" }).invalid).toBe(true);
  });
});
