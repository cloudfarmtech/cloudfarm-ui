/**
 * POST /api/auth/logout — revokes the skyline session and always ends the
 * local one.
 *
 * The upstream revocation is best-effort. A failed or unreachable skyline
 * must never leave the operator unable to sign out, and must never leave the
 * browser holding a cookie that still authenticates locally once skyline has
 * forgotten the token. So `clearedTokenCookie` is appended unconditionally —
 * whether the upstream call answers, rejects, times out, or throws — after
 * whatever upstream `Set-Cookie` headers a successful call produced.
 *
 * The upstream call is gated on `token || cookie`, not on `token` alone: a
 * browser can hold skyline's own `session` cookie and no `cloudfarm.token`.
 * Gating on the token alone would skip the upstream call entirely, leaving
 * that `session` cookie — which every `/api/v1/*` call authenticates on —
 * live after sign-out. Sending whatever credential is available is strictly
 * better than skipping the call; whether skyline's `/logout` accepts a
 * cookie-only call is not known.
 *
 * Does not go through `../_lib/exchange.ts`: that module strips the caller's
 * `x-auth-token` because those four endpoints get the token from the request
 * body/cookie exchange itself. Logout is the opposite direction — it needs
 * the token read back OUT of our own cookie to present upstream.
 */
import { clearedTokenCookie, crossSiteRejection, readToken } from "@/lib/server/session-cookie";
import { skylineApiUrl } from "@/lib/server/skyline-proxy";

/** Same convention as `src/lib/server/feedback/upstream.ts` against the same host. */
const LOGOUT_TIMEOUT_MS = 5_000;

export async function POST(req: Request): Promise<Response> {
  const rejected = crossSiteRejection(req);
  if (rejected) return rejected;

  const headers = new Headers();
  headers.set("cache-control", "no-store");

  const token = readToken(req);
  const cookie = req.headers.get("cookie");
  if (token || cookie) {
    try {
      // `skylineApiUrl`: a plain `/api/v1/logout` 404s upstream, and this
      // route answers 204 regardless — so a wrong URL would leave skyline’s
      // session unrevoked while the UI reported a clean sign-out.
      const upstream = await fetch(skylineApiUrl("/logout"), {
        method: "POST",
        headers: {
          ...(token ? { "x-auth-token": token } : {}),
          ...(cookie ? { cookie } : {}),
        },
        cache: "no-store",
        // A hung — not failed — skyline would otherwise hold the request open
        // to undici's 300s default, blocking sign-out for five minutes: the
        // exact outcome this route exists to prevent.
        signal: AbortSignal.timeout(LOGOUT_TIMEOUT_MS),
      });
      for (const setCookie of upstream.headers.getSetCookie()) {
        headers.append("set-cookie", setCookie);
      }
      // Drain the body so the undici connection is released promptly rather
      // than held until GC. The response is 204/best-effort either way — the
      // bytes themselves are never used.
      await upstream.arrayBuffer().catch(() => undefined);
    } catch {
      // Best-effort: the local session still ends below regardless of why
      // skyline could not be reached, answered slowly, or timed out.
    }
  }

  headers.append("set-cookie", clearedTokenCookie(req));
  return new Response(null, { status: 204, headers });
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
