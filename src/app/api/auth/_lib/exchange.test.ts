// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exchange } from "./exchange";
import { TOKEN_COOKIE } from "@/lib/server/session-cookie";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  process.env.SKYLINE_HOST = "http://skyline.test";
  // Set explicitly rather than left to derive from SKYLINE_HOST: the upstream
  // these routes must call is the Apache-prefixed one (see `skylineApiTarget`),
  // and the expectations below should say so in full.
  process.env.SKYLINE_PROXY_TARGET = "http://skyline.test/api/openstack/skyline/api/v1";
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  delete process.env.SKYLINE_HOST;
  delete process.env.SKYLINE_PROXY_TARGET;
});

function upstreamJson(status: number, body: unknown, extraHeaders: Record<string, string> = {}, statusText = "") {
  const headers = new Headers({ "content-type": "application/json", ...extraHeaders });
  return new Response(JSON.stringify(body), { status, statusText, headers });
}

/** A same-origin, non-cross-site request — no `sec-fetch-site`/`origin`, so
 * `crossSiteRejection` treats it as trusted (see session-cookie.ts). */
function req(headers: Record<string, string> = {}, body?: unknown) {
  return new Request("http://ui.test/api/auth/login", {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const credentials = { username: "demo-user", password: "hunter2" };

describe("exchange", () => {
  it("removes keystone_token from the response body", async () => {
    fetchMock.mockResolvedValueOnce(
      upstreamJson(200, { keystone_token: "tok", keystone_token_exp: "2099-01-01T00:00:00Z", user: { id: "u-1" } }),
    );
    const res = await exchange(req({}, credentials), "/login");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).not.toHaveProperty("keystone_token");
    expect(body.user).toBeDefined();
  });

  it("puts the token in an HttpOnly cookie instead", async () => {
    fetchMock.mockResolvedValueOnce(
      upstreamJson(200, { keystone_token: "tok", keystone_token_exp: "2099-01-01T00:00:00Z" }),
    );
    const res = await exchange(req({}, credentials), "/login");
    const cookies = res.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith(`${TOKEN_COOKIE}=tok`) && c.includes("HttpOnly"))).toBe(true);
  });

  it("relays every upstream Set-Cookie as its own header", async () => {
    const upstream = upstreamJson(200, { keystone_token: "tok", keystone_token_exp: "2099-01-01T00:00:00Z" });
    upstream.headers.append("set-cookie", "session=jwt; Path=/; HttpOnly");
    upstream.headers.append("set-cookie", "time_expired=123; Path=/");
    fetchMock.mockResolvedValueOnce(upstream);
    const cookies = (await exchange(req({}, credentials), "/login")).headers.getSetCookie();
    expect(cookies.filter((c) => c.startsWith("session=")).length).toBe(1);
    expect(cookies.filter((c) => c.startsWith("time_expired=")).length).toBe(1);
  });

  it("leaves keystone_token_exp in the body — the client needs it to schedule renewal", async () => {
    fetchMock.mockResolvedValueOnce(
      upstreamJson(200, { keystone_token: "tok", keystone_token_exp: "2099-01-01T00:00:00Z" }),
    );
    const body = await (await exchange(req({}, credentials), "/login")).json();
    expect(body).toHaveProperty("keystone_token_exp", "2099-01-01T00:00:00Z");
  });

  it("sets Max-Age from keystone_token_exp so a dead token is not sent", async () => {
    const exp = new Date(Date.now() + 3600 * 1000).toISOString();
    fetchMock.mockResolvedValueOnce(upstreamJson(200, { keystone_token: "tok", keystone_token_exp: exp }));
    const cookies = (await exchange(req({}, credentials), "/login")).headers.getSetCookie();
    const tokenCookie = cookies.find((c) => c.startsWith(`${TOKEN_COOKIE}=tok`))!;
    const match = tokenCookie.match(/Max-Age=(\d+)/);
    expect(match).not.toBeNull();
    const maxAge = Number(match![1]);
    expect(maxAge).toBeGreaterThan(3500);
    expect(maxAge).toBeLessThanOrEqual(3600);
  });

  it("omits Max-Age when keystone_token_exp is missing or unparseable", async () => {
    fetchMock.mockResolvedValueOnce(upstreamJson(200, { keystone_token: "tok" }));
    let cookies = (await exchange(req({}, credentials), "/login")).headers.getSetCookie();
    let tokenCookie = cookies.find((c) => c.startsWith(`${TOKEN_COOKIE}=tok`))!;
    expect(tokenCookie).not.toContain("Max-Age");

    fetchMock.mockResolvedValueOnce(upstreamJson(200, { keystone_token: "tok", keystone_token_exp: "not-a-date" }));
    cookies = (await exchange(req({}, credentials), "/login")).headers.getSetCookie();
    tokenCookie = cookies.find((c) => c.startsWith(`${TOKEN_COOKIE}=tok`))!;
    expect(tokenCookie).not.toContain("Max-Age");
  });

  it("passes a non-JSON upstream response through untouched", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("<html><body>bad gateway</body></html>", {
        status: 502,
        headers: { "content-type": "text/html" },
      }),
    );
    const res = await exchange(req({}, credentials), "/login");
    expect(res.status).toBe(502);
    expect(await res.text()).toBe("<html><body>bad gateway</body></html>");
    expect(res.headers.getSetCookie().some((c) => c.startsWith(TOKEN_COOKIE))).toBe(false);
  });

  it("does not mint a live token cookie when the upstream call failed, but clears any previous one", async () => {
    fetchMock.mockResolvedValueOnce(upstreamJson(401, { error: "invalid credentials" }, {}, "Unauthorized"));
    const res = await exchange(req({}, credentials), "/login");
    expect(res.status).toBe(401);
    const cookies = res.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith(`${TOKEN_COOKIE}=`) && !c.includes("Max-Age=0"))).toBe(false);
    // A 401 leaves any previous token cookie in place until its Max-Age unless
    // it is explicitly cleared — a live credential must not be left behind after
    // the UI has already dropped its session.
    expect(cookies.some((c) => c.startsWith(`${TOKEN_COOKIE}=;`) && c.includes("Max-Age=0"))).toBe(true);
  });

  it("strips the token even when the JSON body is mislabelled as text/plain", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ keystone_token: "tok", keystone_token_exp: "2099-01-01T00:00:00Z" }), {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
    );
    const res = await exchange(req({}, credentials), "/login");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).not.toHaveProperty("keystone_token");
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${TOKEN_COOKIE}=tok`))).toBe(true);
  });

  it("does not set a token cookie or strip anything when the body carries no keystone_token", async () => {
    fetchMock.mockResolvedValueOnce(upstreamJson(200, { user: { id: "u-1", name: "demo-user" } }));
    const res = await exchange(req({}, credentials), "/login");
    expect(res.headers.getSetCookie().some((c) => c.startsWith(TOKEN_COOKIE))).toBe(false);
    expect(await res.json()).toEqual({ user: { id: "u-1", name: "demo-user" } });
  });

  it("never forwards the caller's own x-auth-token upstream", async () => {
    fetchMock.mockResolvedValueOnce(upstreamJson(200, { user: { id: "u-1" } }));
    await exchange(req({ "x-auth-token": "caller-supplied" }, credentials), "/login");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).has("x-auth-token")).toBe(false);
  });

  it("forwards the caller's cookie header upstream", async () => {
    fetchMock.mockResolvedValueOnce(upstreamJson(200, { user: { id: "u-1" } }));
    await exchange(req({ cookie: "session=abc" }, credentials), "/login");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get("cookie")).toBe("session=abc");
  });

  // `typeof token === "string"` must not decide both "was it present" and
  // "should I mint a cookie" at once: an object-shaped `keystone_token` fails
  // the typeof and would ship straight to the browser. Deleting the key must not
  // depend on the value's shape.
  it("deletes an object-valued keystone_token from the body, even though it cannot be minted into a cookie", async () => {
    fetchMock.mockResolvedValueOnce(upstreamJson(200, { keystone_token: { id: "real" }, user: { id: "u-1" } }));
    const res = await exchange(req({}, credentials), "/login");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).not.toHaveProperty("keystone_token");
    expect(res.headers.getSetCookie().some((c) => c.startsWith(TOKEN_COOKIE))).toBe(false);
  });

  // The closing invariant: whatever the field's shape, if the token VALUE is
  // still present anywhere in the body about to ship — echoed under a second
  // key by a response shape nobody predicted — the response must not be
  // sent. A response that cannot be proven clean is not sent; 502 instead.
  it("refuses to ship a body where the token value is echoed under a second key", async () => {
    fetchMock.mockResolvedValueOnce(
      upstreamJson(200, { keystone_token: "real", mirror: "real", keystone_token_exp: "2099-01-01T00:00:00Z" }),
    );
    const res = await exchange(req({}, credentials), "/login");
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).not.toContain("real");
  });

  // The rewrite runs on non-2xx bodies too, but a non-2xx body's string token
  // must not get MINTED into a live cookie — that would silently override the
  // very clearing cookie the 401 branch just appended (same name, same path; the
  // browser keeps the last Set-Cookie it sees), defeating the clearing in
  // exactly the case it exists for.
  it("does not mint a live cookie from a 401 body, even though the token there is a string", async () => {
    fetchMock.mockResolvedValueOnce(
      upstreamJson(401, { keystone_token: "real", error: "invalid credentials" }, {}, "Unauthorized"),
    );
    const res = await exchange(req({}, credentials), "/login");
    expect(res.status).toBe(401);
    const cookies = res.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith(`${TOKEN_COOKIE}=real`))).toBe(false);
    expect(cookies.some((c) => c.startsWith(`${TOKEN_COOKIE}=;`) && c.includes("Max-Age=0"))).toBe(true);
  });

  // A non-2xx body is parsed and rewritten like a 2xx one, so a 4xx/5xx
  // carrying the token never reaches the browser.
  it("still strips keystone_token from a non-2xx JSON body", async () => {
    fetchMock.mockResolvedValueOnce(
      upstreamJson(500, { keystone_token: "real", error: "server exploded" }, {}, "Internal Server Error"),
    );
    const res = await exchange(req({}, credentials), "/login");
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain("real");
  });

  // Same-origin script can read any response header, so a token in a header is
  // as readable as one in the body — Keystone's own auth API returns it in
  // `X-Subject-Token`.
  it("does not relay an upstream x-subject-token header", async () => {
    fetchMock.mockResolvedValueOnce(
      upstreamJson(200, { user: { id: "u-1" } }, { "x-subject-token": "leaked-outside-the-cookie" }),
    );
    const res = await exchange(req({}, credentials), "/login");
    expect(res.headers.has("x-subject-token")).toBe(false);
  });

  // `dynamic = "force-dynamic"` only governs Next's own cache, not an
  // intermediary — a `Set-Cookie`-bearing 200 with no explicit freshness is
  // heuristically cacheable.
  it("sets Cache-Control: no-store", async () => {
    fetchMock.mockResolvedValueOnce(upstreamJson(200, { user: { id: "u-1" } }));
    const res = await exchange(req({}, credentials), "/login");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("sets Cache-Control: no-store on a fault response too, not only the happy path", async () => {
    fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    const res = await exchange(req({}, credentials), "/login");
    expect(res.status).toBe(502);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("calls the resolved skyline host and upstream path", async () => {
    fetchMock.mockResolvedValueOnce(upstreamJson(200, { user: { id: "u-1" } }));
    await exchange(req({}, credentials), "/switch_project/proj-1");
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://skyline.test/api/openstack/skyline/api/v1/switch_project/proj-1");
  });
});
