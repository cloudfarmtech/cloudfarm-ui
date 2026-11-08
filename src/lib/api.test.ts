import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Stub the expiry side effect so authenticated-401 tests never trigger a real
// (jsdom) navigation; we assert the hook is/ isn't called instead.
vi.mock("./session-expiry", () => ({
  handleSessionExpired: vi.fn(),
}));

import { apiFetch, apiRequest, ApiError, API_BASE } from "./api";
import { handleSessionExpired } from "./session-expiry";

const expiredMock = vi.mocked(handleSessionExpired);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// A non-ok response whose body would leak internal detail if surfaced.
function errorResponse(status: number, leak: string): Response {
  return new Response(leak, { status });
}

describe("apiFetch", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    expiredMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const fetchMock = () => vi.mocked(global.fetch);

  it("returns the parsed JSON body for a 200", async () => {
    fetchMock().mockResolvedValueOnce(jsonResponse({ hello: "world" }));
    const result = await apiFetch<{ hello: string }>("/thing");
    expect(result).toEqual({ hello: "world" });
  });

  // The Nova console-log read opts into `decode: "latin-1"` so a non-UTF-8 body
  // byte survives 1:1 instead of being mojibaked to U+FFFD.
  it("decodes the success body latin-1 (1:1) when opted in", async () => {
    // Raw bytes: {"output":"caf<0xE9>"} — 0xE9 is `é` in latin-1 but an invalid
    // standalone UTF-8 lead byte.
    const bytes = new Uint8Array([
      ...new TextEncoder().encode('{"output":"caf'),
      0xe9,
      ...new TextEncoder().encode('"}'),
    ]);
    fetchMock().mockResolvedValueOnce(
      new Response(bytes, { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    const result = await apiFetch<{ output: string }>("/servers/x/action", {
      method: "POST",
      decode: "latin-1",
    });
    expect(result.output).toBe("café"); // "café" — byte preserved, no U+FFFD
  });

  it("mojibakes the same non-UTF-8 byte to U+FFFD under the default UTF-8 decode", async () => {
    const bytes = new Uint8Array([
      ...new TextEncoder().encode('{"output":"caf'),
      0xe9,
      ...new TextEncoder().encode('"}'),
    ]);
    fetchMock().mockResolvedValueOnce(
      new Response(bytes, { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    const result = await apiFetch<{ output: string }>("/thing");
    expect(result.output).toBe("caf�"); // proves latin-1 is doing real work
  });

  it("resolves undefined for a 204 with no body", async () => {
    fetchMock().mockResolvedValueOnce(new Response(null, { status: 204 }));
    const result = await apiFetch<undefined>("/thing", { method: "POST" });
    expect(result).toBeUndefined();
  });

  it("DRAINS a 204's body stream — an unread one is cancelled and reads as ERR_ABORTED", async () => {
    // A response off the NETWORK carries a body stream even when the status
    // forbids content; `null` is only how the Response CONSTRUCTOR represents a
    // null-body status, which is why this test cannot use one. Returning
    // without reading it leaves the browser to cancel the stream, and the
    // finished request is then reported as `net::ERR_ABORTED` shortly after its
    // own 204. Every destructive path answers 204, so an unread stream would
    // make one DELETE look like a duplicate request.
    const text = vi.fn(async () => "");
    fetchMock().mockResolvedValueOnce({
      status: 204,
      ok: true,
      headers: new Headers(),
      text,
    } as unknown as Response);

    const result = await apiFetch<undefined>("/thing", { method: "DELETE" });

    expect(result).toBeUndefined();
    expect(text).toHaveBeenCalledTimes(1);
  });

  it("resolves undefined for a 202 Accepted with an empty body (OpenStack action endpoints)", async () => {
    // POST /servers/{id}/action (start/stop/reboot/shelve/lock/…) returns 202
    // with NO body — must NOT throw "Unexpected end of JSON input".
    fetchMock().mockResolvedValueOnce(new Response("", { status: 202 }));
    const result = await apiFetch<undefined>("/servers/x/action", { method: "POST" });
    expect(result).toBeUndefined();
  });

  it("still parses a non-empty 2xx body", async () => {
    fetchMock().mockResolvedValueOnce(new Response(JSON.stringify({ ok: 1 }), { status: 200 }));
    const result = await apiFetch<{ ok: number }>("/thing");
    expect(result).toEqual({ ok: 1 });
  });

  it("sends authenticated requests with credentials: 'include'", async () => {
    fetchMock().mockResolvedValueOnce(jsonResponse({}));
    await apiFetch("/profile");
    const [, init] = fetchMock().mock.calls[0];
    expect(init).toMatchObject({ credentials: "include" });
  });

  it("sends no X-Auth-Token — the browser holds no token to send", async () => {
    fetchMock().mockResolvedValueOnce(jsonResponse({}));
    await apiFetch("/profile");
    const [, init] = fetchMock().mock.calls[0];
    expect((init as RequestInit).headers).toBeInstanceOf(Headers);
    expect(((init as RequestInit).headers as Headers).has("X-Auth-Token")).toBe(false);
  });

  it("sends credentials even for unauthenticated requests (cookie set on login)", async () => {
    fetchMock().mockResolvedValueOnce(jsonResponse({}));
    await apiFetch("/login", { authenticated: false, method: "POST", body: "{}" });
    const [, init] = fetchMock().mock.calls[0];
    expect(init).toMatchObject({ credentials: "include" });
  });

  it("prefixes relative paths with API_BASE", async () => {
    fetchMock().mockResolvedValueOnce(jsonResponse({}));
    await apiFetch("/thing");
    const [url] = fetchMock().mock.calls[0];
    expect(url).toBe(`${API_BASE}/thing`);
  });

  it("prefixes skyline extension paths with API_BASE", async () => {
    fetchMock().mockResolvedValueOnce(jsonResponse({}));
    await apiFetch("/extension/servers");
    const [url] = fetchMock().mock.calls[0];
    expect(url).toBe(`${API_BASE}/extension/servers`);
  });

  it("passes /api/openstack/* paths verbatim without API_BASE prefix", async () => {
    const osPath = "/api/openstack/staging/nova/v2.1/flavors/detail";
    fetchMock().mockResolvedValueOnce(jsonResponse({}));
    await apiFetch(osPath);
    const [url] = fetchMock().mock.calls[0];
    expect(url).toBe(osPath);
    expect(url).not.toContain("/api/v1/api/");
  });

  describe("status -> code mapping", () => {
    const cases: Array<[number, ApiError["code"]]> = [
      [401, "auth"],
      [403, "auth"],
      [422, "validation"],
      [500, "unavailable"],
    ];

    for (const [status, code] of cases) {
      it(`maps ${status} to code "${code}"`, async () => {
        fetchMock().mockResolvedValueOnce(
          errorResponse(status, "INTERNAL stack trace SECRET token=abc"),
        );
        await expect(apiFetch("/thing")).rejects.toMatchObject({
          name: "ApiError",
          status,
          code,
        });
      });
    }

    it("maps a rejected fetch (network failure) to code 'unavailable' with status 0", async () => {
      fetchMock().mockRejectedValueOnce(new TypeError("Failed to fetch"));
      const error = await apiFetch("/thing").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe("unavailable");
      expect((error as ApiError).status).toBe(0);
    });
  });

  describe("session expiry on authenticated 401", () => {
    it("signs out (handleSessionExpired) when an authenticated request returns 401", async () => {
      fetchMock().mockResolvedValueOnce(errorResponse(401, "token expired"));
      await expect(apiFetch("/extension/servers")).rejects.toMatchObject({ status: 401 });
      expect(expiredMock).toHaveBeenCalledTimes(1);
    });

    it("does NOT sign out on a 403 (forbidden is a real permission error)", async () => {
      fetchMock().mockResolvedValueOnce(errorResponse(403, "forbidden"));
      await expect(apiFetch("/extension/servers")).rejects.toMatchObject({ status: 403 });
      expect(expiredMock).not.toHaveBeenCalled();
    });

    it("does NOT sign out on a 401 from an UNAUTHENTICATED call (bad login credentials)", async () => {
      fetchMock().mockResolvedValueOnce(errorResponse(401, "bad creds"));
      await expect(
        apiFetch("/login", { authenticated: false, method: "POST", body: "{}" }),
      ).rejects.toMatchObject({ status: 401, code: "auth" });
      expect(expiredMock).not.toHaveBeenCalled();
    });

    it("does NOT sign out on an authenticated 401 when suppressAuthRedirect is set (credential challenge — e.g. change-password)", async () => {
      // Keystone returns 401 when `original_password` is wrong; that is NOT an
      // expired session, so the caller opts out of the global sign-out and
      // surfaces the 401 inline instead.
      fetchMock().mockResolvedValueOnce(errorResponse(401, "wrong current password"));
      await expect(
        apiFetch("/api/openstack/r/keystone/v3/users/u-1/password", {
          method: "POST",
          body: "{}",
          suppressAuthRedirect: true,
        }),
      ).rejects.toMatchObject({ status: 401 });
      expect(expiredMock).not.toHaveBeenCalled();
    });
  });

  describe("no leaking API/stack detail", () => {
    it("uses the generic 'Request failed (NNN).' message, never the response body", async () => {
      const leak = "Traceback: KeystoneError secret=hunter2";
      fetchMock().mockResolvedValueOnce(errorResponse(500, leak));
      const error = (await apiFetch("/thing").catch((e: unknown) => e)) as ApiError;
      expect(error.message).toBe("Request failed (500).");
      expect(error.message).not.toContain(leak);
      expect(error.message).not.toContain("secret");
    });

    it("network-failure message does not contain the underlying error text", async () => {
      fetchMock().mockRejectedValueOnce(new TypeError("CORS blocked at https://internal"));
      const error = (await apiFetch("/thing").catch((e: unknown) => e)) as ApiError;
      expect(error.message).toBe("The service is temporarily unavailable.");
      expect(error.message).not.toContain("internal");
    });
  });
});

// ---------------------------------------------------------------------------
// apiRequest — the raw-Response sibling `apiFetch` is built on. It exists for
// reads whose answer is NOT in the body (Swift HEAD returns everything in
// response headers and has no body at all).
//
// The point of these tests is that it carries the FULL transport contract, not
// just the fetch: a service client that re-implemented this by hand would be
// one forgotten branch away from a screen that stays signed in while every
// other one signs out.
// ---------------------------------------------------------------------------
describe("apiRequest", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    expiredMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const fetchMock = () => vi.mocked(global.fetch);

  it("resolves the Response itself, so header-only answers survive", async () => {
    fetchMock().mockResolvedValueOnce(
      new Response(null, {
        status: 204,
        headers: {
          "x-container-object-count": "42",
          "x-container-bytes-used": "1048576",
        },
      }),
    );
    const res = await apiRequest("/api/openstack/r/swift/v1/AUTH_p/photos", {
      method: "HEAD",
    });
    expect(res.headers.get("x-container-object-count")).toBe("42");
    expect(res.headers.get("x-container-bytes-used")).toBe("1048576");
  });

  // A caller-supplied header (Octavia's `OpenStack-API-Version` microversion
  // pin is the real case) must survive `new Headers(headers)` untouched — a
  // refactor to a `{ ... }` literal would drop it silently, and the only
  // symptom would be an API answering at a lower microversion with fields
  // missing.
  it("preserves caller-supplied headers", async () => {
    fetchMock().mockResolvedValueOnce(jsonResponse({ ok: true }));

    await apiRequest("/api/openstack/r/octavia/v2/lbaas/loadbalancers/lb-1", {
      headers: { "OpenStack-API-Version": "load-balancer 2.29" },
    });

    const init = fetchMock().mock.calls[0]![1]!;
    const sent = new Headers(init.headers);
    expect(sent.get("OpenStack-API-Version")).toBe("load-balancer 2.29");
  });

  // The browser holds no Keystone token anywhere — this asserts the negative
  // directly (a token seeded into localStorage must NOT leak onto the wire)
  // rather than relying on the absence of a positive assertion elsewhere.
  it("sends no X-Auth-Token, even with a stale token in localStorage", async () => {
    window.localStorage.setItem("cloudfarm.keystone_token", "stale-token-value");
    try {
      fetchMock().mockResolvedValueOnce(new Response(null, { status: 204 }));
      await apiRequest("/api/openstack/r/swift/v1/AUTH_p/photos", { method: "HEAD" });

      const init = fetchMock().mock.calls[0][1] as RequestInit;
      expect((init.headers as Headers).has("X-Auth-Token")).toBe(false);
      expect(init.credentials).toBe("include");
    } finally {
      window.localStorage.removeItem("cloudfarm.keystone_token");
    }
  });

  // The branch most easily lost in a hand-rolled copy.
  it("signs out on an authenticated 401", async () => {
    fetchMock().mockResolvedValueOnce(errorResponse(401, "token expired"));
    await expect(
      apiRequest("/api/openstack/r/swift/v1/AUTH_p", { method: "HEAD" }),
    ).rejects.toMatchObject({ status: 401 });
    expect(expiredMock).toHaveBeenCalledTimes(1);
  });

  /**
   * Without `cache: "no-store"` the object browser would look stale after an
   * upload or a delete: the refetch is issued, but the browser answers it from
   * its own HTTP cache. Ceph RGW returns a Swift container listing with
   * `Last-Modified` and no `Cache-Control`, which is precisely the shape a
   * browser caches HEURISTICALLY — Chrome's window is 10% of
   * (Date − Last-Modified), and RGW pins a container's `Last-Modified` to the
   * bucket's CREATION time, so the window is a tenth of the bucket's age and
   * only grows.
   *
   * jsdom has no HTTP cache, so nothing here can reproduce the staleness. What
   * it CAN pin is the request-side option that forbids it, which is the line a
   * refactor would drop.
   */
  it("forbids the browser HTTP cache from answering a read", async () => {
    fetchMock().mockResolvedValueOnce(new Response(null, { status: 204 }));
    await apiRequest("/api/openstack/r/swift/v1/AUTH_p/photos?format=json");

    const init = fetchMock().mock.calls[0][1] as RequestInit;
    expect(init.cache).toBe("no-store");
  });

  it("still lets a caller choose its own cache mode", async () => {
    fetchMock().mockResolvedValueOnce(new Response(null, { status: 204 }));
    await apiRequest("/api/openstack/r/swift/v1/AUTH_p", { cache: "no-cache" });

    const init = fetchMock().mock.calls[0][1] as RequestInit;
    expect(init.cache).toBe("no-cache");
  });

  it("throws ApiError carrying the raw body, so the service's own message survives", async () => {
    fetchMock().mockResolvedValueOnce(errorResponse(409, "BucketNotEmpty"));
    const error = (await apiRequest("/api/openstack/r/swift/v1/AUTH_p/photos", {
      method: "DELETE",
    }).catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(409);
    // Still generic on `message`; the detail lives on `body` for a caller that
    // opts to surface it.
    expect(error.message).toBe("Request failed (409).");
    expect(error.body).toBe("BucketNotEmpty");
  });
});
