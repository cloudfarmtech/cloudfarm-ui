import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/openstack/barbican", () => ({
  listSecrets: vi.fn(),
  listContainers: vi.fn(async () => ({ containers: [], total: 0 })),
  getSecretPayloadBytes: vi.fn(),
  getSecretPayloadText: vi.fn(),
  secretId: (ref: string) => ref.split("/").pop() ?? "",
  containerId: (ref: string) => ref.split("/").pop() ?? "",
}));

vi.mock("@/lib/certificates", async () => {
  const actual = await vi.importActual<typeof import("@/lib/certificates")>("@/lib/certificates");
  return {
    ...actual,
    parsePkcs12: vi.fn(),
    parsePemCertificate: vi.fn(),
    parsePemCrl: vi.fn(),
    parseCsrFacts: vi.fn(),
  };
});

vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: "proj-1", region: "staging" }),
}));

import * as barbican from "@/lib/openstack/barbican";
import * as certs from "@/lib/certificates";

import { useCertificateCount, useCertificateList } from "./use-certificate-list";

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return React.createElement(QueryClientProvider, { client }, children);
}

function secret(overrides: Partial<barbican.BarbicanSecret>): barbican.BarbicanSecret {
  return {
    secret_ref: "https://barbican/v1/secrets/aaa",
    name: "some-name",
    status: "ACTIVE",
    secret_type: "opaque",
    algorithm: null,
    bit_length: null,
    mode: null,
    expiration: null,
    created: "2026-08-01T00:00:00",
    updated: "2026-08-01T00:00:00",
    creator_id: null,
    ...overrides,
  };
}

const CERT_FACTS: certs.CertificateFacts = {
  commonName: "shop.example.com",
  subjectAltNames: ["shop.example.com"],
  issuer: "Example Trust Services CA",
  notBefore: new Date("2026-01-01T00:00:00Z"),
  notAfter: new Date("2027-01-01T00:00:00Z"),
  serial: "AA:BB",
  isCa: false,
  keyAlgorithm: "RSA 2048",
  fingerprint: "AA:BB:CC",
};

function container(overrides: Partial<barbican.BarbicanContainer>): barbican.BarbicanContainer {
  return {
    container_ref: "https://barbican/v1/containers/ccc",
    name: null,
    status: "ACTIVE",
    type: "generic",
    created: "2026-08-27T00:00:00",
    updated: "2026-08-27T00:00:00",
    creator_id: null,
    secret_refs: [],
    consumers: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(barbican.listContainers).mockResolvedValue({ containers: [], total: 0 });
});

