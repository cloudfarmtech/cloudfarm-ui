/**
 * use-import-certificate.test.ts
 *
 * `CERT_PEM`/`KEY_PEM`/`CA_PEM` below are the SAME fixtures
 * `src/lib/certificates/pkcs12.test.ts` uses (copied, not imported — that
 * file exports nothing, by design, since its consts are colocated
 * test-only fixtures) so the "pem" import mode is exercised against a real,
 * already-verified certificate/key/CA triple rather than new ad-hoc PEM.
 */

import { describe, expect, it, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/openstack/barbican", () => ({
  createSecret: vi.fn().mockResolvedValue({ id: "new-id", secretRef: "https://b/v1/secrets/new-id" }),
}));

import { createSecret } from "@/lib/openstack/barbican";
import { buildPkcs12, parsePkcs12 } from "@/lib/certificates";

import {
  buildSecretBody,
  chainLength,
  materialise,
  previewCertificate,
  useImportCertificate,
} from "./use-import-certificate";
import { certificatesQueryKey, type CertificateOption } from "./use-certificates";

const mockCreateSecret = vi.mocked(createSecret);

// Stand-in preview facts — these tests exercise the write path, not the
// seeded cache option, so the exact values are unimportant, only that a
// `{ role, preview }` pair is always supplied (it is a required argument).
const FACTS = {
  commonName: "client-ca.fixture.test",
  subjectAltNames: [] as string[],
  issuer: "CN=client-ca.fixture.test",
  notBefore: new Date("2026-01-01T00:00:00Z"),
  notAfter: new Date("2027-01-01T00:00:00Z"),
  serial: "01",
  isCa: true,
  keyAlgorithm: "RSA 2048",
  fingerprint: "AA:BB:CC",
};

/** What the dialog hands `importCertificate` after its own preview resolved. */
const CERT_PREVIEW = { kind: "certificate", facts: FACTS, otherCertificateCount: 0 } as const;

// Copied from `src/lib/certificates/pkcs12.test.ts` — see the file header.
const CERT_PEM = `-----BEGIN CERTIFICATE-----
MIIDHzCCAgegAwIBAgIUeedTXi+sblASlJ683sxk3dSp8HIwDQYJKoZIhvcNAQEL
BQAwHjEcMBoGA1UEAwwTbGItdGxzLmZpeHR1cmUudGVzdDAgFw0yNjA4MjcxMjAx
MDFaGA8yMTI2MDgwMzEyMDEwMVowHjEcMBoGA1UEAwwTbGItdGxzLmZpeHR1cmUu
dGVzdDCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAMYP97stEff7Tob+
PCVjCs+waau4llAbYq4ESdoQo/tIyuc1rytGZC9YaX+xRtSCJw7ixXXAbKxXUk1s
GTFQSgWQxf/ZeNd9+Jub4nm1iCDktvDwRP2dPFursTr/k0jl6ZLrZGY7LeO/Thlf
lOEIjutckjBsz86LcacodqSTVI+kAUQS7FRUHElu8MT4NBzBVjBvaL91g+qorZN7
jOsNREOdyW7jV+b/sl49fHHBK7/oX6GtqQAk4n+uAPhTXhVmUR71xO5J0e/UbxM7
6G/HuvKUrBKCV/2ZNFN7VvH9UAx9RETk5gzFT1aPruq5CZeA7xOr6MiuOV0MgSWe
4ScC1DsCAwEAAaNTMFEwHQYDVR0OBBYEFI+20k6WoP8fL1t844aRH5m/Ic0bMB8G
A1UdIwQYMBaAFI+20k6WoP8fL1t844aRH5m/Ic0bMA8GA1UdEwEB/wQFMAMBAf8w
DQYJKoZIhvcNAQELBQADggEBAI1UQgeU7L5ZdfTXYelm6RV6nkrMe4bxgxjLjdDo
JQ+Cq2CGsHcMULKMpoTTbMLcx+C5tyG7VhAg7RKYHJfeF9xQfSirZYsyI/ltWlW6
NytT5aA8V2r/1MuY/HabTwK25h4g2y9mtq2ZH4F0TTVzLs5IrO+uazIOdHf7Vuvg
lFrVfsAHJL0iEBjWgtK3kBUdhALiOr4SoFOIzy174jrlmGmyo7SQBiWEe5l2TGCo
576qh4/FgjxW19c96+JPbLFmmxTBuAk+UmhywpGKc0glwFzQcnywyKNuKdv/wvSP
BBXZLFYo/ZDUrYss6w4TTQ92x08NMDzq0WN5BxVATWUBVEY=
-----END CERTIFICATE-----`;

