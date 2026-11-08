/**
 * @vitest-environment node
 */
/**
 * The S3 proxy is tested against a REAL upstream on a real socket, not a mocked
 * `fetch`. What this route has to get right — a path forwarded byte for byte, a
 * multi-gigabyte body streamed rather than buffered, RGW's extension headers
 * surviving the hop — is only observable in what a listening server actually
 * received and what it managed to send back.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import http from "node:http";
import { Readable } from "node:stream";
import { once } from "node:events";
import zlib from "node:zlib";

import nextConfig from "../../../../next.config";
import { TOKEN_COOKIE } from "@/lib/server/session-cookie";

/**
 * `NextRequest`'s own init type — narrower than the DOM `RequestInit` (its
 * `signal` is not nullable), and the one a body + `duplex` has to be cast to.
 */
type NextRequestInit = NonNullable<ConstructorParameters<typeof NextRequest>[1]>;

/** Where the mocked catalog lookup points the proxy. Set once the server listens. */
const gateway = vi.hoisted(() => ({ origin: "" }));

vi.mock("./gateway-origin", () => ({
  resolveGatewayOrigin: vi.fn(async () => gateway.origin),
  GatewayOriginError: class GatewayOriginError extends Error {
    status = 500;
  },
}));

import { proxy } from "./proxy";
import { resolveGatewayOrigin } from "./gateway-origin";

/** What the last upstream request saw. */
interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  bytes: number;
}

let server: http.Server;
let seen: Seen | null;
/** Configured per test: what the upstream answers. A gzip body needs raw bytes. */
let reply: { status: number; body?: string | Buffer; headers?: http.OutgoingHttpHeaders };

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let bytes = 0;
    req.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
    });
    req.on("end", () => {
      seen = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, bytes };
      res.writeHead(reply.status, reply.headers);
      res.end(reply.body);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  gateway.origin = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  server.close();
  await once(server, "close");
});

beforeEach(() => {
  seen = null;
  reply = { status: 200 };
});

function request(
  path: string,
  {
    method = "PUT",
    body,
    region = "staging",
    token = "keystone-token",
  }: { method?: string; body?: Uint8Array; region?: string | null; token?: string | null } = {},
): NextRequest {
  const headers = new Headers({
    "x-amz-date": "20250115T000000Z",
    "x-amz-content-sha256": "UNSIGNED-PAYLOAD",
    authorization:
      "AWS4-HMAC-SHA256 Credential=ak/20250115/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=deadbeef",
    // A cookie rides along on every same-origin call; the proxy must not pass it on.
    // The auth token travels only as part of it — never as a header the client
    // sets — so `token` here controls the cookie's value, not a header.
    cookie: token ? `session=secret; ${TOKEN_COOKIE}=${token}` : "session=secret",
  });
  if (region) headers.set("x-cf-region", region);
  if (body) headers.set("content-length", String(body.byteLength));

  return new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers,
    body,
    // Required by undici whenever a request carries a body.
    ...(body ? { duplex: "half" } : {}),
  } as NextRequestInit);
}

describe("the S3 proxy forwards the path byte for byte", () => {
  /**
   * A folder marker's key ends in a slash, and SigV4 signs the canonical URI
   * exactly as sent. Trimming that slash anywhere on this hop produces
   * SignatureDoesNotMatch on folder creation and nothing else.
   */
  it("keeps the trailing slash of a folder marker", async () => {
    await proxy(request("/api/s3/docs/reports/"));
    expect(seen?.url).toBe("/docs/reports/");
  });

  it("keeps percent-encoding untouched", async () => {
    await proxy(request("/api/s3/docs/a%2Fb%20c/"));
    expect(seen?.url).toBe("/docs/a%2Fb%20c/");
  });

  it("carries the query string through", async () => {
    await proxy(request("/api/s3/docs?list-type=2&prefix=reports%2F", { method: "GET" }));
    expect(seen?.url).toBe("/docs?list-type=2&prefix=reports%2F");
  });

  /** `ListBuckets` is `GET /` on the gateway, and arrives here with no path at all. */
  it("addresses the gateway root for a bucket listing", async () => {
    await proxy(request("/api/s3", { method: "GET" }));
    expect(seen?.url).toBe("/");
  });
});

