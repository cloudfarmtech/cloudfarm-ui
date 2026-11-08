import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/openstack/barbican", () => ({
  listSecrets: vi.fn(),
  listContainers: vi.fn(),
  getSecretPayloadBytes: vi.fn(),
  getSecretPayloadText: vi.fn(),
  secretId: (ref: string) => ref.split("/").pop() ?? "",
  containerId: (ref: string) => ref.split("/").pop() ?? "",
}));
vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: "proj-1", region: "staging" }),
}));

import * as barbican from "@/lib/openstack/barbican";

import { useCertificates } from "./use-certificates";

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return React.createElement(QueryClientProvider, { client }, children);
}

const SECRETS = [
  {
    secret_ref: "https://barbican/v1/secrets/aaa",
    name: "web-bundle",
    status: "ACTIVE",
    secret_type: "opaque",
    algorithm: null,
    bit_length: null,
    mode: null,
    expiration: null,
    created: "2026-08-01T00:00:00",
    updated: "2026-08-01T00:00:00",
    creator_id: null,
    content_types: { default: "application/octet-stream" },
  },
  {
    secret_ref: "https://barbican/v1/secrets/bbb",
    name: "client-ca",
    status: "ACTIVE",
    secret_type: "certificate",
    algorithm: null,
    bit_length: null,
    mode: null,
    expiration: null,
    created: "2026-08-01T00:00:00",
    updated: "2026-08-01T00:00:00",
    creator_id: null,
    content_types: { default: "text/plain" },
  },
];

beforeEach(() => {
  vi.mocked(barbican.listSecrets).mockResolvedValue({ secrets: SECRETS, total: 2 });
  vi.mocked(barbican.listContainers).mockResolvedValue({ containers: [], total: 0 });
});