// Copied verbatim from pkcs12.test.ts's KEY_PEM, an openssl-generated
// fixture, subject "/CN=lb-tls.fixture.test".
// nosemgrep: generic.secrets.security.detected-private-key.detected-private-key
const KEY_PEM = `-----BEGIN PRIVATE KEY-----
MIIEvwIBADANBgkqhkiG9w0BAQEFAASCBKkwggSlAgEAAoIBAQDGD/e7LRH3+06G
/jwlYwrPsGmruJZQG2KuBEnaEKP7SMrnNa8rRmQvWGl/sUbUgicO4sV1wGysV1JN
bBkxUEoFkMX/2XjXffibm+J5tYgg5Lbw8ET9nTxbq7E6/5NI5emS62RmOy3jv04Z
X5ThCI7rXJIwbM/Oi3GnKHakk1SPpAFEEuxUVBxJbvDE+DQcwVYwb2i/dYPqqK2T
e4zrDURDnclu41fm/7JePXxxwSu/6F+hrakAJOJ/rgD4U14VZlEe9cTuSdHv1G8T
O+hvx7rylKwSglf9mTRTe1bx/VAMfURE5OYMxU9Wj67quQmXgO8Tq+jIrjldDIEl
nuEnAtQ7AgMBAAECggEAIWAEc0aTfhGbeHTz5qrrYfcMv3KR5brPpJo1ZakjMM9h
3Zc2xtiMPkwsLufNEzdBZKlC8+YyidIHHOPH1P7+EjUEoGnhipKAJ5ybi73SzBQu
XahnP8NUre/fJB14ELMpamf/GZkEURnmC7GHEWqTRsbpHX7gf6IQy0WuxGnNOIzy
xmmhOjWu3cDlf5CxrlBODWFx1W0VaPO2J3b4TaMesASR006ke7CWwkbhkMNmxJfE
44LJ8lXsdv485aaLX2d1qHx5gaYwrCIWpPT4cRIdi1bkwbkrd4Wv8lH2lQEU5w8w
BtjQacQOdJv5+iI6IC7reflG2nkVxmU3bGwCMpseVQKBgQDz2lCLbZxD++nNV5+G
wYcPo0KCP3cl11r1XP6HzvqnWQ97sHA0/Npz1soT3PMRrrFOTlPiUmUSAuJF/fmd
WCl0oLbH9fOs1cGVrE8nApoawn9HDDiLVU+uAXf2GMNQlLmjIrhly1XYAE9d+Sfs
pyZAta5p4JDgMm2QWatXEHdvjwKBgQDP7bg7ysaES89nl4gNtU8+94qvnDfuCmBG
B8yAaD9YSRgGpocTsz1OsH1YYs3ncKCid5/7HILpKmfYg2ALxwkepzQyksmOUyOs
F/etG3mrJFUMLjI4S03uCEDPdSxen2+8NUpRQRCyZf4k09gQckV6dKTSExUIOvO9
ucF6Jf+6lQKBgQCq+uh+2tw2zuugj0/LrOaGkHKR4O4qGlYstIfDsd0OeePhVlVW
0fRaRMBsLQBB5btsrH8ksaEsf9koOmxLZwWqQQXoLwwso7SYvbjCIZDsMnQL3QXI
rIix+VWjuLk6Rw3i1PV2apxGV/FOcuULiifIN5uToWHz0WgBTt5UrbcRAQKBgQC2
mquIfy1WNAnCjTZj643b26OFU+leeOhRuDmlr2eqDg82j/rily/JMn/yJltz3NqF
tA7ghgqF4MLwR3gK/9IHhIn3vCecgXE7ipTuBsoUPcUe/FcIT0HyQHdCekHsG5MS
M66/qyeRtLa7+vuufdx8jYHOKAn5f2Rdg4vhzQtH/QKBgQC1hWJ04csgRdV3xLQz
8AjZAop4ykQyAH5UQXgBZ5RRPQp8ONasIE/vPk1guPPITk0QsVW5Ib8XIdghgAC1
wZmbEWrey+jdyP4b4kY2lXqn9hiXeTUj5lp8CfR9huuS47SAyWSQQ8stRakbQST8
tAQIJjZ1ZdWoCKVRd+TTA9yctA==
-----END PRIVATE KEY-----`; // gitleaks:allow — openssl-generated fixture, subject "/CN=lb-tls.fixture.test"

