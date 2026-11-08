/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import {
  classifySecret,
  expiresWithinDays,
  generateSelfSigned,
  isExpired,
  parsePemCertificate,
  parsePemCrl,
  PemCertificateFormatError,
  PemCrlFormatError,
  splitPemBlocks,
} from "./index";

// A real, long-expired self-signed certificate. Kept inline so the test needs
// no fixture loader and no clock freeze beyond the explicit `now` arguments.
const CERT_A = `-----BEGIN CERTIFICATE-----
MIIBIjANBgkq
-----END CERTIFICATE-----`;
const CERT_B = `-----BEGIN CERTIFICATE-----
MIIBIjANBgkr
-----END CERTIFICATE-----`;

describe("splitPemBlocks", () => {
  it("returns every block of the requested tag, in order", () => {
    expect(splitPemBlocks(`${CERT_A}\n${CERT_B}\n`, "CERTIFICATE")).toEqual([CERT_A, CERT_B]);
  });

  it("ignores blocks of a different tag", () => {
    const key = "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----";
    expect(splitPemBlocks(`${key}\n${CERT_A}`, "CERTIFICATE")).toEqual([CERT_A]);
  });

  it("returns an empty array when there is nothing to find", () => {
    expect(splitPemBlocks("not a pem file at all", "CERTIFICATE")).toEqual([]);
  });
});

describe("expiry helpers", () => {
  const facts = {
    commonName: "example.test",
    subjectAltNames: [],
    issuer: "CN=example.test",
    notBefore: new Date("2026-01-01T00:00:00Z"),
    notAfter: new Date("2026-02-01T00:00:00Z"),
    serial: "01",
    isCa: false,
    keyAlgorithm: "RSA 2048",
    fingerprint: "AA:BB:CC",
  };

  it("reports an expired certificate", () => {
    expect(isExpired(facts, new Date("2026-03-01T00:00:00Z"))).toBe(true);
  });

  it("does not report a live certificate as expired", () => {
    expect(isExpired(facts, new Date("2026-01-15T00:00:00Z"))).toBe(false);
  });

  it("reports one expiring inside the window", () => {
    expect(expiresWithinDays(facts, 30, new Date("2026-01-20T00:00:00Z"))).toBe(true);
  });

  it("does not report one expiring outside the window", () => {
    expect(expiresWithinDays(facts, 5, new Date("2026-01-20T00:00:00Z"))).toBe(false);
  });

  it("an already-expired certificate is not also 'expiring soon'", () => {
    expect(expiresWithinDays(facts, 30, new Date("2026-03-01T00:00:00Z"))).toBe(false);
  });
});

describe("classifySecret", () => {
  it("reads a stored binary payload as a PKCS12 bundle", () => {
    expect(
      classifySecret({
        secret_type: "opaque",
        content_types: { default: "application/octet-stream" },
      }),
    ).toBe("pkcs12");
  });

  it("reads a stored text payload as a PEM certificate", () => {
    expect(
      classifySecret({ secret_type: "certificate", content_types: { default: "text/plain" } }),
    ).toBe("pem-certificate");
  });

  it("returns unknown for a payload-less secret", () => {
    expect(classifySecret({ secret_type: "opaque" })).toBe("unknown");
  });
});

