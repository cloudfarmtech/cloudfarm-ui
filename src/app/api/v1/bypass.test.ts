// @vitest-environment node
/**
 * `/api/auth/*` is the only place skyline's `keystone_token` may reach the
 * browser, and only after it has been stripped into an HttpOnly cookie. A
 * generic mount forwards skyline's response verbatim, so leaving those four
 * names reachable through one hands the raw token to any script that asks —
 * the bypass this file guards against.
 *
 * TWO mounts reach the same upstream tree, which is why the reservation sits on
 * the resolved upstream URL rather than in the `/api/v1` wrapper:
 *
 *   /api/v1/profile                        -> <host>/api/openstack/skyline/api/v1/profile
 *   /api/openstack/skyline/api/v1/profile  -> <host>/api/openstack/skyline/api/v1/profile
 *
 * Guarding only the first would leave the second spelling answering 401
 * unauthenticated and 200-with-token signed in. Both are asserted here, and so
 * is the property that makes the check safe on the OpenStack mount: a service
 * path that merely BEGINS with `profile` still proxies.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET as v1 } from "./[...path]/route";
import { GET as openstack } from "../openstack/[...path]/route";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  process.env.SKYLINE_HOST = "http://skyline.test";
  process.env.SKYLINE_PROXY_TARGET = "http://skyline.test/api/openstack/skyline/api/v1";
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  delete process.env.SKYLINE_HOST;
  delete process.env.SKYLINE_PROXY_TARGET;
});

function request(path: string): NextRequest {
  return new NextRequest(`https://x${path}`);
}

function ok() {
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ servers: [] }), { status: 200 }));
}

function calledUrl(): string {
  const [url] = fetchMock.mock.calls[0] as [string];
  return url;
}

describe("the /api/v1 mount refuses the auth paths /api/auth/* owns", () => {
  it.each(["login", "profile", "switch_project/abc", "logout"])(
    "refuses /api/v1/%s, which would hand the raw keystone_token to the browser",
    async (path) => {
      const res = await v1(request(`/api/v1/${path}`));
      expect(res.status).toBe(404);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("matches case-insensitively and ignores a trailing slash", async () => {
    const res = await v1(request("/api/v1/Profile/"));
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still proxies an ordinary skyline read", async () => {
    ok();
    const res = await v1(request("/api/v1/extension/servers"));
    expect(res.status).toBe(200);
    expect(calledUrl()).toBe("http://skyline.test/api/openstack/skyline/api/v1/extension/servers");
  });
});

describe("the /api/openstack mount refuses the SAME upstream paths by their other spelling", () => {
  it.each(["login", "profile", "switch_project/abc", "logout"])(
    "refuses /api/openstack/skyline/api/v1/%s",
    async (path) => {
      const res = await openstack(request(`/api/openstack/skyline/api/v1/${path}`));
      expect(res.status).toBe(404);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("refuses it even when SKYLINE_PROXY_TARGET points the /api/v1 mount at another host", async () => {
    // The override moves the configured target; it does not move the tree this
    // spelling resolves to under SKYLINE_HOST. Both are guarded.
    process.env.SKYLINE_PROXY_TARGET = "http://other.internal/prefix/api/v1";
    const res = await openstack(request("/api/openstack/skyline/api/v1/profile"));
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still proxies a real OpenStack path that merely begins with a reserved word", async () => {
    // The reason the check could never key on the first inbound segment.
    ok();
    const res = await openstack(request("/api/openstack/RegionOne/nova/v2.1/profile"));
    expect(res.status).toBe(200);
    expect(calledUrl()).toBe("http://skyline.test/api/openstack/RegionOne/nova/v2.1/profile");
  });

  it("still proxies an ordinary skyline read through this mount too", async () => {
    ok();
    const res = await openstack(request("/api/openstack/skyline/api/v1/extension/servers"));
    expect(res.status).toBe(200);
    expect(calledUrl()).toBe("http://skyline.test/api/openstack/skyline/api/v1/extension/servers");
  });
});

describe("normalisation — a string prefix would miss every one of these", () => {
  it.each([
    ["a doubled slash", "/api/v1//profile"],
    ["a trailing slash", "/api/v1/profile/"],
    ["mixed case", "/api/v1/SWITCH_PROJECT/abc"],
    ["a percent-escaped letter", "/api/v1/%70rofile"],
    ["a percent-escaped separator", "/api/v1/switch_project%2Fabc"],
    ["an escaped dot-segment walking back in", "/api/v1/extension/%2e%2e/profile"],
  ])("refuses %s", async (_label, path) => {
    const res = await v1(request(path));
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not over-match a longer name: `profiles` is not `profile`", async () => {
    ok();
    const res = await v1(request("/api/v1/profiles"));
    expect(res.status).toBe(200);
    expect(calledUrl()).toBe("http://skyline.test/api/openstack/skyline/api/v1/profiles");
  });

  it("absorbs a target configured WITH a trailing slash", async () => {
    process.env.SKYLINE_PROXY_TARGET = "http://skyline.test/api/openstack/skyline/api/v1/";
    const res = await v1(request("/api/v1/profile"));
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed when the configured target does not parse at all", async () => {
    // A server that cannot resolve its own skyline tree cannot tell whether a
    // request lands on the guarded one, so it answers neither.
    process.env.SKYLINE_PROXY_TARGET = "not-a-url";
    const res = await openstack(request("/api/openstack/RegionOne/nova/v2.1/servers"));
    expect(res.status).toBe(500);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
