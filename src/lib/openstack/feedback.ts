/**
 * Client transport for the feedback endpoint (`src/app/api/feedback/route.ts`).
 *
 * Same-origin, through `apiFetch` so cookie mode and 401 sign-out behave like
 * every other call. The route reads the token from the HttpOnly cookie itself. The endpoint answers faults
 * as `{ error: string }`, which the canonical parser reads, and `sendFeedback`
 * rethrows a plain Error the notification layer renders verbatim.
 */
import { apiFetch } from "@/lib/api";
import type { FeedbackRequest } from "@/lib/feedback-contract";
import { parseOpenStackError } from "@/lib/openstack/errors";

export type { FeedbackRequest };

const GENERIC_FAULT = "Please try again.";

export function feedbackFault(err: unknown): string {
  return parseOpenStackError(err, GENERIC_FAULT).message;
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
