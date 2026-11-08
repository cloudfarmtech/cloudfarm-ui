/**
 * neutron-errors.ts — parse Neutron's error envelope so callers can surface the
 * service message verbatim on a toast (e.g. `409 SecurityGroupInUse`,
 * `SecurityGroupCannotRemoveDefault`, a `400` invalid-rule combo, or a `409`
 * duplicate rule).
 *
 * Neutron wraps errors as `{ "NeutronError": { type, message, detail } }`.
 */

import { ApiError } from "@/lib/api";

/** Pull Neutron's `message` (falling back to `detail`) from a raw response body. */
export function neutronMessageFromBody(body: string | undefined): string | null {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body) as {
      NeutronError?: { message?: string; detail?: string; type?: string };
    };
    const msg = parsed?.NeutronError?.message ?? parsed?.NeutronError?.detail;
    return typeof msg === "string" && msg.trim() ? msg.trim() : null;
  } catch {
    return null;
  }
}

/**
 * A user-facing message for a thrown Neutron error, preferring the service's own
 * message. Returns null when the error is not a recognizable `ApiError`/Neutron
 * fault so the caller can keep its own default.
 */
export function neutronErrorMessage(err: unknown): string | null {
  if (err instanceof ApiError) {
    const msg = neutronMessageFromBody(err.body);
    if (msg) return msg;
    const m = (err.message ?? "").trim();
    return m || null;
  }
  if (err instanceof Error && err.message) return err.message;
  return null;
}
