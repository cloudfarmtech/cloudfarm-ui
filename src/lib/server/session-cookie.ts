/**
 * session-cookie.ts — the ONE place the Keystone token crosses the server
 * boundary.
 *
 * The token lives in an `HttpOnly` cookie that no script can read. Route
 * handlers read it here and set `X-Auth-Token` on the upstream call; the
 * browser never sees the value and never sends it as a header.
 *
 * Because the credential is ambient — the browser attaches it to any
 * request the cookie's scope covers — the proxy becomes a confused deputy
 * unless cross-site requests are refused. `SameSite=Strict` is the primary
 * defence against a cross-site caller; the `Sec-Fetch-Site`/`Origin` check below
 * is what covers the sibling subdomain `Strict` still allows.
 * `src/proxy.ts`'s matcher excludes `api`, so this cannot live in middleware.
 */

/** Cookie name. Not `__Host-` prefixed: that prefix mandates `Secure`, and the
 * E2E dev server is plain http. `Path=/api` is deliberate — no document route
 * needs the token, so it is never attached to a navigation. */
export const TOKEN_COOKIE = "cloudfarm.token";

const PATH = "/api";

/**
 * Whether the server sits behind a proxy that TERMINATES TLS and mints the
 * `X-Forwarded-*` headers itself.
 *
 * Off by default, and that default is the point. `hop-by-hop.ts` puts
 * `x-forwarded-proto` and `x-forwarded-host` in `CLIENT_SUPPLIED_IDENTITY` —
 * "a trusted proxy MINTS them; it never relays a value the client chose" — and
 * `x-auth-token` is in that set on exactly that reasoning. A helper that read
 * those same headers off the inbound request would contradict it: same-origin
 * script sending `x-forwarded-proto: http` would get the refreshed cookie
 * minted without `Secure`.
 *
 * Trust has to be a deployment fact, because nothing in the request can
 * establish it. Set `TRUST_PROXY_HEADERS=1` where an ingress terminates TLS in
 * front of this server AND strips what the client sent.
 *
 * Note what this CANNOT be used for: reading the scheme off the request when
 * the flag is off. Next mints `x-forwarded-proto` itself on every request
 * before any handler runs — `base-server.js:611`,
 * `req.headers['x-forwarded-proto'] ??= isHttps ? 'https' : 'http'` — so the
 * header is never absent and "no header means no proxy" is false in this
 * runtime. See `isSecureRequest`.
 */
function trustProxyHeaders(): boolean {
  return process.env.TRUST_PROXY_HEADERS === "1";
}

/** The first value of a comma-joined forwarded header, if it may be trusted. */
function forwarded(req: Request, name: string): string | null {
  if (!trustProxyHeaders()) return null;
  const value = req.headers.get(name);
  if (!value) return null;
  const first = value.split(",")[0].trim();
  return first === "" ? null : first;
}

function urlIsSecure(req: Request): boolean {
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Hostnames a browser treats as a secure context over plain http, so a cookie
 * minted `Secure` is still stored there. Everything else is a real origin.
 */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * `Secure` unless this is local development over plain http.
 *
 * The obvious implementation — believe the request's own scheme — is wrong
 * behind a TLS-terminating ingress, where Node genuinely sees http and would
 * mint a session credential without `Secure`. Reading `x-forwarded-proto` when
 * the flag is off is wrong too: Next mints that header unconditionally, so it
 * is never absent, and Next also builds `req.url` from it — a request over real
 * TLS carrying `x-forwarded-proto: http` arrives as `http://…`. When the
 * deployment has not opted in, the scheme cannot be proven either way, and the
 * safe answer for a credential cookie is `Secure`: forging the header then
 * costs the attacker the downgrade instead of buying it.
 *
 * So the posture is: `Secure` by default, everywhere, and the only exception is
 * an origin a browser already treats as secure without TLS. A plain-http
 * deployment on a real hostname therefore gets a cookie the browser refuses,
 * and the operator sees a broken sign-in rather than a session credential
 * travelling in clear — this fails closed on purpose.
 */
function isSecureRequest(req: Request): boolean {
  if (trustProxyHeaders()) {
    const proto = forwarded(req, "x-forwarded-proto");
    if (proto) return proto.toLowerCase() === "https";
  }
  if (urlIsSecure(req)) return true;
  try {
    return !LOCAL_HOSTS.has(new URL(req.url).hostname.toLowerCase());
  } catch {
    return true;
  }
}

export function readToken(req: Request): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== TOKEN_COOKIE) continue;
    const value = part.slice(eq + 1).trim();
    if (value === "") return null;
    // RFC 6265 §4.1.1 permits a cookie-value wrapped in DQUOTE. Nothing here
    // sets one quoted, but strip it if it arrives.
    return value.length >= 2 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
  }
  return null;
}