// Three real, self-signed certificates, each generated once with openssl and
// committed as fixtures — the same approach `pkcs12.test.ts` uses, so this
// module needs no key generation at run time either. `factsFromX509` reads
// its shape assumptions off the actual `@peculiar/x509` classes (see pem.ts);
// parsing these fixtures for real is what verifies those assumptions hold at
// runtime.
//
//   openssl req -x509 -newkey rsa:2048 -keyout k.pem -out c.pem -days 36500 \
//     -nodes -subj "/CN=lb-tls.leaf.fixture.test" \
//     -addext "basicConstraints=critical,CA:FALSE"
const LEAF_PEM = `-----BEGIN CERTIFICATE-----
MIIDJjCCAg6gAwIBAgIUGhZndmDTVYdujf458FHPb8M8XBEwDQYJKoZIhvcNAQEL
BQAwIzEhMB8GA1UEAwwYbGItdGxzLmxlYWYuZml4dHVyZS50ZXN0MCAXDTI2MDgy
NzEyMjY0NloYDzIxMjYwODAzMTIyNjQ2WjAjMSEwHwYDVQQDDBhsYi10bHMubGVh
Zi5maXh0dXJlLnRlc3QwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQCi
YiI1IA56lPgqQ+OJ8GWcIbMBcgsnxCG8oS2+PAjLhmOVfeMDLMF+Kpviz/q2LHPv
IajyVebOv2MRgDiDTMLScignqVsLO5lICtROQUmDLwiYmaFKEDChlzHJUYMCx5sh
IFEUEhNfg60micGzHZ4vKG5wkDfyYfze2Yw0d1iIJupqQoNqtAi4bEXTjni6mpvp
20vOLE8vzXAY671/Y1+GJx2vvYstnh1/oEMUd5cpifsNfGIUJT/796KteC57lzGX
CIduGvqFw9I3YomIJKohieKXqZQzgt9w5RgCG+9cYoitzVD+NApRPA1fUv0s79CW
q4qTJEAxpPkZFm6w8BdfAgMBAAGjUDBOMB0GA1UdDgQWBBSmQGs3dMUQR1rMvzYE
IwB2JImpXjAfBgNVHSMEGDAWgBSmQGs3dMUQR1rMvzYEIwB2JImpXjAMBgNVHRMB
Af8EAjAAMA0GCSqGSIb3DQEBCwUAA4IBAQA7mA3mGLC0QpzBvhiU5Bu55D+lQeXc
Ijpkp2HubG7oJQJ5e7aTJ6l3yNibK4d+b2e+GeVd2DNMzFjRGMBk5Wujw9mI4LJq
IBbcXqE+DCwZBcyIyfgbTPshbZs8i4iHb9LAYyvMMXtnSaeZVByPySGdjZQTVHh6
70HQ6Wd7aLob3FC9Ma6EYklmvqKNqiZUjZfYHI1gyHgt+g6RMaDRCHHGy1RAGoEw
pcFFgHlgyGt4RieeiAO/8w22Yn0ZgI6oubCl9mMOpLj0M87TEp/2pOC/n31DihKb
aAaAn9ahE3iV0KWi0vT+o/pfWqwBk+G67NHSXJ5Sz2IM9RQhySJH6t6/
-----END CERTIFICATE-----`;

//   openssl req -x509 -newkey rsa:2048 -keyout k.pem -out c.pem -days 36500 \
//     -nodes -subj "/O=SAN Fixture Org" \
//     -addext "basicConstraints=critical,CA:FALSE" \
//     -addext "subjectAltName=DNS:a.example.test,DNS:b.example.test"
// Deliberately has NO CN, so parsing this exercises the commonName-falls-back-
// to-first-SAN path.
const SAN_ONLY_PEM = `-----BEGIN CERTIFICATE-----
MIIDPzCCAiegAwIBAgIUFXPImz+/T7d6ofRjwKwj6ti4QXgwDQYJKoZIhvcNAQEL
BQAwGjEYMBYGA1UECgwPU0FOIEZpeHR1cmUgT3JnMCAXDTI2MDgyNzEyMjY0NloY
DzIxMjYwODAzMTIyNjQ2WjAaMRgwFgYDVQQKDA9TQU4gRml4dHVyZSBPcmcwggEi
MA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQDSomE4SD6TLcOsXVltfAZDH+BX
mJKjISrM8ZvltDxez7mZIvNwdcwad9wEQC99IRui0soR30YIFgRT+vYxp0bPjGaT
ubiSq2m35EHvG81sN+ImJJ569nltzQqlOpM5K/uTMR8FawTUUUlNnp/Qavjs9a3U
3Z2J8fywpE3J+6ad0tlZG3xX8eQutRYypHy9vEnLf6eKSgjIEUB6QOze+swfiTHc
c+NLeN9R7S+6x7yQo0rK2p/31tXD9iRSLcDC5lCBAAwTIRHy2ooboGsu2XulVLkp
SoEbYz6u+PYmx6exSv0pgbFSy1eStxn815lPZdreKiZqmuh4RdHewQbeo9vlAgMB
AAGjezB5MB0GA1UdDgQWBBTVyFux+itJvYweS5lGkWsagZa2rDAfBgNVHSMEGDAW
gBTVyFux+itJvYweS5lGkWsagZa2rDAMBgNVHRMBAf8EAjAAMCkGA1UdEQQiMCCC
DmEuZXhhbXBsZS50ZXN0gg5iLmV4YW1wbGUudGVzdDANBgkqhkiG9w0BAQsFAAOC
AQEAdcIpjVCwx/xKs8+3KkpnxGmhxJQI531gHtFSjNC+VWfHDLbjjcM1PP203ys9
imaj4M2BiJ7PX1+p+qG2ujNPvxvwoblrLEGZ39uwIW+TuKKFKJmM0r7YAc+wL82U
VVTrwoPevqYD9p03gVqdzItUt486EMn/c89js90D2MPImNnTEQl3fvbIMvOnOVEI
Wf+wQPaDOnInpLRhYd69a5/ore/IFlsa7+E2KnjVxJsYHf9MENFBTSgJGbDqdxtw
C/45z8DKEsqNxJcvj5t8WxrY3qmQhU73ABKvdDtF91oTrnXq4A2f04OKoV877Qk2
Kcqh4hmbA52il2oMjFpBP1Pr+w==
-----END CERTIFICATE-----`;