describe("the S3 proxy forwards what the signature covers and nothing of this hop", () => {
  it("strips the headers that address the proxy and keeps the signed ones", async () => {
    await proxy(request("/api/s3/docs/reports/"));

    expect(seen?.headers["x-cf-region"]).toBeUndefined();
    expect(seen?.headers["x-auth-token"]).toBeUndefined();
    expect(seen?.headers.cookie).toBeUndefined();
    expect(seen?.headers.authorization).toContain("AWS4-HMAC-SHA256");
    expect(seen?.headers["x-amz-date"]).toBe("20250115T000000Z");
    expect(seen?.headers["x-amz-content-sha256"]).toBe("UNSIGNED-PAYLOAD");
  });

  // The token cookie's `Path=/api` attaches it to every `/api` mount, this one
  // included. That is only safe because this route strips `cookie`
  // unconditionally (`NOT_FORWARDED` in proxy.ts). This test fails if that set
  // is relaxed to let the token cookie through.
  it("pins that the token cookie never reaches RGW, whatever else the Cookie header carries", async () => {
    await proxy(request("/api/s3/docs/reports/", { token: "keystone-token" }));

    expect(seen?.headers.cookie).toBeUndefined();
  });

  /** The signature covers `host`, and it must be the gateway's, not the proxy's. */
  it("sends the gateway's own host, not this server's", async () => {
    await proxy(request("/api/s3/docs/reports/"));

    expect(seen?.headers.host).toBe(gateway.origin.replace("http://", ""));
  });
});

describe("the S3 proxy streams the bytes", () => {
  /**
   * Pins the `node:http` transport. A body measured in gigabytes must reach RGW
   * whole, and with a declared length — `fetch(..., { duplex: "half" })` frames
   * it chunked and accumulates it in memory.
   */
  it("delivers a large body intact, with a declared length rather than chunked", async () => {
    const size = 12 * 1024 * 1024;

    const res = await proxy(request("/api/s3/docs/big.bin", { body: new Uint8Array(size) }));

    expect(res.status).toBe(200);
    expect(seen?.bytes).toBe(size);
    expect(seen?.headers["content-length"]).toBe(String(size));
    expect(seen?.headers["transfer-encoding"]).toBeUndefined();
  });

  /**
   * The route reads `req.body` as a stream; a body that arrives in pieces over
   * time must reach the gateway whole, without the handler waiting for the last
   * chunk before it opens the socket.
   */
  it("carries a body that arrives in chunks over time", async () => {
    const body = Readable.toWeb(
      Readable.from(
        (async function* () {
          for (let i = 0; i < 3; i++) {
            await new Promise((r) => setTimeout(r, 10));
            yield new Uint8Array(4096);
          }
        })(),
      ),
    ) as ReadableStream;

    const res = await proxy(
      new NextRequest("http://localhost:3000/api/s3/docs/streamed.bin", {
        method: "PUT",
        headers: { "x-cf-region": "staging", cookie: `${TOKEN_COOKIE}=t` },
        body,
        duplex: "half",
      } as NextRequestInit),
    );

    expect(res.status).toBe(200);
    expect(seen?.bytes).toBe(4096 * 3);
  });

  it("sends no body, and no declared length, on a bodiless method", async () => {
    await proxy(request("/api/s3/docs/report.txt", { method: "DELETE" }));

    expect(seen?.bytes).toBe(0);
    expect(seen?.headers["content-length"]).toBeUndefined();
  });
});

