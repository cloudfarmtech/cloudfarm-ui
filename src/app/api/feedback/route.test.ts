// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, POST } from "./route";
import { feedbackLimiter } from "@/lib/server/feedback/limiter";
import { resetFeedbackConfigWarnings } from "@/lib/server/feedback/config";
import { TOKEN_COOKIE } from "@/lib/server/session-cookie";

const fetchMock = vi.fn();

const env = {
  FEEDBACK_ENABLED: "true",
  FEEDBACK_GITLAB_URL: "https://gitlab.test",
  FEEDBACK_GITLAB_PROJECT: "group/cloudfarm-ui",
  FEEDBACK_GITLAB_TOKEN: "glpat-secret",
  SKYLINE_PROXY_TARGET: "http://skyline.test/api/v1",
};

const body = {
  type: "bug",
  title: "Volume list does not refresh",
  description: "Deleted a volume, the row stayed.",
  cluster: "cloud.example.com",
  user_agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140.0.0.0 Safari/537.36",
};

function json(status: number, data: unknown, statusText = "") {
  return new Response(JSON.stringify(data), { status, statusText, headers: { "content-type": "application/json" } });
}

/** fetch stub routing by host: skyline profile vs GitLab. */
function upstream(opts: { profile?: Response; gitlab?: Response | Error }) {
  fetchMock.mockImplementation(async (url: string) => {
    if (url.startsWith("http://skyline.test/")) {
      return opts.profile ?? json(200, { user: { id: "u-1", name: "demo-user" }, project: { name: "demo" } });
    }
    if (url.startsWith("https://gitlab.test/")) {
      if (opts.gitlab instanceof Error) throw opts.gitlab;
      return opts.gitlab ?? json(201, { iid: 1 });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
}

function post(
  data: unknown,
  headers: Record<string, string> = { cookie: `${TOKEN_COOKIE}=tok; session=s` },
) {
  return POST(
    new NextRequest("http://ui.test/api/feedback", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof data === "string" ? data : JSON.stringify(data),
    }),
  );
}

let savedEnv: NodeJS.ProcessEnv;
beforeEach(() => {
  savedEnv = { ...process.env };
  Object.assign(process.env, env);
  vi.stubGlobal("fetch", fetchMock);
  feedbackLimiter.reset();
  resetFeedbackConfigWarnings();
});
afterEach(() => {
  process.env = savedEnv;
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("GET /api/feedback", () => {
  it("answers only the enabled flag", async () => {
    await expect((await GET()).json()).resolves.toEqual({ enabled: true });
    delete process.env.FEEDBACK_GITLAB_TOKEN;
    await expect((await GET()).json()).resolves.toEqual({ enabled: false });
    process.env.FEEDBACK_ENABLED = "false";
    await expect((await GET()).json()).resolves.toEqual({ enabled: false });
  });
});

describe("POST /api/feedback", () => {
  it("404s when the feature is off, before reading anything", async () => {
    process.env.FEEDBACK_ENABLED = "false";
    const res = await post(body);
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("400s invalid JSON and a bad field, naming it, before any upstream call", async () => {
    expect((await post("{not json")).status).toBe(400);
    const res = await post({ ...body, extra: 1 });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "extra: unknown field" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("401s without a token and when skyline rejects it", async () => {
    upstream({});
    expect((await post(body, {})).status).toBe(401);
    upstream({ profile: json(401, {}) });
    const res = await post(body);
    expect(res.status).toBe(401);
    expect(fetchMock.mock.calls.every(([u]) => String(u).startsWith("http://skyline.test/"))).toBe(true);
  });

  it("503s when skyline cannot be reached, with the friendly fault", async () => {
    upstream({ profile: json(502, {}) });
    const res = await post(body);
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: "Couldn't verify your session" });
  });

  it("429s the sixth report from one user inside the window", async () => {
    upstream({});
    for (let i = 0; i < 5; i++) expect((await post(body)).status).toBe(201);
    const res = await post(body);
    expect(res.status).toBe(429);
    await expect(res.json()).resolves.toEqual({ error: "Too many reports, try again in a few minutes" });
    expect(fetchMock.mock.calls.filter(([u]) => String(u).startsWith("https://gitlab.test/")).length).toBe(5);
  });

  it("502s a GitLab rejection with only the status line, and a network failure", async () => {
    upstream({ gitlab: json(403, { message: "project secret" }, "Forbidden") });
    let res = await post(body);
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).toContain("GitLab answered 403 Forbidden");
    expect(text).not.toContain("project secret");
    expect(text).not.toContain("gitlab.test");
    expect(text).not.toContain("glpat");

    upstream({ gitlab: new Error("ETIMEDOUT") });
    res = await post(body);
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toEqual({ error: "GitLab did not answer" });
  });

  it("201s on the happy path and sends exactly the expected issue", async () => {
    upstream({});
    const res = await post(body);
    expect(res.status).toBe(201);
    await expect(res.json()).resolves.toEqual({ ok: true });

    const gitlab = fetchMock.mock.calls.find(([u]) => String(u).startsWith("https://gitlab.test/")) as [string, RequestInit];
    expect(gitlab[0]).toBe("https://gitlab.test/api/v4/projects/group%2Fcloudfarm-ui/issues");
    expect(new Headers(gitlab[1].headers).get("private-token")).toBe("glpat-secret");
    const sent = JSON.parse(String(gitlab[1].body)) as { title: string; description: string; labels: string };
    expect(sent.title).toBe("[bug] cloud.example.com: Volume list does not refresh");
    expect(sent.labels).toBe("feedback::bug,from-ui");
    expect(sent.description).toContain("**Reporter:** demo-user / project demo");
    expect(sent.description).toContain(" ```text\n Deleted a volume, the row stayed.\n ```");
  });

  // The token cookie's `Path=/api` attaches it to every `/api` mount, this one
  // included. The skyline profile call forwards the cookie for session
  // verification (asserted elsewhere); the GitLab call must not — it is a
  // separate request authenticated with `PRIVATE-TOKEN` alone, to a third party
  // the cookie has no business reaching. This test fails if a change to
  // `createGitLabIssue` starts forwarding it.
  it("pins that the GitLab call carries no Cookie header at all", async () => {
    upstream({});
    await post(body);
    const gitlab = fetchMock.mock.calls.find(([u]) => String(u).startsWith("https://gitlab.test/")) as [
      string,
      RequestInit,
    ];
    expect(new Headers(gitlab[1].headers).has("cookie")).toBe(false);
  });

  it("renders just the user when the profile carries no project", async () => {
    upstream({ profile: json(200, { user: { id: "u-1", name: "demo-user" }, project: {} }) });
    await post(body);
    const gitlab = fetchMock.mock.calls.find(([u]) => String(u).startsWith("https://gitlab.test/")) as [string, RequestInit];
    const sent = JSON.parse(String(gitlab[1].body)) as { description: string };
    expect(sent.description).toContain("**Reporter:** demo-user\n");
    expect(sent.description).not.toContain("/ project");
  });

  it("ignores a client-supplied X-Auth-Token and uses the cookie", async () => {
    upstream({});
    const res = await post(body, { "x-auth-token": "attacker", cookie: `${TOKEN_COOKIE}=real; session=s` });

    expect(res.status).toBe(201);
    const profileCall = fetchMock.mock.calls.find(([u]) => String(u).startsWith("http://skyline.test/")) as [
      string,
      RequestInit,
    ];
    expect(new Headers(profileCall[1].headers).get("x-auth-token")).toBe("real");
  });

  it("sends no X-Auth-Token at all when there is no cookie", async () => {
    const res = await post(body, { "x-auth-token": "attacker" });

    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a cross-site request before reaching upstream", async () => {
    const res = await post(body, { "sec-fetch-site": "cross-site", cookie: `${TOKEN_COOKIE}=real; session=s` });

    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
