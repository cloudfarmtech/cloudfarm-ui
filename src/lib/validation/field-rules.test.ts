/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  allocationPoolsError,
  astralCharError,
  cidrError,
  dnsNameserversError,
  cipherListError,
  gatewayInCidrError,
  httpUrlError,
  integerError,
  internalHostWarning,
  ipv4Error,
  ipv4InCidr,
  isValidCidr,
  isValidIpv4,
  isValidIpv6,
  maxLengthError,
  numberRangeError,
  privateKeyPastedError,
  requiredError,
  spacedKeyWarning,
  troveHostError,
} from "./field-rules";

// ─── requiredError ────────────────────────────────────────────────────────────

describe("requiredError", () => {
  it("passes a real value", () => {
    expect(requiredError("web-01", "Name")).toBeUndefined();
  });
  it.each(["", "   ", "\t\n"])("fires on %j", (v) => {
    expect(requiredError(v, "Name")).toBe("Name is required");
  });
  it("uses the caller's label so one rule serves many fields", () => {
    expect(requiredError("", "Availability zone")).toBe("Availability zone is required");
  });
});

// ─── maxLengthError ───────────────────────────────────────────────────────────

describe("maxLengthError", () => {
  it("passes at the limit", () => {
    expect(maxLengthError("a".repeat(30), 30, "Name")).toBeUndefined();
  });
  it("fires one over the limit", () => {
    expect(maxLengthError("a".repeat(31), 30, "Name")).toBe(
      "Name must be 30 characters or fewer",
    );
  });
  it("counts the trimmed length — surfaces trim before sending", () => {
    expect(maxLengthError(`  ${"a".repeat(30)}  `, 30, "Name")).toBeUndefined();
  });
  it("does not report emptiness — that is requiredError's message", () => {
    expect(maxLengthError("", 30, "Name")).toBeUndefined();
  });
});

// ─── astralCharError ──────────────────────────────────────────────────────────

describe("astralCharError", () => {
  // Names posted directly to the proxy, with the backend's answer for each.
  it("accepts тест-ру (Cyrillic) — the backend returned 202 created", () => {
    expect(astralCharError("тест-ру", "Name")).toBeUndefined();
  });
  it("accepts 日本語 (CJK) — the backend returned 202 created", () => {
    expect(astralCharError("日本語", "Name")).toBeUndefined();
  });
  it("accepts ascii-ok — the backend returned 202 created", () => {
    expect(astralCharError("ascii-ok", "Name")).toBeUndefined();
  });
  it("rejects 🚀emoji — the backend returned 500 (utf8mb3 column)", () => {
    expect(astralCharError("🚀emoji", "Name")).toBe(
      "Name can’t contain emoji or other 4-byte characters",
    );
  });

  it("rejects a surrogate-pair emoji", () => {
    // U+1F600 is stored as the surrogate pair D83D DE00 — the `u` flag makes the
    // range match the code point, not the halves.
    const grinning = "\u{1F600}";
    expect(grinning).toHaveLength(2);
    expect(astralCharError(`hi ${grinning}`, "Name")).toBe(
      "Name can’t contain emoji or other 4-byte characters",
    );
  });
  it("rejects an emoji with a variation selector when the base is astral", () => {
    // U+1F579 (joystick) + U+FE0F. The base code point is astral, so it fires.
    expect(astralCharError("\u{1F579}️", "Name")).toBe(
      "Name can’t contain emoji or other 4-byte characters",
    );
  });
  it("rejects a flag emoji (two regional indicators)", () => {
    // U+1F1FA U+1F1E6 — both astral.
    expect(astralCharError("🇺🇦", "Name")).toBe(
      "Name can’t contain emoji or other 4-byte characters",
    );
  });

  it("accepts a BMP emoji with a variation selector", () => {
    // ❤️ is U+2764 + U+FE0F — both BMP, so at most 3 bytes each. The backend
    // took 3-byte CJK fine, so refusing this would be a rule stricter than the
    // backend, which is the defect class this module removes.
    expect(astralCharError("❤️", "Name")).toBeUndefined();
  });
  it("accepts the highest BMP code point and rejects the lowest astral one", () => {
    expect(astralCharError("￿", "Name")).toBeUndefined();
    expect(astralCharError("\u{10000}", "Name")).toBeDefined();
  });
  it("does not report emptiness", () => {
    expect(astralCharError("", "Name")).toBeUndefined();
  });
});

