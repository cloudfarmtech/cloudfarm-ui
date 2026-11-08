/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import { isValidIpAddress, validateLbCreate, type LbCreateValidationInput } from "./lb-create-validate";

describe("isValidIpAddress (v4 + v6, family inferred)", () => {
  it("accepts IPv4", () => {
    expect(isValidIpAddress("10.0.0.4")).toBe(true);
    expect(isValidIpAddress("192.168.1.255")).toBe(true);
  });
  it("rejects malformed IPv4", () => {
    expect(isValidIpAddress("10.0.0.256")).toBe(false);
    expect(isValidIpAddress("10.0.0")).toBe(false);
    expect(isValidIpAddress("10.0.0.4.5")).toBe(false);
    expect(isValidIpAddress("")).toBe(false);
    expect(isValidIpAddress("not-an-ip")).toBe(false);
  });
  it("accepts IPv6", () => {
    expect(isValidIpAddress("2001:db8::1")).toBe(true);
    expect(isValidIpAddress("fe80::1")).toBe(true);
    expect(isValidIpAddress("::1")).toBe(true);
  });
  it("rejects malformed IPv6", () => {
    expect(isValidIpAddress("2001:db8:::1")).toBe(false);
    expect(isValidIpAddress("gggg::1")).toBe(false);
  });
});

const base: LbCreateValidationInput = {
  provider: "amphora",
  name: "lb-web",
  vipType: "network",
  vipNetworkId: "net-1",
  vipSubnetId: "subnet-1",
  vipAddress: "",
  listenerIncluded: true,
  listener: { name: "web-listener", protocol: "HTTP", protocolPort: "80" },
  poolIncluded: true,
  pool: { name: "web-pool", algorithm: "ROUND_ROBIN" },
  members: [],
  hmIncluded: false,
  touched: true,
};

const hm = (over: Partial<NonNullable<LbCreateValidationInput["healthMonitor"]>> = {}) => ({
  hmIncluded: true,
  healthMonitor: {
    type: "HTTP", delay: "10", timeout: "5", maxRetries: "3", httpFamily: true, ...over,
  },
});