const CA_PEM = `-----BEGIN CERTIFICATE-----
MIIDGzCCAgOgAwIBAgIUJe1wBaTi7UM2P6kJO8ZLGe64tuUwDQYJKoZIhvcNAQEL
BQAwHDEaMBgGA1UEAwwRbGItdGxzLmZpeHR1cmUuY2EwIBcNMjYwODI3MTIwMTA1
WhgPMjEyNjA4MDMxMjAxMDVaMBwxGjAYBgNVBAMMEWxiLXRscy5maXh0dXJlLmNh
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAp0xFAUdxVFhaNggqYf3z
rUdkKxrEP70r6jfE3gSBRMCvH3fvoz28u/XkE8/Vb7z4L/VXt7rBRSvavg2KdhIn
l3HNfQPnwjYqXSF+OhodzjjezcuF5CesuD8JfJgrIgHnBRPB8/u0KDgA1vHCsKnU
KA4SU4fWlrkcctxNi7p3VYsTAYfRcfLG0ye2+TqQIFigTuDVrw4lqb8NzeuZCLJ9
MEwvjaPasFZmCYyqiBeQhdDLRoS/HyaZXRZQ/0IVmFcdJc8dm9MOJcdKbtuI7URr
xBLmbwv8b/C2qXxQXGJsfOCag5RY/0wNl+5978+CA+gnhSDx0Ft9X7N9EgMAlWI/
SQIDAQABo1MwUTAdBgNVHQ4EFgQUYwXEROz6Bs7Ckv0E509GLVCFiM0wHwYDVR0j
BBgwFoAUYwXEROz6Bs7Ckv0E509GLVCFiM0wDwYDVR0TAQH/BAUwAwEB/zANBgkq
hkiG9w0BAQsFAAOCAQEAUEOKafsnu0cVXDB+bb3zGA5CO+qzDUhNfUyPe5umeg+Y
e+0q+YKpnpVHw6D2RnKZzwQLEpL1+GQRlytgA4F8D40B8nb+ksshww0MgAQ3vR0n
sHxWx2IwFGgRBGFSQygfXH5VI+2oudbpNwNefC/9OGro/VG6/gl3h/ya9S5GqTqm
0FCkiuw24Xf1jX5ZkqJEz77t8GAGfqwkDoJipLyAsqbhhUtFsHWjI1HxBrgQdasu
qY3VEBLlvD3w9PVwiv/G4P7XxeHlCYEy76/2qfxoHbGg1OuQWURjQ7ltTwUE8PyY
McAW3oJt9IUpS7L0N/p4UWQ27j/sgMyrgpyVVI1ziQ==
-----END CERTIFICATE-----`;

/** The same openssl-generated revocation list `pem.test.ts` uses to assert
 *  that a certificate and a CRL reject each other — one fixture, so the
 *  parser's contract and this hook's fallback are proved against one file. */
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

describe("buildSecretBody", () => {
  it("writes a bundle as base64 octet-stream", () => {
    const body = buildSecretBody("web-bundle", {
      kind: "bytes",
      bytes: new Uint8Array([0x30, 0x82]),
    });
    expect(body.payload_content_type).toBe("application/octet-stream");
    expect(body.payload_content_encoding).toBe("base64");
    expect(body.secret_type).toBe("opaque");
    expect(body.name).toBe("web-bundle");
    // `btoa("0")` would base64-encode ONE byte (0x30), but the input is two
    // bytes ([0x30, 0x82]). The expected value is derived from the same two
    // input bytes via the same `String.fromCharCode` transform the
    // implementation uses.
    expect(body.payload).toBe(btoa(String.fromCharCode(0x30, 0x82)));
  });

  it("writes a CA as plain text with no encoding key at all", () => {
    const body = buildSecretBody("client-ca", { kind: "ca", pem: "-----BEGIN CERTIFICATE-----" });
    expect(body.payload_content_type).toBe("text/plain");
    // `text/plain` with an encoding key is a hard 400 — the key must be ABSENT,
    // not undefined-but-present.
    expect("payload_content_encoding" in body).toBe(false);
    expect(body.secret_type).toBe("certificate");
  });

  it("omits a blank name rather than sending an empty string", () => {
    expect("name" in buildSecretBody("   ", { kind: "ca", pem: "x" })).toBe(false);
  });

  it("does not call Barbican on its own", () => {
    expect(createSecret).not.toHaveBeenCalled();
  });

  it("refuses an empty bundle rather than sending a zero-length payload", () => {
    // A `""` payload survives Barbican's validation as `""` instead of
    // becoming null — must never be sent.
    expect(() => buildSecretBody("empty", { kind: "bytes", bytes: new Uint8Array() })).toThrow(
      /empty/i,
    );
  });

  it("refuses a blank CA paste rather than sending an empty string", () => {
    expect(() => buildSecretBody("empty-ca", { kind: "ca", pem: "   " })).toThrow(/empty/i);
  });
});

