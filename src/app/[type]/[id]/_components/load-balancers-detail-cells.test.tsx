import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import statusStyles from "@/components/patterns/status-indicator.module.css";
import type { UseCertificatesResult, CertificateOption } from "@/hooks/use-certificates";

const mockUseCertificates = vi.fn<() => UseCertificatesResult>();
vi.mock("@/hooks/use-certificates", () => ({
  useCertificates: () => mockUseCertificates(),
}));

import {
  StatusPair,
  compareTypeLabel,
  l7PolicyInertReason,
  ruleCompareOptions,
  ruleNeedsKey,
  ruleSentence,
  ruleTypeLabel,
  PoolEncryptionMarker,
  ListenerTlsMarker,
  ListenerCertParam,
  ConditionText,
} from "./load-balancers-detail-cells";
import type { LbL7Policy, LbL7Rule, LbListener, LbPool } from "./load-balancers-detail-view";
import lbStyles from "./load-balancers-detail.module.css";

describe("StatusPair — detail-header status chip size", () => {
  it("defaults both dots to the tree/list's sm step", () => {
    const { container } = render(<StatusPair operating="ONLINE" provisioning="ACTIVE" />);
    const dots = container.getElementsByClassName(statusStyles.base);
    expect(dots).toHaveLength(2);
    expect(dots[0]).toHaveClass(statusStyles.sizeSm);
    expect(dots[1]).toHaveClass(statusStyles.sizeSm);
  });

  it("renders both dots at the md step for the detail header — same as every other detail page", () => {
    const { container } = render(<StatusPair operating="ONLINE" provisioning="ACTIVE" size="md" />);
    const dots = container.getElementsByClassName(statusStyles.base);
    expect(dots[0]).toHaveClass(statusStyles.sizeMd);
    expect(dots[1]).toHaveClass(statusStyles.sizeMd);
  });

  it("keeps the failover-override chip at the requested size too", () => {
    const { container } = render(
      <StatusPair operating="ONLINE" provisioning="ACTIVE" provisioningOverrideLabel="Failing over" size="md" />,
    );
    const dots = container.getElementsByClassName(statusStyles.base);
    expect(dots[1]).toHaveClass(statusStyles.sizeMd);
    expect(dots[1]).toHaveTextContent("Failing over");
  });

  // A PENDING_* reads as exactly what Octavia reports, however long it has run:
  // the spinner and the state verb, never a client-side "this is taking too
  // long" annotation.
  it("a PENDING_* is the spinner and the verb, with no elapsed-time note", () => {
    const { container } = render(
      <StatusPair operating="OFFLINE" provisioning="PENDING_CREATE" size="md" />,
    );
    const chip = container.getElementsByClassName(statusStyles.base)[1];
    expect(chip).toHaveTextContent("Creating…");
    expect(chip.getElementsByClassName(statusStyles.spinner)).toHaveLength(1);
    expect(chip.getElementsByClassName(statusStyles.dotWarning)).toHaveLength(0);
  });
});

function rule(overrides: Partial<LbL7Rule> = {}): LbL7Rule {
  return {
    id: "r-1",
    type: "PATH",
    compareType: "STARTS_WITH",
    value: "/api",
    key: null,
    invert: false,
    adminStateUp: true,
    operatingStatus: "ONLINE",
    provisioningStatus: "ACTIVE",
    ...overrides,
  };
}

describe("ruleTypeLabel / compareTypeLabel never leak a raw API token", () => {
  it("labels every one of the 8 rule types", () => {
    expect(ruleTypeLabel("HOST_NAME")).toBe("Host name");
    expect(ruleTypeLabel("PATH")).toBe("Path");
    expect(ruleTypeLabel("FILE_TYPE")).toBe("File type");
    expect(ruleTypeLabel("HEADER")).toBe("Header");
    expect(ruleTypeLabel("COOKIE")).toBe("Cookie");
    expect(ruleTypeLabel("SSL_CONN_HAS_CERT")).toBe("Client certificate");
    expect(ruleTypeLabel("SSL_VERIFY_RESULT")).toBe("Certificate verification result");
    expect(ruleTypeLabel("SSL_DN_FIELD")).toBe("Certificate DN field");
  });

  it("labels every one of the 5 compare types", () => {
    expect(compareTypeLabel("EQUAL_TO")).toBe("Equals");
    expect(compareTypeLabel("STARTS_WITH")).toBe("Starts with");
    expect(compareTypeLabel("ENDS_WITH")).toBe("Ends with");
    expect(compareTypeLabel("CONTAINS")).toBe("Contains");
    expect(compareTypeLabel("REGEX")).toBe("Matches regex");
  });
});

