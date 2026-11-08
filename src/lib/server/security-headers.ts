/**
 * security-headers.ts — the response policy this application states for itself.
 *
 * Split in two on purpose.
 *
 * `BASELINE_HEADERS` and `NONCE_FREE_CSP` need no per-request value, so they are
 * served statically from `next.config.ts` and reach route handlers as well as
 * pages. Nothing here may break rendering — see the `default-src` comment on
 * `NONCE_FREE_CSP` below for the one directive that would.
 *
 * `script-src` and `style-src` are NOT here. A useful value for either needs a
 * per-request nonce, which only `src/proxy.ts` can mint — see that file.
 * Declaring them here would leave a choice between a nonce we cannot produce
 * and `'unsafe-inline'`, which grants exactly what the directive exists to deny.
 *
 * What a browser actually receives also depends on the ingress in front of this
 * app. This module is what the application asks for, not proof of what arrives.
 */

/** Powerful features an OpenStack admin console has no use for. */
const DISABLED_FEATURES = [
  "accelerometer",
  "camera",
  "geolocation",
  "gyroscope",
  "magnetometer",
  "microphone",
  "payment",
  "usb",
] as const;

/**
 * CSP directives that carry no nonce, so they can be served from a static
 * config. `frame-ancestors` is the modern form of `X-Frame-Options`; both are
 * sent, because the older header is still what some intermediaries honour.
 */
export const NONCE_FREE_CSP = [
  // No `default-src` here. `default-src` is the fallback `script-src` and `style-src` use when
  // neither is declared explicitly — so `default-src 'self'` in a policy that omits both does not
  // actually leave them unconstrained, it implicitly enforces `script-src 'self'` (and the same for
  // styles) with no `'unsafe-inline'` and no nonce. Next's App Router hydrates every page with an
  // inline `<script>` (the RSC flight payload) and emits inline `<style>`, so that implicit policy
  // blocks the framework's own output on every page; the console reports "Executing inline script
  // violates ... default-src" for both script and style. `src/proxy.ts` carries `default-src
  // 'self'` — but only there, and only together with the explicit `script-src` and `style-src` that
  // keep the fallback from ever applying (script-src nonce-bearing; style-src `'unsafe-inline'` —
  // see that file for why a nonce is impossible for styles here). This nonce-free policy can never
  // carry that pairing, so `default-src` stays out of it. Every directive below is explicit, so
  // each still applies with no `default-src` present — omitting it does not weaken `img-src`
  // or `font-src`.
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  // Images come from this origin, from blob: URLs the object-storage download
  // path creates, and from data: URIs in inline SVG icons.
  "img-src 'self' blob: data:",
  // Fonts are self-hosted by next/font — no third-party origin is needed.
  "font-src 'self'",
  "upgrade-insecure-requests",
].join("; ");

/**
 * Applied to every response. `Content-Security-Policy` is included in its
 * nonce-free form: a partial policy is worth having from the first deploy, and
 * `src/proxy.ts` replaces it with the full one for document requests.
 */
export const BASELINE_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // A resource id lives in the path (/servers/<uuid>), so it must not travel in
  // a Referer to anywhere else.
  { key: "Referrer-Policy", value: "no-referrer" },
  // No includeSubDomains: that applies to the entire DNS subtree under
  // whatever host this console is deployed at, and this application has no
  // visibility into what else lives under a customer's domain — a plain-HTTP
  // Keystone endpoint, an unrelated internal tool. Once a browser has cached
  // it, no redeploy and no ingress change can recall it. This product ships
  // one artifact to many clouds (see next.config.ts's own comment on
  // per-deployment configuration), so it is the wrong layer to make a
  // subtree-wide commitment on a customer's behalf; a per-deployment ingress
  // is. The omission is conservative because the decision is irreversible
  // once cached, not because HSTS itself is in doubt.
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
  { key: "Permissions-Policy", value: DISABLED_FEATURES.map((f) => `${f}=()`).join(", ") },
  { key: "Content-Security-Policy", value: NONCE_FREE_CSP },
];