// ─── integerError ─────────────────────────────────────────────────────────────

describe("integerError", () => {
  it.each(["1", "0", "-1", "42", "999999999"])("accepts %j", (v) => {
    expect(integerError(v, "Size")).toBeUndefined();
  });

  it("fires on a fractional value that would otherwise be silently rounded", () => {
    // Size = 1.5 would produce a 1 GiB volume; Worker count = 1.5 would produce
    // node_count: 1.
    expect(integerError("1.5", "Size")).toBe("Size must be an integer");
  });

  // Documented decision: the rule is about the VALUE, not the notation.
  it("accepts 1.0 — it is the integer 1, and the backend accepts it", () => {
    expect(integerError("1.0", "Size")).toBeUndefined();
  });
  it("accepts 1. — same value, sloppier notation", () => {
    expect(integerError("1.", "Size")).toBeUndefined();
  });

  it.each(["abc", "1.5.2", "one", "--1", "1 2"])("rejects the non-numeric %j", (v) => {
    expect(integerError(v, "Size")).toBe("Size must be an integer");
  });
  it("rejects hex and exponent notation rather than coercing them", () => {
    // Number("0x10") is 16 and Number("1e3") is 1000 — both would pass a naive
    // Number.isInteger check and send a value the user never typed.
    expect(integerError("0x10", "Size")).toBe("Size must be an integer");
    expect(integerError("1e3", "Size")).toBe("Size must be an integer");
  });
  it("does not report emptiness or whitespace", () => {
    expect(integerError("", "Size")).toBeUndefined();
    expect(integerError("  ", "Size")).toBeUndefined();
  });
});

// ─── numberRangeError ─────────────────────────────────────────────────────────

describe("numberRangeError", () => {
  it("reports a floor with no ceiling", () => {
    expect(numberRangeError("0", { min: 1 }, "Worker count")).toBe(
      "Worker count must be at least 1",
    );
    expect(numberRangeError("1", { min: 1 }, "Worker count")).toBeUndefined();
  });

  it("reports a ceiling the caller supplies", () => {
    // Without one, Worker count = 999999999 or Count = 999999999 reaches the
    // backend verbatim.
    expect(numberRangeError("999999999", { min: 1, max: 10 }, "Worker count")).toBe(
      "Worker count must be between 1 and 10",
    );
  });

  it("reports a ceiling alone", () => {
    expect(numberRangeError("11", { max: 10 }, "Count")).toBe("Count must be no more than 10");
    expect(numberRangeError("10", { max: 10 }, "Count")).toBeUndefined();
  });

  it("treats both bounds as inclusive", () => {
    expect(numberRangeError("1", { min: 1, max: 100 }, "Volume size")).toBeUndefined();
    expect(numberRangeError("100", { min: 1, max: 100 }, "Volume size")).toBeUndefined();
    expect(numberRangeError("101", { min: 1, max: 100 }, "Volume size")).toBe(
      "Volume size must be between 1 and 100",
    );
  });

  it("invents no ceiling when the caller omits one", () => {
    expect(numberRangeError("999999999", { min: 1 }, "Worker count")).toBeUndefined();
  });

  it("reports a non-numeric value as a number problem, not a range one", () => {
    expect(numberRangeError("abc", { min: 1, max: 10 }, "Count")).toBe("Count must be a number");
  });

  it("agrees with integerError on a non-numeric value when integer is set", () => {
    // Same input, same intent — the wording must not depend on which of the two
    // rules the caller happened to wire.
    expect(numberRangeError("abc", { min: 1, integer: true }, "Count")).toBe(
      integerError("abc", "Count"),
    );
    expect(numberRangeError("abc", { min: 1, integer: true }, "Count")).toBe(
      "Count must be an integer",
    );
  });

  it("adds the whole-number rule only when asked", () => {
    expect(numberRangeError("1.5", { min: 1, max: 10, integer: true }, "Count")).toBe(
      "Count must be an integer",
    );
    expect(numberRangeError("1.5", { min: 1, max: 10 }, "Count")).toBeUndefined();
    expect(numberRangeError("1.0", { min: 1, max: 10, integer: true }, "Count")).toBeUndefined();
  });

  it("does not report emptiness", () => {
    expect(numberRangeError("", { min: 1 }, "Count")).toBeUndefined();
  });
});