describe("validateLbCreate", () => {
  it("passes a minimal valid single-chain form", () => {
    const r = validateLbCreate(base);
    expect(r.ok).toBe(true);
    expect(r.fields).toEqual({});
    expect(r.loadBalancer).toBeUndefined();
    expect(r.listener).toBeUndefined();
  });

  it("requires an LB name, on the name field", () => {
    const r = validateLbCreate({ ...base, name: "  " });
    expect(r.ok).toBe(false);
    expect(r.fields.name).toBe("Name is required");
    expect(r.loadBalancer).toBe("Name is required");
  });

  /* ---------------------------------------------------------------------- *
   * An emoji name would reach the database and Octavia would answer with a  *
   * pymysql DataError quoting its own schema and INSERT statement.          *
   * ---------------------------------------------------------------------- */
  it("refuses an emoji load-balancer name before any write", () => {
    const r = validateLbCreate({ ...base, name: "vt-🚀-emoji" });
    expect(r.ok).toBe(false);
    expect(r.fields.name).toBe("Name can’t contain emoji or other 4-byte characters");
  });

  it("refuses an emoji listener or pool name too — one submit creates all three", () => {
    expect(
      validateLbCreate({ ...base, listener: { ...base.listener, name: "vt-🚀" } }).fields.listenerName,
    ).toBe("Name can’t contain emoji or other 4-byte characters");
    expect(
      validateLbCreate({ ...base, pool: { ...base.pool, name: "vt-🚀" } }).fields.poolName,
    ).toBe("Name can’t contain emoji or other 4-byte characters");
  });

  // The rule is astral-plane only: these names are accepted by the service and
  // must stay accepted.
  it.each(["тест-ру", "日本語", "ascii-ok", "lb-❤"])("still accepts %s", (n) => {
    expect(validateLbCreate({ ...base, name: n }).ok).toBe(true);
  });

  it("requires a VIP network then subnet (network mode)", () => {
    expect(validateLbCreate({ ...base, vipNetworkId: undefined }).loadBalancer).toBe(
      "Select a VIP network",
    );
    expect(validateLbCreate({ ...base, vipSubnetId: undefined }).loadBalancer).toBe(
      "Select a VIP subnet",
    );
  });

  it("requires a VIP port (port mode)", () => {
    const r = validateLbCreate({ ...base, vipType: "port", vipPortId: undefined });
    expect(r.ok).toBe(false);
    expect(r.loadBalancer).toBe("Select a VIP port");
  });

  /* ---------------------------------------------------------------------- *
   * VIP address shape.                                                      *
   * ---------------------------------------------------------------------- */
  it("refuses a malformed VIP address and accepts a blank one", () => {
    expect(validateLbCreate({ ...base, vipAddress: "not-an-ip" }).fields.vipAddress).toBe(
      "VIP address must be a valid IPv4 or IPv6 address",
    );
    expect(validateLbCreate({ ...base, vipAddress: "" }).ok).toBe(true);
    expect(validateLbCreate({ ...base, vipAddress: "2001:db8::5" }).ok).toBe(true);
  });

  /* ---------------------------------------------------------------------- *
   * A VIP outside the subnet returns a 500 wrapping a 400 from Octavia.     *
   * ---------------------------------------------------------------------- */
  it("refuses a VIP outside the chosen subnet", () => {
    const r = validateLbCreate({
      ...base, vipAddress: "10.222.222.222", vipSubnetCidr: "10.0.4.0/24",
    });
    expect(r.ok).toBe(false);
    expect(r.fields.vipAddress).toBe("VIP address must be inside the VIP subnet");
  });

  it("accepts a VIP inside the chosen subnet", () => {
    expect(
      validateLbCreate({ ...base, vipAddress: "10.0.4.11", vipSubnetCidr: "10.0.4.0/24" }).ok,
    ).toBe(true);
  });

  // The containment arithmetic is IPv4-only, and is not presented as a v6
  // check: a v6 address or a v6 subnet is left to Octavia.
  it("does not attempt containment for IPv6", () => {
    expect(
      validateLbCreate({ ...base, vipAddress: "2001:db8::5", vipSubnetCidr: "10.0.4.0/24" }).ok,
    ).toBe(true);
    expect(
      validateLbCreate({ ...base, vipAddress: "10.0.4.11", vipSubnetCidr: "2001:db8::/64" }).ok,
    ).toBe(true);
  });

  it("requires a listener name when a listener is included", () => {
    const r = validateLbCreate({ ...base, listener: { ...base.listener, name: "" } });
    expect(r.ok).toBe(false);
    expect(r.fields.listenerName).toBe("Name is required");
    expect(r.listener).toBe("Name is required");
  });

  it("requires a pool name when a pool is included", () => {
    const r = validateLbCreate({ ...base, pool: { ...base.pool, name: "" } });
    expect(r.ok).toBe(false);
    expect(r.fields.poolName).toBe("Name is required");
    expect(r.pool).toBe("Name is required");
  });

  it("requires an app-cookie name when session persistence is APP_COOKIE", () => {
    const r = validateLbCreate({
      ...base,
      pool: { ...base.pool, sessionPersistence: "APP_COOKIE", cookieName: "" },
    });
    expect(r.ok).toBe(false);
    expect(r.pool).toBe("App cookie name is required");
  });

  it("skips listener/pool/member/HM validation when the listener is skipped", () => {
    const r = validateLbCreate({
      ...base,
      listenerIncluded: false,
      listener: { ...base.listener, name: "" }, // invalid, but not validated
      pool: { ...base.pool, name: "" },
      members: [{ address: "nope", protocolPort: "0" }],
      ...hm({ delay: "1", timeout: "9" }),
    });
    expect(r.ok).toBe(true);
  });

  it("skips member + HM validation when the pool is skipped", () => {
    const r = validateLbCreate({
      ...base,
      poolIncluded: false,
      members: [{ address: "nope", protocolPort: "0" }],
      ...hm({ delay: "1", timeout: "9" }),
    });
    expect(r.ok).toBe(true);
  });

  /* ---------------------------------------------------------------------- *
   * Port, delay and timeout rules each name their own field.                *
   * ---------------------------------------------------------------------- */
  it.each(["0", "-1", "1.5", "abc", "65536", "70000"])(
    "refuses listener port %s on the port field", (p) => {
      const r = validateLbCreate({ ...base, listener: { ...base.listener, protocolPort: p } });
      expect(r.ok).toBe(false);
      expect(r.fields.listenerPort).toBeTruthy();
      expect(r.listener).toBe(r.fields.listenerPort);
    },
  );

  it("accepts the port boundaries", () => {
    expect(validateLbCreate({ ...base, listener: { ...base.listener, protocolPort: "1" } }).ok).toBe(true);
    expect(validateLbCreate({ ...base, listener: { ...base.listener, protocolPort: "65535" } }).ok).toBe(true);
  });

  it("requires an empty listener port rather than reading it as 0", () => {
    expect(validateLbCreate({ ...base, listener: { ...base.listener, protocolPort: "" } }).fields.listenerPort)
      .toBe("Port is required");
  });

  it("flags a member with an invalid IP", () => {
    const r = validateLbCreate({ ...base, members: [{ address: "nope", protocolPort: "8080" }] });
    expect(r.ok).toBe(false);
    expect(r.members).toBeTruthy();
  });

  it("flags a member with an invalid port", () => {
    const r = validateLbCreate({ ...base, members: [{ address: "10.0.0.4", protocolPort: "0" }] });
    expect(r.ok).toBe(false);
    expect(r.members).toBeTruthy();
  });

  it("ignores fully-empty member rows (they are omitted, not errored)", () => {
    expect(validateLbCreate({ ...base, members: [{ address: "", protocolPort: "80" }] }).ok).toBe(true);
  });

  it("flags a member weight above 256 and a negative one", () => {
    expect(
      validateLbCreate({ ...base, members: [{ address: "10.0.0.4", protocolPort: "8080", weight: "300" }] }).ok,
    ).toBe(false);
    expect(
      validateLbCreate({ ...base, members: [{ address: "10.0.0.4", protocolPort: "8080", weight: "-1" }] }).ok,
    ).toBe(false);
  });

  it("accepts weight 0 (drain) and weight 256 (max)", () => {
    expect(
      validateLbCreate({ ...base, members: [{ address: "10.0.0.4", protocolPort: "8080", weight: "0" }] }).ok,
    ).toBe(true);
    expect(
      validateLbCreate({ ...base, members: [{ address: "10.0.0.4", protocolPort: "8080", weight: "256" }] }).ok,
    ).toBe(true);
  });

  it("enforces timeout < delay on the health monitor, on the timeout field", () => {
    const r = validateLbCreate({ ...base, ...hm({ delay: "5", timeout: "5" }) });
    expect(r.ok).toBe(false);
    expect(r.fields.hmTimeout).toBe("Timeout must be less than delay");
  });

  it("refuses a non-positive delay or timeout on its OWN field", () => {
    expect(validateLbCreate({ ...base, ...hm({ delay: "-1" }) }).fields.hmDelay)
      .toBe("Delay must be at least 1");
    expect(validateLbCreate({ ...base, ...hm({ timeout: "0" }) }).fields.hmTimeout)
      .toBe("Timeout must be at least 1");
  });

  it("enforces the max_retries range on the health monitor", () => {
    const r = validateLbCreate({ ...base, ...hm({ maxRetries: "99" }) });
    expect(r.ok).toBe(false);
    expect(r.fields.hmRetries).toBe("Max retries must be between 1 and 10");
  });

  it("accepts a valid health monitor", () => {
    expect(validateLbCreate({ ...base, ...hm({ maxRetriesDown: "3" }) }).ok).toBe(true);
  });

  /* ---------------------------------------------------------------------- *
   * Expected codes and URL path, mirroring Octavia's patterns EXACTLY and   *
   * no more.                                                                *
   * ---------------------------------------------------------------------- */
  it.each(["200", "200,202", "200, 202 , 204", "200-299", "999"])(
    "accepts expected codes %s (Octavia's own pattern)", (codes) => {
      expect(validateLbCreate({ ...base, ...hm({ expectedCodes: codes }) }).ok).toBe(true);
    },
  );

  it.each(["abc", "20", "2000", "200-", "200-299-300", "200;202"])(
    "refuses expected codes %s", (codes) => {
      const r = validateLbCreate({ ...base, ...hm({ expectedCodes: codes }) });
      expect(r.ok).toBe(false);
      expect(r.fields.hmCodes).toBe(
        "Expected codes must be 200, a list like 200,202, or a range like 200-299",
      );
    },
  );

  it("refuses a URL path with no leading slash", () => {
    const r = validateLbCreate({ ...base, ...hm({ urlPath: "healthz" }) });
    expect(r.ok).toBe(false);
    expect(r.fields.hmUrl).toBe("URL path must start with /");
  });

  it("accepts a rooted URL path", () => {
    expect(validateLbCreate({ ...base, ...hm({ urlPath: "/healthz" }) }).ok).toBe(true);
  });

  // A non-HTTP monitor never sends either field, so a value left behind by a
  // type switch must not block the submit.
  it("ignores expected codes and URL path for a non-HTTP monitor", () => {
    const r = validateLbCreate({
      ...base,
      ...hm({ type: "TCP", httpFamily: false, expectedCodes: "abc", urlPath: "healthz" }),
    });
    expect(r.ok).toBe(true);
  });

  /* ---------------------------------------------------------------------- *
   * Reveal policy.                                                          *
   * ---------------------------------------------------------------------- */
  describe("reveal policy", () => {
    it("shows nothing on a pristine form, but still reports it invalid", () => {
      const r = validateLbCreate({ ...base, name: "", listener: { ...base.listener, name: "" }, touched: false });
      expect(r.ok).toBe(false);
      expect(r.shown).toEqual({});
      expect(r.loadBalancer).toBeUndefined();
    });

    it("marks a refused value immediately, without waiting for a submit", () => {
      const r = validateLbCreate({ ...base, name: "vt-🚀", touched: false });
      expect(r.shown.name).toBe("Name can’t contain emoji or other 4-byte characters");
      expect(r.loadBalancer).toBe(r.shown.name);
    });
  });
});

