import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

import { ViewCertificateDialog } from "./ViewCertificateDialog";
import type {
  HealthyCertificateRow,
  PendingCertificateRow,
  UnreadableCertificateRow,
} from "@/hooks/use-certificate-list";

const HEALTHY: HealthyCertificateRow = {
  kind: "certificate",
  id: "id-1",
  secretRef: "https://barbican/v1/secrets/id-1",
  secretName: "shop-prod",
  added: "2026-06-14T09:20:00",
  role: "server",
  chainCount: 2,
  facts: {
    commonName: "shop.example.com",
    subjectAltNames: ["shop.example.com", "www.shop.example.com"],
    issuer: "Example Trust Services CA",
    notBefore: new Date("2026-06-14T00:00:00Z"),
    notAfter: new Date("2027-06-14T00:00:00Z"),
    serial: "4A:7B:19:E2",
    isCa: false,
    keyAlgorithm: "RSA 2048",
    fingerprint: "4A:7B:19:E2:AA:BB",
  },
};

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
  csrPem: "-----BEGIN CERTIFICATE REQUEST-----\nMIIC...\n-----END CERTIFICATE REQUEST-----",
};

// jsdom has no ResizeObserver, and Radix TooltipContent's Arrow measures
// itself with one (@radix-ui/react-use-size) — the Untrusted marker below
// renders its reason through a real Radix tooltip, because AttributeMarker
// routes through ReasonTooltip. Same stub shape as reason-tooltip.test.tsx.
beforeEach(() => {
  class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  global.ResizeObserver = StubResizeObserver;
});

describe("ViewCertificateDialog — a stored certificate's public facts", () => {
  it("names the certificate by its common name and never renders its secret_ref", () => {
    render(<ViewCertificateDialog open onClose={vi.fn()} row={HEALTHY} />);
    expect(screen.getAllByText(/shop\.example\.com/).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/barbican\/v1\/secrets/);
    expect(document.body.textContent).not.toContain(HEALTHY.secretRef);
  });

  it("says a stored certificate can't be edited, rather than offering Edit", () => {
    render(<ViewCertificateDialog open onClose={vi.fn()} row={HEALTHY} />);
    expect(screen.getByText(/can.t be edited/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /edit/i })).not.toBeInTheDocument();
  });

  // The `technical` group is Key, Certificate ID, Serial number, Fingerprint.
  it("shows the certificate's key algorithm and fingerprint in the technical zone", () => {
    render(<ViewCertificateDialog open onClose={vi.fn()} row={HEALTHY} />);
    fireEvent.click(screen.getByRole("button", { name: /details/i }));
    expect(screen.getByText("RSA 2048")).toBeInTheDocument();
    expect(screen.getByText("4A:7B:19:E2:AA:BB")).toBeInTheDocument();
  });

  it("does not mark a normally-issued certificate's issuer as Untrusted", () => {
    render(<ViewCertificateDialog open onClose={vi.fn()} row={HEALTHY} />);
    expect(screen.getByText("Example Trust Services CA")).toBeInTheDocument();
    expect(screen.queryByText("Untrusted")).not.toBeInTheDocument();
  });
});

describe("ViewCertificateDialog — self-signed certificate", () => {
  // The Issuer row reads "Self-signed" and carries the `AttributeMarker`
  // "Untrusted", with its reason as the accessible name.
  const SELF_SIGNED: HealthyCertificateRow = {
    ...HEALTHY,
    id: "id-self-signed",
    secretName: "shop-staging",
    facts: {
      ...HEALTHY.facts,
      commonName: "shop-staging.internal",
      issuer: "CN=shop-staging.internal",
      isSelfSigned: true,
    },
  };

  it("reads the Issuer row as Self-signed, qualified with the Untrusted marker", () => {
    render(<ViewCertificateDialog open onClose={vi.fn()} row={SELF_SIGNED} />);
    expect(screen.getByText("Self-signed")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("CN=shop-staging.internal");
    const marker = screen.getByText("Untrusted");
    expect(marker).toHaveAccessibleName(
      "Untrusted — Clients don’t trust a self-signed certificate unless they explicitly trust it. Use self-signed certificates for staging or internal services.",
    );
  });
});

describe("ViewCertificateDialog — unreadable payload", () => {
  it("says the payload couldn't be read IN PLACE OF the parsed rows, not six dashes", () => {
    render(<ViewCertificateDialog open onClose={vi.fn()} row={UNREADABLE} />);
    expect(screen.getByText(/couldn.t be read/)).toBeInTheDocument();
    expect(screen.getByText("imported-2025-07")).toBeInTheDocument();
  });
});

describe("ViewCertificateDialog — pending signing request", () => {
  it("shows the CSR as public, copyable material and never shows a private key", () => {
    render(<ViewCertificateDialog open onClose={vi.fn()} row={PENDING} />);
    expect(screen.getByText(/private key is stored/)).toBeInTheDocument();
    expect(screen.getByText(/private key is never shown or downloadable/)).toBeInTheDocument();
  });

  it("renders Complete signing enabled, wired to the CSR flow", () => {
    const onCompleteSigning = vi.fn();
    render(<ViewCertificateDialog open onClose={vi.fn()} row={PENDING} onCompleteSigning={onCompleteSigning} />);
    const btn = screen.getByRole("button", { name: /complete signing/i });
    expect(btn).not.toBeDisabled();
    btn.click();
    expect(onCompleteSigning).toHaveBeenCalledTimes(1);
  });
});