// ─── ipv4Error ────────────────────────────────────────────────────────────────

describe("ipv4Error", () => {
  it.each(["10.0.0.1", "0.0.0.0", "255.255.255.255", "192.168.1.10"])("accepts %s", (v) => {
    expect(ipv4Error(v, "Gateway")).toBeUndefined();
  });
  it.each([
    "not-an-ip",
    "999.1.1.1",
    "10.0.0.0/24", // carries a prefix
    "10.0.0", // three octets
    "10.0.0.1.5", // five octets
    "256.0.0.1",
    "a.b.c.d",
  ])("rejects %s", (v) => {
    expect(ipv4Error(v, "Gateway")).toBe("Gateway must be a valid IPv4 address");
  });
  it("does not report emptiness", () => {
    expect(ipv4Error("", "Gateway")).toBeUndefined();
  });
});

// ─── isValidIpv4 / isValidIpv6 (ported primitives) ────────────────────────────

describe("isValidIpv4 / isValidIpv6", () => {
  it("keeps the ported IPv4 behaviour", () => {
    expect(isValidIpv4("10.0.0.1")).toBe(true);
    expect(isValidIpv4("10.0.0.256")).toBe(false);
  });
  it("keeps the ported IPv6 behaviour", () => {
    expect(isValidIpv6("fd00::")).toBe(true);
    expect(isValidIpv6("2001:db8:0:0:0:0:0:1")).toBe(true);
    expect(isValidIpv6("fd00:::1")).toBe(false);
    expect(isValidIpv6("10.0.0.1")).toBe(false);
    expect(isValidIpv6("2001:db8::gggg")).toBe(false);
  });
});

// ─── cidrError ────────────────────────────────────────────────────────────────

describe("cidrError (v4)", () => {
  const bad = "Allowed range must be a valid IPv4 CIDR";

  it.each([
    "10.0.0.0/24",
    "0.0.0.0/0",
    "192.168.1.0/32",
    "10.0.0.0/8", // from k8s-create-validate.test.ts
    "192.168.1.0/24", // from k8s-create-validate.test.ts
    "10.20.0.0/24", // from databases-create-form.test.ts
  ])("accepts %s", (v) => {
    expect(cidrError(v, "4", "Allowed range")).toBeUndefined();
  });

  it("accepts host bits set — Neutron normalises it", () => {
    expect(cidrError("10.78.0.1/24", "4", "Allowed range")).toBeUndefined();
  });

  it.each([
    "not-a-cidr",
    "10.0.0.0/99",
    "999.999.999.999/24",
    "10.0.0.0", // bare address, no prefix
    "<script>alert(1)</script>",
    "10.0.0.0/", // empty prefix
    "10.0.0.0/24/8", // two prefixes
    "10.0.0.0/ab",
    "10.0.0.0/33", // from network-create-validate.test.ts
    "999.999.999.999/8", // from databases-create-form.test.ts
    "300.0.0.0/8", // from k8s-create-validate.test.ts
    "10.0.0/24", // three octets
    "abc/8", // from k8s-create-validate.test.ts
  ])("rejects %s", (v) => {
    expect(cidrError(v, "4", "Allowed range")).toBe(bad);
  });

  it("is at least as strict as the strictest of the three it replaces", () => {
    // network-create-validate's `/^\d{1,3}$/` prefix accepts `/024` because
    // Number("024") === 24; k8s's and Databases' `\d{1,2}` reject it. The
    // shared rule follows the strict pair.
    expect(cidrError("10.0.0.0/024", "4", "Allowed range")).toBe(bad);
    expect(cidrError("10.0.0.0/240", "4", "Allowed range")).toBe(bad);
  });

  it("does not report emptiness", () => {
    expect(cidrError("", "4", "Allowed range")).toBeUndefined();
    expect(cidrError("   ", "4", "Allowed range")).toBeUndefined();
  });
});

