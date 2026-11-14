/**
 * Runtime proxy to the skyline host for the two mounts `/api/openstack/*` and
 * `/api/v1/*`.
 *
 * Why these are route handlers and must never be rewrites: Next serialises a
 * rewrite's destination into `.next/routes-manifest.json` at build time. The
 * release artifact is built once by CI and deployed to many clouds, so a baked
 * destination is a build-time answer to a deployment-time question:
 *
 *   /api/v1/:path*        -> http://localhost:9999/api/openstack/skyline/api/v1/:path*
 *   /api/openstack/:path* -> http://localhost:9999/api/openstack/:path*
 *
 * `http://localhost:9999` is the development default, which a rewrite would
 * freeze into an artifact meant to run anywhere. Every OpenStack call from that
 * artifact would go nowhere on a host where skyline is not on loopback. A route
 * handler resolves the host when the request is served, so one artifact deploys
 * to any cloud.
 *
 * Object storage is a route handler for the same reason (`src/app/api/s3/proxy.ts`,
 * whose header says a rewrite's destination "is a static string fixed at server
 * start").
 *
 * Cookies ARE forwarded here, unlike the S3 proxy which strips them. `/api/v1/*`
 * carries the httpOnly `session` cookie, and keeping it first-party is the whole
 * reason those calls are same-origin rather than direct.
 */

import { NextResponse, type NextRequest } from "next/server";
import { buildDropSet, CLIENT_SUPPLIED_IDENTITY, PROXY_OWNED } from "./hop-by-hop";
import { BODILESS, relayResponseHeaders } from "./response-relay";
import { crossSiteRejection, readToken } from "./session-cookie";

/**
 * Resolved when the request is served, never at module scope: a value read into
 * a module-level constant can be folded into the bundle by the compiler, which
 * would reintroduce exactly the build-time freezing this file exists to undo.
 */
export function skylineHost(): string {
  return process.env.SKYLINE_HOST ?? "http://localhost:9999";
}

/**
 * The skyline API answers under the Apache proxy prefix
 * `/api/openstack/skyline/api/v1`; a plain `/api/v1/*` 404s. Kept as its own
 * variable so a deployment that fronts skyline differently can say so without
 * rebuilding.
 */
export function skylineApiTarget(): string {
  return process.env.SKYLINE_PROXY_TARGET ?? `${skylineHost()}/api/openstack/skyline/api/v1`;
}

/**
 * The default spelling of the skyline API tree, independent of
 * `SKYLINE_PROXY_TARGET`. It is what `/api/openstack/skyline/api/v1/*` resolves
 * to on the `/api/openstack` mount, which a deployment that overrides the target
 * to a different host does NOT change — so both are guarded, below.
 */
function skylineApiDefaultTarget(): string {
  return `${skylineHost()}/api/openstack/skyline/api/v1`;
}

/**
 * Join a sub-path onto the skyline API target, absorbing a target configured
 * with or without a trailing slash. The ONE place an `/api/auth/*` route builds
 * its upstream URL: the Skyline API is reached under the proxy prefix that
 * `skylineApiTarget` returns, not under `${skylineHost()}/api/v1`.
 */
export function skylineApiUrl(path: string): string {
  const target = skylineApiTarget();
  const base = target.endsWith("/") ? target.slice(0, -1) : target;
  return `${base}${path}`;
}

/**
 * The first segments UNDER the skyline API tree that only `/api/auth/*` may
 * answer. Those four routes strip `keystone_token` out of skyline's JSON and
 * move it into the HttpOnly cookie; a generic mount forwards skyline's response
 * verbatim, so one `GET` of the same upstream path hands the raw token to any
 * script that asks, and the cookie is worth nothing.
 *
 * `switch_project` is always followed by an id segment, so only the FIRST
 * segment under the tree is compared, never the joined path.
 */
/*
 * Derived from skyline's own `openapi.json` (reachable through this proxy at
 * `/api/openstack/skyline/api/v1/openapi.json`): `Profile` — the only schema in
 * the document carrying `keystone_token` — is returned by exactly three paths:
 * `/login`, `/profile`, `/switch_project/{project_id}`. All three are below,
 * plus `/logout`, which must go through the route that also clears the local
 * cookie.
 *
 * This is a denylist against a service this repo cannot inspect, so it cannot
 * stay complete by itself. Re-check it against `openapi.json` when skyline is
 * upgraded. The closed alternative is an allowlist: the UI's entire skyline
 * surface is `extension/*`, `setting`/`settings` and `contrib/*`, so an
 * allowlist on this tree would deny a new credential-bearing endpoint by default
 * and fail loudly the day a feature needs a new read. It is not taken because it
 * changes the failure mode of every skyline call.
 */