//   openssl req -x509 -newkey rsa:2048 -keyout k.pem -out c.pem -days 36500 \
//     -nodes -subj "/CN=lb-tls.ca.fixture.test" \
//     -addext "basicConstraints=critical,CA:TRUE"
const CA_PEM = `-----BEGIN CERTIFICATE-----
MIIDJTCCAg2gAwIBAgIUcbD/2bvm9DIYY3d8ec0mMXz2WLkwDQYJKoZIhvcNAQEL
BQAwITEfMB0GA1UEAwwWbGItdGxzLmNhLmZpeHR1cmUudGVzdDAgFw0yNjA4Mjcx
MjI2NDdaGA8yMTI2MDgwMzEyMjY0N1owITEfMB0GA1UEAwwWbGItdGxzLmNhLmZp
eHR1cmUudGVzdDCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAOBjD2CE
DL0IPphvTshcNCmHO/AqaUlGbp10394uuyhvf93eAo0XNYDCN90gRYQq2VXN1r+5
epQ3d9pK5WYue955nvy9O/cpPh7VW6LLJ5y5E1bw7cRYaZHragb6ioRhjbdpdCW0
oK5SzCG17Cb9zehzBzdjCZlUAuvaksYXuZRfsOacxSjw5dlBuLbfMhYz3JPD1Jvu
FbXPpfSQC8qfsPNl9/GwppiVi554Pn598FI0yLAHg4/ek2Lpv3YX3mH0q3eFZplM
J7SBG2ew1w1Qkhbasy5qOBSXLZFNDYyyKnVRtM1YP774rB+dGOqEIx2F2nW468wa
v5iMTUiji2EJqjkCAwEAAaNTMFEwHQYDVR0OBBYEFLRTnInwVbLTu6uYMnStGC8O
0oF4MB8GA1UdIwQYMBaAFLRTnInwVbLTu6uYMnStGC8O0oF4MA8GA1UdEwEB/wQF
MAMBAf8wDQYJKoZIhvcNAQELBQADggEBAK0Au/bh8x3HeqkAlCDQoG2dZh4DvJvD
DzbBN3CC2aq9ICmCZ+iOfu7YCOXmgqV2BzNBjqVcmceUKAjzOQssPyJJR0MgrUVS
71tVGDbVHwiHYxLlHMByeaiw4UxH+sPmbrhBfW7f3zrGgTeW6oQtL1mXgIEQrYDc
/tNywXXzvijrMdvg/TXgQm9ady+F/jKD9Fv6GoWJVNt4zn4UPCTiQ1ZE9cZ9HdlA
HLgEUkZTPAhabdL9eaRwfcsyepV65Nc0UUvfd4L8FAx9WUAiDETaD47b0b3/W/bv
ZNBd1j0EsMH7ZEA2c6rpFum7YAimtOK606/M/K4C18/zCbJwHVoVWA0=
-----END CERTIFICATE-----`;