describe("cidrError (v6)", () => {
  const bad = "CIDR must be a valid IPv6 CIDR";

  it.each(["fd00::/64", "2001:db8::/0", "2001:db8::/128"])("accepts %s", (v) => {
    expect(cidrError(v, "6", "CIDR")).toBeUndefined();
  });
  it.each(["fd00::/129", "10.0.0.0/24", "fd00::/024", "fd00:::1/64", "not-a-cidr"])(
    "rejects %s",
    (v) => {
      expect(cidrError(v, "6", "CIDR")).toBe(bad);
    },
  );
  it("still reaches a three-digit prefix — /128 must survive the v4 tightening", () => {
    expect(cidrError("fd00::/128", "6", "CIDR")).toBeUndefined();
  });
});

// ─── ipv4InCidr / gatewayInCidrError ──────────────────────────────────────────

describe("ipv4InCidr", () => {
  it("matches an address inside the prefix", () => {
    expect(ipv4InCidr("10.77.0.1", "10.77.0.0/24")).toBe(true);
    expect(ipv4InCidr("10.77.0.254", "10.77.0.0/24")).toBe(true);
  });
  it("rejects an address outside the prefix", () => {
    expect(ipv4InCidr("10.99.99.99", "10.77.0.0/24")).toBe(false);
    expect(ipv4InCidr("10.77.1.1", "10.77.0.0/24")).toBe(false);
  });
  it("handles /0 and /32 without shift overflow", () => {
    expect(ipv4InCidr("8.8.8.8", "0.0.0.0/0")).toBe(true);
    expect(ipv4InCidr("10.0.0.1", "10.0.0.1/32")).toBe(true);
    expect(ipv4InCidr("10.0.0.2", "10.0.0.1/32")).toBe(false);
  });
  it("handles addresses above 127 in the first octet (unsigned arithmetic)", () => {
    expect(ipv4InCidr("192.168.1.5", "192.168.1.0/24")).toBe(true);
    expect(ipv4InCidr("192.168.2.5", "192.168.1.0/24")).toBe(false);
  });
  it("is false for malformed input rather than throwing", () => {
    expect(ipv4InCidr("nope", "10.0.0.0/24")).toBe(false);
    expect(ipv4InCidr("10.0.0.1", "nope")).toBe(false);
    expect(ipv4InCidr("10.0.0.1", "10.0.0.0/99")).toBe(false);
    expect(ipv4InCidr("10.0.0.1", "10.0.0.0")).toBe(false);
  });
});

describe("gatewayInCidrError", () => {
  it("fires on a gateway outside the CIDR", () => {
    // 10.99.99.99 against 10.77.0.0/24 would create a subnet whose gateway is
    // unreachable.
    expect(gatewayInCidrError("10.99.99.99", "10.77.0.0/24", "Gateway")).toBe(
      "Gateway must be inside the CIDR, or blank for no gateway",
    );
  });
  it("passes a gateway inside the CIDR", () => {
    expect(gatewayInCidrError("10.77.0.1", "10.77.0.0/24", "Gateway")).toBeUndefined();
  });
  it("allows blank — blank means no gateway", () => {
    expect(gatewayInCidrError("", "10.77.0.0/24", "Gateway")).toBeUndefined();
    expect(gatewayInCidrError("   ", "10.77.0.0/24", "Gateway")).toBeUndefined();
  });
  it("stays silent when the CIDR is absent or malformed — that is the CIDR field's error", () => {
    expect(gatewayInCidrError("10.99.99.99", "", "Gateway")).toBeUndefined();
    expect(gatewayInCidrError("10.99.99.99", "not-a-cidr", "Gateway")).toBeUndefined();
    expect(gatewayInCidrError("10.99.99.99", "10.0.0.0/99", "Gateway")).toBeUndefined();
  });
  it("stays silent on a malformed gateway — that is ipv4Error's message", () => {
    expect(gatewayInCidrError("nope", "10.77.0.0/24", "Gateway")).toBeUndefined();
  });

  it("is IPv4 only — a v6 gateway or v6 CIDR is a documented no-op, not a gate", () => {
    // Networks create offers both ip_versions. Pinning the no-op here so a
    // caller cannot wire this on a v6 subnet believing it checks anything.
    expect(gatewayInCidrError("fd00::99", "fd00::/64", "Gateway")).toBeUndefined();
    expect(gatewayInCidrError("10.99.99.99", "fd00::/64", "Gateway")).toBeUndefined();
    expect(gatewayInCidrError("fd00::99", "10.77.0.0/24", "Gateway")).toBeUndefined();
  });
});