describe("TLS validation in the create wizard", () => {
  const input = {
    provider: "amphora" as const,
    name: "web",
    vipType: "network" as const,
    vipSubnetId: "sub-1",
    vipNetworkId: "net-1",
    vipAddress: "",
    listenerIncluded: true,
    listener: { name: "web-listener", protocol: "TERMINATED_HTTPS", protocolPort: "443" },
    poolIncluded: false,
    pool: { name: "", algorithm: "ROUND_ROBIN" },
    members: [],
    hmIncluded: false,
    touched: true,
  };

  it("blocks a terminating listener with no certificate", () => {
    const r = validateLbCreate({
      ...input,
      listenerTls: {
        protocol: "TERMINATED_HTTPS",
        provider: "amphora",
        defaultCertificateRef: "",
        sniCertificateRefs: [],
        clientAuthentication: "NONE",
        clientCaRef: "",
        crlRef: "",
        tlsCiphers: "",
        tlsVersions: ["TLSv1.2"],
        alpnProtocols: ["h2"],
      },
    });
    expect(r.ok).toBe(false);
    expect(r.fields.tlsCertificate).toBe("Select a certificate, or add one under SNI");
    // The section error is the first field error verbatim.
    expect(r.listener).toBe("Select a certificate, or add one under SNI");
  });

  it("passes once a certificate is chosen", () => {
    const r = validateLbCreate({
      ...input,
      listenerTls: {
        protocol: "TERMINATED_HTTPS",
        provider: "amphora",
        defaultCertificateRef: "https://barbican/v1/secrets/aaa",
        sniCertificateRefs: [],
        clientAuthentication: "NONE",
        clientCaRef: "",
        crlRef: "",
        tlsCiphers: "",
        tlsVersions: ["TLSv1.2"],
        alpnProtocols: ["h2"],
      },
    });
    expect(r.ok).toBe(true);
  });

  // Proves `tlsAlpn` reaches `SECTION_FIELDS.listener` — the routing, not the
  // rule (that is covered in lb-tls-rules.test.ts). Without this key in the
  // section list the error would exist and never surface on the section.
  it("blocks a terminating listener whose ALPN list has been cleared", () => {
    const r = validateLbCreate({
      ...input,
      listenerTls: {
        protocol: "TERMINATED_HTTPS",
        provider: "amphora",
        defaultCertificateRef: "https://barbican/v1/secrets/aaa",
        sniCertificateRefs: [],
        clientAuthentication: "NONE",
        clientCaRef: "",
        crlRef: "",
        tlsCiphers: "",
        tlsVersions: ["TLSv1.2"],
        alpnProtocols: [],
      },
    });
    expect(r.ok).toBe(false);
    expect(r.fields.tlsAlpn).toBe("Select at least one ALPN protocol");
    expect(r.listener).toBe("Select at least one ALPN protocol");
  });

  it("blocks a re-encrypting pool whose ALPN list has been cleared", () => {
    const r = validateLbCreate({
      ...input,
      poolIncluded: true,
      pool: { name: "web-pool", algorithm: "ROUND_ROBIN" },
      poolTls: {
        enabled: true,
        caRef: "",
        crlRef: "",
        tlsCiphers: "",
        tlsVersions: ["TLSv1.2"],
        alpnProtocols: [],
      },
    });
    expect(r.ok).toBe(false);
    expect(r.fields.poolTlsAlpn).toBe("Select at least one ALPN protocol");
    expect(r.pool).toBe("Select at least one ALPN protocol");
  });

  it("says nothing about TLS when no TLS input is supplied", () => {
    expect(validateLbCreate(input).fields.tlsCertificate).toBeUndefined();
  });

  // Proves the POOL half is actually wired: the poolActive && poolTls gate,
  // the key cast into LbFieldKey, and the SECTION_FIELDS.pool ordering — not
  // just that lb-tls-rules itself is correct (that is covered separately in
  // lb-tls-rules.test.ts).
  it("blocks a re-encrypting pool CRL with no certificate authority", () => {
    const r = validateLbCreate({
      ...input,
      poolIncluded: true,
      pool: { name: "web-pool", algorithm: "ROUND_ROBIN" },
      poolTls: {
        enabled: true,
        caRef: "",
        crlRef: "some-ref",
        tlsCiphers: "",
        tlsVersions: ["TLSv1.2"],
        alpnProtocols: ["h2"],
      },
    });
    expect(r.fields.poolTlsCrl).toBe("A revocation list needs a certificate authority");
    // The section error is the first field error verbatim — proves ordering.
    expect(r.pool).toBe("A revocation list needs a certificate authority");
  });

  // Proves the GATE, not only the rule: the same combination is inert when
  // the pool itself was never added to the wizard.
  it("ignores pool TLS input when the pool is not included", () => {
    const r = validateLbCreate({
      ...input,
      poolIncluded: false,
      poolTls: {
        enabled: true,
        caRef: "",
        crlRef: "some-ref",
        tlsCiphers: "",
        tlsVersions: ["TLSv1.2"],
        alpnProtocols: ["h2"],
      },
    });
    expect(r.fields.poolTlsCrl).toBeUndefined();
    expect(r.pool).toBeUndefined();
  });
});
