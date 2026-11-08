/**
 * use-certificate-csr.test.ts — the three writes behind
 * `NewCertificateDialog`: the two acts of the authority exit, and the
 * self-signed exit's single one.
 *
 * THE TRACKED-OPERATION STORE IS REAL here, which is what makes this the
 * right home for the toast assertions the dialog's own test cannot make: its
 * hook is mocked wholesale, so no toast is ever raised there. The verbatim
 * Barbican fault and the operation's title are asserted below, against the
 * store the toaster actually renders from.
 *
 * `generateCsr`/`generateSelfSigned`/`buildPkcs12` (`@/lib/certificates`) are
 * mocked so these tests exercise the WRITE ORCHESTRATION (which secrets get
 * created, read back, or deleted, in what order) without paying for real
 * WebCrypto/PKCS12 work on every run — that math is covered by
 * `src/lib/certificates/csr.test.ts` and `pkcs12.test.ts` respectively. `buildSecretBody` (`use-import-certificate.ts`)
 * is the REAL implementation: it is pure and cheap, and asserting against its
 * real output is what proves completion writes the SAME shape an import does,
 * not a hand-rolled approximation of it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/openstack/barbican", () => ({
  createSecret: vi.fn(),
  createContainer: vi.fn(),
  getContainer: vi.fn(),
  getSecretPayloadText: vi.fn(),
  // The cleanup SEQUENCE is not written here: it is `retireSigningRequest`,
  // shared with the Certificates list's delete so completion and deletion
  // cannot disagree about what retiring a pending record means. Its order (members,
  // then the container) is proved against the REAL barbican client, at the transport
  // level, in `use-certificate-actions.test.ts`. What this file owns is the CSR
  // hook's own contract: that it retires the record it just consumed, best-effort.
  retireSigningRequest: vi.fn(),
  secretId: (ref: string) => ref.split("/").pop() ?? "",
}));

vi.mock("@/lib/certificates", async () => {
  const actual = await vi.importActual<typeof import("@/lib/certificates")>("@/lib/certificates");
  return {
    ...actual,
    generateCsr: vi.fn(),
    generateSelfSigned: vi.fn(),
    buildPkcs12: vi.fn(),
  };
});

import {
  createContainer,
  createSecret,
  getContainer,
  getSecretPayloadText,
  retireSigningRequest,
} from "@/lib/openstack/barbican";
import { buildPkcs12, generateCsr, generateSelfSigned } from "@/lib/certificates";
import { buildSecretBody } from "@/hooks/use-import-certificate";

import { ApiError } from "@/lib/api";
import { useOperationsStore } from "@/lib/notifications";

import {
  fetchPendingPrivateKey,
  KEYGEN_FAILED_MESSAGE,
  LocalCertificateError,
  useCertificateCsr,
} from "./use-certificate-csr";

const mockCreateSecret = vi.mocked(createSecret);
const mockCreateContainer = vi.mocked(createContainer);
const mockGetContainer = vi.mocked(getContainer);
const mockGetSecretPayloadText = vi.mocked(getSecretPayloadText);
const mockRetire = vi.mocked(retireSigningRequest);
const mockGenerateCsr = vi.mocked(generateCsr);
const mockGenerateSelfSigned = vi.mocked(generateSelfSigned);
const mockBuildPkcs12 = vi.mocked(buildPkcs12);

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");
  const Wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
  return { Wrapper, invalidateSpy };
}

const containerFixture = (overrides?: Partial<Awaited<ReturnType<typeof getContainer>>>) => ({
  container_ref: "https://b/v1/containers/container-1",
  name: "shop-prod-2027",
  status: "ACTIVE",
  type: "generic" as const,
  created: "2026-08-29T00:00:00",
  updated: "2026-08-29T00:00:00",
  creator_id: null,
  consumers: [],
  secret_refs: [
    { name: "private_key", secret_ref: "https://b/v1/secrets/key-1" },
    { name: "certificate_request", secret_ref: "https://b/v1/secrets/csr-1" },
  ],
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  useOperationsStore.getState().clear();
});

/** Read the single live operation off the (real) tracked-operation store. */
function liveOp() {
  const ops = useOperationsStore.getState().operations;
  return ops[ops.length - 1];
}

