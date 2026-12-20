/**
 * Raw OpenStack service calls (nova, glance, neutron, cinder, …), forwarded to
 * the skyline host which reverse-proxies each service.
 *
 * The catalog values returned by `GET /api/auth/profile` are already in
 * `/api/openstack/<region>/<service>` form, so the browser calls this mount
 * same-origin, carrying only the HttpOnly session cookie — never an
 * `X-Auth-Token` header, which this handler ignores. `createSkylineProxy`
 * mints `X-Auth-Token` itself from that cookie before forwarding upstream.
 *
 * This is a route handler rather than a Next.js rewrite because a rewrite
 * destination is baked into the release artifact at build time; the handler
 * resolves the host per request — see `src/lib/server/skyline-proxy.ts`.
 */

import { createSkylineProxy, skylineHost } from "@/lib/server/skyline-proxy";

const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);

export const GET = proxy;
export const HEAD = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;

/** Node, not Edge: the handler streams request and response bodies. */
export const runtime = "nodejs";

/** Every call is token-bound and reflects live cloud state; nothing is cacheable. */
export const dynamic = "force-dynamic";