const RESERVED_SKYLINE_AUTH = new Set(["login", "profile", "switch_project", "logout"]);

/**
 * A pathname as the upstream will route it: percent-decoded, dot-segments
 * resolved, empties dropped, lowercased.
 *
 * Decode BEFORE splitting, so `switch_project%2Fabc` — one segment to us, two to
 * any upstream that decodes before routing — is compared as two. Dot segments
 * are resolved for the same reason: `…/api/v1/x/%2e%2e/profile` reaches
 * skyline's `profile` on an upstream that normalises, however it looks here.
 * Lowercased because the comparison must not be the weaker of the two ends.
 */
function routableSegments(pathname: string): string[] {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // A malformed escape is not decodable; compare the raw form rather than
    // skipping the check.
  }
  const out: string[] = [];
  for (const raw of decoded.split("/")) {
    const segment = raw.trim().toLowerCase();
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      out.pop();
      continue;
    }
    out.push(segment);
  }
  return out;
}

/**
 * True when `resolved` addresses a reserved auth path inside the skyline API
 * tree rooted at `base`.
 *
 * Keyed on the RESOLVED UPSTREAM URL, never on the inbound mount, because two
 * different inbound mounts resolve to the same upstream tree:
 *
 *   /api/v1/profile                        -> <host>/api/openstack/skyline/api/v1/profile
 *   /api/openstack/skyline/api/v1/profile  -> <host>/api/openstack/skyline/api/v1/profile
 *
 * Guarding the first mount alone would leave the second answering with
 * `keystone_token` in the body.
 *
 * It is also why the check cannot key on the first inbound segment of a mount:
 * `/api/openstack/*` carries real OpenStack service calls, and an OpenStack
 * path may legitimately begin with `profile` or `login`. Anchoring on the
 * resolved tree keeps those working —
 * `/api/openstack/nova/v2.1/profile` resolves outside the skyline tree and is
 * proxied — while covering every mount, including one added later.
 *
 * Compared segment-for-segment after normalisation rather than with
 * `startsWith` on raw strings: a trailing slash, a doubled slash, a percent
 * escape or a case variant on either end would all defeat a string prefix.
 * Equality on the segment after the tree, not a prefix — `profiles` is not
 * `profile`.
 */
export function isReservedSkylineAuthPath(resolved: URL, base: URL): boolean {
  if (resolved.origin !== base.origin) return false;
  const baseSegments = routableSegments(base.pathname);
  const segments = routableSegments(resolved.pathname);
  if (segments.length <= baseSegments.length) return false;
  for (let i = 0; i < baseSegments.length; i += 1) {
    if (segments[i] !== baseSegments[i]) return false;
  }
  return RESERVED_SKYLINE_AUTH.has(segments[baseSegments.length]);
}

