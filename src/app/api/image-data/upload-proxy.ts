/**
 * The image-data proxy — browser to Glance, same-origin, for the two calls that
 * carry an image's BYTES: `PUT /v2/images/{id}/stage` and `PUT /v2/images/{id}/file`.
 *
 * **Why this route exists at all.** The general OpenStack mount
 * (`/api/openstack/[...path]`, built on `createSkylineProxy`) relays through
 * `fetch`, and Next's own rewrite proxy cannot carry an image either. This route
 * is a route handler that streams through `node:http`: it is not a rewrite proxy,
 * and it avoids the cost of the `fetch` relay. Against Next 16:
 *
 *   - Next clones the request body for every proxied request
 *     (`server/lib/router-utils/resolve-routes.js` → `getCloneableBody`), and
 *     the clone is CAPPED at `experimental.proxyClientMaxBodySize`, default
 *     10 MiB. Past the cap the stream is ended early, so a larger upload reaches
 *     the upstream truncated and the request is then aborted.
 *   - Next's proxy answers a failed hop with the literal body
 *     `Internal Server Error` and status 500
 *     (`server/lib/router-utils/proxy-request.js`). That string — not a word of
 *     it Glance's — is what a create-error toast would quote verbatim.
 *   - The same proxy caps the upstream hop at `experimental.proxyTimeout`,
 *     default 30 s. An upstream that takes longer than that to answer a
 *     fully-received body is aborted with the same 500.
 *   - Raising both limits does not rescue it: the clone is a `PassThrough`
 *     nothing ever reads, so the whole body accumulates in memory, scaling with
 *     the upload.
 *
 * A route handler is exempt from all four: it is not the proxy path, so no
 * clone, no cap, and no 30 s ceiling. Large bodies arrive byte-complete
 * on default config, and an upstream that answers late still returns its real
 * status.
 *
 * **Why `node:http` and not `fetch`.** Both stream, but only one does it well.
 * Piping the request into `node:http` propagates backpressure end to end;
 * `fetch(..., { duplex: "half" })` pulls the body into memory, with memory growing
 * with the image, while `node:http` + `pipe` stays flat; the wall-clock cost shows
 * once memory runs short.
 *
 * An image is the largest thing this product ever moves, and the difference is
 * the whole feature. The object store's proxy (`src/app/api/s3/proxy.ts`) has
 * the same shape for the same reason; the two are deliberately alike.
 *
 * **Why the browser cannot skip the hop.** Glance is not reachable from the
 * browser's network, and it speaks no CORS. Same-origin through this server is
 * the only route the bytes have.
 *
 * **What this is not.** Not a general proxy into the internal host: it accepts
 * PUT only, on a path that must end in Glance's own `/v2/images/{id}/stage` or
 * `/file`, and it forwards three headers and nothing else.
 */

import { NextRequest, NextResponse } from "next/server";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";

import { SKYLINE_HOST } from "@/lib/server/skyline-host";
import { neutralizeActiveContent } from "@/lib/server/active-content";
import { crossSiteRejection, readToken } from "@/lib/server/session-cookie";

/** Where this route is mounted; sliced off the inbound path. */
export const MOUNT = "/api/image-data";

/** The prefix the sliced path is re-hung under on the skyline host. */
const OPENSTACK_PREFIX = "/api/openstack";

/**
 * The ONLY paths this proxy will carry, as the client builds them: the service
 * catalog's own segments (`/{region}/{glance}`), then Glance v2's data leaves.
 * Anything else — a metadata write, a path with a `..` in it, another service —
 * is refused here rather than forwarded, so this route can never be used to
 * reach the internal host at large.
 */
const DATA_PATH = /^(?:\/[A-Za-z0-9._~-]+)+\/v2\/images\/[A-Za-z0-9._~-]+\/(?:stage|file)$/;

/**
 * The only request headers that go on to Glance. An allowlist, not a denylist:
 * this route forwards a body of several gigabytes to an internal service, and
 * every header it does not need is a header it should not send. `content-length`
 * IS forwarded — without it `node:http` falls back to chunked encoding, and
 * Glance's own size accounting is happier with a declared length.
 *
 * `x-auth-token` is deliberately NOT in this allowlist: an allowlist does
 * nothing to stop a client header from being read as the credential, only
 * from being copied verbatim onto the outbound request. That header is set
 * explicitly below, from the HttpOnly cookie, after this loop runs.
 */
