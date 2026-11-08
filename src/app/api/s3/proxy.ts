/**
 * The object-storage proxy — browser to Ceph RADOS Gateway, same-origin.
 *
 * **Why a proxy at all.** Every in-band S3 call is a browser fetch. Talking to
 * the gateway directly would make each one cross-origin, and RGW supports CORS
 * only PER BUCKET, through `PutBucketCORS` — itself a CORS-gated call, so a
 * freshly created bucket could never be configured from a browser. Routing
 * through our own origin removes the problem instead of managing it.
 *
 * Presigned URLs deliberately do NOT come through here: a download opens as a
 * top-level navigation, which is not a CORS request, and a share link is opened
 * by someone outside our network who cannot reach this route at all.
 *
 * **Why a route handler rather than a `next.config.ts` rewrite.** A rewrite's
 * destination is a static string fixed at server start, which would mean
 * configuring the gateway origin by hand and keeping it in step with the
 * Keystone catalog. This resolves it from the catalog per region instead, so
 * the host the browser SIGNS and the host the bytes REACH come from one source
 * and cannot drift.
 *
 * **Why `node:http` and not `fetch`.** Both stream, but only one does it well.
 * Piping the request into `node:http` propagates backpressure end to end;
 * `fetch(..., { duplex: "half" })` pulls the whole body into memory first.
 * `fetch` + `duplex: "half"` grows the server's RSS with the body, while
 * `node:http` + `pipe` stays flat and falls back afterwards.
 *
 * The wall clock hides this: on an idle machine with a sink that drains
 * instantly, buffering a gigabyte is barely slower. The cost is the gigabyte of
 * resident memory per concurrent upload, which is what takes a server down; the
 * image-data proxy (`src/app/api/image-data/upload-proxy.ts`) pays the same price,
 * in swap, when memory runs short. An object is one of the two largest things this
 * product moves.
 *
 * **What the transport means for response headers.** `fetch` decodes a
 * compressed response for you, so a `fetch` hop would have to drop
 * `content-encoding` and `content-length` on the way back. `node:http` decodes
 * nothing: the bytes cross this hop exactly as RGW sent them, so both headers
 * are TRUE and are forwarded. Dropping `content-encoding` would hand the browser
 * still-gzipped bytes labelled as plain, and `content-length` is what
 * `headObject` reads for an object's size. Next re-frames the body it forwards,
 * so a streamed GET still leaves here chunked — that is Next's call, not this
 * hop's.
 *
 * **What the gateway sees.** The hop is transparent to SigV4:
 *
 *   - `Host` upstream is the gateway's own host, so the browser signs the gateway
 *     host (taken from the same catalog entry).
 *   - The path is the inbound path with the mount stripped and the remainder
 *     byte-identical; percent-encoding is not normalised (`%20` and `%2B` arrive
 *     verbatim) and the query string keeps its encoding.
 *   - `Authorization` and `x-amz-*` are forwarded verbatim, and the request body
 *     is passed through with its own `Content-Length`, not re-chunked.
 *   - Headers Next adds to the inbound request, such as `x-forwarded-host`, are
 *     dropped here (`CLIENT_SUPPLIED_IDENTITY`); SigV4 validates only the headers
 *     named in `SignedHeaders` either way.
 *
 * The encoding point is the one that matters: SigV4's canonical URI must match
 * byte for byte, so a proxy that rewrote `%2B` to `+` would break every
 * signature.
 *
 * **What the caller may choose.** Only a region, via `x-cf-region`, and never the
 * upstream: letting the browser supply the origin would make this an open proxy
 * into the internal network. The region is matched against
 * `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` before it goes near a URL, so a value such
 * as `../../evil` is refused with 400 (`gateway-origin.ts`).
 *
 * **Two mounts.** `ListBuckets` is `GET /` on the gateway and arrives as
 * `/api/s3/` with zero path segments, which a `[...path]` catch-all does not
 * match; the sibling `route.ts` serves that root.
 *
 * **The one rule that makes this safe to write by hand.** SigV4 signs the
 * canonical URI byte for byte, so the outbound path must be the inbound path
 * unchanged. `params.path` is DECODED by Next — an object key of `a%2Fb` arrives
 * as `a/b`, which addresses a different object — so it is never used here.
 * `nextUrl.pathname` is raw, and that is what gets forwarded: as a request-target
 * string handed straight to `node:http`, which unlike a `fetch` URL is never
 * re-parsed or re-normalised on the way out.
 *
 * **The hop above this one counts too.** A folder is a zero-byte object whose key
 * ENDS IN A SLASH, so its `PUT` addresses `/api/s3/<bucket>/reports/`. Next's
 * default trailing-slash handling answers that with a 308 to the slash-less path
 * before this handler runs, and the gateway then canonicalises a URI the signature
 * never covered — `SignatureDoesNotMatch`, on folder creation and nothing else.
 * `next.config.ts` sets `skipTrailingSlashRedirect: true` for that reason; nothing
 * in this file can compensate if it is removed. `e2e/s3-proxy.spec.ts` pins it.
 */

