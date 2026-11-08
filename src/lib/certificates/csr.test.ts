/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import { generateCsr, parseCsrFacts } from "./csr";

describe("generateCsr", () => {
  it("produces a PKCS8 private key PEM and a PKCS10 CSR PEM for RSA 2048", async () => {
    const { privateKeyPem, csrPem } = await generateCsr({
      keyType: "rsa2048",
      commonName: "shop.example.com",
      sans: ["shop.example.com", "www.shop.example.com"],
    });

    expect(privateKeyPem).toMatch(/^-----BEGIN PRIVATE KEY-----\n/);
    expect(privateKeyPem).toMatch(/-----END PRIVATE KEY-----$/);
    expect(csrPem).toMatch(/^-----BEGIN CERTIFICATE REQUEST-----\r?\n/);
    expect(csrPem).toMatch(/-----END CERTIFICATE REQUEST-----\r?\n?$/);
  });

  it("round-trips the common name and SANs through parseCsrFacts", async () => {
    const { csrPem } = await generateCsr({
      keyType: "ec256",
      commonName: "api.example.com",
      sans: ["api.example.com", "api-2.example.com"],
    });

    const facts = await parseCsrFacts(csrPem);
    expect(facts.commonName).toBe("api.example.com");
    expect(facts.subjectAltNames).toEqual(["api.example.com", "api-2.example.com"]);
  });

  it("omits the SAN extension entirely when no SANs are given", async () => {
    const { csrPem } = await generateCsr({
      keyType: "rsa2048",
      commonName: "solo.example.com",
      sans: [],
    });

    const facts = await parseCsrFacts(csrPem);
    expect(facts.commonName).toBe("solo.example.com");
    expect(facts.subjectAltNames).toEqual([]);
  });

  it("generates RSA 4096 without throwing", async () => {
    const { privateKeyPem } = await generateCsr({
      keyType: "rsa4096",
      commonName: "big-key.example.com",
      sans: [],
    });
    expect(privateKeyPem).toContain("PRIVATE KEY");
  }, 20_000);
});
