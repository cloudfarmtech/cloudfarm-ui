/**
 * Feedback contract shared across the trust boundary.
 *
 * Pure types and constants only — no imports. The server (`src/lib/server/
 * feedback/validate.ts`) and the browser (`src/lib/openstack/feedback.ts`,
 * `src/components/console/FeedbackDialog.tsx`) both depend on this file so
 * the shape and the length limits can never drift apart; the client must
 * never import from `src/lib/server`, which is why this lives outside it.
 */

export type FeedbackType = "bug" | "feature";

export interface FeedbackBody {
  type: FeedbackType;
  title: string;
  description: string;
  /** The host the user sees in the browser (`window.location.host`); lowercased server-side. */
  cluster: string;
  user_agent: string;
}

/** Same shape, named for the client side of the boundary. */
export type FeedbackRequest = FeedbackBody;

export const FEEDBACK_LIMITS = { title: 200, description: 5000, cluster: 253, user_agent: 500 } as const;