describe("ruleCompareOptions narrows per rule type", () => {
  it("FILE_TYPE narrows to REGEX/EQUAL_TO only", () => {
    expect(ruleCompareOptions("FILE_TYPE")).toEqual(["EQUAL_TO", "REGEX"]);
  });
  it("the two SSL certificate types force EQUAL_TO alone", () => {
    expect(ruleCompareOptions("SSL_CONN_HAS_CERT")).toEqual(["EQUAL_TO"]);
    expect(ruleCompareOptions("SSL_VERIFY_RESULT")).toEqual(["EQUAL_TO"]);
  });
  it("every other type accepts all five", () => {
    expect(ruleCompareOptions("PATH")).toHaveLength(5);
    expect(ruleCompareOptions("HEADER")).toHaveLength(5);
    expect(ruleCompareOptions("SSL_DN_FIELD")).toHaveLength(5);
  });
});

describe("ruleNeedsKey", () => {
  it("requires key for HEADER, COOKIE, SSL_DN_FIELD only", () => {
    expect(ruleNeedsKey("HEADER")).toBe(true);
    expect(ruleNeedsKey("COOKIE")).toBe(true);
    expect(ruleNeedsKey("SSL_DN_FIELD")).toBe(true);
    expect(ruleNeedsKey("PATH")).toBe(false);
    expect(ruleNeedsKey("HOST_NAME")).toBe(false);
    expect(ruleNeedsKey("FILE_TYPE")).toBe(false);
    expect(ruleNeedsKey("SSL_CONN_HAS_CERT")).toBe(false);
    expect(ruleNeedsKey("SSL_VERIFY_RESULT")).toBe(false);
  });
});

describe("ruleSentence folds type/key/compare/value/invert into one sentence", () => {
  it("a plain PATH rule reads as a sentence, value not repeated as a raw token", () => {
    expect(ruleSentence(rule())).toBe("Path starts with /api");
  });

  it("invert flips the verb, never appears as a separate marker", () => {
    expect(ruleSentence(rule({ type: "HEADER", compareType: "EQUAL_TO", key: "X-Env", value: "canary", invert: true })))
      .toBe("Header X-Env does not equal canary");
  });

  it("a rule with a key folds it into the sentence between type and verb", () => {
    expect(ruleSentence(rule({ type: "COOKIE", compareType: "CONTAINS", key: "session", value: "abc" })))
      .toBe("Cookie session contains abc");
  });

  it("SSL_CONN_HAS_CERT is the one two-word exception — never 'equals true'", () => {
    expect(ruleSentence(rule({ type: "SSL_CONN_HAS_CERT", compareType: "EQUAL_TO", value: "true" })))
      .toBe("Client certificate present");
    expect(ruleSentence(rule({ type: "SSL_CONN_HAS_CERT", compareType: "EQUAL_TO", value: "true", invert: true })))
      .toBe("No client certificate present");
  });
});

function policy(rules: LbL7Rule[]): LbL7Policy {
  return {
    id: "p-1",
    name: "to-api-pool",
    action: "REDIRECT_TO_POOL",
    position: 1,
    rules,
    provisioningStatus: "ACTIVE",
  };
}

describe("l7PolicyInertReason", () => {
  it("returns null (enforced) when at least one rule is enabled", () => {
    expect(l7PolicyInertReason(policy([rule({ adminStateUp: true })]))).toBeNull();
  });

  it("returns the no-rules reason for an empty policy", () => {
    expect(l7PolicyInertReason(policy([]))).toBe(
      "This policy has no rules, so it matches nothing and is never applied to traffic.",
    );
  });

  it("returns the all-disabled reason when every rule is off, distinct wording from the no-rules case", () => {
    const reason = l7PolicyInertReason(
      policy([rule({ id: "r-1", adminStateUp: false }), rule({ id: "r-2", adminStateUp: false })]),
    );
    expect(reason).toBe(
      "Every rule on this policy is disabled, so it matches nothing and is never applied to traffic.",
    );
    expect(reason).not.toBe(l7PolicyInertReason(policy([])));
  });

  it("one enabled rule among several disabled ones is still enforced", () => {
    expect(
      l7PolicyInertReason(
        policy([rule({ id: "r-1", adminStateUp: false }), rule({ id: "r-2", adminStateUp: true })]),
      ),
    ).toBeNull();
  });
});

