/**
 * Feedback configuration, read from the server environment.
 *
 * Read at REQUEST time, never at module scope: a module-level constant can be
 * folded into the artifact at build time, which is the freezing
 * `src/lib/server/skyline-proxy.ts` exists to undo. One artifact deploys to
 * every cloud; the switch is a deployment-time answer.
 *
 * None of these variables is NEXT_PUBLIC_. The token never reaches the browser.
 *
 * `env` is typed `Partial<NodeJS.ProcessEnv>`, not `NodeJS.ProcessEnv`: Next's
 * `next-env.d.ts` globally augments `NodeJS.ProcessEnv` with a non-optional
 * `NODE_ENV`, which would force every caller (including every test) to supply
 * one. `Partial` keeps the index signature and `process.env` as the default,
 * with no change to runtime behaviour.
 */

export interface FeedbackConfig {
  /** GitLab origin without `/api/v4`, e.g. `https://gitlab.example.com`. */
  gitlabUrl: string;
  /** Project path (`group/name`) or numeric id; URL-encoded by the caller. */
  project: string;
  /**
   * Project access token: role Guest, scope `api`, dedicated to feedback. Guest is
   * enough because this feature makes exactly one call — `POST /projects/:id/issues`,
   * setting labels as the issue is created — which Guest permits; a second call, or
   * setting a label after creation, would start failing with an unhelpful 403.
   */
  token: string;
}

export type FeedbackConfigState =
  | { enabled: true; config: FeedbackConfig }
  | { enabled: false; reason: "disabled" | `missing ${string}` };

const REQUIRED = ["FEEDBACK_GITLAB_URL", "FEEDBACK_GITLAB_PROJECT", "FEEDBACK_GITLAB_TOKEN"] as const;

export function readFeedbackConfig(env: Partial<NodeJS.ProcessEnv> = process.env): FeedbackConfigState {
  if (env.FEEDBACK_ENABLED !== "true") return { enabled: false, reason: "disabled" };
  for (const key of REQUIRED) {
    if (!env[key]?.trim()) return { enabled: false, reason: `missing ${key}` };
  }
  return {
    enabled: true,
    config: {
      gitlabUrl: env.FEEDBACK_GITLAB_URL!.trim().replace(/\/+$/, ""),
      project: env.FEEDBACK_GITLAB_PROJECT!.trim(),
      token: env.FEEDBACK_GITLAB_TOKEN!.trim(),
    },
  };
}

/** Reasons already logged — one line per misconfiguration per process, not per request. */
const warned = new Set<string>();

/**
 * `readFeedbackConfig` plus a one-line log when the switch is on but a GitLab
 * variable is missing. "disabled" is a normal state and is
 * never logged.
 */
export function loadFeedbackConfig(
  env: Partial<NodeJS.ProcessEnv> = process.env,
  warn: (line: string) => void = console.warn,
): FeedbackConfigState {
  const state = readFeedbackConfig(env);
  if (!state.enabled && state.reason !== "disabled" && !warned.has(state.reason)) {
    warned.add(state.reason);
    const variable = state.reason.slice("missing ".length);
    warn(`feedback: FEEDBACK_ENABLED=true but ${variable} is not set; the feature stays off`);
  }
  return state;
}

/** Tests only. */
export function resetFeedbackConfigWarnings(): void {
  warned.clear();
}
