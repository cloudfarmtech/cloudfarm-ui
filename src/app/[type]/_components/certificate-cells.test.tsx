import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import {
  CertificateExpiryCell,
  CertificateRoleCell,
  CertificateStatusCell,
  certificateExpiryTier,
  certificateRowLabel,
} from "./certificate-cells";
import type {
  HealthyCertificateRow,
  PendingCertificateRow,
  UnreadableCertificateRow,
} from "@/hooks/use-certificate-list";
import type { CertificateFacts } from "@/lib/certificates";

const NOW = new Date("2026-08-27T00:00:00Z");

function facts(overrides: Partial<CertificateFacts> = {}): CertificateFacts {
  return {
    commonName: "shop.example.com",
    subjectAltNames: [],
    issuer: "Example Trust Services CA",
    notBefore: new Date("2026-01-01T00:00:00Z"),
    notAfter: new Date("2027-01-01T00:00:00Z"),
    serial: "AA:BB",
    isCa: false,
    keyAlgorithm: "RSA 2048",
    fingerprint: "AA:BB:CC",
    ...overrides,
  };
}

function healthyRow(overrides: Partial<HealthyCertificateRow> = {}): HealthyCertificateRow {
  return {
    kind: "certificate",
    id: "id-1",
    secretRef: "https://barbican/v1/secrets/id-1",
    secretName: "shop-prod",
    added: "2026-06-14T09:20:00",
    role: "server",
    facts: facts(),
    chainCount: 0,
    ...overrides,
  };
}

const UNREADABLE: UnreadableCertificateRow = {
  kind: "unreadable",
  id: "id-2",
  secretRef: "https://barbican/v1/secrets/id-2",
  secretName: "imported-2025-07",
  added: "2025-07-11T14:05:00",
  role: "server",
};

const PENDING: PendingCertificateRow = {
  kind: "pending",
  id: "id-3",
  secretRef: "https://barbican/v1/secrets/id-3",
  secretName: "shop-prod-2027",
  added: "2026-08-25T16:12:00",
  commonName: "shop.example.com",
  subjectAltNames: ["shop.example.com"],
  csrPem: "-----BEGIN CERTIFICATE REQUEST-----",
};

describe("certificateRowLabel — row identity", () => {
  it("leads with the parsed common name for a healthy certificate", () => {
    expect(certificateRowLabel(healthyRow())).toBe("shop.example.com");
  });
  it("leads with the stored name when the payload could not be read", () => {
    expect(certificateRowLabel(UNREADABLE)).toBe("imported-2025-07");
  });
  it("leads with the stored name for a pending signing request", () => {
    expect(certificateRowLabel(PENDING)).toBe("shop-prod-2027");
  });
});

describe("certificateExpiryTier — the shared 30-day helper", () => {
  it("is null for a row with nothing parsed (unreadable or pending)", () => {
    expect(certificateExpiryTier(UNREADABLE, NOW)).toBeNull();
    expect(certificateExpiryTier(PENDING, NOW)).toBeNull();
  });
  it("is \"expired\" once notAfter has passed", () => {
    const row = healthyRow({ facts: facts({ notAfter: new Date("2026-08-01T00:00:00Z") }) });
    expect(certificateExpiryTier(row, NOW)).toBe("expired");
  });
  it("is \"soon\" inside the 30-day window, \"ok\" just outside it", () => {
    const soon = healthyRow({ facts: facts({ notAfter: new Date("2026-09-20T00:00:00Z") }) }); // 24d
    const ok = healthyRow({ facts: facts({ notAfter: new Date("2026-10-01T00:00:00Z") }) }); // 35d
    expect(certificateExpiryTier(soon, NOW)).toBe("soon");
    expect(certificateExpiryTier(ok, NOW)).toBe("ok");
  });
});

describe("CertificateStatusCell — the row's own status, never a sub-line", () => {
  it("reads Active for a healthy certificate", () => {
    render(<CertificateStatusCell row={healthyRow()} />);
    expect(screen.getByText("Active")).toBeInTheDocument();
  });
  it("reads Unreadable for a payload that could not be parsed", () => {
    render(<CertificateStatusCell row={UNREADABLE} />);
    expect(screen.getByText("Unreadable")).toBeInTheDocument();
  });
  it("reads Awaiting signature for a pending signing request", () => {
    render(<CertificateStatusCell row={PENDING} />);
    expect(screen.getByText("Awaiting signature")).toBeInTheDocument();
  });
});

describe("CertificateRoleCell", () => {
  it("shows Server / Authority for a real row, a dash for a pending one", () => {
    render(<CertificateRoleCell row={healthyRow({ role: "server" })} />);
    expect(screen.getByText("Server")).toBeInTheDocument();
    render(<CertificateRoleCell row={healthyRow({ role: "ca" })} />);
    expect(screen.getByText("Authority")).toBeInTheDocument();
    render(<CertificateRoleCell row={PENDING} />);
    expect(screen.getByText("—")).toBeInTheDocument();
  });
});

describe("CertificateExpiryCell — expired/unreadable/pending never print a date", () => {
  it("shows 'Not signed yet' with the hourglass glyph for a pending row", () => {
    const { container } = render(<CertificateExpiryCell row={PENDING} now={NOW} />);
    expect(screen.getByText("Not signed yet")).toBeInTheDocument();
    const svg = container.querySelector("svg");
    expect(svg).toBeInTheDocument();
    expect(svg).toHaveAttribute("aria-hidden", "true");
  });
  it("shows 'Unknown' for an unreadable row", () => {
    render(<CertificateExpiryCell row={UNREADABLE} now={NOW} />);
    expect(screen.getByText("Unknown")).toBeInTheDocument();
  });
  it("marks an expired certificate rather than only showing its date", () => {
    const row = healthyRow({ facts: facts({ notAfter: new Date("2026-08-01T00:00:00Z") }) });
    render(<CertificateExpiryCell row={row} now={NOW} />);
    expect(screen.getByText("Expired")).toBeInTheDocument();
  });
});
