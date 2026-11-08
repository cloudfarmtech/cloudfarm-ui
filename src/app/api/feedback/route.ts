/**
 * Feedback endpoint: bug reports and feature requests filed as GitLab issues.
 *
 *   GET  /api/feedback  → { enabled }   whether the installation is configured
 *   POST /api/feedback  → 201 { ok }    creates the issue
 *
 * Order of checks on POST, each ending the request on failure:
 *   403 cross-site · 404 feature off · 400 body · 401/503 session · 429 rate · 502 GitLab.
 * No response carries the GitLab host, the token, or GitLab's response body.
 */
import { NextResponse, type NextRequest } from "next/server";

import { loadFeedbackConfig } from "@/lib/server/feedback/config";
import { renderIssue } from "@/lib/server/feedback/issue";
import { feedbackLimiter } from "@/lib/server/feedback/limiter";
import { createGitLabIssue, verifySession } from "@/lib/server/feedback/upstream";
import { validateFeedbackBody } from "@/lib/server/feedback/validate";
import { crossSiteRejection, readToken } from "@/lib/server/session-cookie";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fault(error: string, status: number): NextResponse {
  return NextResponse.json({ error }, { status });
}

export async function GET() {
  return NextResponse.json({ enabled: loadFeedbackConfig().enabled });
}

export async function POST(req: NextRequest) {
  // Ambient credential, confused-deputy risk: refused before anything else —
  // including the feature-flag check, since that is free and tells a prober
  // nothing extra, but every check after it costs work or reaches skyline.
  const rejected = crossSiteRejection(req);
  if (rejected) return rejected;

  const state = loadFeedbackConfig();
  if (!state.enabled) return fault("Not found", 404);

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fault("body: must be a JSON object", 400);
  }
  const valid = validateFeedbackBody(raw);
  if (!valid.ok) return fault(valid.error, 400);

  // Only the server may mint this, from the HttpOnly cookie — never from a
  // header the client sent.
  const token = readToken(req);
  if (!token) return fault("Sign in to send feedback", 401);
  const session = await verifySession(token, req.headers.get("cookie"));
  if (!session.ok) {
    return session.status === 401
      ? fault("Sign in to send feedback", 401)
      : fault("Couldn't verify your session", 503);
  }

  if (!feedbackLimiter.hit(session.identity.userId)) {
    return fault("Too many reports, try again in a few minutes", 429);
  }

  const issue = renderIssue(valid.body, {
    reporter: { user: session.identity.user, project: session.identity.project },
  });
  const created = await createGitLabIssue(state.config, issue);
  if (!created.ok) return fault(created.error, 502);

  return NextResponse.json({ ok: true }, { status: 201 });
}
