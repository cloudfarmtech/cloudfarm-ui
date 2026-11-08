/**
 * @vitest-environment node
 */
/**
 * The image-data proxy is tested against a REAL upstream on a real socket, not
 * a mocked `fetch`. The failures it exists to avoid are a body that arrives
 * truncated and a hop that times out — neither is observable through a mock, and
 * both are observable by counting the bytes a listening server actually
 * received.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import http from "node:http";
import { Readable } from "node:stream";
import { once } from "node:events";
import { TOKEN_COOKIE } from "@/lib/server/session-cookie";

/**
 * `NextRequest`'s own init type — narrower than the DOM `RequestInit` (its
 * `signal` is not nullable), and the one a body + `duplex` has to be cast to.
 */
type NextRequestInit = NonNullable<ConstructorParameters<typeof NextRequest>[1]>;

/** What the last upstream request saw. */
interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  bytes: number;
}

let server: http.Server;
let seen: Seen | null;
/** Configured per test: what the upstream answers, and how long it waits. */
let reply: { status: number; body?: string; type?: string; delayMs?: number };

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let bytes = 0;
    req.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
    });
    req.on("end", () => {
      seen = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, bytes };
      const send = () => {
        if (reply.body === undefined) {
          res.writeHead(reply.status).end();
        } else {
          res.writeHead(reply.status, reply.type ? { "content-type": reply.type } : undefined);
          res.end(reply.body);
        }
      };
      if (reply.delayMs) setTimeout(send, reply.delayMs);
      else send();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  process.env.SKYLINE_HOST = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  server.close();
  await once(server, "close");
});

beforeEach(() => {
  seen = null;
  reply = { status: 204 };
});

/**
 * Re-imported per test: the skyline host is read once at module load, so the
 * module graph has to be rebuilt for a test that points it somewhere else.
 */
async function uploadProxy() {
  vi.resetModules();
  return (await import("./upload-proxy")).uploadProxy;
}

const STAGE = "/api/image-data/staging/glance/v2/images/abc-123/stage";

function request(
  path: string,
  { body, token = "keystone-token", method = "PUT" }: { body?: Uint8Array | null; token?: string | null; method?: string } = {},
): NextRequest {
  const headers = new Headers({ "content-type": "application/octet-stream" });
  // The token travels only as part of the cookie — never as a header the
  // client sets — so `token` here controls the cookie's value, not a header.
  // A cookie rides along on every same-origin call regardless; the proxy must
  // not pass the rest of it (`session=secret`) on.
  headers.set("cookie", token ? `session=secret; ${TOKEN_COOKIE}=${token}` : "session=secret");
  const payload = body === null ? null : (body ?? new Uint8Array([1, 2, 3]));
  if (payload) headers.set("content-length", String(payload.byteLength));
  return new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers,
    body: payload,
    // Required by undici whenever a request carries a body.
    ...(payload ? { duplex: "half" } : {}),
  } as NextRequestInit);
}

describe("the image-data proxy carries the bytes", () => {
  /**
   * Next's rewrite proxy clones a proxied body into a 10 MiB-capped buffer and
   * ends the stream there, so an image of any real size would arrive truncated.
   * This route must not be subject to that, so the assertion is on the byte
   * count the upstream actually received.
   */
  it("delivers a body far past Next's 10 MiB proxy-clone cap intact", async () => {
    const size = 12 * 1024 * 1024;
    const proxy = await uploadProxy();

    const res = await proxy(request(STAGE, { body: new Uint8Array(size) }));

    expect(res.status).toBe(204);
    expect(seen?.bytes).toBe(size);
  });

  it("re-hangs the catalog path under the OpenStack prefix on the skyline host", async () => {
    const proxy = await uploadProxy();

    await proxy(request(STAGE));

    expect(seen?.method).toBe("PUT");
    expect(seen?.url).toBe("/api/openstack/staging/glance/v2/images/abc-123/stage");
  });

  it("carries the legacy /file leaf too", async () => {
    const proxy = await uploadProxy();

    await proxy(request("/api/image-data/staging/glance/v2/images/abc-123/file"));

    expect(seen?.url).toBe("/api/openstack/staging/glance/v2/images/abc-123/file");
  });

  /**
   * Glance answers a slow `stage` only once every byte is written. Next's own
   * proxy aborts that hop at 30 s and answers `Internal Server Error`; this
   * route sets no socket timeout, so the real answer survives the wait.
   */
  it("waits for a slow upstream instead of manufacturing a 500", async () => {
    reply = { status: 204, delayMs: 300 };
    const proxy = await uploadProxy();

    const res = await proxy(request(STAGE));

    expect(res.status).toBe(204);
  });
});

