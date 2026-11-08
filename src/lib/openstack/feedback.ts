/**
 * Client transport for the feedback endpoint (`src/app/api/feedback/route.ts`).
 *
 * Same-origin, through `apiFetch` so cookie mode and 401 sign-out behave like
 * every other call. The route reads the token from the HttpOnly cookie itself. The endpoint answers faults
 * as `{ error: string }`, a flat shape `parseOpenStackError` does not read, so
 * `feedbackFault` lifts it here and `sendFeedback` rethrows a plain Error the
 * notification layer renders verbatim.
 */
import { apiFetch, ApiError } from "@/lib/api";
import type { FeedbackRequest } from "@/lib/feedback-contract";

export type { FeedbackRequest };

const GENERIC_FAULT = "Please try again.";

export function feedbackFault(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.body) {
      try {
        const parsed = JSON.parse(err.body) as { error?: unknown };
        if (typeof parsed.error === "string" && parsed.error.trim()) return parsed.error.trim();
      } catch {
        // not JSON — fall through to the ApiError's own message
      }
    }
    return err.message;
  }
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  return GENERIC_FAULT;
}

export async function fetchFeedbackAvailability(): Promise<boolean> {
  const res = await apiFetch<{ enabled?: boolean } | undefined>("/api/feedback", { authenticated: false });
  return res?.enabled === true;
}

export async function sendFeedback(body: FeedbackRequest): Promise<void> {
  try {
    // No `suppressAuthRedirect` here — deliberate, not an oversight. A 401 from
    // this route means the token is missing or the session is dead, and this
    // console's uniform answer to a dead session is a global sign-out via
    // `apiFetch`. Feedback does not get its own auth carve-out to preserve a
    // draft the user could not have submitted anyway.
    await apiFetch<{ ok: true }>("/api/feedback", { method: "POST", body: JSON.stringify(body) });
  } catch (err) {
    throw new Error(feedbackFault(err));
  }
}
