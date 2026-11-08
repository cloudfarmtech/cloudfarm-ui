/**
 * Renders one feedback submission as a GitLab issue.
 *
 * The user's text sits inside a fenced `text` block ON PURPOSE. GitLab executes
 * quick actions found in a description created through the API
 * (`/confidential`, `/assign @user`, `/close`) and resolves `@mentions` and
 * `#123` references. Inside a fence they are inert. If the text itself holds a
 * backtick run, the fence is one backtick longer than the longest run
 * (CommonMark: a fence closes only on a run at least as long as its opener).
 *
 * The fence, every line of the user's text and the closing fence are also
 * indented by exactly one space. This does not change the rendered body —
 * CommonMark permits up to three spaces of fence indentation and strips that
 * indent back off the content — but it defeats GitLab's quick-action
 * extractor on releases before 16.7, whose code-block exclusion only
 * recognised a three-backtick closer at column 0 and so missed a longer,
 * length-matched fence; the indent puts every inner line off column 0
 * regardless of fence length, so the hostile case is closed without
 * depending on which GitLab version renders the issue.
 */
import buildInfo from "../../../../release/build-info.json";
import type { FeedbackBody, FeedbackType } from "./validate";

export interface GitLabIssuePayload {
  title: string;
  description: string;
  /** Comma-separated, the form GitLab's issues API accepts. */
  labels: string;
}

/** GitLab refuses a longer title. */
const TITLE_MAX = 255;
const BROWSER_FALLBACK_MAX = 120;

const TYPE_WORD: Record<FeedbackType, string> = { bug: "Bug report", feature: "Feature request" };

/** `version (artifact_id)`, from the same file `GET /api/version` answers with. */
export function uiVersion(
  info: { version: string | null; artifact_id: string | null } = buildInfo,
): string {
  if (!info.version) return "development";
  return info.artifact_id ? `${info.version} (${info.artifact_id})` : info.version;
}

const FAMILIES: ReadonlyArray<[label: string, pattern: RegExp]> = [
  ["Edge", /\bEdg(?:e|A|iOS)?\/(\d+)/],
  ["Opera", /\bOPR\/(\d+)/],
  ["Firefox", /\bFirefox\/(\d+)/],
  ["Chrome", /\bChrome\/(\d+)/],
  ["Safari", /\bVersion\/(\d+)[^ ]* .*Safari\//],
];

const SYSTEMS: ReadonlyArray<[label: string, pattern: RegExp]> = [
  ["Windows", /Windows NT/],
  ["iOS", /iPhone|iPad|iPod/],
  ["macOS", /Mac OS X/],
  ["Android", /Android/],
  ["Linux", /Linux/],
];

/** Short human rendering of a user agent; the raw string, cut, when unrecognised. */
export function describeBrowser(ua: string): string {
  const trimmed = ua.trim();
  if (!trimmed) return "unknown";
  for (const [family, pattern] of FAMILIES) {
    const m = trimmed.match(pattern);
    if (!m) continue;
    const os = SYSTEMS.find(([, p]) => p.test(trimmed))?.[0];
    const head = `${family} ${m[1]}`;
    return os ? `${head} on ${os}` : head;
  }
  return trimmed.slice(0, BROWSER_FALLBACK_MAX);
}

/** A backtick fence one longer than the longest run in `text`, minimum three. */
export function fenceFor(text: string): string {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return "`".repeat(Math.max(3, longest + 1));
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

export function renderIssue(
  body: FeedbackBody,
  opts: { reporter: { user: string; project: string }; version?: string },
): GitLabIssuePayload {
  const prefix = `[${body.type}] ${body.cluster}: `;
  const room = Math.max(0, TITLE_MAX - prefix.length);
  const title = prefix + oneLine(body.title).slice(0, room);

  const fence = fenceFor(body.description);
  // `verifySession` falls back to an empty string when the profile carries no
  // project name; without this branch that would render a dangling
  // "/ project " rather than just dropping the clause.
  const reporterLine = opts.reporter.project
    ? `**Reporter:** ${oneLine(opts.reporter.user)} / project ${oneLine(opts.reporter.project)}`
    : `**Reporter:** ${oneLine(opts.reporter.user)}`;
  const lines = [
    `**Type:** ${TYPE_WORD[body.type]}`,
    `**Cluster:** ${body.cluster}`,
    `**UI version:** ${opts.version ?? uiVersion()}`,
    `**Browser:** ${describeBrowser(body.user_agent)}`,
    reporterLine,
  ];
  const indentedDescription = body.description
    .split("\n")
    .map((line) => ` ${line}`)
    .join("\n");
  lines.push("", "**Description**", "", ` ${fence}text`, indentedDescription, ` ${fence}`, "");

  return {
    title,
    description: lines.join("\n"),
    labels: `feedback::${body.type},from-ui`,
  };
}