export function tokenCookie(token: string, req: Request, maxAgeSeconds?: number): string {
  const parts = [
    `${TOKEN_COOKIE}=${token}`,
    `Path=${PATH}`,
    "HttpOnly",
    "SameSite=Strict",
  ];
  if (isSecureRequest(req)) parts.push("Secure");
  // A mint helper must never be able to emit a deleting cookie — that is
  // `clearedTokenCookie`'s job alone. `maxAgeSeconds` goes negative whenever
  // `keystone_token_exp` is already past (server clock skew ahead of
  // Keystone's, or an offset-less timestamp `Date.parse` reads as
  // server-local time); clamping that to `Max-Age=0` would make the
  // browser discard the cookie the instant it arrived — a silent,
  // maximally misleading failure: login returns 200, the client navigates,
  // and every following call has no token. `<= 0` degrades to the session
  // cookie this helper already falls back to for a missing value, instead.
  if (maxAgeSeconds !== undefined && Number.isFinite(maxAgeSeconds) && maxAgeSeconds > 0) {
    parts.push(`Max-Age=${Math.floor(maxAgeSeconds)}`);
  }
  return parts.join("; ");
}

export function clearedTokenCookie(req: Request): string {
  const parts = [`${TOKEN_COOKIE}=`, `Path=${PATH}`, "HttpOnly", "SameSite=Strict", "Max-Age=0"];
  if (isSecureRequest(req)) parts.push("Secure");
  return parts.join("; ");
}

/**
 * A request is FOREIGN unless the browser says it came from this exact origin.
 *
 * The subtle case, and the only one that earns this function its keep:
 * `SameSite=Strict` already blocks `cross-site`, so rejecting only that would
 * add nothing it does not already do. What `Strict` does NOT block is
 * `same-site` — a sibling subdomain of the same registrable domain. The cookie
 * is host-only (no `Domain` attribute), so the browser still attaches it when
 * `https://anything-else.example.com` calls this origin, and CORS does not
 * help: the attacker never needs to READ the response of a DELETE. So
 * `same-site` is rejected too, and only `same-origin` and `none` (a user
 * typing the URL or following a bookmark) proceed.
 *
 * `Sec-Fetch-Site` is set by the browser and page script cannot forge it. Its
 * ABSENCE proves nothing — a non-browser client omits it — so absence falls
 * through to the `Origin` check, which covers browsers too old to send it.
 */
const TRUSTED_FETCH_SITES = new Set(["same-origin", "none"]);

function ownOrigin(req: Request): string | null {
  // Same trust rule as `isSecureRequest`: a forwarded host is honoured only
  // where the deployment says an ingress mints it. Otherwise this is the `Host`
  // the request actually carried, which is what the browser compared its
  // `Origin` against anyway.
  const host = forwarded(req, "x-forwarded-host") ?? req.headers.get("host");
  if (!host) return null;
  const proto = forwarded(req, "x-forwarded-proto") ?? (isSecureRequest(req) ? "https" : "http");
  return `${proto.toLowerCase()}://${host.split(",")[0].trim()}`;
}

export function isForeignInitiator(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site) return !TRUSTED_FETCH_SITES.has(site);

  // No Sec-Fetch-Site. A cross-origin fetch still carries Origin, and a
  // same-origin one from an older browser may too — compare rather than guess.
  const origin = req.headers.get("origin");
  if (!origin) return false;
  const own = ownOrigin(req);
  return own === null ? false : origin !== own;
}

export function crossSiteRejection(req: Request): Response | null {
  if (!isForeignInitiator(req)) return null;
  // No detail: the response must not tell a prober which check refused it.
  return new Response("Forbidden", {
    status: 403,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}
