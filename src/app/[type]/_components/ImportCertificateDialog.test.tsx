/**
 * ImportCertificateDialog.test.tsx
 *
 * `CA_PEM`/`CERT_PEM`/`KEY_PEM`/`EC_KEY_PKCS8_PEM`/`ENCRYPTED_PKCS12_BASE64`
 * are the SAME fixtures `use-import-certificate.test.ts` and
 * `src/lib/certificates/pkcs12.test.ts` use (copied, not imported — neither
 * file exports them, by design), so preview/submit here run against real,
 * already-verified certificates rather than new ad-hoc PEM. In particular the
 * password-protected case uses the REAL `openssl`-generated encrypted bundle
 * fixture rather than a mock that rejects unconditionally — a mock that never
 * inspects the bytes it was handed would pass even if the file-to-bytes
 * wiring were broken (a wrong slice, a truncated read).
 *
 * `parsePemCertificate` is wrapped (default implementation is the REAL one)
 * so the one case the real crypto path can't produce cheaply — an EXPIRED
 * certificate, which would need a fixture with a faked timestamp — can be
 * forced with `mockResolvedValueOnce` while every other test, including the
 * password-protected and mismatched-key cases, exercises real parsing.
 * `createSecret` is mocked (no network); `trackOperation` and the real
 * operations store stay live, so the backend-fault toast can be read straight
 * off the store, same idiom `use-create-secret.test.ts` uses.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import { useOperationsStore } from "@/lib/notifications";

vi.mock("@/lib/openstack/barbican", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/barbican")>();
  return { ...actual, createSecret: vi.fn() };
});

vi.mock("@/lib/certificates", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/certificates")>();
  return {
    ...actual,
    parsePemCertificate: vi.fn(actual.parsePemCertificate),
  };
});

import * as barbican from "@/lib/openstack/barbican";
import * as certificates from "@/lib/certificates";

import { ImportCertificateDialog } from "./ImportCertificateDialog";

const mockCreateSecret = vi.mocked(barbican.createSecret);
const mockParsePemCertificate = vi.mocked(certificates.parsePemCertificate);

// Copied from `use-import-certificate.test.ts` / `pkcs12.test.ts` — see the
// file header.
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

// Copied from `src/lib/certificates/pkcs12.test.ts` — a real, matching
// certificate/key pair (see that file for the exact `openssl` invocation).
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
// fixture, subject "/CN=lb-tls.fixture.test"; not a real key.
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
-----END PRIVATE KEY-----`; // gitleaks:allow — openssl-generated fixture, subject "/CN=lb-tls.fixture.test", not a real key

// A key that does NOT belong to `CERT_PEM` — a different algorithm entirely
// (EC vs `CERT_PEM`'s RSA) — copied from `pkcs12.test.ts`'s `EC_KEY_PKCS8_PEM`.
// Openssl-generated fixture, subject "/CN=ec.fixture.test"; not a real key.
// nosemgrep: generic.secrets.security.detected-private-key.detected-private-key
const MISMATCHED_KEY_PEM = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgDowBH7PKtgyAdNAH
sFBdBEXIVomUcTx2+zjSIzz6pvShRANCAAQFj3hTwcAx5L+LricThzdF0J+/wH02
QEy3xhC+jyR+obdkKF5YsOw0dnlXODZXvq66KOMvm94ZSujtoTo8g34y
-----END PRIVATE KEY-----`; // gitleaks:allow — openssl-generated fixture, subject "/CN=ec.fixture.test", not a real key

// A real password-protected bundle (`openssl pkcs12 -export … -passout
// pass:secret`), base64-encoded — copied from `pkcs12.test.ts`'s
// `ENCRYPTED_PKCS12_BASE64` — so the real `parsePkcs12` genuinely cannot read
// it without a password, rather than a mock that never inspects the bytes.
const ENCRYPTED_PKCS12_BASE64 =
  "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";

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** Barbican's flat {code, title, description} envelope, as errors.ts parses it. */
function barbicanFault(status: number, description: string): ApiError {
  return new ApiError(
    "request failed",
    status,
    "unknown",
    JSON.stringify({ code: status, title: "fault", description }),
  );
}

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return React.createElement(QueryClientProvider, { client }, children);
}