/* ---------------------------------------------------------------------------
 * TLS termination / member-encryption markers
 * ------------------------------------------------------------------------- */

function listener(overrides: Partial<LbListener> = {}): LbListener {
  return {
    id: "ls-1",
    name: "web",
    protocol: "TERMINATED_HTTPS",
    port: 443,
    connectionLimit: null,
    allowedCidrs: [],
    timeoutClientData: null,
    timeoutTcpInspect: null,
    timeoutMemberConnect: null,
    timeoutMemberData: null,
    defaultCertificateRef: "https://barbican.internal/v1/secrets/aaa",
    sniCertificateRefs: [],
    clientCaRef: "",
    crlRef: "",
    clientAuthentication: "NONE",
    tlsCiphers: "",
    tlsVersions: [],
    alpnProtocols: [],
    defaultPoolId: null,
    pools: [],
    l7policies: [],
    adminStateUp: true,
    operatingStatus: "ONLINE",
    provisioningStatus: "ACTIVE",
    ...overrides,
  };
}

function pool(overrides: Partial<LbPool> = {}): LbPool {
  return {
    id: "pool-1",
    name: "backend",
    protocol: "HTTP",
    algorithm: "ROUND_ROBIN",
    sessionPersistence: null,
    sessionPersistenceCookieName: null,
    members: [],
    healthMonitor: null,
    tlsEnabled: false,
    tlsCertificateRef: "",
    caRef: "",
    crlRef: "",
    tlsCiphers: "",
    tlsVersions: [],
    alpnProtocols: [],
    adminStateUp: true,
    operatingStatus: "ONLINE",
    provisioningStatus: "ACTIVE",
    ...overrides,
  };
}

function certOption(overrides: Partial<CertificateOption> = {}): CertificateOption {
  return {
    id: "aaa",
    secretRef: "https://barbican.internal/v1/secrets/aaa",
    secretName: "web-bundle",
    crl: null,
    pending: false,
    unreadable: false,
    facts: {
      commonName: "shop.example.com",
      subjectAltNames: ["shop.example.com"],
      issuer: "CN=Example CA",
      notBefore: new Date("2026-01-01T00:00:00Z"),
      notAfter: new Date("2027-01-01T00:00:00Z"),
      serial: "01",
      isCa: false,
      keyAlgorithm: "RSA 2048",
      fingerprint: "AA:BB:CC",
    },
    ...overrides,
  };
}

function certificatesResult(overrides: Partial<UseCertificatesResult> = {}): UseCertificatesResult {
  return {
    options: [],
    isLoading: false,
    isError: false,
    refetch: () => {},
    ...overrides,
  };
}

