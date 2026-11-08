/**
 * The object-storage proxy for every path BELOW the mount — that is, every call
 * naming a bucket or an object.
 *
 * The mount root has its own sibling `route.ts`, because a catch-all segment
 * does not match an empty path and `ListBuckets` addresses exactly that.
 */

import { proxy } from "../proxy";

export const GET = proxy;
export const HEAD = proxy;
export const PUT = proxy;
export const POST = proxy;
export const DELETE = proxy;

/**
 * Node, not Edge: the handler pipes the request body straight into `node:http`,
 * which the edge runtime does not have — and an upload of several gigabytes is
 * not something to route through an edge runtime anyway.
 */
export const runtime = "nodejs";

/** Nothing here is cacheable — every call is signed and time-bound. */
export const dynamic = "force-dynamic";