const FORWARDED = new Set(["content-type", "content-length"]);

/** Statuses that must not carry a body — Glance answers both writes with 204. */
const BODILESS = new Set([204, 205, 304]);

/**
 * Answer in Glance's own flat envelope (`{"message": "..."}`), which is the
 * shape `glanceErrorMessage` already quotes verbatim onto the toast. A fault
 * from this hop therefore reads like any other image-service fault instead of
 * the bare `Internal Server Error` Next's rewrite proxy would answer.
 */
function fault(message: string, status: number): NextResponse {
  return NextResponse.json({ message }, { status });
}

export async function uploadProxy(req: NextRequest): Promise<Response> {
  // Ambient credential, confused-deputy risk: refused before anything below,
  // which is all upstream from here.
  const rejected = crossSiteRejection(req);
  if (rejected) return rejected;

  // The RAW path — `params` is decoded by Next, and an image id is the only
  // variable in it, so the raw form is both sufficient and safer.
  const path = req.nextUrl.pathname.slice(MOUNT.length);

  if (!DATA_PATH.test(path)) {
    return fault("This endpoint carries image data only.", 400);
  }
  // Only the server may mint this, from the HttpOnly cookie — never from a
  // header the client sent: reading a header would let ANY caller authenticate
  // as whoever's token it felt like sending, and the cookie is the one thing a
  // cross-origin script cannot set.
  const token = readToken(req);
  if (!token) {
    return fault("Not signed in.", 401);
  }
  if (!req.body) {
    return fault("The upload carried no image data.", 400);
  }

  const target = new URL(`${OPENSTACK_PREFIX}${path}`, SKYLINE_HOST);

  const headers: Record<string, string> = {};
  req.headers.forEach((value, name) => {
    if (FORWARDED.has(name.toLowerCase())) headers[name] = value;
  });
  // Set from the cookie, after the allowlist loop above — never from
  // whatever the client tried to put on the wire.
  headers["x-auth-token"] = token;

  const transport = target.protocol === "https:" ? https : http;

  return new Promise<Response>((resolve) => {
    const upstream = transport.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: "PUT",
        headers,
        // No socket timeout. An image is as big as it is, and Glance answers
        // `stage` only once it has written every byte — a timeout here would
        // turn a slow but healthy upload into a failure.
        timeout: 0,
      },
      (res) => {
        const status = res.statusCode ?? 502;
        // This route accepts PUT only (see the route module), so today the body
        // relayed below is always Glance's own answer to a write, never stored
        // bytes served back out — the case neutralizeActiveContent chiefly
        // guards. It is applied anyway because this is the one remaining
        // relay of an upstream Content-Type outside the two hardened proxies
        // (skyline-proxy.ts, s3/proxy.ts): hardening it now means a future GET
        // added to this same handler is safe by default, not safe by memory.
        const responseHeaders = new Headers();
        const type = res.headers["content-type"];
        if (type) responseHeaders.set("content-type", type);
        neutralizeActiveContent(responseHeaders);
        if (BODILESS.has(status)) {
          res.resume(); // drain, so the socket is freed
          resolve(new NextResponse(null, { status, headers: responseHeaders }));
          return;
        }
        resolve(
          new NextResponse(Readable.toWeb(res) as ReadableStream, {
            status,
            headers: responseHeaders,
          }),
        );
      },
    );

    upstream.on("error", () => {
      resolve(
        fault("The connection to the image service was lost during the upload.", 502),
      );
    });

    // The user navigating away or hitting cancel must not leave a half-written
    // image streaming into Glance on a socket nobody is waiting for. Settle the
    // handler too — an unresolved promise here would hold the request open for
    // as long as the process lives.
    req.signal.addEventListener("abort", () => {
      upstream.destroy();
      resolve(fault("The upload was cancelled.", 499));
    });

    const body = Readable.fromWeb(req.body as import("node:stream/web").ReadableStream);
    body.on("error", () => upstream.destroy());
    body.pipe(upstream);
  });
}
