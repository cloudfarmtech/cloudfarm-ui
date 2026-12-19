import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { BASELINE_HEADERS } from "./src/lib/server/security-headers";

// Pin Turbopack's workspace root to this project. Without it, a stray lockfile
// in a parent dir (e.g. ~/package-lock.json) makes Turbopack infer the wrong
// root, which breaks the relative @import paths in globals.css.
const projectRoot = dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  // Produces .next/standalone: a self-contained server.js plus a pruned
  // node_modules. Next does NOT copy public/ or .next/static/ into it — by
  // design, since it expects those served from a CDN — so whoever packages the
  // standalone output must copy both next to server.js, or the server 404s on
  // every static asset.
  output: "standalone",
  // A folder in object storage is a zero-byte object whose key ENDS IN A SLASH
  // (`reports/`), so the S3 proxy legitimately receives `/api/s3/<bucket>/reports/`.
  // Next's default trailing-slash normalisation would answer that with a 308 to the
  // slash-less path; the browser would re-send the PUT there, and the gateway would
  // canonicalise `/<bucket>/reports` against a signature computed over
  // `/<bucket>/reports/` — SignatureDoesNotMatch, on folder creation only.
  // The proxy signs and forwards paths byte for byte, so this router-level
  // redirect is the one hop that could break a signature, and it is switched off.
  skipTrailingSlashRedirect: true,
  // The application's own response policy. Served from here rather than from
  // src/proxy.ts because these values need no per-request input, and a static
  // config reaches route handlers (/api/*) as well as pages — proxy.ts's
  // recommended matcher deliberately excludes /api.
  //
  // What a browser finally receives still depends on the ingress in front of
  // this app; this is what the application asks for.
  async headers() {
    return [{ source: "/(.*)", headers: [...BASELINE_HEADERS] }];
  },
  turbopack: {
    root: projectRoot,
  },
  // `next dev` does not write its managed documentation-rules block for coding agents.
  agentRules: false,
  // The Next.js dev server blocks HMR/asset requests whose Origin isn't
  // localhost. allowedDevOrigins only matches exact hostnames, not CIDR ranges,
  // so list each extra origin explicitly in DEV_ALLOWED_ORIGINS
  // (comma-separated; see .env.example).
  allowedDevOrigins: (process.env.DEV_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  // There are deliberately NO rewrites. Every server-side proxy in this product
  // is a route handler instead, because a rewrite's destination is serialised
  // into .next/routes-manifest.json at BUILD time and this product ships one
  // artifact that is deployed to many clouds.
  //
  // Object storage resolves its gateway origin from the Keystone catalog at
  // runtime (src/app/api/s3/proxy.ts), and src/app/api/openstack/[...path] and
  // src/app/api/v1/[...path] resolve the skyline host per request, so the
  // skyline URL is configuration of a deployment rather than a property of the
  // build.
};

export default nextConfig;
