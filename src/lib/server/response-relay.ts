/**
 * response-relay.ts — the response half of a proxy hop, stated once.
 *
 * Two modules hand an upstream skyline/OpenStack response back to the browser:
 * `./skyline-proxy.ts` streams the body through untouched, and
 * `../../app/api/auth/_lib/exchange.ts` buffers it and rewrites the JSON so
 * `keystone_token` never reaches a readable body. That difference is real and
 * stays — see exchange.ts's header for why the auth routes cannot use the
 * streaming proxy.
 *
 * The header relay is not one of the differences. Both callers need the same
 * rules, including the `content-encoding` rule inside it, so it is stated once
 * here and a correction reaches both.
 */

import { neutralizeActiveContent } from "./active-content";
import { buildDropSet, PROXY_OWNED, TOKEN_BEARING_RESPONSE } from "./hop-by-hop";

/**
 * Dropped from the RESPONSE only, on top of `PROXY_OWNED`.
 *
 * The reverse rule holds in `src/app/api/s3/proxy.ts`: that hop uses `node:http`,
 * which decodes nothing, so `content-encoding` (and `content-length`) are true
 * of the bytes actually crossing it and are forwarded there on purpose. These
 * hops use `fetch`, which transparently decodes a compressed upstream body
 * before handing it back — so forwarding the upstream's `content-encoding` here
 * would label already-decoded bytes as still compressed, and a real second HTTP
 * hop (the browser, or any client that isn't just holding the same in-process
 * stream) fails to decode them.
 *
 * NOT in `PROXY_OWNED`, and NOT dropped from the request: `fetch` never touches
 * an outgoing request body's encoding, only a response's, so a client that
 * compressed its own upload and declared its own `Content-Encoding` is still
 * telling the truth about the bytes it is sending — there is nothing to correct
 * on that leg, and dropping it would break a legitimately compressed upload for
 * no reason.
 */
const RESPONSE_DECODED_BY_FETCH = ["content-encoding"];

/** Statuses whose response carries no body, whatever the method. */
export const BODILESS: ReadonlySet<number> = new Set([204, 205, 304]);

/**
 * Build the response headers this hop sends downstream, from `upstream`.
 *
 * Returns a fresh `Headers` the caller owns: `exchange.ts` goes on to add
 * `cache-control: no-store`, a cleared token cookie on a 401 and its own
 * `content-type`; the streaming proxy adds nothing. Nothing here reads or
 * consumes `upstream.body`, so either caller may still stream it or buffer it.
 */
export function relayResponseHeaders(upstream: Response): Headers {
  const headers = new Headers();
  // Per response, not per module: the upstream's `Connection` header names
  // additional fields that belong to that hop only, and the upstream chooses
  // them. `TOKEN_BEARING_RESPONSE` is dropped for the reason exchange.ts
  // rewrites the body: same-origin script reads response headers as easily as
  // bodies, and these mounts front Keystone's identity API, whose
  // `POST /v3/auth/tokens` returns a live token in `X-Subject-Token`.
  const drop = buildDropSet(upstream.headers, [
    ...PROXY_OWNED,
    ...RESPONSE_DECODED_BY_FETCH,
    ...TOKEN_BEARING_RESPONSE,
  ]);
  upstream.headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (drop.has(lower)) return;
    // `set-cookie` is appended below, one header per cookie. Iterating headers
    // yields it as a single comma-joined string, and `set` would then emit one
    // malformed header in place of the several the upstream sent: skyline's
    // login answers with both `session` (the httpOnly JWT every /api/v1/* call
    // authenticates on) and `time_expired`, and collapsing them loses the
    // session cookie — the browser keeps only the last one, so every
    // authenticated skyline read answers 401 and signs the user out.
    if (lower === "set-cookie") return;
    headers.set(lower, value);
  });
  // No OpenStack service and no skyline endpoint answers in HTML or XML, so no
  // exemption: anything that does is not an API answer, and must not execute on
  // this origin. See ./active-content.ts.
  // The type comes from the UNFILTERED upstream headers: an upstream
  // `Connection: content-type` drops it from `headers`, and reading it from
  // there would silently disable the disposition.
  neutralizeActiveContent(headers, upstream.headers.get("content-type"));
  // One `Set-Cookie` header per cookie, which is the only correct shape:
  // comma-joining is ambiguous for a cookie whose `Expires` attribute contains
  // a comma of its own.
  for (const cookie of upstream.headers.getSetCookie()) {
    headers.append("set-cookie", cookie);
  }
  return headers;
}