describe("the S3 proxy replays what RGW answered", () => {
  /**
   * The `x-rgw-*` extension headers ARE the answer to a `HEAD` on a bucket:
   * `headBucket` reads the counters from them and `headObject` reads an
   * object's size from `content-length`. Both have to survive this hop —
   * dropping them renders as an em-dash, indistinguishable from "no stats yet".
   */
  it("keeps the extension headers and the length of a HEAD", async () => {
    reply = {
      status: 200,
      headers: {
        "x-rgw-object-count": "42",
        "x-rgw-bytes-used": "1048576",
        "content-length": "4096",
        etag: '"abc123"',
      },
    };

    const res = await proxy(request("/api/s3/docs/report.pdf", { method: "HEAD" }));

    expect(res.status).toBe(200);
    expect(res.headers.get("x-rgw-object-count")).toBe("42");
    expect(res.headers.get("x-rgw-bytes-used")).toBe("1048576");
    expect(res.headers.get("content-length")).toBe("4096");
    expect(res.headers.get("etag")).toBe('"abc123"');
  });

  it("does not replay the headers that belong to this connection", async () => {
    reply = { status: 200, headers: { connection: "keep-alive", "x-rgw-object-count": "7" } };

    const res = await proxy(request("/api/s3/docs", { method: "HEAD" }));

    expect(res.headers.get("connection")).toBeNull();
    expect(res.headers.get("x-rgw-object-count")).toBe("7");
  });

  it("passes a listing body and its status through", async () => {
    const xml = '<?xml version="1.0"?><ListBucketResult><Name>docs</Name></ListBucketResult>';
    reply = { status: 200, body: xml, headers: { "content-type": "application/xml" } };

    const res = await proxy(request("/api/s3/docs?list-type=2", { method: "GET" }));

    expect(res.headers.get("content-type")).toBe("application/xml");
    expect(await res.text()).toBe(xml);
  });

  /** RGW's own fault is the sentence the toast quotes; the proxy must not reshape it. */
  it("passes a gateway fault through with its status and body", async () => {
    reply = {
      status: 403,
      body: '<?xml version="1.0"?><Error><Code>SignatureDoesNotMatch</Code></Error>',
      headers: { "content-type": "application/xml" },
    };

    const res = await proxy(request("/api/s3/docs/report.txt"));

    expect(res.status).toBe(403);
    expect(await res.text()).toContain("SignatureDoesNotMatch");
  });

  it("answers a 204 without a body", async () => {
    reply = { status: 204 };

    const res = await proxy(request("/api/s3/docs/report.txt", { method: "DELETE" }));

    expect(res.status).toBe(204);
    expect(res.body).toBeNull();
  });
});

describe("the S3 proxy answers its own faults in the S3 envelope", () => {
  /** `formatS3Error` quotes `<Message>` verbatim, so a proxy fault reads like any other. */
  async function message(res: Response): Promise<string> {
    return (await res.text()).replace(/[\s\S]*<Message>|<\/Message>[\s\S]*/g, "");
  }

  it("refuses a call that names no region, before opening a socket", async () => {
    const res = await proxy(request("/api/s3/docs", { region: null }));

    expect(res.status).toBe(400);
    expect(await message(res)).toContain("No region was given");
    expect(seen).toBeNull();
    // `application/xml` is an active type by this branch's own predicate, so the
    // proxy's OWN fault is neutralised like any relayed answer rather than being
    // the one XML response on this mount without it.
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toBe("attachment");
  });

  it("refuses an unauthenticated call before opening a socket", async () => {
    const res = await proxy(request("/api/s3/docs", { token: null }));

    expect(res.status).toBe(401);
    expect(seen).toBeNull();
  });

  it("reports an unreachable gateway as a 503 rather than a bare 500", async () => {
    const origin = gateway.origin;
    gateway.origin = "http://127.0.0.1:1"; // nothing listens here

    const res = await proxy(request("/api/s3/docs", { method: "GET" }));

    gateway.origin = origin;
    expect(res.status).toBe(503);
    expect(await message(res)).toContain("temporarily unavailable");
  });

  it("stops the upload and answers when the browser gives up", async () => {
    const controller = new AbortController();
    const res = proxy(
      new NextRequest("http://localhost:3000/api/s3/docs/cancelled.bin", {
        method: "PUT",
        headers: { "x-cf-region": "staging", cookie: `${TOKEN_COOKIE}=t` },
        body: new Uint8Array(64),
        duplex: "half",
        signal: controller.signal,
      } as NextRequestInit),
    );
    controller.abort();

    expect((await res).status).toBe(499);
    expect(seen).toBeNull();
  });
});

