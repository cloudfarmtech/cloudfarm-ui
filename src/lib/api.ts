/**
 * api.ts — base HTTP client for the skyline-apiserver backend and the
 * `/api/openstack/*` mounts.
 *
 * Rules:
 * - The browser never holds the Keystone token. `credentials: "include"`
 *   carries the HttpOnly token cookie (and skyline's own `session` cookie) on
 *   every request; the `/api/auth/*` and `/api/openstack/*` mounts read the
 *   token cookie server-side and inject `X-Auth-Token` there. There is no
 *   header for this module to set.
 * - No raw `fetch` in components — go through TanStack Query hooks that call here.
 */

import { handleSessionExpired } from "./session-expiry";

export const API_BASE =
  process.env.NEXT_PUBLIC_SKYLINE_API_BASE?.replace(/\/$/, "") ?? "/api/v1";

export class ApiError extends Error {
  readonly status: number;
  readonly code: "auth" | "unavailable" | "validation" | "unknown";
  /**
   * Raw response body text, captured so a CALLER can opt to surface a specific
   * service message verbatim (e.g. Neutron's `400 ExternalGatewayForFloatingIP
   * NotFound`). The user-facing `message` stays generic; only callers that
   * explicitly parse `body` ever reveal service detail.
   */
  readonly body?: string;

