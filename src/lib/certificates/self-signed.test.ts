/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import { generateSelfSigned } from "./csr";

/** Parse a generated certificate PEM back into an `X509Certificate` so tests
 *  assert what the bytes actually say, not what the code that produced them
 *  intended. Mirrors the lazy-load shape `csr.ts` uses. */
async function parseCertificate(certificatePem: string) {
  await import("reflect-metadata");
  const x509 = await import("@peculiar/x509");
  return new x509.X509Certificate(certificatePem);
}

async function dnsNames(cert: Awaited<ReturnType<typeof parseCertificate>>): Promise<string[]> {
  const x509 = await import("@peculiar/x509");
  const ext = cert.getExtension(x509.SubjectAlternativeNameExtension);
  return ext ? ext.names.items.filter((n) => n.type === "dns").map((n) => n.value) : [];
}

describe("generateSelfSigned", () => {
  it("produces a PKCS8 private key PEM and a certificate PEM for RSA 2048", async () => {
    const { privateKeyPem, certificatePem } = await generateSelfSigned({
      keyType: "rsa2048",
      commonName: "shop.example.com",
      sans: ["www.shop.example.com"],
    });

    expect(privateKeyPem).toMatch(/^-----BEGIN PRIVATE KEY-----\n/);
    expect(privateKeyPem).toMatch(/-----END PRIVATE KEY-----$/);
    expect(certificatePem).toMatch(/^-----BEGIN CERTIFICATE-----\r?\n/);
    expect(certificatePem).toMatch(/-----END CERTIFICATE-----\r?\n?$/);
  });

  it("carries the common name in the SAN list alongside caller-supplied SANs (RSA)", async () => {
    const { certificatePem } = await generateSelfSigned({
      keyType: "rsa2048",
      commonName: "shop.example.com",
      sans: ["www.shop.example.com", "api.shop.example.com"],
    });

    const cert = await parseCertificate(certificatePem);
    const names = await dnsNames(cert);
    expect(names).toContain("shop.example.com");
    expect(names).toEqual(
      expect.arrayContaining(["shop.example.com", "www.shop.example.com", "api.shop.example.com"]),
    );
  });

  it("still carries the common name as a SAN when the caller passes none (EC)", async () => {
    const { certificatePem } = await generateSelfSigned({
      keyType: "ec256",
      commonName: "solo.example.com",
      sans: [],
    });

    const cert = await parseCertificate(certificatePem);
    const names = await dnsNames(cert);
    expect(names).toEqual(["solo.example.com"]);
  });

  it("marks basic constraints as NOT a certificate authority (RSA)", async () => {
    const { certificatePem } = await generateSelfSigned({
      keyType: "rsa2048",
      commonName: "not-a-ca.example.com",
      sans: [],
    });

    const x509 = await import("@peculiar/x509");
    const cert = await parseCertificate(certificatePem);
    const bc = cert.getExtension(x509.BasicConstraintsExtension);
    expect(bc).not.toBeNull();
    expect(bc?.ca).toBe(false);
  });

  it("declares extended key usage: server authentication (EC)", async () => {
    const { certificatePem } = await generateSelfSigned({
      keyType: "ec256",
      commonName: "server-auth.example.com",
      sans: [],
    });

    const x509 = await import("@peculiar/x509");
    const cert = await parseCertificate(certificatePem);
    const eku = cert.getExtension(x509.ExtendedKeyUsageExtension);
    expect(eku).not.toBeNull();
    expect(eku?.usages).toContain(x509.ExtendedKeyUsage.serverAuth);
  });

  // An RSA server key is enciphered TO in the older handshakes; an ECDSA key
  // only ever signs. Asserted per algorithm because a single shared assertion
  // would let an untrue flag on one algorithm pass.
  it("claims key encipherment for an RSA key and not for an EC one", async () => {
    const x509 = await import("@peculiar/x509");
    const usages = async (keyType: "rsa2048" | "ec256") => {
      const { certificatePem } = await generateSelfSigned({
        keyType,
        commonName: "usage.example.com",
        sans: [],
      });
      const cert = await parseCertificate(certificatePem);
      return cert.getExtension(x509.KeyUsagesExtension)?.usages ?? 0;
    };

    const rsa = await usages("rsa2048");
    expect(rsa & x509.KeyUsageFlags.digitalSignature).toBeTruthy();
    expect(rsa & x509.KeyUsageFlags.keyEncipherment).toBeTruthy();

    const ec = await usages("ec256");
    expect(ec & x509.KeyUsageFlags.digitalSignature).toBeTruthy();
    expect(ec & x509.KeyUsageFlags.keyEncipherment).toBeFalsy();
  });

  it("is valid for exactly one year and is its own issuer (RSA)", async () => {
    const before = new Date();
    const { certificatePem } = await generateSelfSigned({
      keyType: "rsa2048",
      commonName: "one-year.example.com",
      sans: [],
    });
    const after = new Date();

    const cert = await parseCertificate(certificatePem);
    expect(cert.issuer).toBe(cert.subject);

    const oneYearFromNotBefore = new Date(cert.notBefore);
    oneYearFromNotBefore.setFullYear(oneYearFromNotBefore.getFullYear() + 1);
    expect(cert.notAfter.getTime()).toBe(oneYearFromNotBefore.getTime());

    // notBefore should land in the window this test ran in.
    expect(cert.notBefore.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);
    expect(cert.notBefore.getTime()).toBeLessThanOrEqual(after.getTime() + 1000);
  });

  it("carries a serial number (EC)", async () => {
    const { certificatePem } = await generateSelfSigned({
      keyType: "ec256",
      commonName: "serial.example.com",
      sans: [],
    });

    const cert = await parseCertificate(certificatePem);
    expect(cert.serialNumber).toMatch(/^[0-9a-f]+$/i);
    expect(cert.serialNumber.length).toBeGreaterThan(0);
  });
});
