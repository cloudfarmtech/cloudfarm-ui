/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import { listenerTlsErrors, poolTlsErrors, tlsOffloadAvailable } from "./lb-tls-rules";

const listener = {
  protocol: "TERMINATED_HTTPS",
  provider: "amphora" as const,
  defaultCertificateRef: "https://barbican/v1/secrets/aaa",
  sniCertificateRefs: [] as string[],
  clientAuthentication: "NONE" as const,
  clientCaRef: "",
  crlRef: "",
  tlsCiphers: "",
  tlsVersions: ["TLSv1.2", "TLSv1.3"] as const,
  alpnProtocols: ["h2", "http/1.1", "http/1.0"] as string[],
};

describe("tlsOffloadAvailable", () => {
  it("is amphora-only", () => {
    expect(tlsOffloadAvailable("amphora")).toBe(true);
    expect(tlsOffloadAvailable("ovn")).toBe(false);
  });
});

describe("listenerTlsErrors", () => {
  it("accepts a terminating listener with a default certificate", () => {
    expect(listenerTlsErrors({ ...listener, tlsVersions: [...listener.tlsVersions] })).toEqual({});
  });

  it("accepts SNI alone, with no default certificate", () => {
    expect(
      listenerTlsErrors({
        ...listener,
        defaultCertificateRef: "",
        sniCertificateRefs: ["https://barbican/v1/secrets/bbb"],
        tlsVersions: [...listener.tlsVersions],
      }),
    ).toEqual({});
  });

  it("requires a certificate when the listener terminates TLS", () => {
    const errs = listenerTlsErrors({
      ...listener,
      defaultCertificateRef: "",
      tlsVersions: [...listener.tlsVersions],
    });
    expect(errs.tlsCertificate).toBe("Select a certificate, or add one under SNI");
  });

  it("requires a client CA once client authentication is on", () => {
    const errs = listenerTlsErrors({
      ...listener,
      clientAuthentication: "MANDATORY",
      tlsVersions: [...listener.tlsVersions],
    });
    expect(errs.tlsClientCa).toBe("Client authentication needs a certificate authority");
  });

  it("requires a client CA before a revocation list", () => {
    const errs = listenerTlsErrors({
      ...listener,
      crlRef: "https://barbican/v1/secrets/ccc",
      tlsVersions: [...listener.tlsVersions],
    });
    expect(errs.tlsCrl).toBe("A revocation list needs a certificate authority");
  });

  it("requires at least one TLS version", () => {
    const errs = listenerTlsErrors({ ...listener, tlsVersions: [] });
    expect(errs.tlsVersions).toBe("Select at least one TLS version");
  });

  // Octavia's `validate.py` rejects an empty ALPN list exactly as it rejects an
  // empty version list, and the edit path sends the array raw — so an operator
  // who clears ALPN would get a 400 with no field attribution.
  it("requires at least one ALPN protocol", () => {
    const errs = listenerTlsErrors({
      ...listener,
      tlsVersions: [...listener.tlsVersions],
      alpnProtocols: [],
    });
    expect(errs.tlsAlpn).toBe("Select at least one ALPN protocol");
  });

  it("rejects a cipher string over Octavia's limit", () => {
    const errs = listenerTlsErrors({
      ...listener,
      tlsCiphers: "A".repeat(2049),
      tlsVersions: [...listener.tlsVersions],
    });
    expect(errs.tlsCiphers).toBe("Cipher list must be 2048 characters or fewer");
  });

  // Octavia may store a malformed list, answer 200, then silently apply the
  // default suite — so the operator would read their own value back and believe
  // a restriction is in force that is not.
  it("rejects a space-separated cipher list, which Octavia may accept and ignore", () => {
    const errs = listenerTlsErrors({
      ...listener,
      tlsCiphers: "ECDHE-RSA-AES128-GCM-SHA256 ECDHE-RSA-AES256-GCM-SHA384",
      tlsVersions: [...listener.tlsVersions],
    });
    expect(errs.tlsCiphers).toBe(
      "Cipher list must be colon-separated, using only letters, digits and - + ! @ = _ .",
    );
  });

  it("accepts a well-formed colon-separated list, and blank, which means the default suite", () => {
    for (const tlsCiphers of ["ECDHE-RSA-AES128-GCM-SHA256:!aNULL:@STRENGTH", ""]) {
      const errs = listenerTlsErrors({
        ...listener,
        tlsCiphers,
        tlsVersions: [...listener.tlsVersions],
      });
      expect(errs.tlsCiphers).toBeUndefined();
    }
  });

  // Length is Octavia's own column width and is enforced by the service; shape
  // is checked here. An over-long malformed string says one thing, not two.
  it("reports length before shape", () => {
    const errs = listenerTlsErrors({
      ...listener,
      tlsCiphers: `${"A ".repeat(1200)}`,
      tlsVersions: [...listener.tlsVersions],
    });
    expect(errs.tlsCiphers).toBe("Cipher list must be 2048 characters or fewer");
  });

  it("says nothing about TLS on a listener that does not terminate it", () => {
    expect(
      listenerTlsErrors({
        ...listener,
        protocol: "TCP",
        defaultCertificateRef: "",
        tlsVersions: [],
        alpnProtocols: [],
      }),
    ).toEqual({});
  });
});

describe("poolTlsErrors", () => {
  const pool = {
    enabled: true,
    caRef: "",
    crlRef: "",
    tlsCiphers: "",
    tlsVersions: ["TLSv1.2"] as const,
    alpnProtocols: ["h2"] as string[],
  };

  it("needs nothing beyond the switch — a pool may encrypt without presenting a certificate", () => {
    expect(poolTlsErrors({ ...pool, tlsVersions: [...pool.tlsVersions] })).toEqual({});
  });

  it("requires a CA before a revocation list", () => {
    const errs = poolTlsErrors({
      ...pool,
      crlRef: "https://barbican/v1/secrets/ddd",
      tlsVersions: [...pool.tlsVersions],
    });
    expect(errs.poolTlsCrl).toBe("A revocation list needs a certificate authority");
  });

  it("requires at least one TLS version", () => {
    const errs = poolTlsErrors({ ...pool, tlsVersions: [] });
    expect(errs.poolTlsVersions).toBe("Select at least one TLS version");
  });

  it("requires at least one ALPN protocol", () => {
    const errs = poolTlsErrors({
      ...pool,
      tlsVersions: [...pool.tlsVersions],
      alpnProtocols: [],
    });
    expect(errs.poolTlsAlpn).toBe("Select at least one ALPN protocol");
  });

  // The pool runs the same pair of cipher rules as the listener — the two
  // must never disagree about what a valid cipher list is.
  it("applies the same cipher shape rule as the listener", () => {
    const errs = poolTlsErrors({
      ...pool,
      tlsCiphers: "ECDHE-RSA-AES128-GCM-SHA256 ECDHE-RSA-AES256-GCM-SHA384",
      tlsVersions: [...pool.tlsVersions],
    });
    expect(errs.poolTlsCiphers).toBe(
      "Cipher list must be colon-separated, using only letters, digits and - + ! @ = _ .",
    );
  });

  it("says nothing when re-encryption is off", () => {
    expect(
      poolTlsErrors({
        ...pool,
        enabled: false,
        crlRef: "https://barbican/v1/secrets/ddd",
        tlsVersions: [],
        alpnProtocols: [],
      }),
    ).toEqual({});
  });
});
