/**
 * The skyline host every OpenStack call is proxied to, server-side.
 *
 * One definition, two consumers: the `/api/openstack/:path*` rewrite in
 * `next.config.ts`, and the image-data upload proxy
 * (`src/app/api/image-data/upload-proxy.ts`), which forwards to the same host
 * under the same prefix.
 *
 * Both consumers resolve it at run time. A Next.js rewrite would not: its
 * destination is serialised into the routes manifest at build time, so the
 * artifact would carry the developer default `http://localhost:9999` — a
 * build-time answer to a deployment-time question for a product that ships one
 * artifact to many clouds. The `/api/openstack` and `/api/v1` mounts are
 * therefore route handlers (`src/lib/server/skyline-proxy.ts`), so the value is
 * set once, per deployment, at run time — and must not become a rewrite.
 *
 * NOT `NEXT_PUBLIC_`: this value must never reach the browser bundle.
 */
export const SKYLINE_HOST = process.env.SKYLINE_HOST ?? "http://localhost:9999";