describe("PoolEncryptionMarker", () => {
  it("marks a pool that re-encrypts to its members", () => {
    render(<PoolEncryptionMarker pool={pool({ tlsEnabled: true })} />);
    expect(screen.getByText("Encrypted")).toBeInTheDocument();
  });

  it("renders nothing for a pool that does not re-encrypt", () => {
    const { container } = render(<PoolEncryptionMarker pool={pool({ tlsEnabled: false })} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("carries the lock glyph — the same 'encrypted' mark volume-cells.tsx uses", () => {
    const { container } = render(<PoolEncryptionMarker pool={pool({ tlsEnabled: true })} />);
    expect(container.querySelector("svg")).toBeInTheDocument();
  });
});

describe("ListenerTlsMarker", () => {
  // The marker is the TLS ATTRIBUTE badge only: it rides the node's name line,
  // while the certificate is a node PARAMETER and renders through
  // `ListenerCertParam` on the sub-line.
  it("marks a terminating listener with the TLS badge alone — the certificate is not its business", () => {
    mockUseCertificates.mockReturnValue(certificatesResult({ options: [certOption()] }));
    render(<ListenerTlsMarker listener={listener({ protocol: "TERMINATED_HTTPS" })} />);
    expect(screen.getByText("TLS")).toBeInTheDocument();
    expect(screen.queryByText(/shop\.example\.com/)).not.toBeInTheDocument();
  });

  it("ListenerCertParam names the resolvable certificate as a `cert:` parameter", () => {
    mockUseCertificates.mockReturnValue(certificatesResult({ options: [certOption()] }));
    render(<ListenerCertParam listener={listener({ protocol: "TERMINATED_HTTPS" })} />);
    expect(screen.getByText("cert:")).toBeInTheDocument();
    expect(screen.getByText(/shop\.example\.com/)).toBeInTheDocument();
    // The expiry uses `CertificatePicker`'s format, `formatDate` ("01 Jan 2027"),
    // not an ISO slice of the same date.
    expect(screen.getByText(/Expires 01 Jan 2027/)).toBeInTheDocument();
  });

  it("carries no icon — termination and the pool's encryption are different facts, and only the latter owns the lock glyph", () => {
    mockUseCertificates.mockReturnValue(certificatesResult({ options: [certOption()] }));
    render(<ListenerTlsMarker listener={listener({ protocol: "TERMINATED_HTTPS" })} />);
    const marker = screen.getByText("TLS").closest('[role="note"]');
    expect(marker?.querySelector("svg")).toBeNull();
  });

  it("carries no icon on the unresolved-certificate path either", () => {
    mockUseCertificates.mockReturnValue(certificatesResult({ options: [] }));
    render(<ListenerTlsMarker listener={listener()} />);
    const marker = screen.getByText("TLS").closest('[role="note"]');
    expect(marker?.querySelector("svg")).toBeNull();
  });

  it("does not mark a passthrough HTTPS listener as terminating", () => {
    mockUseCertificates.mockReturnValue(certificatesResult({ options: [certOption()] }));
    render(<ListenerTlsMarker listener={listener({ protocol: "HTTPS" })} />);
    expect(screen.queryByText("TLS")).toBeNull();
  });

  it("shows the marker alone, with no name, when the certificate cannot be resolved", () => {
    mockUseCertificates.mockReturnValue(certificatesResult({ options: [] }));
    const { container } = render(
      <ListenerTlsMarker listener={listener({ defaultCertificateRef: "https://barbican.internal/v1/secrets/missing" })} />,
    );
    expect(screen.getByText("TLS")).toBeInTheDocument();
    expect(screen.queryByText(/Expires|Expired/)).toBeNull();
    // This is exactly the branch a careless fallback would leak the ref on —
    // it never reads defaultCertificateRef, so assert that directly here,
    // not just on the happy path below.
    expect(container.textContent).not.toMatch(/v1\/secrets\//);
    expect(container.innerHTML).not.toMatch(/v1\/secrets\//);
  });

  it("treats an unreadable option the same as an unresolved one — marker alone, no name", () => {
    mockUseCertificates.mockReturnValue(
      certificatesResult({ options: [certOption({ unreadable: true, facts: null })] }),
    );
    const { container } = render(<ListenerTlsMarker listener={listener()} />);
    expect(screen.getByText("TLS")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/shop\.example\.com/);
  });

  it("never renders the Barbican secret ref, resolvable or not", () => {
    mockUseCertificates.mockReturnValue(certificatesResult({ options: [certOption()] }));
    const { container } = render(<ListenerCertParam listener={listener()} />);
    expect(container.textContent).not.toMatch(/v1\/secrets\//);
    expect(container.innerHTML).not.toMatch(/v1\/secrets\//);
  });
});

describe("tree node values are NEVER truncated in JS", () => {
  const rule = (over: Partial<LbL7Rule> = {}): LbL7Rule => ({
    id: "r-1",
    type: "PATH",
    compareType: "STARTS_WITH",
    key: null,
    value: "/api",
    invert: false,
    adminStateUp: true,
    operatingStatus: "ONLINE",
    provisioningStatus: "ACTIVE",
    ...over,
  });

  // Truncation is CSS's job — `.condText` end-ellipsises to the width
  // actually available. The DOM keeps the whole string so the tooltip, the
  // accessible name, and a user's copy/select all get the real value.
  it("renders an L7 rule's literal in full, however long, with the whole sentence in the tooltip", () => {
    const value = `/checkout/${"segment/".repeat(20)}`;
    const { container } = render(<ConditionText rule={rule({ value })} />);
    const cond = container.getElementsByClassName(lbStyles.condText)[0] as HTMLElement;
    expect(cond.title).toBe(ruleSentence(rule({ value })));
    expect(cond.textContent).toContain(value);
    expect(cond.textContent).not.toContain("\u2026");
  });

  it("renders a long certificate common name in full", () => {
    const longName = "checkout-gateway-eu-west-1-wildcard-subdomain.internal.example.com";
    mockUseCertificates.mockReturnValue(
      certificatesResult({
        options: [certOption({ facts: { ...certOption().facts!, commonName: longName } })],
      }),
    );
    const { container } = render(<ListenerCertParam listener={listener()} />);
    const certEl = container.getElementsByClassName(lbStyles.param)[0] as HTMLElement;
    expect(certEl.title).toContain(longName);
    expect(certEl.textContent).toContain(longName);
  });
});