function renderDialog(
  props: Partial<React.ComponentProps<typeof ImportCertificateDialog>> = {},
) {
  const onClose = vi.fn();
  const onImported = vi.fn();
  render(
    React.createElement(ImportCertificateDialog, {
      open: true,
      role: "ca",
      onClose,
      onImported,
      ...props,
    }),
    { wrapper },
  );
  return { onClose, onImported };
}

/** The same openssl-generated revocation list `pem.test.ts` and
 *  `use-import-certificate.test.ts` use — one fixture across the parser, the
 *  hook and this dialog. */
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

function submitButton(): HTMLButtonElement {
  const btn = Array.from(document.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === "Import",
  );
  expect(btn).toBeDefined();
  return btn as HTMLButtonElement;
}

function field(id: string): HTMLElement {
  const el = document.querySelector(`#${id}`);
  expect(el).not.toBeNull();
  return el as HTMLElement;
}

/** Read the single live operation off the (real) store. */
function liveOp() {
  const ops = useOperationsStore.getState().operations;
  return ops[ops.length - 1];
}

beforeEach(() => {
  vi.clearAllMocks();
  useOperationsStore.getState().clear();
});

afterEach(() => cleanup());

describe("ImportCertificateDialog — preview gates submit", () => {
  it("keeps Import disabled until the preview parses successfully, then arms it", async () => {
    renderDialog({ role: "ca" });

    expect(submitButton().disabled).toBe(true);

    fireEvent.change(field("cf-cert-import-ca"), { target: { value: CA_PEM } });

    // Wait on the PARSE, not on the button. Both come from the same state, so
    // once the preview names the certificate the gate has already opened — but
    // a real ASN.1 parse of the fixture can outlast `waitFor`'s 1000ms default
    // when the whole suite is competing for the CPU, and waiting on the button
    // would report the gate shut when all that had happened was that the parse
    // had not finished yet.
    await waitFor(() => expect(document.body.textContent).toContain("lb-tls.fixture.ca"), {
      timeout: 4000,
    });
    expect(submitButton().disabled).toBe(false);
    expect(mockCreateSecret).not.toHaveBeenCalled();
  });
});