describe("the image-data proxy forwards only what Glance needs", () => {
  it("passes the token, the content type and the declared length", async () => {
    const proxy = await uploadProxy();

    await proxy(request(STAGE, { body: new Uint8Array(9) }));

    expect(seen?.headers["x-auth-token"]).toBe("keystone-token");
    expect(seen?.headers["content-type"]).toBe("application/octet-stream");
    // Declared, not chunked — the upstream must know the size up front.
    expect(seen?.headers["content-length"]).toBe("9");
    expect(seen?.headers["transfer-encoding"]).toBeUndefined();
  });

  it("never passes the session cookie to the image service", async () => {
    const proxy = await uploadProxy();

    await proxy(request(STAGE));

    expect(seen?.headers.cookie).toBeUndefined();
  });

  // The token cookie's `Path=/api` attaches it to every `/api` mount, this one
  // included. That is only safe because this route forwards an ALLOWLIST of
  // headers (`FORWARDED` in upload-proxy.ts) that does not include `cookie`.
  // This test fails if that allowlist is relaxed to let the token cookie
  // through.
  it("pins that the token cookie never reaches Glance, whatever else the Cookie header carries", async () => {
    const proxy = await uploadProxy();

    await proxy(request(STAGE, { token: "keystone-token" }));

    expect(seen?.headers.cookie).toBeUndefined();
  });
});

describe("the image-data proxy's token comes only from the cookie", () => {
  it("ignores a client-supplied X-Auth-Token and uses the cookie", async () => {
    const proxy = await uploadProxy();

    const req = new NextRequest(`http://localhost:3000${STAGE}`, {
      method: "PUT",
      headers: {
        "content-type": "application/octet-stream",
        "x-auth-token": "attacker",
        cookie: `${TOKEN_COOKIE}=real`,
      },
      body: new Uint8Array([1, 2, 3]),
      duplex: "half",
    } as NextRequestInit);
    await proxy(req);

    expect(seen?.headers["x-auth-token"]).toBe("real");
  });

  it("sends no X-Auth-Token at all when there is no cookie", async () => {
    const proxy = await uploadProxy();

    const req = new NextRequest(`http://localhost:3000${STAGE}`, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream", "x-auth-token": "attacker" },
      body: new Uint8Array([1, 2, 3]),
      duplex: "half",
    } as NextRequestInit);
    const res = await proxy(req);

    expect(res.status).toBe(401);
    expect(seen).toBeNull();
  });

  it("refuses a cross-site request before reaching upstream", async () => {
    const proxy = await uploadProxy();

    const req = new NextRequest(`http://localhost:3000${STAGE}`, {
      method: "PUT",
      headers: {
        "content-type": "application/octet-stream",
        "sec-fetch-site": "cross-site",
        cookie: `${TOKEN_COOKIE}=real`,
      },
      body: new Uint8Array([1, 2, 3]),
      duplex: "half",
    } as NextRequestInit);
    const res = await proxy(req);

    expect(res.status).toBe(403);
    expect(seen).toBeNull();
  });
});