// The suite's only certificate ISSUED BY SOMEONE ELSE. Every other fixture
// here is self-signed, so this is the negative control for `isSelfSigned`.
// Signed by `CN=lb-tls.issuer.fixture.test`, whose key
// is deliberately not kept: nothing in this product verifies a chain, so the
// issuer only ever has to DIFFER from the subject. Valid to 2046, so it is not
// a time bomb for a suite that asserts on expiry elsewhere.
const ISSUED_PEM = `-----BEGIN CERTIFICATE-----
MIIDGjCCAgKgAwIBAgIUB8v9hGg/KPevOGMSXTOOpe4IlBAwDQYJKoZIhvcNAQEL
BQAwJTEjMCEGA1UEAwwabGItdGxzLmlzc3Vlci5maXh0dXJlLnRlc3QwHhcNMjYw
ODI5MTMyODA2WhcNNDYwODI0MTMyODA2WjAlMSMwIQYDVQQDDBpsYi10bHMuaXNz
dWVkLmZpeHR1cmUudGVzdDCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEB
ALjQM2/iflBh8CvcWba5gW5ZhE7APznqKSd72om2xg/CoRJJsfLRbWAv4Py9U/Db
HeslYa5jiv6D0jWHRtWYLDzuFKtW5tfUJXrBY6BnP/qQZZ/7HW4hUBCzijtuO/De
x0kt9QOfCcrBXYbXS0QyPZPcnbA2xzc29WWa+mUbo5AD65LnMubY1ofxfF12y1tY
t371v79WML8mb3vXHhCi7DjdncpGaMhhMFtPFd2vJjODDY3vDHHMYTqYZ4E32jX1
IcJUvkgisR542WRPMW7qtLeP1QEZo20h0YIPQ+sdKVv4GOgrcVsMJSIvI54mrMg5
U1DP002NFvg2G6MfF9CMpBUCAwEAAaNCMEAwHQYDVR0OBBYEFCrppbClVRHkoNxm
BFkIbAgcjwqAMB8GA1UdIwQYMBaAFGDAAZLiNMkOr1PcTG69/5Qld9K4MA0GCSqG
SIb3DQEBCwUAA4IBAQBl7NmKu53yvmjLkyYxcrUzRxqTVW+FjdS/U1Tvn1yRBfkj
MVWJ53Gz4wEWEfWmBsOe59pupzOdnrVyoNhHQaojQVJ3rM5TouAzL2gNM6nffaho
FqyvkRkta68+x7mC6ojKthyHyGUHog5kWO03eWU/yNd0e6gL3mJLDicKpN99r87z
Jus+GONsJI/8aDbHlfgOiZLJZUOP/cEvJboNB9JetR+R+APGYdXFWlM59E9pD3zZ
WMmTL8/fpxzq/2YTLgrCpx5uLnUFiMV1ocXVJCAZwgLgyoDd5dKyfJnMvpiAvtqQ
ANZNWjWSsm7skhmEaKrk8GVvZw3cHHyIIZEMLU0K
-----END CERTIFICATE-----`;

describe("parsePemCertificate", () => {
  it("reads the common name and non-CA status off a leaf certificate", async () => {
    const facts = await parsePemCertificate(LEAF_PEM);
    expect(facts.commonName).toBe("lb-tls.leaf.fixture.test");
    expect(facts.subjectAltNames).toEqual([]);
    expect(facts.isCa).toBe(false);
    expect(facts.notBefore).toBeInstanceOf(Date);
    expect(facts.notAfter).toBeInstanceOf(Date);
    expect(facts.notBefore.getTime()).toBeLessThan(facts.notAfter.getTime());
  });

  it("reads every SAN, in order, off a certificate carrying several", async () => {
    const facts = await parsePemCertificate(SAN_ONLY_PEM);
    expect(facts.subjectAltNames).toEqual(["a.example.test", "b.example.test"]);
  });

  it("falls back to the first SAN when the subject has no CN", async () => {
    const facts = await parsePemCertificate(SAN_ONLY_PEM);
    expect(facts.commonName).toBe("a.example.test");
  });

  it("reads a CA certificate's basic constraints as isCa: true", async () => {
    const facts = await parsePemCertificate(CA_PEM);
    expect(facts.isCa).toBe(true);
  });

  // `isSelfSigned` is what the Certificates list's Issuer column, its facet,
  // the view dialog's Untrusted marker and the picker's meta line all read, so
  // it is asserted in BOTH directions against real certificates rather than
  // against a fixture that simply carries the flag. The positive case is
  // generated rather than pasted: a self-signed certificate is exactly what
  // `generateSelfSigned` produces, so the test also pins the two halves of the
  // feature to each other — issue one here, and this is what the list will say
  // about it.
  it("marks a generated self-signed certificate as self-signed", async () => {
    const { certificatePem } = await generateSelfSigned({
      keyType: "ec256",
      commonName: "shop-staging.internal",
      sans: [],
    });
    const facts = await parsePemCertificate(certificatePem);
    expect(facts.isSelfSigned).toBe(true);
  });

  it("does not mark a certificate issued by someone else as self-signed", async () => {
    const facts = await parsePemCertificate(ISSUED_PEM);
    expect(facts.issuer).not.toBe("");
    expect(facts.isSelfSigned).toBe(false);
  });
});

