/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { BASELINE_HEADERS, NONCE_FREE_CSP } from "./security-headers";

function value(key: string): string | undefined {
  return BASELINE_HEADERS.find((h) => h.key.toLowerCase() === key)?.value;
}

describe("BASELINE_HEADERS", () => {
  it("refuses framing, which is what makes a destructive action clickjackable", () => {
    expect(value("x-frame-options")).toBe("DENY");
    expect(NONCE_FREE_CSP).toContain("frame-ancestors 'none'");
  });

  it("stops content-type sniffing", () => {
    expect(value("x-content-type-options")).toBe("nosniff");
  });

  it("sends no referrer, so a resource id never leaves in a Referer", () => {
    expect(value("referrer-policy")).toBe("no-referrer");
  });

  it("pins HTTPS for a year, but not the whole subdomain tree", () => {
    // No includeSubDomains: this app has no visibility into what else lives
    // under a customer's domain, and the commitment is irreversible once a
    // browser has cached it. That subtree-wide decision belongs to the
    // per-deployment ingress, not to an artifact shipped to many clouds.
    const hsts = value("strict-transport-security") ?? "";
    expect(hsts).toContain("max-age=31536000");
    expect(hsts).not.toContain("includeSubDomains");
  });

  it("turns off the powerful features an admin console never uses", () => {
    const permissions = value("permissions-policy") ?? "";
    for (const feature of ["camera", "microphone", "geolocation", "payment"]) {
      expect(permissions).toContain(`${feature}=()`);
    }
  });

  it("declares no header twice", () => {
    const keys = BASELINE_HEADERS.map((h) => h.key.toLowerCase());
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("NONCE_FREE_CSP", () => {
  it("carries only directives that need no nonce", () => {
    // If script-src or style-src appear here they would have to be either
    // nonce-bearing (impossible without a request) or 'unsafe-inline' (useless).
    expect(NONCE_FREE_CSP).not.toContain("script-src");
    expect(NONCE_FREE_CSP).not.toContain("style-src");
  });

  it("closes the directives an XSS payload reaches for", () => {
    expect(NONCE_FREE_CSP).toContain("object-src 'none'");
    expect(NONCE_FREE_CSP).toContain("base-uri 'self'");
    expect(NONCE_FREE_CSP).toContain("form-action 'self'");
  });

  it("is a single line, as a header value must be", () => {
    expect(NONCE_FREE_CSP).not.toContain("\n");
    expect(NONCE_FREE_CSP).not.toMatch(/\s{2,}/);
  });

  it("never carries default-src, which would silently enforce a nonce-free script-src", () => {
    // default-src is the fallback for script-src and style-src when neither is
    // declared. Since neither is declared here, `default-src 'self'` would
    // implicitly become `script-src 'self'` with no 'unsafe-inline' and no
    // nonce — which blocks Next's own inline hydration <script> (the RSC
    // flight payload) and inline <style> on every page.
    //
    // src/proxy.ts's buildCsp does carry default-src 'self', but only paired
    // with the explicit script-src and style-src it would otherwise fall back
    // to (see buildCsp's own invariant test: script-src nonce-bearing, style-src
    // 'unsafe-inline'). This static, nonce-free policy can never carry that
    // pairing, so default-src belongs only in the one place that can mint a
    // nonce per request.
    expect(NONCE_FREE_CSP).not.toContain("default-src");
  });
});
