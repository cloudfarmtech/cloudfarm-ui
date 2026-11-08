/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { buildCsp, proxy, config } from "./proxy";

describe("buildCsp", () => {
  it("binds script-src to the nonce and strict-dynamic", () => {
    const csp = buildCsp("abc123", false);
    expect(csp).toContain("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
  });

  it("does not allow unsafe-eval in production", () => {
    expect(buildCsp("abc123", false)).not.toContain("unsafe-eval");
  });

  it("allows unsafe-eval in development, which React needs for its error stacks", () => {
    expect(buildCsp("abc123", true)).toContain("'unsafe-eval'");
  });

  it("keeps every nonce-free directive from the baseline", () => {
    const csp = buildCsp("abc123", false);
    for (const directive of ["object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'"]) {
      expect(csp).toContain(directive);
    }
  });

  it("is a single line with no double spaces", () => {
    const csp = buildCsp("abc123", false);
    expect(csp).not.toContain("\n");
    expect(csp).not.toMatch(/\s{2,}/);
  });

  // The outage NONCE_FREE_CSP's own comment describes: `default-src 'self'` is
  // only safe alongside an explicit script-src AND style-src, because those are
  // what `default-src` falls back to when either is missing. Losing either one
  // here would silently enforce an unnonced, hydration-breaking script-src or
  // style-src — see security-headers.ts and security-headers.test.ts.
  it("never carries default-src without an explicit script-src and style-src", () => {
    const csp = buildCsp("abc123", false);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self' 'nonce-abc123'");
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
  });

  // Styles are deliberately unrestricted, and the shape of that is load-bearing.
  // `sonner` writes its stylesheet with no nonce and offers no way to give it
  // one, so `'unsafe-inline'` is the only value that lets a toast render; and
  // per CSP3 a nonce in the SAME directive makes `'unsafe-inline'` inert, so
  // adding one back — the obvious-looking "hardening" — would silently restore
  // exactly the breakage. `style-src 'self' 'nonce-…' 'unsafe-inline'` reports
  // the same violations as nonce-only, Chrome saying "'unsafe-inline' is ignored
  // if either a hash or nonce value is present in the source list".
  it("leaves style-src unrestricted, with no nonce that would disable unsafe-inline", () => {
    for (const isDev of [true, false]) {
      const styleSrc = /style-src[^;]*/.exec(buildCsp("abc123", isDev))?.[0] ?? "";
      expect(styleSrc).toContain("'unsafe-inline'");
      expect(styleSrc).not.toContain("nonce-");
    }
  });

  // The counterpart, and the one line that must never move: script-src is the
  // whole point of this policy. It is what keeps an XSS from running attacker
  // script with the operator's session. 'unsafe-inline' here would give away
  // exactly what the nonce buys.
  it("never allows unsafe-inline in script-src, in any environment", () => {
    for (const isDev of [true, false]) {
      const scriptSrc = /script-src[^;]*/.exec(buildCsp("abc123", isDev))?.[0] ?? "";
      expect(scriptSrc).toContain("'nonce-abc123'");
      expect(scriptSrc).not.toContain("'unsafe-inline'");
    }
  });
});

describe("proxy", () => {
  function run(): Response {
    return proxy(new NextRequest(new Request("http://ui.example/servers")));
  }

  // Report-Only blocks nothing, so this is the assertion that separates a
  // policy from a decoration. It discriminates in both directions: the
  // enforcing header must carry the nonce-bearing script-src, and the
  // Report-Only header must be absent — flipping REPORT_ONLY to `true` fails
  // both halves.
  it("enforces the policy, rather than only reporting it", () => {
    const res = run();
    const enforced = res.headers.get("content-security-policy") ?? "";
    expect(enforced).toContain("nonce-");
    expect(enforced).toContain("default-src 'self'");
    expect(enforced).toContain("script-src 'self' 'nonce-");
    expect(enforced).toContain("style-src 'self' 'unsafe-inline'");
    expect(res.headers.get("content-security-policy-report-only")).toBeNull();
  });

  it("mints a different nonce for every request", () => {
    const first = run().headers.get("content-security-policy") ?? "";
    const second = run().headers.get("content-security-policy") ?? "";
    expect(first).not.toBe(second);
  });

  it("exposes the minted nonce on both header transports Next offers", () => {
    const res = run();
    const policy = res.headers.get("content-security-policy") ?? "";
    const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];
    expect(nonce).toBeTruthy();

    // x-nonce travels on both of Next's header transports, and NEITHER is what
    // the renderer reads — it derives the nonce from the CSP header instead (see
    // the request-side test below). Next never reads x-nonce; the string appears
    // nowhere in next/dist. It is an opt-in convenience for application code, and
    // nothing in src/ reads it either. These assertions exist so that stays
    // a deliberate choice rather than something an edit drops silently.
    //
    //   x-middleware-request-x-nonce — NextResponse.next({ request: { headers } })
    //     does not forward request headers as plain response headers; it encodes
    //     them under this prefix, and names them in x-middleware-override-headers.
    //   x-nonce — a plain response header, never copied onto the request.
    expect(res.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
    expect(res.headers.get("x-middleware-override-headers")?.split(",")).toContain("x-nonce");

    expect(res.headers.get("x-nonce")).toBe(nonce);
  });

  it("puts the policy on the request too, which is how the renderer gets the nonce", () => {
    const res = run();
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("nonce-");

    // THIS is the load-bearing transport. app-render.js reads
    // `content-security-policy` off req.headers and derives the nonce from it
    // with getScriptNonceFromHeader; resolve-routes.js copies only the keys
    // named in x-middleware-override-headers. Drop the request-side set() in
    // proxy.ts and the renderer emits un-nonced <script> tags while the response
    // still carries an enforcing script-src — and because 'strict-dynamic'
    // makes 'self' inert, every page white-screens. No other assertion in this
    // file notices, and neither `verify` nor `verify:merge` runs Playwright.
    expect(res.headers.get("x-middleware-override-headers")?.split(",")).toContain(
      "content-security-policy",
    );
    expect(res.headers.get("x-middleware-request-content-security-policy")).toBe(csp);
  });
});

describe("matcher", () => {
  // Next compiles this through getMiddlewareMatchers, which wraps the source in
  // an optional /_next/data prefix, an optional .rsc/.json/.segments suffix and a
  // trailing [/#?]? — so a plain RegExp is NOT structurally what Next builds.
  // It agrees on every path asserted below, including case, which is what this
  // table needs.
  const entry = config.matcher[0];
  const re = new RegExp(`^${entry.source}$`);

  it.each([
    ["/", true],
    ["/login", true],
    ["/servers/1a2b3c", true],
    ["/api/health", false],
    ["/_next/static/chunks/main.js", false],
    ["/_next/image", false],
    ["/favicon.ico", false],
  ])("%s runs the proxy: %s", (path, expected) => {
    expect(re.test(path)).toBe(expected);
  });

  // Asserted whole, not by key: changing `type` from "header" to "cookie" would
  // disable the skip outright — matchHas would then look for a cookie
  // literally named `next-router-prefetch`, which is never sent. A key-only
  // assertion would still pass with that corruption undetected.
  //
  // ONE entry, and the absent one is the point. Next's own CSP example
  // (node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md)
  // also skips `purpose: prefetch`, which a browser sends for a
  // `<link rel="prefetch">` of a DOCUMENT. That response is stored in the HTTP
  // cache and replayed as the next navigation, and a skipped request is served
  // next.config.ts's BASELINE_HEADERS — a CSP with no `script-src` and no
  // `default-src`, which restricts no script and reports nothing. Re-adding the
  // entry to match Next's example verbatim reopens that hole silently, so this
  // test fails on it.
  //
  // `next-router-prefetch` stays: Next sends it only alongside `RSC: 1`, so the
  // response is flight data consumed inside an already-nonced document.
  it("skips only the RSC prefetch, never a document prefetch", () => {
    expect(entry.missing).toEqual([{ type: "header", key: "next-router-prefetch" }]);
  });
});
