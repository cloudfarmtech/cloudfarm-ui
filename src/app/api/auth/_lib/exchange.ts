/**
 * exchange.ts — the one place a skyline auth call is buffered and its JSON
 * rewritten, so `keystone_token` never reaches a browser-readable body.
 *
 * WHY NOT `createSkylineProxy`: that proxy streams the upstream body straight
 * through untouched, which is correct for OpenStack/skyline reads where the
 * body is opaque to us. `/login`, `/profile` and `/switch_project/{id}` are the
 * opposite case — the body is skyline's own `Profile` JSON, it must be parsed,
 * and the token it carries must be moved into an HttpOnly cookie before the
 * response leaves this server. Streaming and JSON-rewriting are different
 * jobs; this module owns the second one and the streaming proxy must never
 * grow it — see `src/lib/server/skyline-proxy.ts`'s header.
 *
 * `/logout` does not go through here: it needs the token read back OUT of the
 * cookie to send upstream, not put into one, and it must clear the local
 * session even when the upstream call throws. See `../logout/route.ts`.
 */

import { buildDropSet, CLIENT_SUPPLIED_IDENTITY, PROXY_OWNED } from "@/lib/server/hop-by-hop";
import { BODILESS, relayResponseHeaders } from "@/lib/server/response-relay";
import { clearedTokenCookie, crossSiteRejection, tokenCookie } from "@/lib/server/session-cookie";
import { skylineApiUrl } from "@/lib/server/skyline-proxy";