describe("the S3 proxy's token comes only from the cookie", () => {
  it("ignores a client-supplied X-Auth-Token and uses the cookie", async () => {
    await proxy(
      new NextRequest("http://localhost:3000/api/s3/docs/reports/", {
        headers: { "x-cf-region": "staging", "x-auth-token": "attacker", cookie: `${TOKEN_COOKIE}=real` },
      } as NextRequestInit),
    );

    // The catalog lookup — this route's use of the token — was called with the
    // cookie's value, never the client's header.
    expect(resolveGatewayOrigin).toHaveBeenCalledWith("staging", "real");
    // And, as always, neither value reaches RGW.
    expect(seen?.headers["x-auth-token"]).toBeUndefined();
  });

  it("refuses the call when there is no cookie, even with a client X-Auth-Token", async () => {
    const res = await proxy(
      new NextRequest("http://localhost:3000/api/s3/docs/reports/", {
        headers: { "x-cf-region": "staging", "x-auth-token": "attacker" },
      } as NextRequestInit),
    );

    expect(res.status).toBe(401);
    expect(seen).toBeNull();
  });

  it("refuses a cross-site request before reaching upstream", async () => {
    const res = await proxy(
      new NextRequest("http://localhost:3000/api/s3/docs/reports/", {
        headers: {
          "x-cf-region": "staging",
          "sec-fetch-site": "cross-site",
          cookie: `${TOKEN_COOKIE}=real`,
        },
      } as NextRequestInit),
    );

    expect(res.status).toBe(403);
    expect(seen).toBeNull();
  });
});

describe("the router in front of the S3 proxy", () => {
  /**
   * The handler above cannot save a request Next has already answered. With the
   * default `trailingSlash` handling, `/api/s3/docs/reports/` is met with a 308
   * to the slash-less path before this route runs at all, and the folder marker
   * PUT is re-sent against a URI its signature does not cover. `e2e/s3-proxy.spec.ts`
   * pins the live hop; this pins the switch that governs it.
   */
  it("does not normalise a trailing slash away", () => {
    expect(nextConfig.skipTrailingSlashRedirect).toBe(true);
  });
});

