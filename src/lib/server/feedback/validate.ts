/**
 * Strict validation of the feedback request body.
 *
 * The client enforces the same rules before sending; the server repeats them
 * because it does not trust the client. Every failure names the field, and the
 * first failure wins — the route turns it into a 400.
 */

import { FEEDBACK_LIMITS, type FeedbackBody, type FeedbackType } from "@/lib/feedback-contract";

export type { FeedbackBody, FeedbackType };
export { FEEDBACK_LIMITS };

export type ValidationResult = { ok: true; body: FeedbackBody } | { ok: false; error: string };

const KEYS = ["type", "title", "description", "cluster", "user_agent"] as const;

/** RFC 1123 host labels, optional `:port`; or a bracketed IPv6 literal. */
const HOSTNAME =
  /^(?!-)[a-z0-9-]{1,63}(?<!-)(?:\.(?!-)[a-z0-9-]{1,63}(?<!-))*(?::\d{1,5})?$/i;
const IPV6_LITERAL = /^\[[0-9a-f:.]+\](?::\d{1,5})?$/i;

function fail(error: string): ValidationResult {
  return { ok: false, error };
}

function stringField(
  obj: Record<string, unknown>,
  key: keyof typeof FEEDBACK_LIMITS,
  required: boolean,
): { ok: true; value: string } | { ok: false; error: string } {
  const raw = obj[key];
  if (typeof raw !== "string") return { ok: false, error: `${key}: must be a string` };
  const value = raw.trim();
  if (required && !value) return { ok: false, error: `${key}: required` };
  if (value.length > FEEDBACK_LIMITS[key]) {
    return { ok: false, error: `${key}: must be ${FEEDBACK_LIMITS[key]} characters or fewer` };
  }
  return { ok: true, value };
}

export function validateFeedbackBody(input: unknown): ValidationResult {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return fail("body: must be a JSON object");
  }
  const obj = input as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!(KEYS as readonly string[]).includes(key)) return fail(`${key}: unknown field`);
  }

  if (obj.type !== "bug" && obj.type !== "feature") return fail("type: must be bug or feature");

  const title = stringField(obj, "title", true);
  if (!title.ok) return fail(title.error);
  const description = stringField(obj, "description", true);
  if (!description.ok) return fail(description.error);

  const cluster = stringField(obj, "cluster", true);
  if (!cluster.ok) return fail(cluster.error);
  const host = cluster.value.toLowerCase();
  if (!HOSTNAME.test(host) && !IPV6_LITERAL.test(host)) return fail("cluster: must be a hostname");
  const port = host.match(/:(\d+)$/)?.[1];
  if (port && Number(port) > 65535) return fail("cluster: must be a hostname");

  const userAgent = stringField(obj, "user_agent", false);
  if (!userAgent.ok) return fail(userAgent.error);

  return {
    ok: true,
    body: {
      type: obj.type,
      title: title.value,
      description: description.value,
      cluster: host,
      user_agent: userAgent.value,
    },
  };
}