// ─── privateKeyPastedError ────────────────────────────────────────────────────

describe("privateKeyPastedError", () => {
  const msg = "Public key must be the public key, not the private key";

  it.each([
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "-----BEGIN RSA PRIVATE KEY-----",
    "-----BEGIN EC PRIVATE KEY-----", // gitleaks:allow — bare PEM headers, no body; asserts privateKeyPastedError fires, not key material
    "-----BEGIN DSA PRIVATE KEY-----",
    "-----BEGIN PRIVATE KEY-----", // PKCS#8 // gitleaks:allow — bare PEM headers, no body; asserts privateKeyPastedError fires, not key material
    "-----BEGIN ENCRYPTED PRIVATE KEY-----",
  ])("fires on %s", (header) => {
    expect(privateKeyPastedError(`${header}\nb3BlbnNzaA==\n`, "Public key")).toBe(msg);
  });

  it("is case-insensitive", () => {
    expect(privateKeyPastedError("-----begin openssh private key-----", "Public key")).toBe(msg); // gitleaks:allow — bare PEM header, no body; asserts case-insensitive matching, not key material
  });

  it("finds the header anywhere in the pasted text", () => {
    expect(
      privateKeyPastedError("  \n-----BEGIN OPENSSH PRIVATE KEY-----\nMIIE…", "Public key"),
    ).toBe(msg);
  });

  it("does not fire on a real public key", () => {
    expect(
      privateKeyPastedError("ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQ user@host", "Public key"),
    ).toBeUndefined();
    expect(
      privateKeyPastedError("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI user@host", "Public key"),
    ).toBeUndefined();
  });

  it("does not fire on a certificate or a public-key PEM", () => {
    expect(privateKeyPastedError("-----BEGIN CERTIFICATE-----", "Public key")).toBeUndefined();
    expect(privateKeyPastedError("-----BEGIN PUBLIC KEY-----", "Public key")).toBeUndefined();
  });

  it("does not report emptiness", () => {
    expect(privateKeyPastedError("", "Public key")).toBeUndefined();
  });
});

// ─── httpUrlError ─────────────────────────────────────────────────────────────

describe("httpUrlError", () => {
  const msg = "Source URL must be an http or https URL";

  it.each([
    "http://example.com/x.img",
    "https://example.com/x.img",
    "HTTPS://EXAMPLE.COM/x.img",
    "https://example.com:8080/path?a=1",
  ])("accepts %s", (v) => {
    expect(httpUrlError(v, "Source URL")).toBeUndefined();
  });

  // Parity with image-create-validate.ts.
  it.each([
    "not a url at all",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "ftp://example.com/x.img",
  ])("rejects %s, matching image-create-validate", (v) => {
    expect(httpUrlError(v, "Source URL")).toBe(msg);
  });

  it("rejects a scheme-less host and a bare scheme", () => {
    expect(httpUrlError("example.com/x.img", "Source URL")).toBe(msg);
    expect(httpUrlError("http://", "Source URL")).toBe(msg);
  });

  it("does not report emptiness", () => {
    expect(httpUrlError("", "Source URL")).toBeUndefined();
  });
});

// ─── internalHostWarning ──────────────────────────────────────────────────────