import { NextRequest, NextResponse } from "next/server";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";

import { GatewayOriginError, resolveGatewayOrigin } from "./gateway-origin";
import { buildDropSet, CLIENT_SUPPLIED_IDENTITY } from "@/lib/server/hop-by-hop";
import { neutralizeActiveContent } from "@/lib/server/active-content";
import { crossSiteRejection, readToken } from "@/lib/server/session-cookie";

/** Where this route is mounted; sliced off the inbound path. */
const MOUNT = "/api/s3";

/**
 * Name this proxy CONSUMES. It addresses the proxy and must never reach RGW.
 * The auth token is not read off a header the client can set — see `readToken`
 * below — so only the region is carried this way.
 */
const PROXY_HEADER_REGION = "x-cf-region";

/**
 * Connection-specific fields, plus whatever the request's own `Connection`
 * header names, are dropped on both legs of this hop — see
 * `@/lib/server/hop-by-hop`. That RFC 9110 §7.6.1 rule is shared with the
 * skyline proxy; it is not this file's own concern.
 *
 * Everything else is forwarded verbatim — in particular RGW's `x-rgw-*`
 * extension headers, which are the ENTIRE payload of a `HEAD` on a bucket or an
 * object. Dropping them would turn object counts and sizes into nulls, which
 * renders as an em-dash and is indistinguishable from "RGW has no stats yet".
 */

/**
 * Request headers this hop owns and must not pass on: what addresses the proxy,
 * and the cookies and browser noise the gateway has no business seeing. `host`
 * is dropped so `node:http` sets the gateway's own — which is what the
 * signature covers. `x-auth-token` is not named here: it never reaches RGW (that
 * leg uses SigV4, not Keystone tokens), and it is already covered by
 * `CLIENT_SUPPLIED_IDENTITY` below, which is the drop set this route actually
 * forwards against.
 */
const NOT_FORWARDED = new Set([PROXY_HEADER_REGION, "cookie", "host", "origin", "referer"]);

/** Statuses that carry no body, whatever the method. */
const BODILESS = new Set([204, 205, 304]);

/**
 * RGW's own reason phrase, when `Response` can carry it. `node:http` hands over
 * the raw bytes of the status line, and a phrase outside printable ASCII throws
 * on construction — the status code is the part that carries meaning, so an
 * unrepresentable phrase is dropped rather than the whole answer.
 */
function reasonPhrase(raw: string | undefined): string | undefined {
  return raw && /^[\t\x20-\x7e]*$/.test(raw) ? raw : undefined;
}