describe("the S3 proxy applies the shared RFC 9110 hop-by-hop rule", () => {
  /**
   * `buildDropSet` reads the request's own `Connection` header and drops every
   * field name it lists — not just the fixed connection-specific set. A client
   * that names `x-audit-hop` in `Connection` must not have it reach RGW.
   */
  it("drops a field named by the request's own Connection header", async () => {
    await proxy(
      new NextRequest("http://localhost:3000/api/s3/docs/reports/", {
        headers: {
          "x-cf-region": "staging",
          cookie: `${TOKEN_COOKIE}=keystone-token`,
          connection: "x-audit-hop",
          "x-audit-hop": "1",
        },
      } as NextRequestInit),
    );

    expect(seen?.headers["x-audit-hop"]).toBeUndefined();
  });

  /**
   * `CLIENT_SUPPLIED_IDENTITY` is minted by a trusted proxy, never relayed from
   * the client. RGW never reads these, but nothing here should hand them a
   * value the browser chose either.
   */
  it("refuses a client-supplied forwarded identity", async () => {
    await proxy(
      new NextRequest("http://localhost:3000/api/s3/docs/reports/", {
        headers: {
          "x-cf-region": "staging",
          cookie: `${TOKEN_COOKIE}=keystone-token`,
          forwarded: "for=10.0.0.1;host=evil.example;proto=https",
          "x-forwarded-for": "10.0.0.1",
          "x-forwarded-host": "evil.example",
          "x-forwarded-proto": "https",
          "x-forwarded-port": "8443",
          "x-real-ip": "10.0.0.1",
        },
      } as NextRequestInit),
    );

    // All six of CLIENT_SUPPLIED_IDENTITY, on the wire.
    expect(seen?.headers.forwarded).toBeUndefined();
    expect(seen?.headers["x-forwarded-for"]).toBeUndefined();
    expect(seen?.headers["x-forwarded-host"]).toBeUndefined();
    expect(seen?.headers["x-forwarded-proto"]).toBeUndefined();
    expect(seen?.headers["x-forwarded-port"]).toBeUndefined();
    expect(seen?.headers["x-real-ip"]).toBeUndefined();
  });

  /**
   * THE OTHER DIRECTION. Every other Connection test here sends the header on
   * the REQUEST; the response drop set is rebuilt from RGW's own headers
   * (the `responseDrop` build inside the `response` handler), so a field RGW
   * names in its own `Connection` must not reach the browser. A response
   * carrying `connection: keep-alive` could not tell a per-response drop set
   * from a bare fixed one, because the fixed list already drops it.
   */
  it("drops a field the UPSTREAM's Connection header names, on the way back", async () => {
    reply = {
      status: 200,
      headers: { connection: "x-hop-secret", "x-hop-secret": "1", "x-rgw-object-count": "7" },
    };

    const res = await proxy(request("/api/s3/docs", { method: "HEAD" }));

    expect(res.headers.get("x-hop-secret")).toBeNull();
    // Only the named field goes; RGW's extension headers still travel.
    expect(res.headers.get("x-rgw-object-count")).toBe("7");
  });

  /**
   * Ordering: `x-cf-region` is read off `req.headers` and the token is read
   * from the cookie via `readToken(req)` — both BEFORE `buildDropSet` is
   * called on `req.headers`, so a client that names `x-cf-region` or `cookie`
   * in `Connection` cannot take the proxy's own inputs away from it.
   * A merge-then-filter implementation would answer 400 or 401 here without
   * ever opening a socket, and would pass every other test in this file.
   */
  it("reads the headers it needs before filtering, so Connection cannot disarm it", async () => {
    const res = await proxy(
      new NextRequest("http://localhost:3000/api/s3/docs/reports/", {
        headers: {
          "x-cf-region": "staging",
          // The token is read from the cookie directly, never from the
          // filtered request-header set — so naming `cookie` in `Connection`
          // cannot take it away either.
          cookie: `${TOKEN_COOKIE}=keystone-token`,
          connection: "x-cf-region, cookie",
        },
      } as NextRequestInit),
    );

    // The origin still resolved and the upstream was still reached.
    expect(res.status).toBe(200);
    expect(seen?.url).toBe("/docs/reports/");
    // And they are still stripped on the way out — NOT_FORWARDED and
    // CLIENT_SUPPLIED_IDENTITY own them, whatever `Connection` says.
    expect(seen?.headers["x-cf-region"]).toBeUndefined();
    expect(seen?.headers["x-auth-token"]).toBeUndefined();
    expect(seen?.headers.cookie).toBeUndefined();
  });
});

