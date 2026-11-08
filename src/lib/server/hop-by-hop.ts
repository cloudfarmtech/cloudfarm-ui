/**
 * hop-by-hop.ts — which headers a proxy must not pass on.
 *
 * RFC 9110 §7.6.1 has two parts: an intermediary removes the fixed
 * connection-specific fields, and it removes every field name listed in the
 * request's own `Connection` header. The second part is the whole point of that
 * header — it is how a hop declares "these are between you and me". A static Set
 * cannot express it, because the names are chosen by the peer at request time:
 * with only the fixed list, `Connection: x-test-hop` would reach the upstream
 * with `x-test-hop` intact.
 *
 * https://www.rfc-editor.org/rfc/rfc9110.html#section-7.6.1
 */

/** Connection-specific fields that are dropped on every hop, always. */
export const HOP_BY_HOP_FIXED: ReadonlySet<string> = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/**
 * Forwarded-identity headers. These describe who the client is and how it
 * reached us — a trusted proxy MINTS them; it never relays a value the client
 * chose. Accepting them lets any caller dictate the address, host and scheme
 * that anything downstream (logging, rate limiting, an ACL) reads back.
 *
 * `x-auth-token` belongs here for the same reason: it is an identity claim,
 * and only the server may mint it — from the HttpOnly session cookie
 * (`src/lib/server/session-cookie.ts`), never from a header the client sent.
 * A mount that forwards the client's own `x-auth-token` lets any script that
 * can reach the mount impersonate whoever the cookie says it minted for.
 */
export const CLIENT_SUPPLIED_IDENTITY: ReadonlySet<string> = new Set([
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "x-real-ip",
  "x-auth-token",
]);

/**
 * Response headers that can carry a credential, dropped on every leg that
 * returns an upstream response to the browser.
 *
 * Same-origin script can read any response header, so a token riding one is
 * exactly as readable as one in the body — and the body is already rewritten
 * for this (`src/app/api/auth/_lib/exchange.ts`). The concrete path this closes
 * on the proxy mounts: script calls
 * `POST /api/openstack/<region>/keystone/v3/auth/tokens`, Keystone answers with
 * the new token in `X-Subject-Token`, and relaying it hands page script a raw
 * Keystone token through `res.headers.get("x-subject-token")`.
 *
 * Dropped unconditionally rather than assumed absent: what an upstream returns
 * is not this repo's to verify.
 */
export const TOKEN_BEARING_RESPONSE: readonly string[] = ["x-subject-token", "x-auth-token", "authorization"];

/**
 * Names a proxy hop owns on top of the RFC 9110 §7.6.1 set above.
 *
 * `host` is dropped so fetch sets the upstream's own.
 * `content-length` is set per hop by fetch; relaying the browser's would claim
 * an encoding the body no longer has once undici has decoded it. That applies
 * on both legs: the request's declared length is the browser's, not what fetch
 * will actually send, and the upstream's declared length is pre-decompression —
 * undici keeps `content-length` in `response.headers` even after it has
 * transparently decoded the body, so relaying it downstream would claim an
 * encoding the body no longer has.
 *
 * Here rather than beside either proxy because both legs of both the skyline
 * mounts (`skyline-proxy.ts`, `response-relay.ts`) and the auth exchange
 * (`exchange.ts`) drop it, so one definition serves all of them.
 *
 * The two `node:http` hops — `src/app/api/s3/proxy.ts` and
 * `src/app/api/image-data/upload-proxy.ts` — do the opposite on purpose and
 * are not this constant's business: `node:http` decodes nothing, so a
 * declared length is still true of the bytes actually crossing those hops.
 * Both keep `content-length` on the REQUEST leg. `s3/proxy.ts` also keeps it
 * on the response leg, along with `content-encoding` for the same reason;
 * `upload-proxy.ts`'s response leg copies only `content-type` and carries no
 * length at all.
 */
export const PROXY_OWNED: readonly string[] = ["host", "content-length"];

/** `close` is a connection option, not a field name; it never names a header. */
const CONNECTION_OPTIONS = new Set(["close", "keep-alive", "upgrade", "te"]);

type HeaderBag = Headers | Record<string, string | string[] | undefined>;

function connectionValue(headers: HeaderBag): string {
  if (headers instanceof Headers) return headers.get("connection") ?? "";
  const raw = headers["connection"];
  if (Array.isArray(raw)) return raw.join(",");
  return raw ?? "";
}

/**
 * Build the set of header names this hop must not forward: the fixed list, plus
 * every field name the `Connection` header enumerates, plus whatever the caller
 * adds. Lowercase throughout — compare with `name.toLowerCase()`.
 */
export function buildDropSet(headers: HeaderBag, extra: Iterable<string> = []): Set<string> {
  const drop = new Set(HOP_BY_HOP_FIXED);
  for (const token of connectionValue(headers).split(",")) {
    const name = token.trim().toLowerCase();
    if (name === "" || CONNECTION_OPTIONS.has(name)) continue;
    drop.add(name);
  }
  for (const name of extra) drop.add(name.trim().toLowerCase());
  return drop;
}