function fault(message: string, status: number): NextResponse {
  // `application/xml` is an active type by this file's own rule, so this answer
  // goes through the same neutralisation as a relayed one rather than being the
  // one XML response on the mount without it. Every `message` is a static
  // literal today — nothing here reflects attacker input — which is why this is
  // consistency rather than a fix.
  const headers = new Headers({ "content-type": "application/xml" });
  neutralizeActiveContent(headers);
  // Answer in the shape the S3 client already parses, so one error path covers
  // both a gateway fault and a proxy fault. `attachment` is invisible to that
  // `fetch()`, which never reads Content-Disposition.
  return new NextResponse(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>ProxyError</Code><Message>${message}</Message></Error>`, {
    status,
    headers,
  });
}

export async function proxy(req: NextRequest): Promise<Response> {
  // Ambient credential, confused-deputy risk: refused before the catalog
  // lookup below, which is this route's first upstream call.
  const rejected = crossSiteRejection(req);
  if (rejected) return rejected;

  const region = req.headers.get(PROXY_HEADER_REGION);
  // Only the server may mint this: it comes from the HttpOnly cookie, never
  // from a header the client sent — read directly off `req`, before the
  // request-forwarding drop set below is built, so a client-named `Connection`
  // field can never take this input away from the proxy (see the "reads the
  // headers it needs before filtering" test).
  const token = readToken(req);

  if (!region) return fault("No region was given for the object store.", 400);
  if (!token) return fault("Not signed in.", 401);

  let origin: URL;
  try {
    origin = new URL(await resolveGatewayOrigin(region, token));
  } catch (error) {
    if (error instanceof GatewayOriginError) return fault(error.message, error.status);
    return fault("Couldn’t reach the object store.", 502);
  }

  // Resolving the origin can wait on Keystone, and the operator may be gone by
  // the time it answers. Nothing has been sent yet, so the cheapest correct
  // thing is not to open the socket at all — and a signal that aborted before
  // the listener below exists would never fire it.
  if (req.signal.aborted) return fault("The request was cancelled.", 499);

  // RAW path and query, forwarded as the request target itself. Never `params`
  // — see the header.
  const path = req.nextUrl.pathname.slice(MOUNT.length) || "/";
  const target = `${path}${req.nextUrl.search}`;

  const hasBody = req.method !== "GET" && req.method !== "HEAD" && req.body !== null;

  const drop = buildDropSet(req.headers, [...NOT_FORWARDED, ...CLIENT_SUPPLIED_IDENTITY]);
  const headers: Record<string, string> = {};
  req.headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (drop.has(lower)) return;
    // A declared length belongs to the body we are actually sending. On a
    // bodiless method there is none, and `node:http` frames the request itself.
    if (lower === "content-length" && !hasBody) return;
    headers[name] = value;
  });

  const transport = origin.protocol === "https:" ? https : http;

  return new Promise<Response>((resolve) => {
    let settled = false;
    /** First answer wins: a fault and a real response must not race. */
    const settle = (res: Response) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    let upstream: http.ClientRequest;
    try {
      upstream = transport.request({
        protocol: origin.protocol,
        hostname: origin.hostname,
        port: origin.port,
        path: target,
        method: req.method,
        headers,
        // No socket timeout. An object is as big as it is, and RGW answers a
        // multi-gigabyte PUT only once it has written every byte.
        timeout: 0,
      });
    } catch {
      // `node:http` rejects a request target it cannot put on the wire.
      settle(fault("That object key cannot be addressed.", 400));
      return;
    }

    upstream.on("response", (res) => {
      const status = res.statusCode ?? 502;

      const responseHeaders = new Headers();
      const responseDrop = buildDropSet(res.headers);
      for (const [name, value] of Object.entries(res.headers)) {
        if (value === undefined || responseDrop.has(name.toLowerCase())) continue;
        try {
          // `set-cookie` — and only it — arrives as an array.
          if (Array.isArray(value)) value.forEach((v) => responseHeaders.append(name, v));
          else responseHeaders.set(name, value);
        } catch {
          // `node:http` hands over the raw bytes, so a header `Headers` refuses
          // to represent is possible. Drop that one header rather than the
          // whole answer.
        }
      }

      // No exemption for Content-Type: it is never rewritten, so an S3 list
      // response stays application/xml and the client keeps parsing it
      // (src/lib/openstack/s3/client.ts parses with a hardcoded
      // `application/xml`, never reading the header). `content-encoding` and
      // `content-length` are deliberately NOT dropped — see the file header's
      // "What the transport means for response headers": this hop speaks
      // `node:http`, which decodes nothing, so both are true of the bytes
      // actually crossing it.
      //
      // WHAT `attachment` IS WORTH ON THIS MOUNT, precisely. It is obeyed only
      // for a top-level navigation, and THIS ROUTE IS NOT NAVIGABLE AT ALL: the
      // region guard at the top of `proxy()` answers 400 without `x-cf-region`,
      // and a top-level navigation cannot send a custom header. (The token
      // guard alone would not make this argument — the token comes from an
      // HttpOnly cookie, which a same-origin top-level navigation DOES carry —
      // but the region header cannot travel on one, so the route stays
      // non-navigable.) So here `attachment` defends non-browser clients and
      // whatever this handler becomes later, not a navigation, which never
      // arrives. It is the skyline proxy, which needs no proxy-owned header and
      // relays cookies, where the same call is load-bearing. Keep it on both:
      // the rule belongs to the shared module, not to whichever mount happens to
      // be reachable.
      //
      // The type comes from the UNFILTERED `res.headers`: an upstream
      // `Connection: content-type` drops it from `responseHeaders`, and reading
      // it from there would silently disable the disposition. This call must
      // also stay ABOVE the HEAD early return below — `headObject` is a HEAD,
      // so that is the path the object browser actually takes.
      neutralizeActiveContent(responseHeaders, res.headers["content-type"] ?? null);

      // A HEAD is the whole answer to `headBucket` and `headObject`: its headers
      // carry the counters and the size, and it has no body to stream.
      if (req.method === "HEAD" || BODILESS.has(status)) {
        res.resume(); // drain, so the socket is freed
        settle(
          new NextResponse(null, { status, statusText: reasonPhrase(res.statusMessage), headers: responseHeaders }),
        );
        return;
      }

      settle(
        new NextResponse(Readable.toWeb(res) as ReadableStream, {
          status,
          statusText: reasonPhrase(res.statusMessage),
          headers: responseHeaders,
        }),
      );
    });

    upstream.on("error", () => {
      settle(fault("The object store is temporarily unavailable.", 503));
    });

    // The operator navigating away or cancelling an upload must not leave a
    // half-written object streaming into RGW on a socket nobody is waiting for.
    // Settle the handler too — an unresolved promise here would hold the
    // request open for as long as the process lives.
    req.signal.addEventListener("abort", () => {
      upstream.destroy();
      settle(fault("The request was cancelled.", 499));
    });

    if (!hasBody) {
      upstream.end();
      return;
    }

    const body = Readable.fromWeb(req.body as import("node:stream/web").ReadableStream);
    body.on("error", () => upstream.destroy());
    body.pipe(upstream);
  });
}