describe("internalHostWarning", () => {
  const caution = "This host is on an internal network, so the service may not be able to reach it";

  it.each([
    "http://169.254.169.254/latest/meta-data/", // cloud metadata
    "http://169.254.1.1/x.img", // link-local
    "http://127.0.0.1:9999/x.img", // loopback
    "http://127.5.5.5/x.img",
    "http://localhost:3000/x.img",
    "http://[::1]/x.img", // hostname comes back bracketed
    "http://10.0.0.5/x.img", // RFC1918 10/8
    "http://172.16.0.1/x.img", // RFC1918 172.16/12 lower bound
    "http://172.31.255.254/x.img", // RFC1918 172.16/12 upper bound
    "http://192.168.1.1/x.img", // RFC1918 192.168/16
    "https://10.0.0.5/x.img", // https too
  ])("cautions about %s", (v) => {
    expect(internalHostWarning(v)).toBe(caution);
  });

  it.each([
    "http://example.com/x.img",
    "https://cloud-images.ubuntu.com/x.img",
    "http://8.8.8.8/x.img",
    "http://172.15.0.1/x.img", // just below the 172.16/12 block
    "http://172.32.0.1/x.img", // just above it
    "http://169.253.1.1/x.img", // not link-local
    "http://11.0.0.1/x.img", // not 10/8
    "http://192.169.1.1/x.img", // not 192.168/16
  ])("stays quiet about %s", (v) => {
    expect(internalHostWarning(v)).toBeUndefined();
  });

  it("never throws on malformed or non-http input", () => {
    for (const v of ["", "   ", "not a url", "://", "file:///etc/passwd", "javascript:alert(1)"]) {
      expect(() => internalHostWarning(v)).not.toThrow();
      expect(internalHostWarning(v)).toBeUndefined();
    }
  });

  it("is a warning, not an error — it carries no field label", () => {
    // The signature takes only the value; the caller renders it as a caution and
    // the user may still submit.
    expect(internalHostWarning.length).toBe(1);
  });
});

// ─── troveHostError ───────────────────────────────────────────────────────────

describe("troveHostError", () => {
  const msg =
    "Host can use only letters, digits, and _ . ( ), with an optional leading or trailing %";

  it("fires on a value Trove itself refuses", () => {
    // Trove 400: instance['users'][0]['host'] 'not a host!!' does not match
    // '^[%]?[\\w(-).]*[%]?$'
    expect(troveHostError("not a host!!", "Host")).toBe(msg);
  });

  it.each(["%", "localhost", "10.0.0.%", "%.example.com", "my_host", "a(b).c"])(
    "accepts %s",
    (v) => {
      expect(troveHostError(v, "Host")).toBeUndefined();
    },
  );

  it.each(["not a host!!", "host!", "a/b", "a,b", "a b", "a%b"])("rejects %s", (v) => {
    expect(troveHostError(v, "Host")).toBe(msg);
  });

  it("uses Trove's pattern verbatim — a hyphen is refused by Trove, so it is refused here", () => {
    expect(troveHostError("my-host", "Host")).toBe(msg);
  });

  // Python 3's \w is Unicode-aware, so Trove ACCEPTS a non-ASCII host. A
  // character-for-character transcription into JS (whose \w is ASCII-only)
  // would refuse it — a client rule stricter than the backend, the same defect
  // class as an ASCII allow-list refusing the Cyrillic/CJK names Cinder and
  // Nova accept. \w is therefore transcribed by meaning, not by glyph.
  it.each(["тест", "日本語", "münchen"])("accepts the non-ASCII host %s, as Trove does", (v) => {
    expect(troveHostError(v, "Host")).toBeUndefined();
  });

  it("does not report emptiness — Trove's pattern matches the empty string", () => {
    expect(troveHostError("", "Host")).toBeUndefined();
  });
});

// ─── cipherListError ──────────────────────────────────────────────────────────

describe("cipherListError", () => {
  const msg = "Cipher list must be colon-separated, using only letters, digits and - + ! @ = _ .";

  it.each([
    "ECDHE-RSA-AES128-GCM-SHA256",
    "ECDHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384",
    "DEFAULT:!aNULL:!eNULL:@STRENGTH",
    "TLS_AES_128_GCM_SHA256",
  ])("accepts the well-formed list %s", (v) => {
    expect(cipherListError(v, "Cipher list")).toBeUndefined();
  });

  // The shape some Octavia releases accept, store and then silently ignore in
  // favour of the default suite.
  it("refuses a space-separated list", () => {
    expect(cipherListError("AES128-SHA AES256-SHA", "Cipher list")).toBe(msg);
  });

  it.each(["AES128-SHA,AES256-SHA", "AES128-SHA;AES256-SHA", "AES/128", "AES128*"])(
    "refuses %s, which carries a character Octavia's own pattern excludes",
    (v) => {
      expect(cipherListError(v, "Cipher list")).toBe(msg);
    },
  );

  it("trims before checking — surrounding whitespace is not part of the value", () => {
    expect(cipherListError("  AES128-SHA  ", "Cipher list")).toBeUndefined();
  });

  it("does not report emptiness — blank means the deployment's default suite", () => {
    expect(cipherListError("", "Cipher list")).toBeUndefined();
    expect(cipherListError("   ", "Cipher list")).toBeUndefined();
  });

  // Shape is all this rule can know. The deployment's OpenSSL suite list is not
  // visible to the product, so a well-formed unknown name still passes and is
  // still silently ignored by the balancer.
  it("passes a well-formed name no OpenSSL build knows", () => {
    expect(cipherListError("NOT-A-REAL-CIPHER", "Cipher list")).toBeUndefined();
  });
});