/** A Barbican fault in the shape `parseOpenStackError` reads. */
function barbicanFault(status: number, description: string): ApiError {
  return new ApiError(
    "request failed",
    status,
    "unknown",
    JSON.stringify({ code: status, title: "fault", description }),
  );
}

describe("useCertificateCsr.generateSigningRequest", () => {
  it("writes the private key, the CSR, then a generic container referencing both, in order", async () => {
    mockGenerateCsr.mockResolvedValue({
      privateKeyPem: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
      csrPem: "-----BEGIN CERTIFICATE REQUEST-----\nabc\n-----END CERTIFICATE REQUEST-----",
    });
    mockCreateSecret
      .mockResolvedValueOnce({ id: "key-1", secretRef: "https://b/v1/secrets/key-1" })
      .mockResolvedValueOnce({ id: "csr-1", secretRef: "https://b/v1/secrets/csr-1" });
    mockCreateContainer.mockResolvedValue({
      id: "container-1",
      containerRef: "https://b/v1/containers/container-1",
    });

    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useCertificateCsr(), { wrapper: Wrapper });

    let out: unknown;
    await act(async () => {
      out = await result.current.generateSigningRequest({
        commonName: "shop.example.com",
        sans: ["shop.example.com"],
        keyType: "rsa2048",
        name: "shop-prod-2027",
      });
    });

    expect(out).toEqual({
      containerId: "container-1",
      containerRef: "https://b/v1/containers/container-1",
      csrPem: "-----BEGIN CERTIFICATE REQUEST-----\nabc\n-----END CERTIFICATE REQUEST-----",
    });

    expect(mockCreateSecret).toHaveBeenNthCalledWith(1, {
      secret_type: "private",
      payload: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----", // gitleaks:allow — mocked placeholder PEM ("abc" body), not generated key material
      payload_content_type: "text/plain",
    });
    expect(mockCreateSecret).toHaveBeenNthCalledWith(2, {
      payload: "-----BEGIN CERTIFICATE REQUEST-----\nabc\n-----END CERTIFICATE REQUEST-----",
      payload_content_type: "text/plain",
    });
    expect(mockCreateContainer).toHaveBeenCalledWith({
      name: "shop-prod-2027",
      type: "generic",
      secret_refs: [
        { name: "private_key", secret_ref: "https://b/v1/secrets/key-1" },
        { name: "certificate_request", secret_ref: "https://b/v1/secrets/csr-1" },
      ],
    });
    expect(invalidateSpy).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ["key-manager"] }));
    // Both container-write roots too — see the file header on why
    // `qk.keyManager.all` alone leaves /secret-containers and the detail
    // page's "Used in containers" section stale.
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ["secret-containers"] }),
    );
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ["key-manager-detail"] }),
    );
  });

  it("rejects a same-tick re-entrant call rather than generating a second key", async () => {
    mockGenerateCsr.mockResolvedValue({ privateKeyPem: "key", csrPem: "csr" });
    mockCreateSecret.mockResolvedValue({ id: "x", secretRef: "https://b/v1/secrets/x" });
    mockCreateContainer.mockResolvedValue({ id: "c", containerRef: "https://b/v1/containers/c" });

    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useCertificateCsr(), { wrapper: Wrapper });

    const input = { commonName: "a.example.com", sans: [], keyType: "rsa2048" as const, name: "" };
    let secondError: unknown;
    await act(async () => {
      const first = result.current.generateSigningRequest(input);
      const second = result.current.generateSigningRequest(input).catch((e: unknown) => e);
      await Promise.all([first, second.then((v) => (secondError = v))]);
    });

    expect(secondError).toBeInstanceOf(Error);
    expect(mockGenerateCsr).toHaveBeenCalledTimes(1);
  });
});