describe("useCertificates", () => {
  it("offers only binary secrets for the server role", async () => {
    vi.mocked(barbican.getSecretPayloadBytes).mockRejectedValue(new Error("no"));
    const { result } = renderHook(() => useCertificates("server"), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.options.map((o) => o.secretName)).toEqual(["web-bundle"]);
  });

  it("offers only text secrets for the CA role", async () => {
    vi.mocked(barbican.getSecretPayloadText).mockRejectedValue(new Error("no"));
    const { result } = renderHook(() => useCertificates("ca"), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.options.map((o) => o.secretName)).toEqual(["client-ca"]);
  });

  it("keeps an unreadable secret selectable rather than hiding it", async () => {
    vi.mocked(barbican.getSecretPayloadBytes).mockRejectedValue(new Error("403"));
    const { result } = renderHook(() => useCertificates("server"), { wrapper });
    await waitFor(() => expect(result.current.options).toHaveLength(1));
    expect(result.current.options[0].unreadable).toBe(true);
    expect(result.current.options[0].facts).toBeNull();
  });

  // The real fixture from `pem.test.ts` — the payload fetch is mocked, the
  // parse is NOT, so this proves the actual fallback and not a stub of it.
  const CRL_PEM = `-----BEGIN X509 CRL-----
MIIBgjBsAgEBMA0GCSqGSIb3DQEBCwUAMCkxJzAlBgNVBAMMHmxiLXRscy5jcmwt
aXNzdWVyLmZpeHR1cmUudGVzdBcNMjYwODI3MjIyMjM2WhcNMzYwODI0MjIyMjM2
WqAPMA0wCwYDVR0UBAQCAhAAMA0GCSqGSIb3DQEBCwUAA4IBAQBhPGYl6FjVdJL5
AGvD2KTj+LAzfNEuG6Q7lv9bVcPcYlEKhQpqYrael9KEHxDhbKNhzLGpbLQ1quuE
buKK6szTz0e6TddcGYhL7oAF5FYinqfyzJ1SHC0C/zVQqCaZkc7HACSEvG9pPIfV
dtP+PSBm/u2DBKnQTn4SN1xLWGi8jtUsBQkRsKmMAKVFu8NzTzhvKwrhftMKAMiN
WBuAkGbSifKLuqoB5CeWd7S3SDnlferopf6V38hKkP5Goi2runqj/7L+38Elt1Bc
zxqg1zLWu9K+pMYNKTe3EDnWy7OYqyjlQRFg48JT7tTpW3jFSUyGM428sKhN/I8z
SoMnS4ma
-----END X509 CRL-----`;

  it("describes a stored revocation list instead of listing it as unreadable", async () => {
    vi.mocked(barbican.getSecretPayloadText).mockResolvedValue(CRL_PEM);
    const { result } = renderHook(() => useCertificates("ca"), { wrapper });
    await waitFor(() => expect(result.current.options).toHaveLength(1));

    const [option] = result.current.options;
    expect(option.unreadable).toBe(false);
    expect(option.facts).toBeNull();
    expect(option.crl?.issuer).toBe("CN=lb-tls.crl-issuer.fixture.test");
    expect(option.crl?.thisUpdate.toISOString()).toBe("2026-08-27T22:22:36.000Z");
    expect(option.crl?.nextUpdate?.toISOString()).toBe("2036-08-24T22:22:36.000Z");
  });

  it("leaves a text secret that is neither a certificate nor a CRL unreadable", async () => {
    vi.mocked(barbican.getSecretPayloadText).mockResolvedValue("just some prose");
    const { result } = renderHook(() => useCertificates("ca"), { wrapper });
    await waitFor(() => expect(result.current.options).toHaveLength(1));

    expect(result.current.options[0].unreadable).toBe(true);
    expect(result.current.options[0].facts).toBeNull();
    expect(result.current.options[0].crl).toBeNull();
  });

  it("never runs more than ENRICH_CONCURRENCY payload reads at once", async () => {
    const CANDIDATE_COUNT = 15;
    const CONCURRENCY_LIMIT = 6;
    const manySecrets = Array.from({ length: CANDIDATE_COUNT }, (_, i) => ({
      secret_ref: `https://barbican/v1/secrets/s${i}`,
      name: `bundle-${i}`,
      status: "ACTIVE",
      secret_type: "opaque",
      algorithm: null,
      bit_length: null,
      mode: null,
      expiration: null,
      created: "2026-08-01T00:00:00",
      updated: "2026-08-01T00:00:00",
      creator_id: null,
      content_types: { default: "application/octet-stream" },
    }));
    vi.mocked(barbican.listSecrets).mockResolvedValue({
      secrets: manySecrets,
      total: manySecrets.length,
    });

    const callsBefore = vi.mocked(barbican.getSecretPayloadBytes).mock.calls.length;
    let inFlight = 0;
    let maxInFlight = 0;
    vi.mocked(barbican.getSecretPayloadBytes).mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // A real network round-trip has latency; a synchronous mock would let
      // every worker "overlap" for zero wall-clock time and never prove
      // anything about the bound. This delay gives concurrent workers a
      // window to actually collide.
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      throw new Error("read failed");
    });

    const { result } = renderHook(() => useCertificates("server"), { wrapper });
    await waitFor(() => expect(result.current.options).toHaveLength(CANDIDATE_COUNT), {
      timeout: 5000,
    });

    const callsAfter = vi.mocked(barbican.getSecretPayloadBytes).mock.calls.length;
    expect(callsAfter - callsBefore).toBe(CANDIDATE_COUNT);
    expect(maxInFlight).toBeLessThanOrEqual(CONCURRENCY_LIMIT);
    expect(maxInFlight).toBeGreaterThan(1); // proves the pool actually overlapped calls
    // Every candidate still resolved, in order, unreadable rather than dropped.
    expect(result.current.options.every((o) => o.unreadable)).toBe(true);
  });
});

/**
 * A pending signing request's stored PRIVATE KEY must never be offered as a
 * certificate authority.
 *
 * Both of its member secrets are `text/plain`, so `classifySecret` calls them
 * `pem-certificate` and every `role="ca"` field would list them: the key under
 * a bare UUID reading "Contents couldn’t be read.", and the CSR beside it. Two
 * independent layers stop that, and each is asserted on its own so neither can
 * quietly stop working behind the other.
 */
