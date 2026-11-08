/**
 * proxy.ts — Next's per-request hook. THIS IS NOT ONE OF THIS PRODUCT'S
 * PROXIES: `src/lib/server/skyline-proxy.ts` and `src/app/api/s3/proxy.ts`
 * forward requests to OpenStack. This file is the convention Next 16 renamed
 * from `middleware.ts` (see `node_modules/next/dist/docs/01-app/03-api-reference/
 * 03-file-conventions/proxy.md`), and it exists here for exactly one reason — a
 * Content-Security-Policy nonce has to be minted per request, and nothing else
 * in the request path can do that.
 *
 * Everything that does NOT need a per-request value lives in
 * `next.config.ts`'s `headers()` instead, because a static config also reaches
 * the route handlers under /api that the matcher below deliberately skips.
 *
 * The policy is ENFORCING. `script-src` is safe to enforce because every
 * `<script>` in the document carries the nonce. `style-src` cannot be nonced;
 * see the `'unsafe-inline'` note on `buildCsp` for the reason.
 *
 * `connect-src` is deliberately absent. A value would have to be derived from
 * `NEXT_PUBLIC_SKYLINE_API_BASE` (`src/lib/api.ts`), which can be an absolute
 * cross-origin URL in some environments — a `.env.local` pointing it at a live
 * skyline proxy on `http://localhost:9999` is the case `playwright.config.ts`
 * documents, and that config pins the value to the same-origin `/api/v1` so its
 * mocks keep firing.
 * But `NEXT_PUBLIC_*` variables are inlined by Next's bundler at BUILD time, and
 * that inlining reaches this file too, not only client components. A header
 * driven by `process.env.NEXT_PUBLIC_SKYLINE_API_BASE` inside `proxy()` carries
 * the BUILD value, never the runtime one — it is present as a literal string in
 * the compiled output under `.next/server/`. Deriving `connect-src` from it
 * would reproduce, one directive over, the baked-destination hazard that
 * `src/lib/server/skyline-proxy.ts` documents (a build freezing a destination
 * into a published artifact). In production this product is same-origin
 * throughout — `/api/v1`, `/api/openstack` and `/api/s3` are all route
 * handlers, per `next.config.ts` — so the implicit `connect-src 'self'` that
 * `default-src 'self'` below already provides (see the fallback note on
 * `buildCsp`) is the correct production value with no extra directive needed. A
 * dev/E2E setup pointing at a live skyline proxy shows up as a `connect-src`
 * violation; that is an artefact of that machine's configuration, not a product
 * defect. With no `.env.local`, `src/lib/api.ts` falls back to the same-origin
 * `/api/v1`, and `playwright.config.ts` pins that same value for the mock suite.
 */

import { NextResponse, type NextRequest } from "next/server";
import { NONCE_FREE_CSP } from "@/lib/server/security-headers";

/**
 * `false` enforces the policy. `true` would send it as Report-Only, which
 * reports violations and blocks nothing.
 */
const REPORT_ONLY = false;