// ─── spacedKeyWarning ─────────────────────────────────────────────────────────

// Warn, do not block. Glance stores a spaced key exactly as typed and the UI
// reads it back unchanged, so refusing it would deny what the backend accepts.
describe("spacedKeyWarning", () => {
  const caution =
    "Keys with spaces are stored as typed but are awkward to use from the command line";

  it.each(["ui test key", "a b", "hw rescue bus", "one\ttwo"])("cautions about %j", (v) => {
    expect(spacedKeyWarning(v)).toBe(caution);
  });

  it.each(["hw_rescue_bus", "ui-test-hyphen", "ui/test/slash", "ui~test~tilde", "architecture"])(
    "stays quiet about %j",
    (v) => {
      expect(spacedKeyWarning(v)).toBeUndefined();
    },
  );

  // Callers trim before sending, so padding an operator never sees is not a
  // reason to caution them.
  it("ignores leading and trailing whitespace", () => {
    expect(spacedKeyWarning("  hw_rescue_bus  ")).toBeUndefined();
  });

  it("does not report emptiness", () => {
    expect(spacedKeyWarning("")).toBeUndefined();
    expect(spacedKeyWarning("   ")).toBeUndefined();
  });
});

/* ========================================================================== *
 * dnsNameserversError
 * ========================================================================== */

describe("dnsNameserversError", () => {
  it("accepts blank (no nameservers is a real choice)", () => {
    expect(dnsNameserversError("", "4", "DNS nameservers")).toBeUndefined();
    expect(dnsNameserversError("   ", "4", "DNS nameservers")).toBeUndefined();
  });

  it("accepts one or several addresses, comma- or space-separated", () => {
    expect(dnsNameserversError("1.1.1.1", "4", "DNS nameservers")).toBeUndefined();
    expect(dnsNameserversError("1.1.1.1, 8.8.8.8", "4", "DNS nameservers")).toBeUndefined();
    expect(dnsNameserversError("1.1.1.1 8.8.8.8", "4", "DNS nameservers")).toBeUndefined();
  });

  it("names the first bad entry rather than failing anonymously", () => {
    // Neutron's own 400 names it too; catching it here saves a round trip that
    // also discards everything else typed into the dialog.
    expect(dnsNameserversError("1.1.1.1, 999.1.1.1", "4", "DNS nameservers")).toBe(
      "DNS nameservers: “999.1.1.1” is not a valid IPv4 address",
    );
    expect(dnsNameserversError("notanip", "4", "DNS nameservers")).toBe(
      "DNS nameservers: “notanip” is not a valid IPv4 address",
    );
  });

  it("rejects an IPv6 resolver on an IPv4 subnet, and the reverse", () => {
    expect(dnsNameserversError("2001:4860:4860::8888", "4", "DNS nameservers")).toBe(
      "DNS nameservers: “2001:4860:4860::8888” is not a valid IPv4 address",
    );
    expect(dnsNameserversError("1.1.1.1", "6", "DNS nameservers")).toBe(
      "DNS nameservers: “1.1.1.1” is not a valid IPv6 address",
    );
  });

  it("accepts an IPv6 resolver on an IPv6 subnet", () => {
    expect(dnsNameserversError("2001:4860:4860::8888", "6", "DNS nameservers")).toBeUndefined();
  });
});

