/**
 * The object-storage proxy at its mount ROOT.
 *
 * `ListBuckets` is `GET /` on the gateway, which arrives here as `/api/s3/` —
 * zero path segments, which the sibling `[...path]` catch-all does not match.
 * Without this file that call would fall through to the app router and come
 * back as the SPA's HTML with status 200: a listing that silently returned no
 * buckets rather than failing.
 */

import { proxy } from "./proxy";

export const GET = proxy;
export const HEAD = proxy;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