/**
 * Build the full policy for one request.
 *
 * `default-src 'self'` is reintroduced here — deliberately, and only here.
 * `security-headers.ts`'s `NONCE_FREE_CSP` documents at length why it cannot
 * carry `default-src`: with no explicit `script-src`/`style-src`, that
 * fallback silently becomes an unnonced `script-src 'self'` and blocks Next's
 * own inline hydration script. This function always pairs `default-src` with
 * an EXPLICIT `script-src` and `style-src`, which is what stops that fallback
 * from ever applying — hence the invariant test in `proxy.test.ts` that fails
 * if either is missing.
 *
 * The same fallback mechanics also govern `connect-src`, `frame-src`,
 * `worker-src`, `media-src` and `manifest-src`: none is declared explicitly
 * here, so all of them inherit `default-src 'self'`. That is exactly the
 * `connect-src` value this product needs (see the module header), so it is not
 * restated — but a future directive added to this list must account for
 * the same fallback rather than assume "absent" means "unconstrained".
 *
 * `'strict-dynamic'` makes the nonce transitive: a script the browser trusts
 * because of its nonce may load further scripts, which is what Next's chunk
 * loading does. Without it, every chunk would need its own nonce.
 *
 * `'unsafe-eval'` in development only — React reconstructs server-side error
 * stacks with `eval`. Neither React nor Next uses `eval` in production.
 *
 * STYLES ARE NOT RESTRICTED, and that is deliberate, not an oversight. `style-src` carries
 * `'unsafe-inline'` and NO nonce. Say it plainly: this policy does nothing to stop injected CSS.
 * What it does stop is injected SCRIPT, and that is still the directive that matters. The Keystone
 * token lives in an HttpOnly cookie no script can READ (`src/lib/server/session-cookie.ts`), but
 * any script running on this origin can still SPEND it, because the browser attaches that cookie to
 * every `/api/openstack/**` call it makes. So injected script is not reduced to a nuisance by the
 * cookie; `script-src` is what keeps it from running at all.
 *
 * Why a nonce cannot work for styles here — four causes, each seen as a
 * Report-Only violation on the dev server and on the standalone production
 * server:
 *
 *   1. `sonner`, this product's toast library, writes its stylesheet with a
 *      hand-rolled `__insertCSS()` that creates a `<style>` element and sets no
 *      nonce. The package has no nonce API at all — not a prop, not a global
 *      (`grep -c nonce sonner/dist/index.mjs` → 0). Every page that can raise a
 *      notification loads it, so this fires everywhere.
 *   2. `framer-motion`'s `PopChild` and `react-style-singleton` (behind Radix's
 *      scroll lock) each inject a `<style>` element too. Both CAN be nonced —
 *      `MotionConfig nonce={…}` and `__webpack_nonce__` respectively — but that
 *      is moot once cause 1 has already forced `'unsafe-inline'`.
 *   3. `next/image` renders `style="color:transparent"` into the server
 *      markup (the login logo is one). A style ATTRIBUTE is governed by
 *      `style-src-attr`, which falls back to `style-src`, and CSP has no
 *      mechanism for putting a nonce on an attribute. This one is impossible
 *      by construction rather than merely unimplemented.
 *   4. The product's own React `style={{…}}` props do NOT fire: React sets
 *      those through CSSOM after hydration, which CSP does not govern. Only the
 *      server-rendered attributes of cause 3 are reported.
 *
 * And the nonce cannot simply be kept ALONGSIDE `'unsafe-inline'` as a
 * belt-and-braces measure. Per CSP3, a nonce in a directive makes
 * `'unsafe-inline'` in that same directive inert: serving
 * `style-src 'self' 'nonce-…' 'unsafe-inline'` produces the same violations as
 * the nonce-only policy, and Chrome says so in as many words —
 * "Note that 'unsafe-inline' is ignored if either a hash or nonce value is
 * present in the source list." Without the nonce no surface reports a
 * violation. `proxy.test.ts` pins the absence of the nonce for that reason:
 * "hardening" this directive by adding one back would silently disable
 * `'unsafe-inline'` and break toasts, dialogs and the login logo.
 */
export function buildCsp(nonce: string, isDev: boolean): string {
  return [
    "default-src 'self'",
    NONCE_FREE_CSP,
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
  ].join("; ");
}

export function proxy(request: NextRequest): NextResponse {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = buildCsp(nonce, process.env.NODE_ENV === "development");

  // Next reads the nonce back off the REQUEST headers during rendering and
  // attaches it to its own script and style tags — so the policy has to travel
  // in both directions, not just on the response. NextResponse.next() surfaces
  // a forwarded request header on the response as `x-middleware-request-<name>`
  // (plus `x-middleware-override-headers`); that is Next's own internal
  // transport for it, not a header a browser or a test should read directly.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set(
    REPORT_ONLY ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy",
    csp,
  );
  response.headers.set("x-nonce", nonce);
  return response;
}

export const config = {
  matcher: [
    {
      /*
       * Everything except:
       *   api            — route handlers; next.config.ts covers them, and they
       *                    return data, not documents
       *   _next/static   — build output
       *   _next/image    — the image optimiser
       *   favicon.ico    — static
       */
      source: "/((?!api|_next/static|_next/image|favicon.ico).*)",
      missing: [
        /*
         * `next-router-prefetch` ONLY. Next sends it alongside `RSC: 1`, so the
         * skipped response is flight data consumed inside a document that was
         * already served a nonce — safe by construction.
         *
         * Next's own example also lists `purpose: prefetch`. That one is not
         * safe by construction, and it is deliberately absent here: a browser
         * sends `purpose: prefetch` for a `<link rel="prefetch">` of a DOCUMENT,
         * the response is stored in the HTTP cache and reused for the next
         * navigation, and a skipped request receives only next.config.ts's
         * BASELINE_HEADERS — a CSP carrying neither `script-src` nor
         * `default-src`. The document would run with no script restriction at
         * all, and a policy without `script-src` reports nothing, so the gap
         * would never surface. Minting a nonce for a prefetch that does not need
         * one costs a randomUUID; leaving the hole costs the policy.
         */
        { type: "header", key: "next-router-prefetch" },
      ],
    },
  ],
};
