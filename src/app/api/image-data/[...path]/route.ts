/**
 * The image-data mount. PUT is the only method an image upload uses, and the
 * only one this route answers — see `../upload-proxy.ts` for why these two
 * calls cannot travel the `/api/openstack/:path*` rewrite like everything else.
 */

import { uploadProxy } from "../upload-proxy";

export const PUT = uploadProxy;

/**
 * Node, not Edge: the body is piped through `node:http`, and an image of
 * several gigabytes is not something to route through an edge runtime.
 */
export const runtime = "nodejs";

/** Nothing here is cacheable — every call carries a Keystone token and bytes. */
export const dynamic = "force-dynamic";
