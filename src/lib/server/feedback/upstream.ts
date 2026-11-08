/**
 * The two outbound calls the feedback route makes.
 *
 * Session check: skyline's `GET /profile`, reached the same way the browser
 * reaches it (`skylineApiUrl()`), with `X-Auth-Token` (read by the route
 * from the HttpOnly session cookie, never from a client header — see
 * `@/lib/server/session-cookie`) and the request's cookies forwarded. 401/403
 * means the caller is not signed in; anything else means WE could not check,
 * which is a 503, not the user's fault.
 *
 * Issue create: GitLab's `POST /projects/:id/issues` with the server-held
 * token. The response body is never returned to a caller — it can describe
 * the project — only the status line is.
 */
import { skylineApiUrl } from "@/lib/server/skyline-proxy";
import type { FeedbackConfig } from "./config";
import type { GitLabIssuePayload } from "./issue";

export interface SessionIdentity {
  userId: string;
  user: string;
  project: string;
}

export type SessionCheck = { ok: true; identity: SessionIdentity } | { ok: false; status: 401 | 503 };
export type IssueCreate = { ok: true } | { ok: false; error: string };

const PROFILE_TIMEOUT_MS = 5_000;
const GITLAB_TIMEOUT_MS = 10_000;

export async function verifySession(token: string, cookie: string | null): Promise<SessionCheck> {
  const headers = new Headers({ "X-Auth-Token": token, Accept: "application/json" });
  if (cookie) headers.set("Cookie", cookie);
  let res: Response;
  try {
    res = await fetch(skylineApiUrl("/profile"), {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(PROFILE_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, status: 503 };
  }
  if (res.status === 401 || res.status === 403) return { ok: false, status: 401 };
  if (!res.ok) return { ok: false, status: 503 };

  let profile: { user?: { id?: unknown; name?: unknown }; project?: { name?: unknown } };
  try {
    profile = (await res.json()) as typeof profile;
  } catch {
    return { ok: false, status: 503 };
  }
  const userId = profile.user?.id;
  if (typeof userId !== "string" || !userId) return { ok: false, status: 503 };
  return {
    ok: true,
    identity: {
      userId,
      user: typeof profile.user?.name === "string" ? profile.user.name : userId,
      project: typeof profile.project?.name === "string" ? profile.project.name : "",
    },
  };
}

export async function createGitLabIssue(
  config: FeedbackConfig,
  payload: GitLabIssuePayload,
): Promise<IssueCreate> {
  const url = `${config.gitlabUrl}/api/v4/projects/${encodeURIComponent(config.project)}/issues`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "PRIVATE-TOKEN": config.token, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      cache: "no-store",
      signal: AbortSignal.timeout(GITLAB_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, error: "GitLab did not answer" };
  }
  if (res.status === 201) return { ok: true };
  return { ok: false, error: `GitLab answered ${res.status} ${res.statusText}`.trimEnd() };
}
