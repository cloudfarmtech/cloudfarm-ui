/**
 * Skyline's own API: the extension, setting and contrib reads. Auth answers on
 * `/api/auth/*`; this mount refuses it.
 *
 * Kept same-origin so the httpOnly login `session` cookie stays first-party —
 * which is why this proxy forwards cookies, unlike the object-storage one.
 *
 * This is a route handler rather than a Next.js rewrite because a rewrite
 * destination is baked into the release artifact at build time; the handler
 * resolves the host per request — see `src/lib/server/skyline-proxy.ts`.
 *
 * The skyline path allowlist lives inside `createSkylineProxy`, keyed on the
 * RESOLVED upstream URL: `/api/openstack/skyline/api/v1/profile` resolves to the
 * same upstream path as `/api/v1/profile`, so guarding this mount alone would
 * leave the other spelling handing `keystone_token` to page script. See
 * `isAllowedSkylinePath` — anchoring on the resolved skyline tree is also
 * what tells it apart from an OpenStack service path that legitimately begins
 * with `profile` or `login`.
 */

import { createSkylineProxy, skylineApiTarget } from "@/lib/server/skyline-proxy";

const proxy = createSkylineProxy("/api/v1", skylineApiTarget);

export const GET = proxy;
export const HEAD = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;

/** Node, not Edge: the handler streams request and response bodies. */
export const runtime = "nodejs";

/** Auth and live cloud state; nothing is cacheable. */
export const dynamic = "force-dynamic";