// The four realistic bad inputs an operator's paste can produce, each
// exercising a different raw failure mode inside `@peculiar/x509` — an empty
// buffer, an unrecognised format, a truncated ASN.1 structure, and (via the
// same "unrecognised format" path) corrupted base64. All four must surface
// OUR message, never the library's — see `pem.ts`'s `PemCertificateFormatError`.
describe("parsePemCertificate — unparseable input", () => {
  const OUR_MESSAGE = "This does not look like a PEM certificate.";

  it("reports our own message for an empty string, not the library's", async () => {
    await expect(parsePemCertificate("")).rejects.toThrow(PemCertificateFormatError);
    await expect(parsePemCertificate("")).rejects.toThrow(OUR_MESSAGE);
  });

  it("reports our own message for plain non-PEM text, not the library's internal parameter name", async () => {
    const err = await parsePemCertificate("this is not a certificate at all").catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(PemCertificateFormatError);
    expect((err as Error).message).toContain(OUR_MESSAGE);
    // The library's own failure for this input names an internal parameter
    // ("raw" argument) an operator has no way to act on — must never surface.
    expect((err as Error).message).not.toMatch(/raw.*argument/i);
  });

  it("reports our own message for a truncated PEM block", async () => {
    const truncated = "-----BEGIN CERTIFICATE-----\nMIIDHzCCAgeg\n-----END CERTIFICATE-----";
    const err = await parsePemCertificate(truncated).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PemCertificateFormatError);
    expect((err as Error).message).toContain(OUR_MESSAGE);
  });

  it("reports our own message for corrupted base64 inside otherwise-correct delimiters", async () => {
    const corrupted =
      "-----BEGIN CERTIFICATE-----\nnot-valid-base64-@@@@\n-----END CERTIFICATE-----";
    const err = await parsePemCertificate(corrupted).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PemCertificateFormatError);
    expect((err as Error).message).toContain(OUR_MESSAGE);
  });

  it("keeps the library's original error as cause, for developers only", async () => {
    const err = (await parsePemCertificate("garbage").catch((e: unknown) => e)) as Error;
    expect(err.cause).toBeInstanceOf(Error);
  });
});

// A REAL revocation list, generated by openssl against its own CA — not
// round-tripped through `@peculiar/x509`, so the discrimination tests below
// are not one library agreeing with itself:
//
//   openssl req -x509 -newkey rsa:2048 -keyout ca.key -out ca.pem -days 36500 \
//     -nodes -subj "/CN=lb-tls.crl-issuer.fixture.test" \
//     -addext "basicConstraints=critical,CA:TRUE"
//   touch index.txt && echo 1000 > crlnumber
//   openssl ca -config ca.cnf -gencrl -keyfile ca.key -cert ca.pem -out crl.pem
//     # ca.cnf: database=index.txt, crlnumber=crlnumber, default_crl_days=3650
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

describe("parsePemCrl", () => {
  it("reads the issuer and the update window off a real CRL", async () => {
    const facts = await parsePemCrl(CRL_PEM);
    expect(facts.issuer).toBe("CN=lb-tls.crl-issuer.fixture.test");
    expect(facts.thisUpdate.toISOString()).toBe("2026-08-27T22:22:36.000Z");
    expect(facts.nextUpdate?.toISOString()).toBe("2036-08-24T22:22:36.000Z");
  });

  it("reports our own message for something that is not a CRL at all", async () => {
    const err = await parsePemCrl("this is not a revocation list").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PemCrlFormatError);
    expect((err as Error).message).toContain("This does not look like a PEM revocation list.");
    expect((err as Error).cause).toBeInstanceOf(Error);
  });
});

// The whole "certificate first, CRL second" fallback in `use-certificates.ts`
// rests on these two rejections. If either parser ever started mis-reading the
// other's structure instead of throwing, a CA would be described as a
// revocation list or the reverse — silently, with no other test catching it.
describe("a certificate and a CRL are never confused for one another", () => {
  it("the certificate parser REJECTS a revocation list", async () => {
    await expect(parsePemCertificate(CRL_PEM)).rejects.toThrow(PemCertificateFormatError);
  });

  it("the CRL parser REJECTS a certificate", async () => {
    await expect(parsePemCrl(CA_PEM)).rejects.toThrow(PemCrlFormatError);
  });
});
