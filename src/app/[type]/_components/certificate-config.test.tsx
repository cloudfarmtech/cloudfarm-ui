import { describe, it, expect } from "vitest";

import { certificateBodyColumns, certificateFilterFields } from "./certificate-config";
import type { HealthyCertificateRow } from "@/hooks/use-certificate-list";

// Two otherwise-identical certificates, differing only in `isSelfSigned`: the stored
// record wears the flag for as long as it exists. `issuer` on the self-signed fixture is
// the real DN a parser would still carry — the point of the test is that the DISPLAYED
// value ignores it in favour of the flag.
const SELF_SIGNED: HealthyCertificateRow = {
  kind: "certificate",
  id: "id-self-signed",
  secretRef: "https://barbican/v1/secrets/id-self-signed",
  secretName: "shop-staging",
  added: "2025-01-15T10:04:00",
  role: "server",
  chainCount: 0,
  facts: {
    commonName: "shop-staging.internal",
    subjectAltNames: ["shop-staging.internal"],
    issuer: "CN=shop-staging.internal",
    isSelfSigned: true,
    notBefore: new Date("2025-01-15T10:04:00Z"),
    notAfter: new Date("2026-01-15T10:04:00Z"),
    serial: "5C:22:8E:04",
    isCa: false,
    keyAlgorithm: "RSA 2048",
    fingerprint: "5C:22:8E:04:AA:BB",
  },
};

const AUTHORITY_ISSUED: HealthyCertificateRow = {
  kind: "certificate",
  id: "id-authority-issued",
  secretRef: "https://barbican/v1/secrets/id-authority-issued",
  secretName: "shop-prod",
  added: "2026-06-14T09:20:00",
  role: "server",
  chainCount: 2,
  facts: {
    commonName: "shop.example.com",
    subjectAltNames: ["shop.example.com"],
    issuer: "Example Trust Services CA",
    isSelfSigned: false,
    notBefore: new Date("2026-06-14T00:00:00Z"),
    notAfter: new Date("2027-06-14T00:00:00Z"),
    serial: "4A:7B:19:E2",
    isCa: false,
    keyAlgorithm: "RSA 2048",
    fingerprint: "4A:7B:19:E2:AA:BB",
  },
};

function issuerColumn() {
  const col = certificateBodyColumns.find((c) => c.key === "issuer");
  if (!col) throw new Error("issuer column missing");
  return col;
}

function issuerFacet() {
  const field = certificateFilterFields.find((f) => f.key === "issuer");
  if (!field) throw new Error("issuer facet missing");
  return field;
}

describe("certificate-config — Issuer column, self-signed", () => {
  it("reads 'Self-signed' for a self-signed certificate, not its raw issuer DN", () => {
    expect(issuerColumn().sortAccessor?.(SELF_SIGNED)).toBe("Self-signed");
  });

  it("still reads the real issuer for a normally-issued certificate", () => {
    expect(issuerColumn().sortAccessor?.(AUTHORITY_ISSUED)).toBe("Example Trust Services CA");
  });

  it("the Issuer facet filters on the derived value, not the raw issuer", () => {
    const { getValue } = issuerFacet();
    if (!getValue) throw new Error("issuer facet has no getValue");
    expect(getValue(SELF_SIGNED)).toBe("Self-signed");
    expect(getValue(AUTHORITY_ISSUED)).toBe("Example Trust Services CA");
  });
});