describe("chainLength", () => {
  it("counts every PEM certificate block in the text", () => {
    expect(chainLength(CA_PEM)).toBe(1);
    expect(chainLength(`${CA_PEM}\n${CA_PEM}`)).toBe(2);
  });
});

describe("materialise — pem source (paste-and-assemble mode)", () => {
  it("assembles a PKCS12 bundle usable the same way calling buildPkcs12 directly is", async () => {
    // `buildPkcs12` salts its PBKDF2 derivation per call, so two calls with
    // identical inputs are not byte-identical -- comparing the PARSED result
    // (what `parsePkcs12` reads back out) is the meaningful equivalence, the
    // same idiom `pkcs12.test.ts` itself uses.
    const viaHook = await materialise({
      kind: "pem",
      certificatePem: CERT_PEM,
      privateKeyPem: KEY_PEM,
      chainPem: "",
    });
    const direct = await buildPkcs12({ certificatePem: CERT_PEM, privateKeyPem: KEY_PEM });
    expect(viaHook.kind).toBe("bytes");
    if (viaHook.kind !== "bytes") throw new Error("unreachable");
    const [viaHookParsed, directParsed] = await Promise.all([
      parsePkcs12(viaHook.bytes),
      parsePkcs12(direct),
    ]);
    expect(viaHookParsed.leaf.commonName).toBe(directParsed.leaf.commonName);
    expect(viaHookParsed.leaf.serial).toBe(directParsed.leaf.serial);
    expect(viaHookParsed.intermediates).toHaveLength(directParsed.intermediates.length);
  });

  it("carries a pasted chain through to the assembled bundle", async () => {
    const material = await materialise({
      kind: "pem",
      certificatePem: CERT_PEM,
      privateKeyPem: KEY_PEM,
      chainPem: CA_PEM,
    });
    if (material.kind !== "bytes") throw new Error("unreachable");
    const parsed = await parsePkcs12(material.bytes);
    expect(parsed.leaf.commonName).toBe("lb-tls.fixture.test");
    expect(parsed.intermediates).toHaveLength(1);
  });
});

describe("buildSecretBody — pem source end to end", () => {
  it("writes the assembled bundle as base64 octet-stream, same as a .p12 upload", async () => {
    const material = await materialise({
      kind: "pem",
      certificatePem: CERT_PEM,
      privateKeyPem: KEY_PEM,
      chainPem: "",
    });
    if (material.kind !== "bytes") throw new Error("unreachable");
    const body = buildSecretBody("pasted-bundle", { kind: "bytes", bytes: material.bytes });
    expect(body.payload_content_type).toBe("application/octet-stream");
    expect(body.payload_content_encoding).toBe("base64");
    expect(body.payload).toBe(btoa(String.fromCharCode(...material.bytes)));
  });
});

describe("previewCertificate", () => {
  it("reports the real other-certificate count for a CA paste holding one CA", async () => {
    const preview = await previewCertificate({ kind: "ca", pem: CA_PEM });
    if (preview.kind !== "certificate") throw new Error("expected a certificate preview");
    expect(preview.facts.commonName).toBe("lb-tls.fixture.ca");
    expect(preview.otherCertificateCount).toBe(0);
  });

  it("reports the real other-certificate count for a CA paste holding a CA plus an intermediate", async () => {
    const preview = await previewCertificate({
      kind: "ca",
      pem: `${CA_PEM}\n${CA_PEM}`,
    });
    if (preview.kind !== "certificate") throw new Error("expected a certificate preview");
    // Two blocks pasted; `facts` describes the first, so one is "other".
    expect(preview.otherCertificateCount).toBe(1);
  });

  it("previews a pasted pem source using the assembled bundle's real intermediate count", async () => {
    const preview = await previewCertificate({
      kind: "pem",
      certificatePem: CERT_PEM,
      privateKeyPem: KEY_PEM,
      chainPem: CA_PEM,
    });
    if (preview.kind !== "certificate") throw new Error("expected a certificate preview");
    expect(preview.facts.commonName).toBe("lb-tls.fixture.test");
    expect(preview.otherCertificateCount).toBe(1);
  });

  // A CRL is a different ASN.1 structure that `parsePemCertificate` rejects
  // outright, so the "certificate first, revocation list second" fallback is
  // what makes the authority paste able to take one at all.
  it("identifies a pasted revocation list, and reports its issuer and update window", async () => {
    const preview = await previewCertificate({ kind: "ca", pem: CRL_PEM });
    if (preview.kind !== "crl") throw new Error("expected a revocation-list preview");
    expect(preview.crl.issuer).toBe("CN=lb-tls.crl-issuer.fixture.test");
    expect(preview.crl.thisUpdate.toISOString()).toBe("2026-08-27T22:22:36.000Z");
    expect(preview.crl.nextUpdate?.toISOString()).toBe("2036-08-24T22:22:36.000Z");
  });

  // Both parses failing must report the CERTIFICATE error, not the revocation
  // list's — the operator was almost certainly pasting a certificate, and the
  // dialog's own copy names both shapes anyway.
  it("re-throws the certificate error when the paste is neither shape", async () => {
    await expect(previewCertificate({ kind: "ca", pem: "-----BEGIN CERTIFICATE-----\nnope\n" }))
      .rejects.toMatchObject({ name: "PemCertificateFormatError" });
  });
});

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");
  const Wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
  return { Wrapper, invalidateSpy };
}