describe("useCertificates — a pending signing request is never selectable", () => {
  const KEY_SECRET = {
    secret_ref: "https://barbican/v1/secrets/key-1",
    // Created with NO name by `generateSigningRequest` — this is exactly the
    // bare-UUID row an operator could not identify.
    name: null,
    status: "ACTIVE",
    secret_type: "private",
    algorithm: null,
    bit_length: null,
    mode: null,
    expiration: null,
    created: "2026-08-29T00:00:00",
    updated: "2026-08-29T00:00:00",
    creator_id: null,
    content_types: { default: "text/plain" },
  };
  const CSR_SECRET = { ...KEY_SECRET, secret_ref: "https://barbican/v1/secrets/csr-1", secret_type: "opaque" };

  const CSR_CONTAINER = {
    container_ref: "https://barbican/v1/containers/req-1",
    name: "shop-renewal",
    status: "ACTIVE",
    type: "generic",
    created: "2026-08-29T00:00:00",
    updated: "2026-08-29T00:00:00",
    creator_id: null,
    secret_refs: [
      { name: "private_key", secret_ref: KEY_SECRET.secret_ref },
      { name: "certificate_request", secret_ref: CSR_SECRET.secret_ref },
    ],
    consumers: [],
  };

  // Only the PEM LABEL is load-bearing — `isNonCertificatePem` reads the
  // block's own self-description and decodes nothing, so no key material is
  // needed (or wanted) in a fixture.
  const KEY_PEM = "-----BEGIN PRIVATE KEY-----\nTUlJRXZRSUJBREFOQmdr\n-----END PRIVATE KEY-----";
  const CSR_PEM =
    "-----BEGIN CERTIFICATE REQUEST-----\nTUlJQ2lqQ0NBWElDQVFB\n-----END CERTIFICATE REQUEST-----";

  const payloadFor = (id: string) => (id === "key-1" ? KEY_PEM : CSR_PEM);

  beforeEach(() => {
    vi.mocked(barbican.listSecrets).mockResolvedValue({
      secrets: [KEY_SECRET, CSR_SECRET],
      total: 2,
    });
    vi.mocked(barbican.listContainers).mockResolvedValue({
      containers: [CSR_CONTAINER],
      total: 1,
    });
    vi.mocked(barbican.getSecretPayloadText).mockImplementation(async (id: string) =>
      payloadFor(id),
    );
  });

  it("offers neither the private key nor the certificate request in a ca picker", async () => {
    const { result } = renderHook(() => useCertificates("ca"), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    // Nothing selectable at all — the project holds one pending request and
    // no certificate, and a `ca` field must reflect exactly that.
    expect(result.current.options).toEqual([]);
    // Stated on the ids too, so a future option shape cannot make the
    // assertion above pass while the key is back under another guise.
    expect(result.current.options.map((o) => o.id)).not.toContain("key-1");
    expect(result.current.options.map((o) => o.id)).not.toContain("csr-1");
  });

  it("shows the request itself as ONE row in a server picker, not selectable", async () => {
    const { result } = renderHook(() => useCertificates("server"), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    // The two member secrets are gone, and the record they belong to is
    // present exactly once.
    expect(result.current.options).toHaveLength(1);
    const [pendingOption] = result.current.options;
    expect(pendingOption.pending).toBe(true);
    expect(pendingOption.id).toBe("req-1");
    expect(pendingOption.secretName).toBe("shop-renewal");
    expect(pendingOption.facts).toBeNull();
  });

  it("keeps a member out even when its payload cannot be read (layer 1 alone)", async () => {
    // Isolates the STRUCTURAL layer from the payload one. A member secret
    // whose payload read is refused has no PEM label to inspect, so
    // `isNonCertificatePem` cannot help — and an unreadable secret otherwise
    // KEEPS its place as a selectable option, which would let the private key
    // reach the picker. Container membership is the only thing that can
    // exclude it here.
    vi.mocked(barbican.getSecretPayloadText).mockRejectedValue(new Error("403"));

    const { result } = renderHook(() => useCertificates("ca"), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.options).toEqual([]);
  });

  it("keeps the key out even when the containers read fails (layer 2 alone)", async () => {
    // A Barbican refusal on the containers collection must not fail the
    // field, and the degradation must not fail OPEN: with membership unknown
    // layer 1 excludes nothing, so the payload guard is all that is left.
    vi.mocked(barbican.listContainers).mockRejectedValue(new Error("403"));

    const { result } = renderHook(() => useCertificates("ca"), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.isError).toBe(false);
    expect(result.current.options).toEqual([]);
  });

  it("keeps an ORPHANED private key out — no container claims it (layer 2 alone)", async () => {
    // `generateSigningRequest`'s three writes are not atomic: a failed
    // container write leaves the key and the CSR behind, claimed by nothing.
    // Layer 1 cannot see them; this is the case that proves layer 2 is
    // load-bearing rather than belt-and-braces.
    vi.mocked(barbican.listContainers).mockResolvedValue({ containers: [], total: 0 });

    const { result } = renderHook(() => useCertificates("ca"), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.options).toEqual([]);
  });

  it("still keeps an unreadable ordinary secret selectable", async () => {
    // The narrow exception must stay narrow: dropping a private key is not a
    // licence to drop anything that fails to parse.
    vi.mocked(barbican.listSecrets).mockResolvedValue({
      secrets: [{ ...KEY_SECRET, secret_ref: "https://barbican/v1/secrets/opaque-1", name: "notes" }],
      total: 1,
    });
    vi.mocked(barbican.getSecretPayloadText).mockResolvedValue("just some prose");

    const { result } = renderHook(() => useCertificates("ca"), { wrapper });
    await waitFor(() => expect(result.current.options).toHaveLength(1));
    expect(result.current.options[0].unreadable).toBe(true);
    expect(result.current.options[0].pending).toBe(false);
  });
});
