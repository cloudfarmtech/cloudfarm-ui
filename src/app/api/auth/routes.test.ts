// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST as login } from "./login/route";
import { GET as profile } from "./profile/route";
import { POST as switchProject } from "./switch_project/[id]/route";
import { POST as logout } from "./logout/route";
import { TOKEN_COOKIE } from "@/lib/server/session-cookie";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  process.env.SKYLINE_HOST = "http://skyline.test";
  // Set explicitly rather than left to derive from SKYLINE_HOST: the upstream
  // these routes must call is the Apache-prefixed one, and the expectations
  // below should say so in full.
  process.env.SKYLINE_PROXY_TARGET = "http://skyline.test/api/openstack/skyline/api/v1";
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  delete process.env.SKYLINE_HOST;
  delete process.env.SKYLINE_PROXY_TARGET;
});

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

/** A trusted, same-origin request: no `sec-fetch-site`/`origin`, so
 * `crossSiteRejection` lets it through — see session-cookie.ts. */
function request(url: string, opts: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) {
  return new NextRequest(url, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    headers: { "content-type": "application/json", ...opts.headers },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
}

/** A cross-site request, to check every route rejects it up front. */
function foreignRequest(url: string) {
  return new NextRequest(url, { headers: { "sec-fetch-site": "cross-site" } });
}

describe("POST /api/auth/login", () => {
  it("strips keystone_token from the body and cookies it, dropping any inbound x-auth-token", async () => {
    fetchMock.mockResolvedValueOnce(
      json(200, { keystone_token: "tok", keystone_token_exp: "2099-01-01T00:00:00Z", user: { id: "u-1" } }),
    );
    const res = await login(
      request("http://ui.test/api/auth/login", { body: { username: "demo-user", password: "x" }, headers: { "x-auth-token": "old" } }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).not.toHaveProperty("keystone_token");
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${TOKEN_COOKIE}=tok`))).toBe(true);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://skyline.test/api/openstack/skyline/api/v1/login");
    expect(new Headers(init.headers).has("x-auth-token")).toBe(false);
  });

  it("rejects a cross-site caller before touching skyline", async () => {
    const res = await login(foreignRequest("http://ui.test/api/auth/login"));
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/auth/profile", () => {
  it("re-reads the session and refreshes the cookie", async () => {
    fetchMock.mockResolvedValueOnce(
      json(200, { keystone_token: "tok2", keystone_token_exp: "2099-01-01T00:00:00Z", user: { id: "u-1" } }),
    );
    const res = await profile(request("http://ui.test/api/auth/profile", { headers: { cookie: `${TOKEN_COOKIE}=old` } }));
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${TOKEN_COOKIE}=tok2`))).toBe(true);
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://skyline.test/api/openstack/skyline/api/v1/profile");
  });
});

describe("POST /api/auth/switch_project/{id}", () => {
  it("builds the upstream path from the awaited param", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { keystone_token: "tok3", keystone_token_exp: "2099-01-01T00:00:00Z" }));
    const res = await switchProject(request("http://ui.test/api/auth/switch_project/proj-1"), {
      params: Promise.resolve({ id: "proj-1" }),
    });
    expect(res.status).toBe(200);
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://skyline.test/api/openstack/skyline/api/v1/switch_project/proj-1");
  });

  it("URL-encodes an id that needs it", async () => {
    fetchMock.mockResolvedValueOnce(json(200, {}));
    await switchProject(request("http://ui.test/api/auth/switch_project/a%2Fb"), {
      params: Promise.resolve({ id: "a/b" }),
    });
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://skyline.test/api/openstack/skyline/api/v1/switch_project/a%2Fb");
  });
});