describe("the image-data proxy answers faults in Glance's own envelope", () => {
  /** `glanceErrorMessage` quotes a flat `{"message"}` verbatim onto the toast. */
  async function message(res: Response): Promise<string> {
    return ((await res.json()) as { message: string }).message;
  }

  it("refuses a path that is not an image-data write", async () => {
    const proxy = await uploadProxy();

    const res = await proxy(request("/api/image-data/staging/glance/v2/images/abc-123"));

    expect(res.status).toBe(400);
    expect(await message(res)).toContain("image data only");
    expect(seen).toBeNull();
  });

  it("refuses a path that climbs out of the image-data mount", async () => {
    const proxy = await uploadProxy();

    const res = await proxy(request("/api/image-data/staging/../../v1/servers/v2/images/x/stage"));

    expect(res.status).toBe(400);
    expect(seen).toBeNull();
  });

  it("refuses an unauthenticated upload before opening a socket", async () => {
    const proxy = await uploadProxy();

    const res = await proxy(request(STAGE, { token: null }));

    expect(res.status).toBe(401);
    expect(seen).toBeNull();
  });

  it("passes Glance's own fault through with its status and body", async () => {
    reply = { status: 409, body: '{"message": "Image is protected."}', type: "application/json" };
    const proxy = await uploadProxy();

    const res = await proxy(request(STAGE));

    expect(res.status).toBe(409);
    expect(await message(res)).toBe("Image is protected.");
  });

  it("reports a lost connection as an image-service fault, not a bare 500", async () => {
    const port = (server.address() as { port: number }).port;
    process.env.SKYLINE_HOST = "http://127.0.0.1:1"; // nothing listens here
    const proxy = await uploadProxy();

    const res = await proxy(request(STAGE));

    process.env.SKYLINE_HOST = `http://127.0.0.1:${port}`;
    expect(res.status).toBe(502);
    expect(await message(res)).toContain("image service");
  });
});

describe("the image-data proxy neutralizes an upstream content type", () => {
  /**
   * This handler exports PUT only today, so the body relayed here is always
   * Glance's own answer to a write — not stored bytes served back out. The
   * hardening is applied anyway: it is the one remaining relay of an upstream
   * Content-Type outside the two hardened proxies, and this is what keeps a
   * future GET on this same handler safe by default rather than by memory.
   */
  it("sets nosniff and forces attachment on an active content type", async () => {
    reply = { status: 200, body: "<h1>hi</h1>", type: "text/html" };
    const proxy = await uploadProxy();

    const res = await proxy(request(STAGE));

    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toBe("attachment");
    expect(res.headers.get("content-type")).toBe("text/html");
  });

  it("sets nosniff on a bodiless reply too", async () => {
    const proxy = await uploadProxy();

    const res = await proxy(request(STAGE));

    expect(res.status).toBe(204);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });
});

describe("the image-data proxy settles when the browser gives up", () => {
  it("stops the upload and answers instead of holding the request open", async () => {
    const proxy = await uploadProxy();
    const controller = new AbortController();
    const res = proxy(
      new NextRequest(`http://localhost:3000${STAGE}`, {
        method: "PUT",
        headers: { "content-type": "application/octet-stream", cookie: `${TOKEN_COOKIE}=t` },
        body: new Uint8Array(64),
        duplex: "half",
        signal: controller.signal,
      } as NextRequestInit),
    );
    controller.abort();

    expect((await res).status).toBe(499);
  });
});

describe("the image-data proxy streams rather than buffers", () => {
  /**
   * The route reads `req.body` as a stream; a body that arrives in pieces over
   * time must reach the upstream whole, without the handler waiting for the
   * last chunk before it opens the socket.
   */
  it("carries a body that arrives in chunks over time", async () => {
    const proxy = await uploadProxy();
    const chunks = [new Uint8Array(4096), new Uint8Array(4096), new Uint8Array(4096)];
    const body = Readable.toWeb(
      Readable.from(
        (async function* () {
          for (const chunk of chunks) {
            await new Promise((r) => setTimeout(r, 10));
            yield chunk;
          }
        })(),
      ),
    ) as ReadableStream;

    const res = await proxy(
      new NextRequest(`http://localhost:3000${STAGE}`, {
        method: "PUT",
        headers: { "content-type": "application/octet-stream", cookie: `${TOKEN_COOKIE}=t` },
        body,
        duplex: "half",
      } as NextRequestInit),
    );

    expect(res.status).toBe(204);
    expect(seen?.bytes).toBe(4096 * 3);
  });
});