describe("the S3 proxy neutralises active content without rewriting Content-Type", () => {
  /**
   * `application/xml` IS one of `isActiveType`'s active types — there is no XML
   * exemption in `neutralizeActiveContent`, and none is needed here: `Content-Type`
   * itself is never rewritten, so a listing stays `application/xml` and
   * `src/lib/openstack/s3/client.ts` keeps parsing it with its hardcoded
   * `application/xml`, which never reads the header. The `attachment` this
   * response also gets is harmless to that `fetch()` call, which never reads
   * `Content-Disposition` either.
   */
  it("keeps Content-Type intact on a listing, even though it is still marked attachment", async () => {
    reply = {
      status: 200,
      headers: { "content-type": "application/xml" },
      body: "<ListBucketResult></ListBucketResult>",
    };

    const res = await proxy(request("/api/s3/docs", { method: "GET" }));

    expect(res.headers.get("content-type")).toBe("application/xml");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toBe("attachment");
  });

  /** An object with an active type must not be able to execute on this origin. */
  it("neutralises an HTML object", async () => {
    reply = {
      status: 200,
      headers: { "content-type": "text/html" },
      body: "<script>1</script>",
    };

    const res = await proxy(request("/api/s3/docs/payload.html", { method: "GET" }));

    expect(res.headers.get("content-type")).toBe("text/html");
    expect(res.headers.get("content-disposition")).toBe("attachment");
  });

  /**
   * The neutralisation must happen BEFORE the HEAD/bodiless early return, not
   * after it. `headObject` is a HEAD, so this is the path the object browser
   * actually takes — and moving the call below the return leaves every HEAD
   * answer unhardened while every other test stays green.
   */
  it("hardens a HEAD answer too, which returns before the streaming path", async () => {
    reply = { status: 200, headers: { "content-type": "text/html", "content-length": "19" } };

    const res = await proxy(request("/api/s3/docs/payload.html", { method: "HEAD" }));

    expect(res.status).toBe(200);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toBe("attachment");
  });

  /**
   * Both response drop sets are built from the UPSTREAM's own headers, which is
   * the RFC 9110 §7.6.1 rule applied in the correct direction — but it means an
   * upstream `Connection: content-type` takes `content-type` out of the
   * filtered bag, and a neutralisation that read the type from that bag would
   * see `null` and return after `nosniff` alone. Not reachable through stored
   * object metadata (`Connection` is emitted by the HTTP server, not by PUT
   * metadata), so this is robustness rather than a live hole. The disposition is
   * therefore decided from the unfiltered upstream value.
   */
  it("still marks an attachment when the upstream names content-type in Connection", async () => {
    reply = {
      status: 200,
      headers: { connection: "content-type", "content-type": "text/html" },
      body: "<script>1</script>",
    };

    const res = await proxy(request("/api/s3/docs/payload.html", { method: "GET" }));

    // The upstream declared it hop-by-hop, so it does not get relayed...
    expect(res.headers.get("content-type")).toBeNull();
    // ...but it still decided the disposition.
    expect(res.headers.get("content-disposition")).toBe("attachment");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });
});

describe("the S3 proxy does not decode what node:http never decoded", () => {
  /**
   * Guards against copying the skyline proxy's rule into this file.
   * `fetch` decodes a compressed response transparently, so that proxy has to
   * drop `content-encoding` on the way back. This proxy speaks `node:http`,
   * which decodes nothing — the gzipped bytes RGW sent must reach the browser
   * exactly as sent, labelled with the `content-encoding` that describes them.
   */
  it("passes a gzipped listing through decodable, with content-encoding intact", async () => {
    const xml = '<?xml version="1.0"?><ListBucketResult><Name>docs</Name></ListBucketResult>';
    const compressed = zlib.gzipSync(Buffer.from(xml));
    reply = {
      status: 200,
      body: compressed,
      headers: {
        "content-type": "application/xml",
        "content-encoding": "gzip",
        "content-length": String(compressed.byteLength),
      },
    };

    const res = await proxy(request("/api/s3/docs?list-type=2", { method: "GET" }));

    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(res.headers.get("content-length")).toBe(String(compressed.byteLength));
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(zlib.gunzipSync(bytes).toString()).toBe(xml);
  });
});