describe("POST /api/auth/logout", () => {
  function loggedIn(url = "http://ui.test/api/auth/logout") {
    return request(url, { method: "POST", headers: { cookie: `${TOKEN_COOKIE}=tok` } });
  }

  it("calls skyline logout with X-Auth-Token from the cookie and clears the cookie", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const res = await logout(loggedIn());
    expect(res.status).toBe(204);
    const cookies = res.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith(`${TOKEN_COOKIE}=;`) && c.includes("Max-Age=0"))).toBe(true);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://skyline.test/api/openstack/skyline/api/v1/logout");
    expect(new Headers(init.headers).get("x-auth-token")).toBe("tok");
    // A Set-Cookie-bearing response without explicit freshness is heuristically
    // cacheable by an intermediary.
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("still clears the cookie when the upstream revocation call throws", async () => {
    fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    const res = await logout(loggedIn());
    expect(res.status).toBe(204);
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${TOKEN_COOKIE}=;`) && c.includes("Max-Age=0"))).toBe(
      true,
    );
  });

  it("still clears the cookie when skyline answers with an error status", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    const res = await logout(loggedIn());
    expect(res.status).toBe(204);
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${TOKEN_COOKIE}=;`))).toBe(true);
  });

  it("skips the upstream call and just clears the cookie when there is no token and no cookie at all", async () => {
    const res = await logout(request("http://ui.test/api/auth/logout", { method: "POST" }));
    expect(res.status).toBe(204);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${TOKEN_COOKIE}=;`))).toBe(true);
  });

  // A browser signed in before the token cookie existed holds skyline's `session`
  // cookie and a `localStorage` token, but no `cloudfarm.token`. Gating the
  // upstream call on `if (token)` alone would mean sign-out never calls skyline,
  // so its `session` cookie — which every `/api/v1/*` call authenticates on —
  // would survive and the browser would stay authenticated to skyline. Sending
  // whatever cookie we have is strictly better than skipping the call outright.
  it("still calls upstream with just the cookie header when our token cookie is absent but another cookie remains", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const res = await logout(
      request("http://ui.test/api/auth/logout", { method: "POST", headers: { cookie: "session=x" } }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://skyline.test/api/openstack/skyline/api/v1/logout");
    expect(new Headers(init.headers).get("cookie")).toBe("session=x");
    expect(new Headers(init.headers).has("x-auth-token")).toBe(false);
    expect(res.status).toBe(204);
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${TOKEN_COOKIE}=;`) && c.includes("Max-Age=0"))).toBe(
      true,
    );
  });

  // A hung (not failed) skyline would hold the request open to undici's 300s
  // default and block sign-out for five minutes. `AbortSignal.timeout` is the
  // repo's convention for calls to this host (`feedback/upstream.ts`).
  it("passes an abort signal to the upstream call, so a hung skyline cannot block sign-out", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await logout(loggedIn());
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("still clears the cookie when the upstream call times out", async () => {
    fetchMock.mockRejectedValueOnce(new DOMException("The operation was aborted.", "TimeoutError"));
    const res = await logout(loggedIn());
    expect(res.status).toBe(204);
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${TOKEN_COOKIE}=;`) && c.includes("Max-Age=0"))).toBe(
      true,
    );
  });

  it("rejects a cross-site caller before touching the cookie or skyline", async () => {
    const res = await logout(foreignRequest("http://ui.test/api/auth/logout"));
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("closing invariant — the shapes the narrow match missed", () => {
  // A realistic-length value: the raw scan has a 24-character floor, because a
  // short fixture value collides with ordinary key text ("tok" is a substring of
  // "keystone_token_exp"). A real Keystone token is far longer than the floor.
  const LONG = "fake-keystone-token-0000000000000000";

  function loginWith(status: number, body: unknown) {
    fetchMock.mockResolvedValueOnce(json(status, body));
    return login(request("http://ui.test/api/auth/login", { body: { username: "demo-user", password: "x" } }));
  }

  it("refuses a 200 that echoes the token INSIDE a longer string", async () => {
    // JSON.stringify(token) does not occur here — the token is embedded in a
    // sentence rather than carried as its own JSON string value, so a
    // quoted-only match shipped this body.
    const res = await loginWith(200, { keystone_token: LONG, detail: `token ${LONG} accepted` });
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain(LONG);
  });

  it("refuses a NON-OK body that echoes the token — it mints no cookie, but is just as readable", async () => {
    const res = await loginWith(401, { keystone_token: LONG, detail: `token ${LONG} has expired` });
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain(LONG);
  });

  it("still ships a clean body carrying the token's KEY name but not its value", async () => {
    const res = await loginWith(200, { keystone_token: LONG, keystone_token_exp: "2099-01-01T00:00:00Z" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).not.toHaveProperty("keystone_token");
    expect(body.keystone_token_exp).toBe("2099-01-01T00:00:00Z");
  });
});