/* ========================================================================== *
 * allocationPoolsError
 * ========================================================================== */

describe("allocationPoolsError", () => {
  const CIDR = "10.10.0.0/24";

  it("accepts no rows, and rows still being typed", () => {
    expect(allocationPoolsError([], CIDR, "4")).toBeUndefined();
    expect(allocationPoolsError([["", ""]], CIDR, "4")).toBeUndefined();
    // half-filled is in progress, not wrong — the builder drops it
    expect(allocationPoolsError([["10.10.0.10", ""]], CIDR, "4")).toBeUndefined();
  });

  it("accepts a valid pool inside the CIDR", () => {
    expect(allocationPoolsError([["10.10.0.10", "10.10.0.20"]], CIDR, "4")).toBeUndefined();
  });

  it("accepts several valid pools", () => {
    expect(
      allocationPoolsError(
        [["10.10.0.10", "10.10.0.20"], ["10.10.0.100", "10.10.0.110"]],
        CIDR,
        "4",
      ),
    ).toBeUndefined();
  });

  it("rejects a malformed address, naming the row", () => {
    expect(allocationPoolsError([["abc", "10.10.0.20"]], CIDR, "4")).toBe(
      "Allocation pool 1: “abc” is not a valid IPv4 address",
    );
  });

  it("rejects start after end", () => {
    expect(allocationPoolsError([["10.10.0.200", "10.10.0.10"]], CIDR, "4")).toBe(
      "Allocation pool 1: the start must not come after the end",
    );
  });

  it("accepts a single-address pool (start === end)", () => {
    expect(allocationPoolsError([["10.10.0.10", "10.10.0.10"]], CIDR, "4")).toBeUndefined();
  });

  it("rejects a pool outside the CIDR", () => {
    expect(allocationPoolsError([["10.99.0.10", "10.99.0.20"]], CIDR, "4")).toBe(
      "Allocation pool 1: 10.99.0.10–10.99.0.20 is outside the CIDR",
    );
  });

  it("reports the SECOND row by its own number", () => {
    expect(
      allocationPoolsError([["10.10.0.10", "10.10.0.20"], ["10.10.0.50", "10.10.0.40"]], CIDR, "4"),
    ).toBe("Allocation pool 2: the start must not come after the end");
  });

  it("stays silent while the CIDR itself is missing or malformed", () => {
    // That is the CIDR field's own message; a second error on another field
    // would just be noise.
    expect(allocationPoolsError([["10.10.0.10", "10.10.0.20"]], "", "4")).toBeUndefined();
    expect(allocationPoolsError([["10.10.0.10", "10.10.0.20"]], "nonsense", "4")).toBeUndefined();
  });

  it("checks shape but not range for IPv6 (containment is not implemented)", () => {
    expect(allocationPoolsError([["2001:db8::1", "2001:db8::ff"]], "2001:db8::/64", "6")).toBeUndefined();
    expect(allocationPoolsError([["nope", "2001:db8::ff"]], "2001:db8::/64", "6")).toBe(
      "Allocation pool 1: “nope” is not a valid IPv6 address",
    );
  });
});

// ─── isValidCidr ──────────────────────────────────────────────────────────────

describe("isValidCidr", () => {
  it("accepts a well-formed IPv4 CIDR", () => {
    expect(isValidCidr("10.0.0.0/24", "4")).toBe(true);
  });
  it("trims surrounding whitespace, as cidrError does", () => {
    expect(isValidCidr(" 10.0.0.0/24 ", "4")).toBe(true);
  });
  it("is false for blank, where cidrError is blank-tolerant", () => {
    expect(isValidCidr("", "4")).toBe(false);
    expect(isValidCidr("   ", "6")).toBe(false);
  });
  it("refuses a zero-padded prefix", () => {
    expect(isValidCidr("10.0.0.0/024", "4")).toBe(false);
  });
  it("checks the IPv6 range for version 6", () => {
    expect(isValidCidr("fd00::/64", "6")).toBe(true);
    expect(isValidCidr("fd00::/129", "6")).toBe(false);
  });
  it("refuses an address of the other family", () => {
    expect(isValidCidr("10.0.0.0/24", "6")).toBe(false);
  });
});
