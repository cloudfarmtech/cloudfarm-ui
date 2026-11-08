import { afterEach, describe, expect, it } from "vitest";
import {
  TOKEN_COOKIE,
  clearedTokenCookie,
  crossSiteRejection,
  isForeignInitiator,
  readToken,
  tokenCookie,
} from "./session-cookie";

function req(headers: Record<string, string>, url = "https://console.example/api/x"): Request {
  return new Request(url, { headers });
}

afterEach(() => {
  // Module-free state, but process-wide: a leaked opt-in would make every later
  // case trust headers it must not.
  delete process.env.TRUST_PROXY_HEADERS;
});

describe("readToken", () => {
  it("reads the token out of the cookie header", () => {
    expect(readToken(req({ cookie: `a=1; ${TOKEN_COOKIE}=gAAAAAB; b=2` }))).toBe("gAAAAAB");
  });

  it("returns null when the cookie is absent", () => {
    expect(readToken(req({ cookie: "session=jwt" }))).toBeNull();
  });

  it("returns null when there is no cookie header at all", () => {
    expect(readToken(req({}))).toBeNull();
  });

  it("does not confuse a cookie whose name merely ends with the token name", () => {
    expect(readToken(req({ cookie: `not.${TOKEN_COOKIE}=wrong` }))).toBeNull();
  });

  it("never reads the token from a client-supplied header", () => {
    expect(readToken(req({ "x-auth-token": "from-the-client" }))).toBeNull();
  });

  // RFC 6265 §4.1.1 permits a cookie-value wrapped in DQUOTE. Nothing here sets
  // one quoted, but stripping it is cheap.
  it("strips a DQUOTE-wrapped cookie-value", () => {
    expect(readToken(req({ cookie: `${TOKEN_COOKIE}="gAAAAAB"` }))).toBe("gAAAAAB");
  });
});

describe("tokenCookie", () => {
  it("is HttpOnly, SameSite=Strict and scoped to /api", () => {
    const c = tokenCookie("tok", req({}));
    expect(c).toContain("HttpOnly");
    expect(c).toContain("SameSite=Strict");
    expect(c).toContain("Path=/api");
  });

  it("is Secure over https", () => {
    expect(tokenCookie("tok", req({}, "https://console.example/api/x"))).toContain("Secure");
  });

  it("is NOT Secure over plain http, so the E2E dev server can store it", () => {
    expect(tokenCookie("tok", req({}, "http://localhost:3000/api/x"))).not.toContain("Secure");
  });

  // The header is forgeable by the very script this cookie is hidden from —
  // `hop-by-hop.ts` classifies it as CLIENT_SUPPLIED_IDENTITY for that reason —
  // so it is honoured only where the deployment declares a TLS-terminating
  // ingress in front of this server.
  it("ignores x-forwarded-proto by default, so page script cannot strip Secure", () => {
    const c = tokenCookie("tok", req({ "x-forwarded-proto": "http" }, "https://console.example/api/x"));
    expect(c).toContain("Secure");
  });

  // Next builds `req.url` from `x-forwarded-proto` itself, so a request over
  // real TLS carrying `x-forwarded-proto: http` reaches the handler as
  // `http://…`. Merely not reading the header therefore does not stop the
  // downgrade — an untrusted header must make the answer `Secure`, not make it
  // unknowable.
  it("keeps Secure when an untrusted x-forwarded-proto has already rewritten the URL scheme", () => {
    const c = tokenCookie("tok", req({ "x-forwarded-proto": "http" }, "http://console.example/api/x"));
    expect(c).toContain("Secure");
  });

  it("leaves the plain-http E2E server alone, which carries no forwarded header at all", () => {
    expect(tokenCookie("tok", req({}, "http://localhost:3000/api/x"))).not.toContain("Secure");
    expect(clearedTokenCookie(req({}, "http://localhost:3000/api/x"))).not.toContain("Secure");
  });

  it("trusts x-forwarded-proto ahead of the URL once TRUST_PROXY_HEADERS is set", () => {
    process.env.TRUST_PROXY_HEADERS = "1";
    const c = tokenCookie("tok", req({ "x-forwarded-proto": "https" }, "http://internal:3000/api/x"));
    expect(c).toContain("Secure");
  });

  it("carries Max-Age when one is given", () => {
    expect(tokenCookie("tok", req({}), 3600)).toContain("Max-Age=3600");
  });

  // A past `keystone_token_exp` (server clock skew, or an offset-less
  // timestamp `Date.parse` reads as server-local time) drives `secondsUntil`
  // negative. Clamping that to `Max-Age=0` would make the browser discard the
  // cookie the instant it arrives — login returns 200, the client navigates,
  // and every following call 401s with no token. A mint helper must never be
  // able to emit a deleting cookie; only `clearedTokenCookie` is allowed to do
  // that.
  it("omits Max-Age instead of emitting a self-deleting cookie when maxAgeSeconds is not positive", () => {
    expect(tokenCookie("tok", req({}), -1)).not.toContain("Max-Age");
    expect(tokenCookie("tok", req({}), 0)).not.toContain("Max-Age");
  });
});