describe("useCertificateCsr.completeSigningRequest", () => {
  it("reads the stored private key back, assembles a PKCS12 bundle, writes it as a plain secret, and retires the container", async () => {
    mockGetContainer.mockResolvedValue(containerFixture());
    mockGetSecretPayloadText.mockResolvedValue(
      "-----BEGIN PRIVATE KEY-----\nkeybytes\n-----END PRIVATE KEY-----",
    );
    const bundleBytes = new Uint8Array([1, 2, 3]);
    mockBuildPkcs12.mockResolvedValue(bundleBytes);
    mockCreateSecret.mockResolvedValue({ id: "bundle-1", secretRef: "https://b/v1/secrets/bundle-1" });
    mockRetire.mockResolvedValue(undefined);

    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useCertificateCsr(), { wrapper: Wrapper });

    let out: unknown;
    await act(async () => {
      out = await result.current.completeSigningRequest({
        containerId: "container-1",
        name: "shop-prod-2027",
        signedPem: "-----BEGIN CERTIFICATE-----\nsigned\n-----END CERTIFICATE-----",
        chainPem: "",
      });
    });

    // The new secret's ref, NEVER the retired container's — see the file header.
    expect(out).toEqual({ secretRef: "https://b/v1/secrets/bundle-1" });

    expect(mockGetContainer).toHaveBeenCalledWith("container-1");
    // Read to PARSE/re-package only — never rendered (barbican.ts's own stance).
    expect(mockGetSecretPayloadText).toHaveBeenCalledWith("key-1");
    expect(mockBuildPkcs12).toHaveBeenCalledWith({
      certificatePem: "-----BEGIN CERTIFICATE-----\nsigned\n-----END CERTIFICATE-----",
      privateKeyPem: "-----BEGIN PRIVATE KEY-----\nkeybytes\n-----END PRIVATE KEY-----", // gitleaks:allow — mocked placeholder PEM ("keybytes" body), not generated key material
      chainPem: "",
    });

    // The SAME write shape an ordinary import produces — asserted against the
    // REAL `buildSecretBody`, not a re-typed approximation of it.
    expect(mockCreateSecret).toHaveBeenCalledWith(
      buildSecretBody("shop-prod-2027", { kind: "bytes", bytes: bundleBytes }),
    );

    // Never grows the generic container further.
    expect(mockCreateContainer).not.toHaveBeenCalled();

    // Cleanup goes through the SHARED retire sequence, on the record this
    // step already read — not a second sequence written here. `bestEffort` is
    // this path's whole difference from the list's delete.
    expect(mockRetire).toHaveBeenCalledWith(containerFixture(), { bestEffort: true });

    expect(invalidateSpy).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ["key-manager"] }));
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ["secret-containers"] }),
    );
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ["key-manager-detail"] }),
    );
  });

  it("folds a pasted intermediate chain into the SAME bundle rather than storing it separately", async () => {
    mockGetContainer.mockResolvedValue(containerFixture());
    mockGetSecretPayloadText.mockResolvedValue("key-pem");
    mockBuildPkcs12.mockResolvedValue(new Uint8Array([9]));
    mockCreateSecret.mockResolvedValue({ id: "bundle-1", secretRef: "https://b/v1/secrets/bundle-1" });

    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useCertificateCsr(), { wrapper: Wrapper });

    await act(async () => {
      await result.current.completeSigningRequest({
        containerId: "container-1",
        name: "shop-prod-2027",
        signedPem: "-----BEGIN CERTIFICATE-----\nsigned\n-----END CERTIFICATE-----",
        chainPem: "-----BEGIN CERTIFICATE-----\nissuer\n-----END CERTIFICATE-----",
      });
    });

    expect(mockBuildPkcs12).toHaveBeenCalledWith({
      certificatePem: "-----BEGIN CERTIFICATE-----\nsigned\n-----END CERTIFICATE-----",
      privateKeyPem: "key-pem",
      chainPem: "-----BEGIN CERTIFICATE-----\nissuer\n-----END CERTIFICATE-----",
    });
    // Exactly one secret write — the bundle. No separate "intermediates" ref.
    expect(mockCreateSecret).toHaveBeenCalledTimes(1);
  });

  it("asks for the best-effort cleanup policy, and returns the bundle regardless", async () => {
    mockGetContainer.mockResolvedValue(containerFixture());
    mockGetSecretPayloadText.mockResolvedValue("key-pem");
    mockBuildPkcs12.mockResolvedValue(new Uint8Array([1]));
    mockCreateSecret.mockResolvedValue({ id: "bundle-1", secretRef: "https://b/v1/secrets/bundle-1" });
    // Best-effort is DELEGATED: `retireSigningRequest` swallows each of its
    // own failures (proved in `barbican.test.ts`), so what this file asserts
    // is that completion asks for that policy — and still returns the
    // certificate the operator was waiting for.
    mockRetire.mockResolvedValue(undefined);

    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useCertificateCsr(), { wrapper: Wrapper });

    let out: unknown;
    let thrown: unknown;
    await act(async () => {
      try {
        out = await result.current.completeSigningRequest({
          containerId: "container-1",
          name: "shop-prod-2027",
          signedPem: "-----BEGIN CERTIFICATE-----\nsigned\n-----END CERTIFICATE-----",
          chainPem: "",
        });
      } catch (e) {
        thrown = e;
      }
    });

    // A cleanup failure does not fail the operation the operator is watching
    // — the certificate they wanted already exists and is usable.
    expect(thrown).toBeUndefined();
    expect(out).toEqual({ secretRef: "https://b/v1/secrets/bundle-1" });
    expect(mockRetire).toHaveBeenCalledWith(containerFixture(), { bestEffort: true });
  });

  it("refuses locally, without writing anything, when the container has already lost its private key reference", async () => {
    mockGetContainer.mockResolvedValue(containerFixture({ secret_refs: [] }));

    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useCertificateCsr(), { wrapper: Wrapper });

    await expect(
      result.current.completeSigningRequest({
        containerId: "container-1",
        name: "shop-prod-2027",
        signedPem: "-----BEGIN CERTIFICATE-----\nsigned\n-----END CERTIFICATE-----",
        chainPem: "",
      }),
    ).rejects.toThrow(/private key/i);

    expect(mockCreateSecret).not.toHaveBeenCalled();
    expect(mockBuildPkcs12).not.toHaveBeenCalled();
  });

  it("rejects a same-tick re-entrant call rather than assembling a second bundle", async () => {
    mockGetContainer.mockResolvedValue(containerFixture());
    mockGetSecretPayloadText.mockResolvedValue("key-pem");
    mockBuildPkcs12.mockResolvedValue(new Uint8Array([1]));
    mockCreateSecret.mockResolvedValue({ id: "bundle-1", secretRef: "https://b/v1/secrets/bundle-1" });

    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useCertificateCsr(), { wrapper: Wrapper });

    const input = {
      containerId: "container-1",
      name: "shop-prod-2027",
      signedPem: "-----BEGIN CERTIFICATE-----\nsigned\n-----END CERTIFICATE-----",
      chainPem: "",
    };
    let secondError: unknown;
    await act(async () => {
      const first = result.current.completeSigningRequest(input);
      const second = result.current.completeSigningRequest(input).catch((e: unknown) => e);
      await Promise.all([first, second.then((v) => (secondError = v))]);
    });

    expect(secondError).toBeInstanceOf(Error);
    expect(mockBuildPkcs12).toHaveBeenCalledTimes(1);
  });
});