describe("useImportCertificate", () => {
  it("imports a CA paste and invalidates the key-manager root", async () => {
    mockCreateSecret.mockClear();
    const { Wrapper, invalidateSpy } = wrapper();
    const { result } = renderHook(() => useImportCertificate(), { wrapper: Wrapper });

    let created: { id: string; secretRef: string } | undefined;
    await act(async () => {
      created = await result.current.importCertificate("client-ca", { kind: "ca", pem: CA_PEM }, { role: "ca", preview: CERT_PREVIEW });
    });

    expect(created).toEqual({ id: "new-id", secretRef: "https://b/v1/secrets/new-id" });
    expect(mockCreateSecret).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ["key-manager"] }),
    );
  });

  // Without seeding, the picker's own `useCertificates` query has not
  // refetched by the time `onImported` fires, so its lookup for the
  // just-created `secret_ref` misses and the picker falls back to
  // `{ secretName: "Selected certificate", unreadable: true }` — the operator
  // is told their own successful import is unreadable. This fails if the
  // `seedCertificateOption` call in `useImportCertificate`'s `onSuccess` is
  // removed.
  it("seeds the certificate picker's cache with the parsed facts, before any refetch", async () => {
    mockCreateSecret.mockClear();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const Provider = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client }, children);
    const { result } = renderHook(() => useImportCertificate(), { wrapper: Provider });

    await act(async () => {
      await result.current.importCertificate("client-ca", { kind: "ca", pem: CA_PEM }, { role: "ca", preview: CERT_PREVIEW });
    });

    const seeded = client.getQueryData<CertificateOption[]>(certificatesQueryKey(null, null, "ca"));
    expect(seeded).toBeDefined();
    const option = seeded?.find((o) => o.secretRef === "https://b/v1/secrets/new-id");
    expect(option).toBeDefined();
    expect(option?.unreadable).toBe(false);
    expect(option?.facts?.commonName).toBe(FACTS.commonName);
  });

  it("rejects a same-tick re-entrant call rather than creating a second secret", async () => {
    mockCreateSecret.mockClear();
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useImportCertificate(), { wrapper: Wrapper });

    let firstResult: unknown;
    let secondError: unknown;
    await act(async () => {
      const first = result.current.importCertificate("client-ca", { kind: "ca", pem: CA_PEM }, { role: "ca", preview: CERT_PREVIEW });
      // Fired in the SAME tick, before the first call's guard can be cleared
      // by a re-render — this is exactly the double-click `isPending` alone
      // would miss.
      const second = result.current
        .importCertificate("client-ca", { kind: "ca", pem: CA_PEM }, { role: "ca", preview: CERT_PREVIEW })
        .catch((e: unknown) => e);
      [firstResult, secondError] = await Promise.all([first, second]);
    });

    expect(firstResult).toEqual({ id: "new-id", secretRef: "https://b/v1/secrets/new-id" });
    expect(secondError).toBeInstanceOf(Error);
    // Only ONE secret was ever created — Barbican enforces no name
    // uniqueness, so this is the only thing standing between a double-click
    // and two live secrets.
    expect(mockCreateSecret).toHaveBeenCalledTimes(1);
  });

  it("refuses to import an empty bundle without ever calling Barbican", async () => {
    mockCreateSecret.mockClear();
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useImportCertificate(), { wrapper: Wrapper });

    await expect(
      result.current.importCertificate("empty", { kind: "p12", bytes: new Uint8Array() }, { role: "server", preview: CERT_PREVIEW }),
    ).rejects.toThrow(/empty/i);
    expect(mockCreateSecret).not.toHaveBeenCalled();
  });
});
