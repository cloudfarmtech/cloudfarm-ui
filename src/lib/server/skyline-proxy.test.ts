/**
 * The property under test: the skyline host is read when the request is served,
 * not when the module is loaded or the bundle is built. Everything else here —
 * path joining, header relaying, cookie forwarding — is what a rewrite would do
 * for free and a route handler has to do correctly by hand.
 */

import { createServer, type Server } from "node:http";
import { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BACKEND_UNREACHABLE,
  createSkylineProxy,
  isAllowedSkylinePath,
  logUnreachable,
  skylineApiTarget,
  skylineApiUrl,
  skylineHost,
} from "./skyline-proxy";
import { TOKEN_COOKIE } from "./session-cookie";

/** What the upstream saw, so the test asserts on the wire rather than on intent. */
interface Seen {
  url?: string;
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  body?: string;
}

let server: Server;
let origin: string;
let seen: Seen;

beforeEach(async () => {
  seen = {};
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen = { url: req.url, method: req.method, headers: req.headers, body: Buffer.concat(chunks).toString() };
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.setHeader("x-from-upstream", "yes");
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  delete process.env.SKYLINE_HOST;
  delete process.env.SKYLINE_PROXY_TARGET;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function request(path: string, init?: RequestInit): NextRequest {
  return new NextRequest(new Request(`http://ui.example${path}`, init));
}

describe("host resolution", () => {
  it("reads the host per request, so one artifact serves many deployments", async () => {
    const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);

    process.env.SKYLINE_HOST = origin;
    const first = await proxy(request("/api/openstack/RegionOne/nova/servers"));
    expect(first.status).toBe(200);
    expect(seen.url).toBe("/api/openstack/RegionOne/nova/servers");

    // The same loaded module, a different deployment's configuration. If the host
    // were captured at module scope — or folded into the bundle at build time,
    // which is what the rewrite did — this second call would still reach the first.
    await new Promise<void>((resolve) => server.close(() => resolve()));
    server = createServer((req, res) => {
      seen = { url: req.url, method: req.method };
      res.statusCode = 200;
      res.end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const second = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.SKYLINE_HOST = second;

    const res = await proxy(request("/api/openstack/RegionOne/glance/images"));
    expect(res.status).toBe(200);
    expect(seen.url).toBe("/api/openstack/RegionOne/glance/images");
    expect(second).not.toBe(origin);
  });

  it("defaults the skyline API target from the host, so a deployment need only set one", () => {
    process.env.SKYLINE_HOST = "http://skyline.internal:9999";
    expect(skylineApiTarget()).toBe("http://skyline.internal:9999/api/openstack/skyline/api/v1");
  });

  it("lets a deployment override the API target independently", () => {
    process.env.SKYLINE_HOST = "http://skyline.internal:9999";
    process.env.SKYLINE_PROXY_TARGET = "http://other.internal/prefix/api/v1";
    expect(skylineApiTarget()).toBe("http://other.internal/prefix/api/v1");
  });
});

describe("forwarding", () => {
  it("keeps the target's own path prefix and appends the sub-path and query", async () => {
    process.env.SKYLINE_PROXY_TARGET = `${origin}/api/openstack/skyline/api/v1`;
    const proxy = createSkylineProxy("/api/v1", skylineApiTarget);

    const res = await proxy(request("/api/v1/extension/servers?detail=all"));
    expect(res.status).toBe(200);
    expect(seen.url).toBe("/api/openstack/skyline/api/v1/extension/servers?detail=all");
  });

  it("forwards the auth token read from the cookie, and the session cookie", async () => {
    process.env.SKYLINE_HOST = origin;
    const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);

    await proxy(
      request("/api/openstack/RegionOne/nova/servers", {
        headers: { cookie: `${TOKEN_COOKIE}=gAAAAA-token; session=abc123` },
      }),
    );
    expect(seen.headers?.["x-auth-token"]).toBe("gAAAAA-token");
    // Unlike the object-storage proxy, cookies must survive: the httpOnly login
    // session is the reason these calls are same-origin at all.
    expect(seen.headers?.cookie).toBe(`${TOKEN_COOKIE}=gAAAAA-token; session=abc123`);
  });

  it("does not relay hop-by-hop headers or the browser's host", async () => {
    process.env.SKYLINE_HOST = origin;
    const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);

    await proxy(
      request("/api/openstack/RegionOne/nova/servers", {
        // `trailer` and `upgrade` are hop-by-hop and, unlike `connection`, are not
        // set by Node's own outgoing transport — so their absence upstream shows
        // the filter dropped them, rather than showing what the transport happened
        // to write. Asserting on `connection` proves nothing: Node sets it itself,
        // so the relayed and the generated value are indistinguishable.
        headers: { trailer: "x-checksum", upgrade: "websocket", "x-keep": "yes" },
      }),
    );
    expect(seen.headers?.["x-keep"]).toBe("yes");
    // `host` is the upstream's own, not the browser's: fetch sets it from the URL.
    expect(seen.headers?.host).toBe(new URL(origin).host);
    expect(seen.headers?.host).not.toBe("ui.example");
    expect(seen.headers?.trailer).toBeUndefined();
    expect(seen.headers?.upgrade).toBeUndefined();
  });

  it("streams a request body and relays the upstream response headers", async () => {
    process.env.SKYLINE_HOST = origin;
    const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);

    const res = await proxy(
      request("/api/openstack/RegionOne/nova/servers", {
        method: "POST",
        body: JSON.stringify({ server: { name: "vm-1" } }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(seen.method).toBe("POST");
    expect(seen.body).toBe('{"server":{"name":"vm-1"}}');
    expect(res.headers.get("x-from-upstream")).toBe("yes");
    // `node:http`'s `res.end()` set its own content-length for the pre-decode
    // body; undici keeps that value in `upstream.headers` regardless. Relaying
    // it here would be correct only by accident for this uncompressed
    // fixture — it must be dropped on principle, the same as on the request
    // side, so it is never stale once an upstream response IS decoded.
    expect(res.headers.get("content-length")).toBeNull();
    await expect(res.json()).resolves.toEqual({ ok: true });
  });

  it("relays every Set-Cookie separately, so the login session cookie survives", async () => {
    // Skyline's /login answers with TWO cookies — `session`, the httpOnly JWT that
    // every authenticated /api/v1/* read is checked against, and `time_expired`.
    // Copying response headers by iteration collapses them into one comma-joined
    // value, and the browser then keeps only `time_expired`: every skyline read
    // answers 401 and the app signs the user out on the spot.
    await new Promise<void>((resolve) => server.close(() => resolve()));
    server = createServer((_req, res) => {
      res.statusCode = 200;
      res.setHeader("set-cookie", [
        "session=jwt-value; Path=/; SameSite=lax; HttpOnly",
        "time_expired=1788956245; Path=/; SameSite=lax",
      ]);
      res.end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    process.env.SKYLINE_PROXY_TARGET = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/openstack/skyline/api/v1`;
    const proxy = createSkylineProxy("/api/v1", skylineApiTarget);

    // Driven through an ordinary skyline read rather than `/login`: that path is
    // refused on every mount (see `isAllowedSkylinePath`) and answered
    // only by `/api/auth/login`. The Set-Cookie relaying under test is the
    // proxy's, and is the same whatever path produced the cookies.
    const res = await proxy(request("/api/v1/extension/servers", { method: "POST", body: "{}" }));
    // `getSetCookie`, not `get`: `get` cannot tell two headers from one comma-joined
    // header, which is exactly the failure this guards.
    const cookies = res.headers.getSetCookie();
    expect(cookies).toHaveLength(2);
    expect(cookies[0]).toContain("session=jwt-value");
    expect(cookies[1]).toContain("time_expired=1788956245");
  });

  it("answers 502 with a fixed sentence and logs the transport detail server-side", async () => {
    // A port nothing listens on: the deployment is misconfigured. The browser
    // gets a plain sentence; the reason, which names the upstream host, goes
    // to the server log only.
    process.env.SKYLINE_HOST = "http://127.0.0.1:1";
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);

      const res = await proxy(request("/api/openstack/RegionOne/nova/servers"));
      expect(res.status).toBe(502);
      const body = await res.text();
      expect(JSON.parse(body)).toEqual({ error: BACKEND_UNREACHABLE });
      expect(body).not.toContain("127.0.0.1");
      expect(body).not.toContain("fetch failed");
      // The socket reason sits on `cause`; "fetch failed" alone tells the operator nothing.
      expect(logged).toHaveBeenCalledWith(
        expect.stringMatching(/^skyline-proxy: backend unreachable: fetch failed; cause: \S/),
      );
    } finally {
      logged.mockRestore();
    }
  });
});

describe("logUnreachable", () => {
  it("logs the code and message of the error and its cause, and nothing else", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const cause = Object.assign(new Error("getaddrinfo ENOTFOUND skyline.internal"), {
        code: "ENOTFOUND",
        headers: { "x-auth-token": "secret-token" },
      });
      logUnreachable("auth-exchange", new TypeError("fetch failed", { cause }));
      expect(logged).toHaveBeenCalledWith(
        "auth-exchange: backend unreachable: fetch failed; cause: ENOTFOUND getaddrinfo ENOTFOUND skyline.internal",
      );
      expect(String(logged.mock.calls[0][0])).not.toContain("secret-token");
    } finally {
      logged.mockRestore();
    }
  });

  it("logs a thrown non-Error value as text", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      logUnreachable("skyline-proxy", "socket hang up");
      expect(logged).toHaveBeenCalledWith("skyline-proxy: backend unreachable: socket hang up");
    } finally {
      logged.mockRestore();
    }
  });
});

describe("header hygiene", () => {
  it("drops a field named by the request's own Connection header", async () => {
    const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);
    process.env.SKYLINE_HOST = origin;

    await proxy(
      request("/api/openstack/RegionOne/nova/servers", {
        headers: { connection: "x-test-hop", "x-test-hop": "1", "x-keep-me": "2" },
      }),
    );

    expect(seen.headers?.["x-test-hop"]).toBeUndefined();
    // Only the named field goes; unrelated headers still travel.
    expect(seen.headers?.["x-keep-me"]).toBe("2");
  });

  it("refuses a client-supplied forwarded identity", async () => {
    const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);
    process.env.SKYLINE_HOST = origin;

    await proxy(
      request("/api/openstack/RegionOne/nova/servers", {
        headers: {
          forwarded: "for=10.0.0.1;host=evil.example;proto=https",
          "x-forwarded-for": "10.0.0.1",
          "x-forwarded-host": "evil.example",
          "x-forwarded-proto": "https",
          "x-forwarded-port": "8443",
          "x-real-ip": "10.0.0.1",
        },
      }),
    );

    // All six of CLIENT_SUPPLIED_IDENTITY, on the wire.
    expect(seen.headers?.forwarded).toBeUndefined();
    expect(seen.headers?.["x-forwarded-for"]).toBeUndefined();
    expect(seen.headers?.["x-forwarded-host"]).toBeUndefined();
    expect(seen.headers?.["x-forwarded-proto"]).toBeUndefined();
    expect(seen.headers?.["x-forwarded-port"]).toBeUndefined();
    expect(seen.headers?.["x-real-ip"]).toBeUndefined();
  });

  /**
   * The response direction: the drop set is rebuilt from the upstream's headers
   * on the way back, so a field the upstream names in its own `Connection` must
   * not be relayed to the browser. A case using `connection: keep-alive` could
   * not tell this from the fixed list, which already drops it.
   */
  it("drops a field the UPSTREAM's Connection header names, on the way back", async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    server = createServer((req, res) => {
      seen = { url: req.url, method: req.method };
      res.writeHead(200, {
        connection: "x-hop-secret",
        "x-hop-secret": "1",
        "x-keep-me": "2",
        "content-type": "application/json",
      });
      res.end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    process.env.SKYLINE_HOST = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);
    const res = await proxy(request("/api/openstack/RegionOne/nova/servers"));

    expect(res.status).toBe(200);
    expect(res.headers.get("x-hop-secret")).toBeNull();
    // Only the named field goes; the rest of the upstream's answer still travels.
    expect(res.headers.get("x-keep-me")).toBe("2");
  });

  it("still forwards the auth token read from the cookie, which is the whole point of the hop", async () => {
    const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);
    process.env.SKYLINE_HOST = origin;

    await proxy(
      request("/api/openstack/RegionOne/nova/servers", {
        headers: { cookie: `${TOKEN_COOKIE}=token-value` },
      }),
    );

    expect(seen.headers?.["x-auth-token"]).toBe("token-value");
  });
});

describe("the token comes only from the cookie", () => {
  it("ignores a client-supplied X-Auth-Token and uses the cookie", async () => {
    const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);
    process.env.SKYLINE_HOST = origin;

    await proxy(
      request("/api/openstack/RegionOne/nova/servers", {
        headers: { "x-auth-token": "attacker", cookie: `${TOKEN_COOKIE}=real` },
      }),
    );

    expect(seen.headers?.["x-auth-token"]).toBe("real");
  });

  it("sends no X-Auth-Token at all when there is no cookie", async () => {
    const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);
    process.env.SKYLINE_HOST = origin;

    await proxy(
      request("/api/openstack/RegionOne/nova/servers", {
        headers: { "x-auth-token": "attacker" },
      }),
    );

    expect(seen.headers?.["x-auth-token"]).toBeUndefined();
  });

  it("refuses a cross-site request before reaching upstream", async () => {
    const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);
    process.env.SKYLINE_HOST = origin;

    const res = await proxy(
      request("/api/openstack/RegionOne/nova/servers", {
        headers: { "sec-fetch-site": "cross-site", cookie: `${TOKEN_COOKIE}=real` },
      }),
    );

    expect(res.status).toBe(403);
    // The real upstream server never saw a request: `seen` was reset to `{}`
    // in `beforeEach` and nothing repopulated it.
    expect(seen.url).toBeUndefined();
  });
});

describe("active content", () => {
  it("sets nosniff on an ordinary JSON answer and leaves the type alone", async () => {
    const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);
    process.env.SKYLINE_HOST = origin;

    const res = await proxy(request("/api/openstack/RegionOne/nova/servers"));

    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-type")).toBe("application/json");
  });

  it("will not hand back executable HTML on our own origin", async () => {
    // Re-point the upstream at a server that answers HTML, the way a public
    // object in a container would.
    await new Promise<void>((resolve) => server.close(() => resolve()));
    server = createServer((req, res) => {
      seen = { url: req.url, method: req.method };
      res.statusCode = 200;
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end("<script>parent.postMessage(localStorage.getItem('cloudfarm.keystone_token'),'*')</script>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    process.env.SKYLINE_HOST = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);
    const res = await proxy(request("/api/openstack/staging/swift/v1/AUTH_x/public/payload.html"));

    expect(res.status).toBe(200);
    // Type reported unchanged; `attachment` is what stops it rendering.
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe("attachment");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    // The bytes still arrive — this neutralises how they are treated, it does
    // not censor the object.
    expect(await res.text()).toContain("<script>");
  });


  /**
   * The response drop set is built from the upstream's own headers (RFC 9110
   * §7.6.1), so an upstream `Connection: content-type` takes `content-type` out
   * of the filtered bag, and a neutralisation that read the type from that bag
   * would see `null` and return after `nosniff` alone. Not reachable through
   * stored object metadata (`Connection` is emitted by the HTTP server, not by
   * PUT metadata), so this is robustness rather than a hole. The disposition is
   * therefore decided from the unfiltered upstream value.
   */
  it("still marks an attachment when the upstream names content-type in Connection", async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    server = createServer((req, res) => {
      seen = { url: req.url, method: req.method };
      res.writeHead(200, { connection: "content-type", "content-type": "text/html" });
      res.end("<script>1</script>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    process.env.SKYLINE_HOST = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);
    const res = await proxy(request("/api/openstack/staging/swift/v1/AUTH_x/c/payload.html"));

    // The upstream declared it hop-by-hop, so it does not get relayed...
    expect(res.headers.get("content-type")).toBeNull();
    // ...but it still decided the disposition.
    expect(res.headers.get("content-disposition")).toBe("attachment");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });
});

describe("compressed responses", () => {
  it("arrives usable: a gzipped upstream body is not relabelled gzip once fetch has already decoded it", async () => {
    const plain = "objects listing, before it was ever gzipped";
    const gzipped = zlib.gzipSync(Buffer.from(plain));

    await new Promise<void>((resolve) => server.close(() => resolve()));
    server = createServer((req, res) => {
      seen = { url: req.url, method: req.method };
      res.statusCode = 200;
      res.setHeader("content-type", "text/plain");
      res.setHeader("content-encoding", "gzip");
      res.end(gzipped);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    process.env.SKYLINE_HOST = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);

    // A third real socket, standing in for the browser. `fetch` decodes a
    // compressed body before handing it back as `upstream.body` (WHATWG fetch:
    // `body` is the content AFTER any content-coding is undone), so calling
    // `.text()` on the in-process Response this route handler returns would
    // pass whether or not `content-encoding` is dropped — nothing ever
    // re-parses that header in-process; it is inert metadata at that point.
    // Only a genuine second HTTP hop reads it and tries to decode again, which
    // is exactly what fails if the header still says `gzip` over bytes that
    // are already plain: the `.text()` assertion below then throws
    // "terminated" rather than failing a value comparison. This is the reverse
    // of src/app/api/s3/proxy.ts, whose `node:http` hop decodes nothing and so
    // forwards `content-encoding`.
    const frontend = createServer(async (_req, res) => {
      const out = await proxy(request("/api/openstack/RegionOne/swift/v1/AUTH_x/container/listing"));
      res.statusCode = out.status;
      out.headers.forEach((value, name) => res.setHeader(name, value));
      if (out.body) {
        Readable.fromWeb(out.body as unknown as Parameters<typeof Readable.fromWeb>[0]).pipe(res);
      } else {
        res.end();
      }
    });
    await new Promise<void>((resolve) => frontend.listen(0, "127.0.0.1", resolve));
    const frontendOrigin = `http://127.0.0.1:${(frontend.address() as AddressInfo).port}`;

    try {
      const clientRes = await fetch(frontendOrigin);
      expect(clientRes.headers.get("content-encoding")).toBeNull();
      await expect(clientRes.text()).resolves.toBe(plain);
    } finally {
      await new Promise<void>((resolve) => frontend.close(() => resolve()));
    }
  });
});

/**
 * The predicate on its own. The mounts exercise it end to end in
 * `src/app/api/v1/bypass.test.ts`; what is pinned here is the allowlist itself
 * and the part no route-level test can reach — that it is anchored to ONE
 * upstream tree and does not spill onto a host that merely shares the path.
 */
describe("isAllowedSkylinePath", () => {
  const tree = new URL("http://skyline.test/api/openstack/skyline/api/v1");
  const allowed = (path: string) => isAllowedSkylinePath(new URL(`${tree}${path}`), tree);

  it.each([
    "/login",
    "/profile",
    "/switch_project/abc",
    "/logout",
    "/foo",
    "/openapi.json",
    "/extensions",
    "/settingsx",
    "/contribs",
    "/extension/%2e%2e/profile",
    "/PROFILE",
    "/%70rofile",
    "/switch_project%2Fabc",
    "//profile",
    "/profile/",
  ])("refuses %s", (path) => {
    expect(allowed(path)).toBe(false);
  });

  it.each(["", "/"])("refuses the tree root itself (%j)", (path) => {
    expect(allowed(path)).toBe(false);
  });

  it.each([
    "/extension/servers",
    "/extension/servers?uuid=1",
    "/setting/flavor_families",
    "/settings/ec2",
    "/contrib/regions",
    "/EXTENSION/servers",
    "/extension//servers/",
    "/%65xtension/servers",
    "/foo/%2e%2e/extension/servers",
  ])("forwards %s", (path) => {
    expect(allowed(path)).toBe(true);
  });

  it("is not defeated by a reserved word in the query string", () => {
    expect(allowed("/profile?path=extension/servers")).toBe(false);
    expect(allowed("/extension/servers?path=profile")).toBe(true);
  });

  it("leaves a path outside the tree to the OpenStack mount, whatever it begins with", () => {
    const openstack = (path: string) => isAllowedSkylinePath(new URL(`http://skyline.test${path}`), tree);
    expect(openstack("/api/openstack/nova/v2.1/profile")).toBe(true);
    expect(openstack("/api/openstack/RegionOne/neutron/v2.0/ports")).toBe(true);
    expect(openstack("/api/openstack/skyline/api/v2/profile")).toBe(true);
    expect(openstack("/api/openstack/skyline")).toBe(true);
  });

  it("does not guard the same path on a different origin", () => {
    expect(isAllowedSkylinePath(new URL("http://elsewhere.test/api/openstack/skyline/api/v1/profile"), tree)).toBe(
      true,
    );
  });

  it("honours a tree configured with a trailing slash", () => {
    const slashed = new URL("http://skyline.test/api/openstack/skyline/api/v1/");
    expect(isAllowedSkylinePath(new URL(`${tree}/profile`), slashed)).toBe(false);
    expect(isAllowedSkylinePath(new URL(`${tree}/extension/servers`), slashed)).toBe(true);
  });
});

describe("the skyline allowlist at the handler", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockImplementation(async () => new Response("{}", { status: 200 }));
    process.env.SKYLINE_HOST = "http://skyline.test";
    process.env.SKYLINE_PROXY_TARGET = "http://skyline.test/api/openstack/skyline/api/v1";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  const mounts: Array<[string, string, () => string]> = [
    ["/api/v1", "/api/v1", skylineApiTarget],
    [
      "/api/openstack",
      "/api/openstack/skyline/api/v1",
      () => `${skylineHost()}/api/openstack`,
    ],
  ];

  describe.each(mounts)("on the %s mount", (mount, prefix, target) => {
    const proxy = createSkylineProxy(mount, target);

    it.each(["login", "profile", "switch_project/abc", "logout", "foo", "openapi.json", "extensions"])(
      "answers 404 with an empty body for %s and never calls fetch",
      async (path) => {
        const res = await proxy(request(`${prefix}/${path}`));
        expect(res.status).toBe(404);
        await expect(res.text()).resolves.toBe("");
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it("answers 404 for the tree root", async () => {
      const res = await proxy(request(prefix));
      expect(res.status).toBe(404);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each(["extension/servers", "setting/flavor_families", "settings/ec2", "contrib/regions"])(
      "forwards %s",
      async (path) => {
        const res = await proxy(request(`${prefix}/${path}`));
        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe(`http://skyline.test/api/openstack/skyline/api/v1/${path}`);
      },
    );
  });

  it("forwards an OpenStack service path that merely ends in a skyline auth name", async () => {
    const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);
    const res = await proxy(request("/api/openstack/nova/v2.1/profile"));
    expect(res.status).toBe(200);
    expect(fetchMock.mock.calls[0][0]).toBe("http://skyline.test/api/openstack/nova/v2.1/profile");
  });
});

describe("skylineApiUrl", () => {
  it("absorbs a target configured with or without a trailing slash", () => {
    process.env.SKYLINE_PROXY_TARGET = "http://skyline.test/api/openstack/skyline/api/v1";
    expect(skylineApiUrl("/login")).toBe("http://skyline.test/api/openstack/skyline/api/v1/login");
    process.env.SKYLINE_PROXY_TARGET = "http://skyline.test/api/openstack/skyline/api/v1/";
    expect(skylineApiUrl("/login")).toBe("http://skyline.test/api/openstack/skyline/api/v1/login");
  });

  it("defaults to the Apache-prefixed tree, never a plain /api/v1 that 404s", () => {
    process.env.SKYLINE_HOST = "http://skyline.test";
    expect(skylineApiUrl("/logout")).toBe("http://skyline.test/api/openstack/skyline/api/v1/logout");
  });
});

describe("token-bearing response headers", () => {
  it("does not relay a token the upstream returned in a response header", async () => {
    // The concrete path: page script calls
    // POST /api/openstack/<region>/keystone/v3/auth/tokens, Keystone answers
    // with the new token in `X-Subject-Token`, and relaying it would hand
    // `res.headers.get("x-subject-token")` a raw Keystone token — the same
    // readability the body rewrite in exchange.ts exists to prevent.
    await new Promise<void>((resolve) => server.close(() => resolve()));
    server = createServer((_req, res) => {
      res.statusCode = 201;
      res.setHeader("x-subject-token", "gAAAAA-brand-new-token");
      res.setHeader("x-auth-token", "gAAAAA-echoed-token");
      res.setHeader("authorization", "Bearer gAAAAA-echoed-token");
      res.setHeader("x-openstack-request-id", "req-1");
      res.end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    process.env.SKYLINE_HOST = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const proxy = createSkylineProxy("/api/openstack", () => `${skylineHost()}/api/openstack`);

    const res = await proxy(request("/api/openstack/RegionOne/keystone/v3/auth/tokens", { method: "POST", body: "{}" }));
    expect(res.status).toBe(201);
    expect(res.headers.get("x-subject-token")).toBeNull();
    expect(res.headers.get("x-auth-token")).toBeNull();
    expect(res.headers.get("authorization")).toBeNull();
    // Everything else still relays — this drops credentials, not diagnostics.
    expect(res.headers.get("x-openstack-request-id")).toBe("req-1");
  });
});
