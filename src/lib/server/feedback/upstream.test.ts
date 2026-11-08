// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGitLabIssue, verifySession } from "./upstream";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  process.env.SKYLINE_PROXY_TARGET = "http://skyline.test/api/v1";
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  delete process.env.SKYLINE_PROXY_TARGET;
});

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("verifySession", () => {
  it("GETs /profile with the token and cookie and returns the identity", async () => {
    fetchMock.mockResolvedValueOnce(
      json(200, { user: { id: "u-1", name: "demo-user" }, project: { id: "p-1", name: "demo" } }),
    );
    const r = await verifySession("tok", "session=abc");
    expect(r).toEqual({ ok: true, identity: { userId: "u-1", user: "demo-user", project: "demo" } });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://skyline.test/api/v1/profile");
    const headers = new Headers(init.headers);
    expect(headers.get("x-auth-token")).toBe("tok");
    expect(headers.get("cookie")).toBe("session=abc");
    expect(init.cache).toBe("no-store");
  });

  it("omits the cookie header when there is none", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { user: { id: "u", name: "n" }, project: { name: "p" } }));
    await verifySession("tok", null);
    expect(new Headers((fetchMock.mock.calls[0] as [string, RequestInit])[1].headers).has("cookie")).toBe(false);
  });

  it("maps 401 and 403 to 401, everything else to 503", async () => {
    fetchMock.mockResolvedValueOnce(json(401, {}));
    expect(await verifySession("t", null)).toEqual({ ok: false, status: 401 });
    fetchMock.mockResolvedValueOnce(json(403, {}));
    expect(await verifySession("t", null)).toEqual({ ok: false, status: 401 });
    fetchMock.mockResolvedValueOnce(json(500, {}));
    expect(await verifySession("t", null)).toEqual({ ok: false, status: 503 });
    fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    expect(await verifySession("t", null)).toEqual({ ok: false, status: 503 });
    fetchMock.mockResolvedValueOnce(json(200, { nope: true }));
    expect(await verifySession("t", null)).toEqual({ ok: false, status: 503 });
  });
});

describe("createGitLabIssue", () => {
  const config = { gitlabUrl: "https://gitlab.test", project: "group/cloudfarm-ui", token: "glpat-x" };
  const payload = { title: "t", description: "d", labels: "feedback::bug,from-ui" };

  it("POSTs the issue with PRIVATE-TOKEN to the encoded project path", async () => {
    fetchMock.mockResolvedValueOnce(json(201, { iid: 7 }));
    expect(await createGitLabIssue(config, payload)).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://gitlab.test/api/v4/projects/group%2Fcloudfarm-ui/issues");
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers);
    expect(headers.get("private-token")).toBe("glpat-x");
    expect(headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual(payload);
  });

  it("reports status and statusText only, never the body", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: "secret project detail" }), { status: 401, statusText: "Unauthorized" }),
    );
    expect(await createGitLabIssue(config, payload)).toEqual({ ok: false, error: "GitLab answered 401 Unauthorized" });
  });

  it("reports a network failure without the host", async () => {
    fetchMock.mockRejectedValueOnce(new Error("connect ETIMEDOUT https://gitlab.test"));
    expect(await createGitLabIssue(config, payload)).toEqual({ ok: false, error: "GitLab did not answer" });
  });
});