describe("fetchPendingPrivateKey — used by the dialog's preview check", () => {
  it("reads the container, then the private key secret's payload", async () => {
    mockGetContainer.mockResolvedValue(containerFixture());
    mockGetSecretPayloadText.mockResolvedValue(
      "-----BEGIN PRIVATE KEY-----\nkeybytes\n-----END PRIVATE KEY-----",
    );

    const pem = await fetchPendingPrivateKey("container-1");

    expect(pem).toBe("-----BEGIN PRIVATE KEY-----\nkeybytes\n-----END PRIVATE KEY-----"); // gitleaks:allow — mocked placeholder PEM ("keybytes" body), not generated key material
    expect(mockGetContainer).toHaveBeenCalledWith("container-1");
    expect(mockGetSecretPayloadText).toHaveBeenCalledWith("key-1");
  });

  // The SAME "missing private key" error `completeSigningRequest` throws —
  // one shared check (`requirePrivateKeyRef`), not two that could drift.
  it("throws the same not-found error completeSigningRequest throws, when the reference is gone", async () => {
    mockGetContainer.mockResolvedValue(containerFixture({ secret_refs: [] }));
    await expect(fetchPendingPrivateKey("container-1")).rejects.toThrow(/private key/i);
    expect(mockGetSecretPayloadText).not.toHaveBeenCalled();
  });
});