function fault(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

/**
 * What the browser is told when the backend cannot be reached. The transport
 * detail (a host, a port, a resolver error) names the deployment's internals,
 * so it goes to the server log and never into the response body.
 */
export const BACKEND_UNREACHABLE = "Couldn’t reach the cloud backend. Try again in a moment.";

/**
 * Log why the backend could not be reached, under `scope`, for the operator of
 * the server. `fetch` reports every transport failure as "fetch failed" and
 * keeps the socket or resolver reason (`ECONNREFUSED`, `ENOTFOUND`, …) on
 * `cause`, so that is logged too. Only `code` and `message` are read; nothing
 * else on the error, such as a request's headers, reaches the log.
 */
export function logUnreachable(scope: string, error: unknown): void {
  const cause = error instanceof Error ? error.cause : undefined;
  const detail = cause === undefined ? describeError(error) : `${describeError(error)}; cause: ${describeError(cause)}`;
  console.error(`${scope}: backend unreachable: ${detail}`);
}

/** `"<code> <message>"` of a thrown value, from those two fields only. */
function describeError(error: unknown): string {
  if (!error || typeof error !== "object") return String(error);
  const { code, message } = error as { code?: unknown; message?: unknown };
  const parts = [
    typeof code === "string" || typeof code === "number" ? String(code) : "",
    typeof message === "string" ? message : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : "unknown error";
}

/**
 * Build a route handler that forwards everything under `mount` to `target()`,
 * preserving the sub-path and the query string verbatim.
 *
 * `mount` is stripped from the incoming pathname rather than reassembled from
 * the route's `params`: the raw pathname is what the caller addressed, and
 * rebuilding it from decoded segments would re-encode characters the upstream
 * may treat as significant.
 */
export function createSkylineProxy(mount: string, target: () => string) {
  return async function proxy(req: NextRequest): Promise<Response> {
    // Ambient credential, confused-deputy risk: this mount trusts a cookie
    // the browser attaches automatically, so a cross-site caller must be
    // refused before anything else — including before the target URL is even
    // parsed. See session-cookie.ts.
    const rejected = crossSiteRejection(req);
    if (rejected) return rejected;

    let origin: URL;
    try {
      origin = new URL(target());
    } catch {
      return fault("The skyline host is not configured correctly on this server.", 500);
    }

    const suffix = req.nextUrl.pathname.startsWith(mount)
      ? req.nextUrl.pathname.slice(mount.length)
      : req.nextUrl.pathname;
    // `origin.pathname` carries any prefix the target itself declares
    // (`/api/openstack/skyline/api/v1`), so the two are concatenated rather than
    // one replacing the other.
    const base = origin.pathname.endsWith("/") ? origin.pathname.slice(0, -1) : origin.pathname;
    const url = `${origin.origin}${base}${suffix}${req.nextUrl.search}`;

    // The reservation is applied HERE, on the resolved upstream URL, and so
    // covers every mount that resolves into the skyline API tree — see
    // `isReservedSkylineAuthPath`. Both spellings of that tree are guarded: the
    // configured target, and the default one a `/api/openstack/...` request
    // resolves to, which an overridden `SKYLINE_PROXY_TARGET` does not move.
    let resolved: URL;
    let guardedTrees: URL[];
    try {
      resolved = new URL(url);
      guardedTrees = [new URL(skylineApiTarget()), new URL(skylineApiDefaultTarget())];
    } catch {
      // Fail closed: a server whose skyline target does not parse cannot be
      // told whether a request lands on the guarded tree, and answering it
      // would be answering blind.
      return fault("The skyline host is not configured correctly on this server.", 500);
    }
    if (guardedTrees.some((tree) => isReservedSkylineAuthPath(resolved, tree))) {
      // 404, not 403: a 403 confirms the path exists and is merely guarded,
      // which hands a prober a target worth attacking. A 404 says nothing.
      return new Response(null, { status: 404 });
    }

    const headers = new Headers();
    // Per request, not per module: the `Connection` header names additional
    // fields that belong to this hop only, and the caller chooses them.
    // `x-auth-token` is in CLIENT_SUPPLIED_IDENTITY, so this drop already
    // removes whatever the client sent under that name — the DROP happens
    // first, unconditionally, before the cookie's value is set below. A
    // mount that set the header first and dropped second would ship a proxy
    // that still honours the client's own token.
    const drop = buildDropSet(req.headers, [...PROXY_OWNED, ...CLIENT_SUPPLIED_IDENTITY]);
    req.headers.forEach((value, name) => {
      if (drop.has(name.toLowerCase())) return;
      headers.set(name, value);
    });
    // Only the server may mint this header, from the HttpOnly cookie — never
    // from the client. No cookie means no header at all, not an empty one.
    const token = readToken(req);
    if (token) headers.set("x-auth-token", token);

    const hasBody = req.method !== "GET" && req.method !== "HEAD" && req.body !== null;

    let upstream: Response;
    try {
      upstream = await fetch(url, {
        method: req.method,
        headers,
        body: hasBody ? req.body : undefined,
        // Required by undici whenever a stream is sent as the body.
        ...(hasBody ? { duplex: "half" } : {}),
        redirect: "manual",
        signal: req.signal,
      } as RequestInit);
    } catch (error) {
      if (req.signal.aborted) return fault("The request was cancelled.", 499);
      logUnreachable("skyline-proxy", error);
      return fault(BACKEND_UNREACHABLE, 502);
    }

    // The whole response-header relay — the drop set, the copy, the active
    // content disposition and one `Set-Cookie` per upstream cookie — lives in
    // ./response-relay.ts, because exchange.ts needs exactly the same thing.
    const responseHeaders = relayResponseHeaders(upstream);

    return new Response(BODILESS.has(upstream.status) ? null : upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  };
}