describe("useCertificateList", () => {
  it("excludes a secret with no readable payload shape (classifySecret unknown)", async () => {
    vi.mocked(barbican.listSecrets).mockResolvedValue({
      secrets: [secret({ secret_ref: "https://b/v1/secrets/x", content_types: undefined })],
      total: 1,
    });
    const { result } = renderHook(() => useCertificateList(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.rows).toHaveLength(0);
  });

  it("classifies a pkcs12 bundle as role \"server\" once parsed", async () => {
    vi.mocked(barbican.listSecrets).mockResolvedValue({
      secrets: [
        secret({
          secret_ref: "https://b/v1/secrets/server1",
          name: "shop-prod",
          content_types: { default: "application/octet-stream" },
        }),
      ],
      total: 1,
    });
    vi.mocked(barbican.getSecretPayloadBytes).mockResolvedValue(new Uint8Array());
    vi.mocked(certs.parsePkcs12).mockResolvedValue({ leaf: CERT_FACTS, intermediates: [] });

    const { result } = renderHook(() => useCertificateList(), { wrapper });
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    const row = result.current.rows[0];
    expect(row.kind).toBe("certificate");
    if (row.kind === "certificate") {
      expect(row.role).toBe("server");
      expect(row.facts.commonName).toBe("shop.example.com");
      expect(row.chainCount).toBe(0);
    }
  });

  it("classifies a parsed pem-certificate as role \"ca\"", async () => {
    vi.mocked(barbican.listSecrets).mockResolvedValue({
      secrets: [
        secret({
          secret_ref: "https://b/v1/secrets/ca1",
          name: "client-ca",
          content_types: { default: "text/plain" },
        }),
      ],
      total: 1,
    });
    vi.mocked(barbican.getSecretPayloadText).mockResolvedValue("-----BEGIN CERTIFICATE-----");
    vi.mocked(certs.parsePemCertificate).mockResolvedValue(CERT_FACTS);

    const { result } = renderHook(() => useCertificateList(), { wrapper });
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    const row = result.current.rows[0];
    expect(row.kind).toBe("certificate");
    if (row.kind === "certificate") expect(row.role).toBe("ca");
  });

  // A revocation list is real (the picker lists it), but it is not a
  // certificate — it must not appear in this section at all.
  it("drops a secret that parses as a revocation list rather than listing it unreadable", async () => {
    vi.mocked(barbican.listSecrets).mockResolvedValue({
      secrets: [
        secret({
          secret_ref: "https://b/v1/secrets/crl1",
          name: "revocation-list",
          content_types: { default: "text/plain" },
        }),
      ],
      total: 1,
    });
    vi.mocked(barbican.getSecretPayloadText).mockResolvedValue("-----BEGIN X509 CRL-----");
    vi.mocked(certs.parsePemCertificate).mockRejectedValue(new Error("not a certificate"));
    vi.mocked(certs.parsePemCrl).mockResolvedValue({
      issuer: "Example CA",
      thisUpdate: new Date(),
      nextUpdate: null,
    });

    const { result } = renderHook(() => useCertificateList(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.rows).toHaveLength(0);
  });

  // An unreadable payload still carries the role its STORAGE FORMAT implied,
  // independent of the failed parse.
  it("keeps the storage-format role on an unreadable pkcs12 row", async () => {
    vi.mocked(barbican.listSecrets).mockResolvedValue({
      secrets: [
        secret({
          secret_ref: "https://b/v1/secrets/broken1",
          name: "imported-2025-07",
          content_types: { default: "application/octet-stream" },
        }),
      ],
      total: 1,
    });
    vi.mocked(barbican.getSecretPayloadBytes).mockRejectedValue(new Error("bad payload"));

    const { result } = renderHook(() => useCertificateList(), { wrapper });
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    const row = result.current.rows[0];
    expect(row.kind).toBe("unreadable");
    if (row.kind === "unreadable") {
      expect(row.role).toBe("server");
      expect(row.secretName).toBe("imported-2025-07");
    }
  });

  it("keeps the storage-format role on an unreadable pem-certificate row (neither cert nor CRL parses)", async () => {
    vi.mocked(barbican.listSecrets).mockResolvedValue({
      secrets: [
        secret({
          secret_ref: "https://b/v1/secrets/broken2",
          name: "opaque-text-secret",
          content_types: { default: "text/plain" },
        }),
      ],
      total: 1,
    });
    vi.mocked(barbican.getSecretPayloadText).mockResolvedValue("garbage");
    vi.mocked(certs.parsePemCertificate).mockRejectedValue(new Error("not a certificate"));
    vi.mocked(certs.parsePemCrl).mockRejectedValue(new Error("not a CRL"));

    const { result } = renderHook(() => useCertificateList(), { wrapper });
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    const row = result.current.rows[0];
    expect(row.kind).toBe("unreadable");
    if (row.kind === "unreadable") expect(row.role).toBe("ca");
  });

  // The CSR flow's record: a `generic` container holding a `private_key` and a
  // `certificate_request` reference, no `certificate` yet.
  it("builds a pending row from a generic container with no certificate ref, and excludes its member secrets from the per-secret loop", async () => {
    vi.mocked(barbican.listSecrets).mockResolvedValue({
      secrets: [
        secret({ secret_ref: "https://b/v1/secrets/key-1", content_types: { default: "text/plain" } }),
        secret({ secret_ref: "https://b/v1/secrets/csr-1", content_types: { default: "text/plain" } }),
      ],
      total: 2,
    });
    vi.mocked(barbican.listContainers).mockResolvedValue({
      containers: [
        container({
          container_ref: "https://b/v1/containers/pending-1",
          name: "shop-prod-2027",
          secret_refs: [
            { name: "private_key", secret_ref: "https://b/v1/secrets/key-1" },
            { name: "certificate_request", secret_ref: "https://b/v1/secrets/csr-1" },
          ],
        }),
      ],
      total: 1,
    });
    vi.mocked(barbican.getSecretPayloadText).mockResolvedValue("-----BEGIN CERTIFICATE REQUEST-----");
    vi.mocked(certs.parseCsrFacts).mockResolvedValue({
      commonName: "shop.example.com",
      subjectAltNames: ["shop.example.com", "www.shop.example.com"],
    });

    const { result } = renderHook(() => useCertificateList(), { wrapper });
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    const row = result.current.rows[0];
    expect(row.kind).toBe("pending");
    if (row.kind === "pending") {
      expect(row.id).toBe("pending-1");
      expect(row.secretRef).toBe("https://b/v1/containers/pending-1");
      expect(row.secretName).toBe("shop-prod-2027");
      expect(row.commonName).toBe("shop.example.com");
      expect(row.subjectAltNames).toEqual(["shop.example.com", "www.shop.example.com"]);
    }
  });

  // Completion never grows the container with a `certificate` ref — it
  // assembles a plain PKCS12 secret and retires the container. A container that
  // still carries a stray `certificate` ref (e.g. from a partially-cleaned-up
  // completion) stays a `pending` row, never a special "complete" branch, and
  // the stray ref's secret is excluded from the per-secret loop along with the
  // other two rather than double-listed.
  it("still renders a CSR container as pending even if it carries a stray certificate ref, and excludes that ref's secret too", async () => {
    vi.mocked(barbican.listSecrets).mockResolvedValue({
      secrets: [
        secret({ secret_ref: "https://b/v1/secrets/key-1", content_types: { default: "text/plain" } }),
        secret({ secret_ref: "https://b/v1/secrets/csr-1", content_types: { default: "text/plain" } }),
        secret({ secret_ref: "https://b/v1/secrets/cert-1", content_types: { default: "text/plain" } }),
      ],
      total: 3,
    });
    vi.mocked(barbican.listContainers).mockResolvedValue({
      containers: [
        container({
          container_ref: "https://b/v1/containers/stray-1",
          name: "shop-prod-2027",
          secret_refs: [
            { name: "private_key", secret_ref: "https://b/v1/secrets/key-1" },
            { name: "certificate_request", secret_ref: "https://b/v1/secrets/csr-1" },
            { name: "certificate", secret_ref: "https://b/v1/secrets/cert-1" },
          ],
        }),
      ],
      total: 1,
    });
    vi.mocked(barbican.getSecretPayloadText).mockResolvedValue("-----BEGIN CERTIFICATE REQUEST-----");
    vi.mocked(certs.parseCsrFacts).mockResolvedValue({
      commonName: "shop.example.com",
      subjectAltNames: [],
    });

    const { result } = renderHook(() => useCertificateList(), { wrapper });
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    const row = result.current.rows[0];
    expect(row.kind).toBe("pending");
    if (row.kind === "pending") {
      expect(row.id).toBe("stray-1");
      expect(row.secretRef).toBe("https://b/v1/containers/stray-1");
    }
  });

  it("leaves an unrelated generic container alone entirely", async () => {
    vi.mocked(barbican.listSecrets).mockResolvedValue({ secrets: [], total: 0 });
    vi.mocked(barbican.listContainers).mockResolvedValue({
      containers: [
        container({
          container_ref: "https://b/v1/containers/other-1",
          type: "generic",
          secret_refs: [{ name: "something-else", secret_ref: "https://b/v1/secrets/z" }],
        }),
      ],
      total: 1,
    });

    const { result } = renderHook(() => useCertificateList(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.rows).toHaveLength(0);
  });
});

/**
 * The Overview's count. The assertion that matters is negative: `/` must never
 * ask Barbican for a `pkcs12` payload, because that payload is the bundle
 * including its private key and Barbican has no partial read. The count still
 * has to agree with the list it links to, which is why both go through the same
 * `fetchCertificateRows`.
 */
describe("useCertificateCount", () => {
  const mixedSecrets = () => ({
    secrets: [
      secret({
        secret_ref: "https://b/v1/secrets/server1",
        name: "shop-prod",
        content_types: { default: "application/octet-stream" },
      }),
      secret({
        secret_ref: "https://b/v1/secrets/ca1",
        name: "client-ca",
        content_types: { default: "text/plain" },
      }),
    ],
    total: 2,
  });

  it("never fetches a bundle payload", async () => {
    vi.mocked(barbican.listSecrets).mockResolvedValue(mixedSecrets());
    vi.mocked(barbican.getSecretPayloadText).mockResolvedValue("-----BEGIN CERTIFICATE-----");
    vi.mocked(certs.parsePemCertificate).mockResolvedValue({ ...CERT_FACTS, isCa: true });

    const { result } = renderHook(() => useCertificateCount(), { wrapper });
    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    expect(barbican.getSecretPayloadBytes).not.toHaveBeenCalled();
  });

  it("counts exactly what the list would render", async () => {
    // The pkcs12 row is counted from its storage format alone; the text/plain
    // payload is still read, because only the payload tells a CA certificate
    // from a CRL — and both are public material.
    vi.mocked(barbican.listSecrets).mockResolvedValue(mixedSecrets());
    vi.mocked(barbican.getSecretPayloadBytes).mockResolvedValue(new Uint8Array());
    vi.mocked(certs.parsePkcs12).mockResolvedValue({ leaf: CERT_FACTS, intermediates: [] });
    vi.mocked(barbican.getSecretPayloadText).mockResolvedValue("-----BEGIN CERTIFICATE-----");
    vi.mocked(certs.parsePemCertificate).mockResolvedValue({ ...CERT_FACTS, isCa: true });

    const list = renderHook(() => useCertificateList(), { wrapper });
    await waitFor(() => expect(list.result.current.isLoading).toBe(false));
    const count = renderHook(() => useCertificateCount(), { wrapper });
    await waitFor(() => expect(count.result.current.isLoading).toBe(false));

    expect(count.result.current.rows).toHaveLength(list.result.current.rows.length);
  });

  it("drops a CRL, exactly as the list does — a revocation list is not a certificate", async () => {
    vi.mocked(barbican.listSecrets).mockResolvedValue({
      secrets: [
        secret({
          secret_ref: "https://b/v1/secrets/crl1",
          name: "revocations",
          content_types: { default: "text/plain" },
        }),
      ],
      total: 1,
    });
    vi.mocked(barbican.getSecretPayloadText).mockResolvedValue("-----BEGIN X509 CRL-----");
    vi.mocked(certs.parsePemCertificate).mockRejectedValue(new Error("not a certificate"));
    vi.mocked(certs.parsePemCrl).mockResolvedValue({
      issuer: "CN=Test CA",
      thisUpdate: new Date("2026-09-01T00:00:00Z"),
      nextUpdate: new Date("2026-10-01T00:00:00Z"),
    });

    const { result } = renderHook(() => useCertificateCount(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.rows).toHaveLength(0);
  });

  it("carries no parsed facts a caller could render", async () => {
    vi.mocked(barbican.listSecrets).mockResolvedValue(mixedSecrets());
    vi.mocked(barbican.getSecretPayloadText).mockResolvedValue("-----BEGIN CERTIFICATE-----");
    vi.mocked(certs.parsePemCertificate).mockResolvedValue({ ...CERT_FACTS, isCa: true });

    const { result } = renderHook(() => useCertificateCount(), { wrapper });
    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    expect(Object.keys(result.current.rows[0])).toEqual(["id"]);
  });
});