describe("ImportCertificateDialog — errors that are ours", () => {
  it("reports a password-protected bundle in our own words and never calls Barbican", async () => {
    renderDialog({ role: "server" });

    // A REAL openssl-generated encrypted bundle — the real `parsePkcs12`
    // genuinely cannot read it without a password. A mock that rejects
    // unconditionally would pass even if the file-to-bytes wiring were
    // broken (a wrong slice, a truncated read); this doesn't.
    const file = new File([new Uint8Array(base64ToBytes(ENCRYPTED_PKCS12_BASE64))], "bundle.p12");
    fireEvent.change(field("cf-cert-import-file"), { target: { files: [file] } });

    await waitFor(() =>
      expect(document.body.textContent).toMatch(/password-protected/i),
    );
    expect(submitButton().disabled).toBe(true);

    // Belt and braces: click it anyway, then prove nothing was sent.
    fireEvent.click(submitButton());
    expect(mockCreateSecret).not.toHaveBeenCalled();
  });

  it("reports a private key that does not match the certificate, using a genuinely mismatched pair", async () => {
    renderDialog({ role: "server" });

    fireEvent.click(
      Array.from(document.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Paste PEM"),
      )!,
    );

    fireEvent.change(field("cf-cert-import-cert"), { target: { value: CERT_PEM } });
    // An EC key against an RSA certificate — a real, genuine mismatch, not a
    // hand-rolled ASN.1 shape that only resembles one.
    fireEvent.change(field("cf-cert-import-key"), { target: { value: MISMATCHED_KEY_PEM } });

    await waitFor(() =>
      expect(document.body.textContent).toMatch(/private key does not match the certificate/i),
    );
    expect(submitButton().disabled).toBe(true);
    expect(mockCreateSecret).not.toHaveBeenCalled();
  });

  it("reports a PEM block that will not parse, in our own words rather than the library's", async () => {
    renderDialog({ role: "ca" });

    fireEvent.change(field("cf-cert-import-ca"), {
      target: { value: "this is not a certificate at all" },
    });

    await waitFor(() =>
      expect(document.body.textContent).toMatch(/This PEM block will not parse/),
    );
    // The library's own failure for this input names an internal parameter
    // ("raw" argument) — must never reach the operator.
    expect(document.body.textContent).not.toMatch(/raw.*argument/i);
    expect(submitButton().disabled).toBe(true);
    expect(mockCreateSecret).not.toHaveBeenCalled();
  });

  it("reports a file that is not a PKCS#12 bundle at all, on the file field", async () => {
    renderDialog({ role: "server" });

    // Plain PEM bytes, uploaded as if it were a `.p12` — genuinely not a
    // readable PKCS#12 structure, so the real `parsePkcs12` rejects it.
    const file = new File([CERT_PEM], "shop-example-com.pem");
    fireEvent.change(field("cf-cert-import-file"), { target: { files: [file] } });

    await waitFor(() =>
      expect(document.body.textContent).toMatch(/This is not a PKCS#12 bundle/),
    );
    expect(submitButton().disabled).toBe(true);
    expect(mockCreateSecret).not.toHaveBeenCalled();
  });

  it("reports an encrypted private key on the key field, distinct from a mismatch", async () => {
    renderDialog({ role: "server" });

    fireEvent.click(
      Array.from(document.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Paste PEM"),
      )!,
    );

    fireEvent.change(field("cf-cert-import-cert"), { target: { value: CERT_PEM } });
    fireEvent.change(field("cf-cert-import-key"), {
      target: {
        value:
          "-----BEGIN ENCRYPTED PRIVATE KEY-----\nMIIFDDBABgkqhkiG9w0BBQ0wMzAbBgkqhkiG9w0BBQwwDgQIAAAAAAAAAAACAggA\n-----END ENCRYPTED PRIVATE KEY-----", // gitleaks:allow — truncated invalid PEM body pasted only to prove the paste-a-private-key gate fires
      },
    });

    await waitFor(() =>
      expect(document.body.textContent).toMatch(/This private key is encrypted/),
    );
    // Distinct copy from the key/certificate mismatch case.
    expect(document.body.textContent).not.toMatch(/does not match the certificate/);
    expect(submitButton().disabled).toBe(true);
    expect(mockCreateSecret).not.toHaveBeenCalled();
  });
});

describe("ImportCertificateDialog — server role, paste-PEM mode", () => {
  it("arms submit once certificate and key parse, and imports with the ref verbatim", async () => {
    mockCreateSecret.mockResolvedValueOnce({
      id: "new-id",
      secretRef: "https://barbican.example/v1/secrets/bundle-1",
    });
    const { onImported } = renderDialog({ role: "server" });

    fireEvent.click(
      Array.from(document.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Paste PEM"),
      )!,
    );

    expect(submitButton().disabled).toBe(true);

    fireEvent.change(field("cf-cert-import-cert"), { target: { value: CERT_PEM } });
    fireEvent.change(field("cf-cert-import-key"), { target: { value: KEY_PEM } });

    await waitFor(() => expect(submitButton().disabled).toBe(false));
    expect(document.body.textContent).toContain("lb-tls.fixture.test");

    fireEvent.click(submitButton());

    await waitFor(() => expect(onImported).toHaveBeenCalled());
    expect(onImported).toHaveBeenCalledWith("https://barbican.example/v1/secrets/bundle-1");
  });
});

describe("ImportCertificateDialog — server role, upload mode with a real bundle", () => {
  it("previews and imports a real .p12 upload, ref verbatim", async () => {
    const { buildPkcs12 } = await import("@/lib/certificates");
    const bytes = await buildPkcs12({ certificatePem: CERT_PEM, privateKeyPem: KEY_PEM });

    mockCreateSecret.mockResolvedValueOnce({
      id: "new-id",
      secretRef: "https://barbican.example/v1/secrets/upload-1",
    });
    const { onImported } = renderDialog({ role: "server" });

    const file = new File([new Uint8Array(bytes)], "bundle.p12");
    fireEvent.change(field("cf-cert-import-file"), { target: { files: [file] } });

    await waitFor(() => expect(submitButton().disabled).toBe(false));
    expect(document.body.textContent).toContain("lb-tls.fixture.test");

    fireEvent.click(submitButton());

    await waitFor(() => expect(onImported).toHaveBeenCalled());
    expect(onImported).toHaveBeenCalledWith("https://barbican.example/v1/secrets/upload-1");
  });
});

describe("ImportCertificateDialog — expired certificates", () => {
  it("previews an expired certificate as importable, not blocked", async () => {
    mockParsePemCertificate.mockResolvedValueOnce({
      commonName: "expired.fixture.test",
      subjectAltNames: [],
      issuer: "CN=expired.fixture.test",
      notBefore: new Date("2000-01-01T00:00:00Z"),
      notAfter: new Date("2001-01-01T00:00:00Z"),
      serial: "1",
      isCa: true,
      keyAlgorithm: "RSA 2048",
      fingerprint: "AA:BB:CC",
    });
    renderDialog({ role: "ca" });

    fireEvent.change(field("cf-cert-import-ca"), {
      target: { value: "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----" },
    });

    await waitFor(() => expect(document.body.textContent).toMatch(/Expired/));
    expect(submitButton().disabled).toBe(false);
  });
});

describe("ImportCertificateDialog — success", () => {
  it("calls onImported with the Barbican secret_ref verbatim, and closes", async () => {
    mockCreateSecret.mockResolvedValueOnce({
      id: "new-id",
      secretRef: "https://barbican.example/v1/secrets/abc-123",
    });
    const { onImported, onClose } = renderDialog({ role: "ca" });

    fireEvent.change(field("cf-cert-import-ca"), { target: { value: CA_PEM } });
    await waitFor(() => expect(submitButton().disabled).toBe(false));

    fireEvent.click(submitButton());

    await waitFor(() => expect(onImported).toHaveBeenCalled());
    expect(onImported).toHaveBeenCalledWith("https://barbican.example/v1/secrets/abc-123");
    expect(onClose).toHaveBeenCalled();
  });
});

describe("ImportCertificateDialog — a Barbican rejection", () => {
  it("shows the verbatim fault after 'We couldn't import the certificate.' on the tracked toast", async () => {
    mockCreateSecret.mockRejectedValueOnce(
      barbicanFault(500, "Secret creation failure seen - please contact site administrator."),
    );
    renderDialog({ role: "ca" });

    fireEvent.change(field("cf-cert-import-ca"), { target: { value: CA_PEM } });
    await waitFor(() => expect(submitButton().disabled).toBe(false));

    fireEvent.click(submitButton());

    await waitFor(() => expect(liveOp()?.status).toBe("error"));
    expect(liveOp().error).toBe(
      "We couldn’t import the certificate. Secret creation failure seen - please contact site administrator.",
    );
  });

  it("keeps the dialog open and the pasted certificate in place on failure", async () => {
    mockCreateSecret.mockRejectedValueOnce(barbicanFault(500, "Deployment failure."));
    const { onClose, onImported } = renderDialog({ role: "ca" });

    fireEvent.change(field("cf-cert-import-ca"), { target: { value: CA_PEM } });
    await waitFor(() => expect(submitButton().disabled).toBe(false));

    fireEvent.click(submitButton());

    await waitFor(() => expect(liveOp()?.status).toBe("error"));
    expect(onClose).not.toHaveBeenCalled();
    expect(onImported).not.toHaveBeenCalled();
    expect((field("cf-cert-import-ca") as HTMLTextAreaElement).value).toBe(CA_PEM);
  });
});

/**
 * The Certificates section lists authority and revocation-list rows, so the
 * dialog asks which kind to import when the caller does not pin one, and its
 * authority paste takes a revocation list as readily as a certificate.
 */
describe("ImportCertificateDialog — what to import", () => {
  it("asks which kind when the caller pins no role, and defaults to a server certificate", () => {
    renderDialog({ role: undefined });

    const control = document.querySelector("#cf-cert-import-role");
    expect(control).not.toBeNull();
    // Defaulting to server means the mode control is present and the
    // authority paste is not — the server path is untouched by the question.
    expect(document.querySelector('[aria-label="Certificate source"]')).not.toBeNull();
    expect(document.querySelector("#cf-cert-import-ca")).toBeNull();
  });

  it("asks nothing when a listener or pool field already pinned the role", () => {
    renderDialog({ role: "ca" });

    expect(document.querySelector("#cf-cert-import-role")).toBeNull();
    // Within the authority role the MODE control is absent rather than
    // disabled.
    expect(document.querySelector('[aria-label="Certificate source"]')).toBeNull();
    expect(document.querySelector("#cf-cert-import-ca")).not.toBeNull();
  });

  it("switches to the authority paste when the operator picks a certificate authority", async () => {
    renderDialog({ role: undefined });

    fireEvent.click(
      Array.from(document.querySelectorAll("button")).find(
        (b) => b.textContent?.trim() === "Certificate authority",
      ) as HTMLButtonElement,
    );

    await waitFor(() => expect(document.querySelector("#cf-cert-import-ca")).not.toBeNull());
    expect(document.querySelector('[aria-label="Certificate source"]')).toBeNull();
  });
});

describe("ImportCertificateDialog — a pasted revocation list", () => {
  it("previews a CRL by its issuer and update window, and arms submit", async () => {
    renderDialog({ role: "ca" });

    fireEvent.change(field("cf-cert-import-ca"), { target: { value: CRL_PEM } });

    await waitFor(() => expect(submitButton().disabled).toBe(false));
    expect(document.body.textContent).toContain("Revocation list");
    expect(document.body.textContent).toContain("lb-tls.crl-issuer.fixture.test");
    // The certificate preview claims nothing about a record it did not read.
    expect(document.body.textContent).not.toContain("Subject alternative names");
  });

  it("imports the CRL as the same text/plain payload a certificate authority uses", async () => {
    mockCreateSecret.mockResolvedValueOnce({ id: "crl-id", secretRef: "https://b/v1/secrets/crl-id" });
    const { onImported } = renderDialog({ role: "ca" });

    fireEvent.change(field("cf-cert-import-ca"), { target: { value: CRL_PEM } });
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    fireEvent.click(submitButton());

    await waitFor(() => expect(onImported).toHaveBeenCalledWith("https://b/v1/secrets/crl-id"));
    expect(mockCreateSecret).toHaveBeenCalledWith(
      expect.objectContaining({ payload: CRL_PEM, payload_content_type: "text/plain" }),
    );
    expect(mockCreateSecret.mock.calls[0][0]).not.toHaveProperty("payload_content_encoding");
  });

  it("names both shapes when the paste is neither", async () => {
    renderDialog({ role: "ca" });

    fireEvent.change(field("cf-cert-import-ca"), {
      target: { value: "-----BEGIN CERTIFICATE-----\nnot base64 at all\n" },
    });

    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "Paste the whole certificate or revocation list",
      ),
    );
    expect(mockCreateSecret).not.toHaveBeenCalled();
  });
});