/**
 * The self-signed exit. What matters here is that it writes the SAME record an
 * import writes — one plain opaque PKCS12 secret, built by the same two
 * functions — and that its two failure shapes stay apart: a browser refusing to
 * generate a key never reaches the store and never reaches a toast, while the
 * store's own refusal reaches the toast verbatim.
 */
describe("useCertificateCsr.generateSelfSignedCertificate", () => {
  const issued = {
    privateKeyPem: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
    certificatePem: "-----BEGIN CERTIFICATE-----\nxyz\n-----END CERTIFICATE-----",
  };

  it("issues, packages and writes one plain secret — the same shape an import produces", async () => {
    mockGenerateSelfSigned.mockResolvedValue(issued);
    mockBuildPkcs12.mockResolvedValue(new Uint8Array([1, 2, 3]));
    mockCreateSecret.mockResolvedValue({ id: "sec-9", secretRef: "https://b/v1/secrets/sec-9" });

    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useCertificateCsr(), { wrapper: Wrapper });

    let out: unknown;
    await act(async () => {
      out = await result.current.generateSelfSignedCertificate({
        commonName: "shop-staging.internal",
        sans: ["www.shop-staging.internal"],
        keyType: "rsa2048",
        name: "shop-staging",
      });
    });

    expect(out).toEqual({ id: "sec-9", secretRef: "https://b/v1/secrets/sec-9" });
    expect(mockGenerateSelfSigned).toHaveBeenCalledWith({
      keyType: "rsa2048",
      commonName: "shop-staging.internal",
      sans: ["www.shop-staging.internal"],
    });
    // No chain: a self-signed certificate has no issuer above it.
    expect(mockBuildPkcs12).toHaveBeenCalledWith({
      certificatePem: issued.certificatePem,
      privateKeyPem: issued.privateKeyPem,
      chainPem: "",
    });
    // Asserted against the REAL `buildSecretBody`, so this proves the write is
    // an import's write and not a hand-rolled approximation of one.
    expect(mockCreateSecret).toHaveBeenCalledWith(
      buildSecretBody("shop-staging", { kind: "bytes", bytes: new Uint8Array([1, 2, 3]) }),
    );
    // No container is written at all — the record is finished the moment it
    // exists, so there is nothing unfinished to group.
    expect(mockCreateContainer).not.toHaveBeenCalled();
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ["key-manager"] }),
    );
  });

  it("names the toast for the act, keeping the hyphen the type is spelled with", async () => {
    mockGenerateSelfSigned.mockResolvedValue(issued);
    mockBuildPkcs12.mockResolvedValue(new Uint8Array([1]));
    mockCreateSecret.mockResolvedValue({ id: "sec-9", secretRef: "https://b/v1/secrets/sec-9" });

    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useCertificateCsr(), { wrapper: Wrapper });
    await act(async () => {
      await result.current.generateSelfSignedCertificate({
        commonName: "shop-staging.internal",
        sans: [],
        keyType: "rsa2048",
        name: "shop-staging",
      });
    });

    expect(liveOp().title).toBe("Generated Self-signed Certificate shop-staging");
  });

  // FAILURE SHAPE ONE: nothing was sent. It never becomes a toast, and it
  // carries the product's own message rather than WebCrypto's, which names
  // nothing an operator can act on.
  it("turns a browser's refusal to generate a key into a LocalCertificateError, before any write", async () => {
    mockGenerateSelfSigned.mockRejectedValue(
      new Error("The operation failed for an operation-specific reason"),
    );

    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useCertificateCsr(), { wrapper: Wrapper });

    let thrown: unknown;
    await act(async () => {
      thrown = await result.current
        .generateSelfSignedCertificate({
          commonName: "shop-staging.internal",
          sans: [],
          keyType: "ec256",
          name: "shop-staging",
        })
        .catch((e: unknown) => e);
    });

    expect(thrown).toBeInstanceOf(LocalCertificateError);
    expect((thrown as Error).message).toBe(KEYGEN_FAILED_MESSAGE);
    expect(mockBuildPkcs12).not.toHaveBeenCalled();
    expect(mockCreateSecret).not.toHaveBeenCalled();
    // Nothing was tracked, because nothing was attempted.
    expect(useOperationsStore.getState().operations).toHaveLength(0);
  });

  // FAILURE SHAPE TWO: the store refused. The fault reaches the operator in
  // Barbican's own words, framed by the shared sentence and nothing else —
  // no rewriting, no HTTP code appended.
  it("drives the tracked op to error with Barbican's fault verbatim", async () => {
    mockGenerateSelfSigned.mockResolvedValue(issued);
    mockBuildPkcs12.mockResolvedValue(new Uint8Array([1]));
    mockCreateSecret.mockRejectedValue(
      barbicanFault(500, "Secret creation failure seen - please contact site administrator."),
    );

    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useCertificateCsr(), { wrapper: Wrapper });
    await act(async () => {
      await result.current
        .generateSelfSignedCertificate({
          commonName: "shop-staging.internal",
          sans: [],
          keyType: "rsa2048",
          name: "shop-staging",
        })
        .catch(() => {});
    });

    await waitFor(() => expect(liveOp()?.status).toBe("error"));
    expect(liveOp().error).toBe(
      "We couldn’t generate the self-signed certificate. Secret creation failure seen - please contact site administrator.",
    );
    // dropCodeOnOverride: true — the toaster must not double-append the code.
    expect(liveOp().errorCode).toBeUndefined();
    expect(liveOp().title).toBe("Failed to generate Self-signed Certificate shop-staging");
  });

  it("rejects a same-tick re-entrant call rather than issuing a second certificate", async () => {
    mockGenerateSelfSigned.mockResolvedValue(issued);
    mockBuildPkcs12.mockResolvedValue(new Uint8Array([1]));
    mockCreateSecret.mockResolvedValue({ id: "sec-9", secretRef: "https://b/v1/secrets/sec-9" });

    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useCertificateCsr(), { wrapper: Wrapper });
    const input = {
      commonName: "shop-staging.internal",
      sans: [],
      keyType: "rsa2048" as const,
      name: "shop-staging",
    };

    let secondError: unknown;
    await act(async () => {
      const first = result.current.generateSelfSignedCertificate(input);
      const second = result.current.generateSelfSignedCertificate(input).catch((e: unknown) => e);
      await Promise.all([first, second.then((v) => (secondError = v))]);
    });

    expect(secondError).toBeInstanceOf(Error);
    expect(mockGenerateSelfSigned).toHaveBeenCalledTimes(1);
  });
});