describe("clearedTokenCookie", () => {
  it("expires the cookie on the same path it was set on", () => {
    const c = clearedTokenCookie(req({}));
    expect(c).toContain(`${TOKEN_COOKIE}=;`);
    expect(c).toContain("Max-Age=0");
    expect(c).toContain("Path=/api");
  });
});

describe("isForeignInitiator", () => {
  it("rejects a cross-site fetch", () => {
    expect(isForeignInitiator(req({ "sec-fetch-site": "cross-site" }))).toBe(true);
  });

  it("rejects a SAME-SITE fetch — the sibling subdomain SameSite=Strict allows", () => {
    // This is the case the whole check exists for. `Strict` does not block a
    // request from another subdomain of the same registrable domain, and the
    // cookie is host-only, so the browser attaches it anyway.
    expect(isForeignInitiator(req({ "sec-fetch-site": "same-site" }))).toBe(true);
  });

  it("allows same-origin, and a user-initiated request", () => {
    expect(isForeignInitiator(req({ "sec-fetch-site": "same-origin" }))).toBe(false);
    expect(isForeignInitiator(req({ "sec-fetch-site": "none" }))).toBe(false);
  });

  it("falls back to Origin when the browser sends no Sec-Fetch-Site", () => {
    const headers = { origin: "https://evil.example", host: "console.example" };
    expect(isForeignInitiator(req(headers, "https://console.example/api/x"))).toBe(true);
  });

  it("allows a matching Origin on that fallback path", () => {
    const headers = { origin: "https://console.example", host: "console.example" };
    expect(isForeignInitiator(req(headers, "https://console.example/api/x"))).toBe(false);
  });

  it("compares against x-forwarded-host once TRUST_PROXY_HEADERS is set, for a TLS-terminating ingress", () => {
    process.env.TRUST_PROXY_HEADERS = "1";
    const headers = {
      origin: "https://console.example",
      host: "internal:3000",
      "x-forwarded-host": "console.example",
      "x-forwarded-proto": "https",
    };
    expect(isForeignInitiator(req(headers, "http://internal:3000/api/x"))).toBe(false);
  });

  it("ignores a forged x-forwarded-host by default, so a foreign Origin cannot claim to match", () => {
    const headers = {
      origin: "https://evil.example",
      host: "console.example",
      "x-forwarded-host": "evil.example",
      "x-forwarded-proto": "https",
    };
    expect(isForeignInitiator(req(headers, "https://console.example/api/x"))).toBe(true);
  });

  it("allows a request with neither header — a non-browser client proves nothing", () => {
    expect(isForeignInitiator(req({}))).toBe(false);
  });
});

describe("crossSiteRejection", () => {
  it.each(["cross-site", "same-site"])("rejects a %s request with 403 and no detail", async (site) => {
    const res = crossSiteRejection(req({ "sec-fetch-site": site }));
    expect(res?.status).toBe(403);
    expect(await res?.text()).not.toContain("cross-site");
  });

  it("returns null for a same-origin request, so the caller proceeds", () => {
    expect(crossSiteRejection(req({ "sec-fetch-site": "same-origin" }))).toBeNull();
  });
});

describe("Secure, against how Next actually presents a request", () => {
  // Next mints x-forwarded-proto on every request before any handler runs
  // (base-server.js, `??=`), so a test that omits it is testing a request
  // shape the running server never produces. These send it the way Next does.
  it("is Secure on a plain-http request to a REAL hostname — fails closed", () => {
    const r = new Request("http://console.internal/api/x", {
      headers: { "x-forwarded-proto": "http" },
    });
    expect(tokenCookie("tok", r)).toContain("Secure");
  });

  it("is still not Secure on the plain-http dev origin, which browsers treat as secure", () => {
    const r = new Request("http://localhost:3000/api/x", {
      headers: { "x-forwarded-proto": "http" },
    });
    expect(tokenCookie("tok", r)).not.toContain("Secure");
  });

  it("ignores a forged x-forwarded-proto when the deployment has not opted in", () => {
    // Same-origin script cannot downgrade the cookie: Next's `??=` preserves a
    // client-supplied value, so this is the exact forgery, and it changes nothing.
    const r = new Request("https://console.example/api/x", {
      headers: { "x-forwarded-proto": "http" },
    });
    expect(tokenCookie("tok", r)).toContain("Secure");
  });

  it("clears on the same terms it mints, so the clearing cookie is storable too", () => {
    const local = new Request("http://localhost:3000/api/x", {
      headers: { "x-forwarded-proto": "http" },
    });
    expect(clearedTokenCookie(local)).not.toContain("Secure");
  });
});