describe("ImportCertificateDialog — the Name length limit is enforced", () => {
  it("refuses 256 characters, holds submit with the reason, and accepts 255", async () => {
    renderDialog({ role: "ca" });
    fireEvent.change(field("cf-cert-import-ca"), { target: { value: CA_PEM } });
    await waitFor(() => expect(document.body.textContent).toContain("lb-tls.fixture.ca"), {
      timeout: 4000,
    });

    fireEvent.change(field("cf-cert-import-name"), { target: { value: "a".repeat(256) } });
    expect(screen.getByRole("alert")).toHaveTextContent("Name must be 255 characters or fewer");
    expect(submitButton().disabled).toBe(true);
    fireEvent.click(submitButton());
    expect(mockCreateSecret).not.toHaveBeenCalled();

    fireEvent.change(field("cf-cert-import-name"), { target: { value: "a".repeat(255) } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(submitButton().disabled).toBe(false);
  });
});

describe("ImportCertificateDialog — the Name hint states Barbican's length limit", () => {
  it("names the 255-character limit and the fallback to the common name", () => {
    renderDialog();
    expect(document.getElementById("cf-cert-import-name")).toHaveAccessibleDescription(
      "Optional, 255 characters or fewer. Stored under the common name if you leave this empty.",
    );
  });
});