  constructor(
    message: string,
    status: number,
    code: ApiError["code"] = "unknown",
    body?: string,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

export interface ApiRequestOptions extends RequestInit {
  /**
   * When false, a 401 is this call's own answer (e.g. bad login credentials),
   * not an expired session — so it does not trigger the global 401 →
   * `handleSessionExpired()` sign-out below. That is the only thing this flag
   * gates: `credentials: "include"` sends every cookie (the token cookie
   * included) regardless of its value.
   */
  authenticated?: boolean;
  /**
   * Opt this call OUT of the global 401 → sign-out behaviour. Set it on the rare
   * endpoint where a 401 is a per-request credential challenge, not an expired
   * session — e.g. Keystone's self-service change-password, which returns 401
   * when the supplied `original_password` is wrong. The 401 still throws an
   * `ApiError` (status 401) for the caller to surface inline; it just does not
   * clear the session or redirect to /login.
   */
  suppressAuthRedirect?: boolean;
  /**
   * Success-body character decode. Default `"utf-8"` (via `res.text()`).
   * `"latin-1"` reads the raw bytes 1:1 (every byte 0x00-0xFF → the same code
   * point, lossless) BEFORE parsing — used ONLY by the Nova console-log read,
   * whose plaintext `output` is not guaranteed UTF-8: the ESC
   * (0x1b) byte and high bytes survive intact instead of being mojibaked to
   * U+FFFD by a UTF-8 pass. Never make this the default — it corrupts legit
   * multibyte UTF-8; it is safe here only because a boot log is ASCII-dominant.
   */
  decode?: "utf-8" | "latin-1";
}

/** Map an HTTP status to a stable ApiError code the UI can branch on. */
function codeForStatus(status: number): ApiError["code"] {
  if (status === 401 || status === 403) return "auth";
  if (status === 422) return "validation";
  if (status === 0 || status >= 500) return "unavailable";
  return "unknown";
}

/**
 * Thin fetch wrapper around the skyline-apiserver.
 *
 * - No `X-Auth-Token` is ever set here — the browser does not hold the token.
 *   `credentials: "include"` is always set so the HttpOnly token cookie and
 *   the skyline session cookie both ride along on same-origin calls
 *   (`/api/v1/*`, `/api/auth/*`, `/api/openstack/*`), and the server-side
 *   mounts read the token cookie themselves.
 * - Errors are normalized to `ApiError` with a stable `code` so the UI can
 *   distinguish "auth" (bad credentials) from "unavailable" (network/5xx)
 *   without ever seeing raw API/stack detail.
 */
export async function apiFetch<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const res = await apiRequest(path, options);

  // 204 No Content — or ANY 2xx with an empty body. OpenStack action endpoints
  // (POST /servers/{id}/action — start/stop/reboot/shelve/lock/pause/…) return
  // 202 Accepted with NO body, so we must not call res.json() blindly: it throws
  // "Unexpected end of JSON input" on an empty body and turns a SUCCESSFUL action
  // into a false "Action failed" toast. Read text, parse only when non-empty.
  //
  // The 204 is DRAINED rather than returned from directly, and the `await` is
  // the whole point. A response that arrives over the NETWORK has a body stream
  // even when the status forbids content — `res.body` is an empty
  // `ReadableStream`, not `null` (null is only how the `Response` CONSTRUCTOR
  // represents a null-body status). Returning without touching it leaves that
  // stream unread, so the browser cancels it the moment the Response is
  // dropped and reports the finished request as `net::ERR_ABORTED` a few
  // milliseconds after its own 204 landed. Every destructive path answers 204
  // and goes through here, so an unread stream would make one DELETE look like
  // two requests in the Network panel.
  if (res.status === 204) {
    await res.text();
    return undefined as T;
  }
  // `latin-1` reads the raw bytes losslessly (see `decode` doc) so the console
  // log's ESC / high bytes survive; every other call takes the UTF-8 `text()`.
  const text =
    options.decode === "latin-1"
      ? new TextDecoder("latin1").decode(await res.arrayBuffer())
      : await res.text();
  return (text ? (JSON.parse(text) as T) : (undefined as T));
}

/**
 * The same request contract as `apiFetch`, but resolving the raw `Response`
 * instead of a decoded body — cookie mode, 401 sign-out and `ApiError`
 * normalization all identical, because `apiFetch` is implemented on top of
 * this.
 *
 * Use it ONLY where the answer is not in the body:
 *   - Swift `HEAD` reads, whose entire payload is response headers
 *     (`x-container-bytes-used`, `x-container-object-count`,
 *     `x-container-read`) and which have no body at all;
 *   - a future streaming/blob read whose bytes must not go through `JSON.parse`.
 *
 * Anything that returns JSON should keep calling `apiFetch` — this exists so a
 * service client never has to re-implement the transport rules (and, in
 * particular, never silently drops the 401 → `handleSessionExpired()` branch
 * that keeps one screen from staying signed in after every other has signed
 * out).
 */
export async function apiRequest(
  path: string,
  { authenticated = true, headers, suppressAuthRedirect = false, decode: _decode, ...init }: ApiRequestOptions = {},
): Promise<Response> {
  // Paths that are already absolute under /api/ (e.g. /api/openstack/* and
  // /api/auth/* proxied server-side, or any future /api/ sub-tree) are used
  // verbatim. Only relative paths like /extension/... get the skyline
  // API_BASE prefix (normally "/api/v1").
  const url =
    path.startsWith("http") || path.startsWith("/api/")
      ? path
      : `${API_BASE}${path}`;

  const finalHeaders = new Headers(headers);
  if (!finalHeaders.has("Content-Type") && init.body) {
    finalHeaders.set("Content-Type", "application/json");
  }

  let res: Response;
  try {
    res = await fetch(url, {
      // The browser HTTP cache must never answer a console read. It is not a
      // belt-and-braces line: the object store's container listing comes back
      // with `Last-Modified` and NO `Cache-Control`, which is exactly the shape
      // a browser caches HEURISTICALLY — Chrome's freshness window is 10% of
      // (Date − Last-Modified). RGW sets a container's `Last-Modified` to the
      // bucket's CREATION time and never bumps it on an object write, so the
      // window is 10% of the bucket's AGE and only grows: a bucket made ten
      // minutes ago hides an upload or a delete for a minute, an older one for
      // days.
      //
      // It sits BEFORE the spread so a caller can still override it.
      cache: "no-store",
      ...init,
      headers: finalHeaders,
      // Send/receive the skyline session cookie (login Set-Cookie + subsequent
      // authenticated calls such as /switch_project and /profile).
      credentials: "include",
    });
  } catch {
    // Network failure / DNS / CORS — treat as a transient outage.
    throw new ApiError(
      "The service is temporarily unavailable.",
      0,
      "unavailable",
    );
  }

  if (!res.ok) {
    // Expired/revoked keystone token on an authenticated call: sign out and
    // redirect to /login instead of surfacing an auth error in the admin UI.
    // 403 (forbidden) is a real permission error and is left to flow through as
    // a normal ApiError; only 401 signs out.
    // `/login` itself is unauthenticated, so bad-credentials 401s are unaffected.
    if (authenticated && res.status === 401 && !suppressAuthRedirect) {
      handleSessionExpired();
    }
    // Drain the body so the connection is freed. The default user-facing
    // `message` stays generic; the raw text is kept on `ApiError.body`
    // only for callers that explicitly opt to surface a specific service
    // message (e.g. the FIP-allocate Neutron 400 passthrough).
    const body = await res.text().catch(() => undefined);
    throw new ApiError(
      `Request failed (${res.status}).`,
      res.status,
      codeForStatus(res.status),
      body,
    );
  }

  return res;
}