function fault(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    // No explicit freshness on an auth response is heuristically cacheable by
    // an intermediary.
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * Seconds from now until `exp`, for `Max-Age`. Accepts what skyline is known
 * to send (an ISO-8601 timestamp) and, defensively, a numeric epoch — seconds
 * or milliseconds, told apart by magnitude, since nothing here can ask skyline
 * which one a given deployment uses.
 *
 * Returns `undefined` — "no Max-Age", i.e. a session cookie cleared when the
 * browser closes — when `exp` is missing or does not parse to a usable time.
 * A missing expiry is not a reason to refuse the token skyline just issued;
 * degrading to a session cookie is the same trade session-cookie.ts already
 * makes for `tokenCookie`'s own optional parameter, and it fails safe: the
 * worst case is a cookie that outlives the token by however long the tab
 * stays open, not a login that silently doesn't stick.
 */
function secondsUntil(exp: unknown): number | undefined {
  let ms: number;
  if (typeof exp === "number") {
    ms = Math.abs(exp) > 1e12 ? exp : exp * 1000;
  } else if (typeof exp === "string" && exp !== "") {
    ms = Date.parse(exp);
  } else {
    return undefined;
  }
  if (!Number.isFinite(ms)) return undefined;
  const seconds = Math.floor((ms - Date.now()) / 1000);
  return Number.isFinite(seconds) ? seconds : undefined;
}

/**
 * Forward `req` to `skylineApiUrl(upstreamPath)`, buffer the
 * response, and rewrite it so `keystone_token` never appears in the body:
 *
 *   - not ok, or not JSON → relayed as-is (still one `Set-Cookie` header per
 *     upstream cookie), no token cookie set.
 *   - JSON with no `keystone_token` (skyline changed, or an endpoint that
 *     never carried one) → body is passed through unchanged, no token cookie
 *     set. There is nothing to strip and nothing to base a cookie on, so
 *     inventing one would be worse than doing nothing.
 *   - JSON with `keystone_token` → the field is deleted from the body and
 *     re-appears as an HttpOnly cookie via `tokenCookie`, `Max-Age` derived
 *     from `keystone_token_exp` (see `secondsUntil`). `keystone_token_exp`
 *     itself is left in the body — the client still needs it to schedule
 *     renewal (`src/lib/session-renewal.ts`); only the secret moves.
 */
export async function exchange(req: Request, upstreamPath: string, init: RequestInit = {}): Promise<Response> {
  const rejected = crossSiteRejection(req);
  if (rejected) return rejected;

  const headers = new Headers();
  const drop = buildDropSet(req.headers, [...PROXY_OWNED, ...CLIENT_SUPPLIED_IDENTITY, "x-auth-token"]);
  req.headers.forEach((value, name) => {
    if (drop.has(name.toLowerCase())) return;
    headers.set(name, value);
  });

  const method = init.method ?? req.method;
  const hasBody = method !== "GET" && method !== "HEAD";
  const body = hasBody ? (init.body ?? (await req.text())) : undefined;

  let upstream: Response;
  try {
    // `skylineApiUrl`, not `${skylineHost()}/api/v1…`: the skyline API answers
    // only under the Apache proxy prefix, so the plain spelling 404s and nobody
    // can sign in. See `skylineApiTarget` in skyline-proxy.ts.
    upstream = await fetch(skylineApiUrl(upstreamPath), {
      ...init,
      method,
      headers,
      body,
      redirect: "manual",
      cache: "no-store",
      signal: req.signal,
    });
  } catch (error) {
    if (req.signal.aborted) return fault("The request was cancelled.", 499);
    const detail = error instanceof Error ? error.message : String(error);
    return fault(`Couldn’t reach the OpenStack backend: ${detail}`, 502);
  }

  // Shared with the streaming proxy mounts — see @/lib/server/response-relay.
  // Only the BODY differs between the two, and that difference is this module's
  // whole reason to exist.
  const responseHeaders = relayResponseHeaders(upstream);
  // A `Set-Cookie`-bearing 200 with no explicit freshness is heuristically
  // cacheable by an intermediary; `dynamic = "force-dynamic"` only governs
  // Next's own cache, not one in front of it.
  responseHeaders.set("cache-control", "no-store");
  // A 401 means whatever credential the caller held is no longer good. Leaving
  // a previous token cookie in place until its `Max-Age` would keep a live
  // credential around after the UI has already dropped its session.
  if (upstream.status === 401) {
    responseHeaders.append("set-cookie", clearedTokenCookie(req));
  }

  const text = await upstream.text();

  // Gated on whether the body actually parses as a JSON object, not on the
  // declared `Content-Type` NOR on `upstream.ok`. Skyline is an external service
  // this repo does not own, so a declared type is not trusted as proof of
  // shape: a mislabelled 200 — `text/plain`, a missing header,
  // `application/problem+json` — must still have its token stripped, and so must
  // a 4xx/5xx: a token echoed in an error body would otherwise reach the browser
  // verbatim. Only a body that fails to parse as JSON at all is relayed as-is.
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = undefined;
  }

  const isRewritable = typeof payload === "object" && payload !== null;
  if (!isRewritable) {
    return new Response(BODILESS.has(upstream.status) ? null : text, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  }

  const rewritten = payload as Record<string, unknown>;
  const token = rewritten.keystone_token;
  // Delete the key whenever it is present, whatever its shape. A
  // `typeof token === "string"` guard would decide "was the field present" and
  // "should a cookie be minted" in one check, so an object-valued
  // `keystone_token` — a shape nobody predicted — would fail the typeof and
  // ship to the browser verbatim. Minting stays gated on the string shape;
  // deleting does not.
  if (Object.prototype.hasOwnProperty.call(rewritten, "keystone_token")) {
    delete rewritten.keystone_token;
  }
  // Gated on `upstream.ok` too, not just the string shape: the rewrite runs on
  // a non-2xx body so its token still gets stripped, but minting stays 2xx-only.
  // Minting from a failed response would append a live `cloudfarm.token=…`
  // cookie right after the 401 branch above already appended a clearing one —
  // same name, same path, and the browser keeps whichever `Set-Cookie` it saw
  // last — silently reviving the credential the 401 branch exists to drop.
  const mintable = upstream.ok && typeof token === "string" && token !== "";

  const serialized = JSON.stringify(rewritten);

  // Closing invariant: whatever shape the field had, if the token VALUE is still
  // present anywhere in the body about to ship — echoed under a second key by a
  // response shape nobody predicted — refuse to send it. A response that cannot
  // be proven clean is not sent.
  //
  // Deliberately NOT gated on `mintable`. A non-ok body mints no cookie, but it
  // is exactly as readable to script as a 200, so it gets the same scrutiny.
  //
  // Two matches, because one is not enough. The quoted form catches the token as
  // any JSON string VALUE, at any depth. The raw form also catches it embedded in
  // a longer string — `{"detail":"token gAAA… has expired"}` — which the quoted
  // form misses entirely. The raw form is applied only above a length floor: a
  // short value collides with ordinary key text (`"tok"` is a substring of
  // `"keystone_token_exp"`), and a real Keystone token is two orders of magnitude
  // longer than the floor, so nothing real is exempted by it.
  const RAW_SCAN_MIN_LENGTH = 24;
  if (typeof token === "string" && token !== "") {
    const leaked =
      serialized.includes(JSON.stringify(token)) ||
      (token.length >= RAW_SCAN_MIN_LENGTH && serialized.includes(token));
    if (leaked) return fault("Couldn’t complete sign-in safely.", 502);
  }

  if (mintable) {
    responseHeaders.append("set-cookie", tokenCookie(token, req, secondsUntil(rewritten.keystone_token_exp)));
  }

  responseHeaders.set("content-type", "application/json; charset=utf-8");
  return new Response(serialized, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}
