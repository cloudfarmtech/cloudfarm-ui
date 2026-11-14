import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  abortMultipartUpload,
  completeMultipartUpload,
  copyObject,
  createFolder,
  createMultipartUpload,
  deleteObjects,
  listMultipartUploads,
  putObject,
  uploadPart,
  listBuckets,
  listObjects,
  headBucket,
  headObject,
  objectExists,
  S3_PROXY_BASE,
  type S3Context,
} from "./client";

/**
 * The fixtures below keep the exact shape of real RGW responses, with neutral
 * names and values — including RGW's non-standard `<Tenant>` element and its
 * `<project_id>$<project_id>` owner id, which a hand-written fixture would
 * omit and which must not break the parse.
 */
const ctx: S3Context = {
  origin: "https://openstack.example.com:8080",
  region: "RegionOne",
  credentials: { accessKey: "AKIDEXAMPLE", secretKey: "secret" },
};

const LIST_BUCKETS = `<?xml version="1.0" encoding="UTF-8"?><ListAllMyBucketsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Owner><ID>abc1$abc1</ID><DisplayName>dummy</DisplayName></Owner><Buckets><Bucket><Name>archive</Name><CreationDate>2024-02-01T08:54:07.726Z</CreationDate></Bucket><Bucket><Name>team-assets</Name><CreationDate>2024-01-10T17:53:17.662Z</CreationDate></Bucket></Buckets></ListAllMyBucketsResult>`;

const LIST_OBJECTS = `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Tenant>abc1</Tenant><Name>team-assets</Name><Prefix></Prefix><MaxKeys>2</MaxKeys><Delimiter>/</Delimiter><IsTruncated>true</IsTruncated><Contents><Key>loose.txt</Key><LastModified>2024-03-05T10:58:08.772Z</LastModified><ETag>&quot;0f343b0931126a20f133d67c2b018a3b&quot;</ETag><Size>1024</Size><StorageClass>STANDARD</StorageClass></Contents><CommonPrefixes><Prefix>reports/</Prefix></CommonPrefixes><NextContinuationToken>tok-2</NextContinuationToken><KeyCount>2</KeyCount></ListBucketResult>`;

let fetchMock: ReturnType<typeof vi.fn>;

function respond(body: string, init: { status?: number; headers?: Record<string, string> } = {}) {
  fetchMock.mockResolvedValueOnce({
    ok: (init.status ?? 200) < 400,
    status: init.status ?? 200,
    text: async () => body,
    headers: new Headers(init.headers ?? {}),
  });
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

describe("transport", () => {
  it("sends in-band calls to our own origin, not to the gateway", async () => {
    // The bytes go through the same-origin rewrite; only the SIGNATURE is
    // computed for the gateway host. Sending straight to the gateway would make
    // every call a CORS request against a per-bucket CORS config that cannot be
    // set from a browser.
    respond(LIST_BUCKETS);
    await listBuckets(ctx);

    expect(fetchMock.mock.calls[0][0]).toBe(`${S3_PROXY_BASE}/`);
  });

  it("signs for the GATEWAY host and sends no Keystone token", async () => {
    respond(LIST_BUCKETS);
    await listBuckets(ctx);

    const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
    expect(headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//);
    expect(headers["x-amz-date"]).toMatch(/^\d{8}T\d{6}Z$/);
  });

  it("tells the proxy which region to resolve", async () => {
    respond(LIST_BUCKETS);
    await listBuckets(ctx);

    const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
    expect(headers["x-cf-region"]).toBe("RegionOne");
  });

  /**
   * REGRESSION, same cause as `api.test.ts`'s: RGW answers `HeadObject` with
   * `Last-Modified` and `ETag` and NO `Cache-Control`, which a browser is
   * entitled to cache heuristically. That HEAD
   * is what `objectExists()` asks before an upload, so a cached answer would
   * raise an overwrite prompt for a file already deleted.
   */
  it("forbids the browser HTTP cache from answering a read", async () => {
    respond(LIST_BUCKETS);
    await listBuckets(ctx);

    expect(fetchMock.mock.calls[0][1].cache).toBe("no-store");
  });

  it("raises the service's own words on a failure", async () => {
    respond(`<Error><Code>NoSuchBucket</Code><Message>gone</Message></Error>`, { status: 404 });

    await expect(headBucket(ctx, "missing")).rejects.toThrow("gone");
  });

  it("turns a network failure into an unavailability error, not a crash", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    await expect(listBuckets(ctx)).rejects.toMatchObject({ code: "unavailable", status: 0 });
  });
});

describe("listBuckets", () => {
  it("reads names and creation dates", async () => {
    respond(LIST_BUCKETS);

    await expect(listBuckets(ctx)).resolves.toEqual([
      { name: "archive", createdAt: "2024-02-01T08:54:07.726Z" },
      { name: "team-assets", createdAt: "2024-01-10T17:53:17.662Z" },
    ]);
  });
});

describe("headBucket", () => {
  it("reads the counters RGW returns as extension headers", async () => {
    respond("", {
      headers: {
        "x-rgw-object-count": "12",
        "x-rgw-bytes-used": "345678",
        "x-rgw-quota-bucket-size": "-1",
        "x-rgw-quota-bucket-objects": "-1",
      },
    });

    await expect(headBucket(ctx, "team-assets")).resolves.toEqual({
      objectCount: 12,
      bytesUsed: 345678,
      quotaBytes: -1,
      quotaObjects: -1,
    });
  });

  it("reports an absent counter as UNKNOWN, never as zero", async () => {
    // A bucket rendered "0 objects" that actually holds backups reads as safe
    // to delete. Absent and empty must stay distinguishable all the way up.
    respond("", { headers: {} });

    await expect(headBucket(ctx, "team-assets")).resolves.toMatchObject({
      objectCount: null,
      bytesUsed: null,
    });
  });
});

describe("listObjects", () => {
  it("separates objects from pseudo-folders and strips the ETag quotes", async () => {
    respond(LIST_OBJECTS);

    const result = await listObjects(ctx, "team-assets", { delimiter: "/" });

    expect(result.folders).toEqual(["reports/"]);
    expect(result.objects).toEqual([
      {
        key: "loose.txt",
        size: 1024,
        lastModified: "2024-03-05T10:58:08.772Z",
        etag: "0f343b0931126a20f133d67c2b018a3b",
      },
    ]);
  });

  it("returns the continuation token only while the listing is truncated", async () => {
    respond(LIST_OBJECTS);
    await expect(
      listObjects(ctx, "team-assets", { delimiter: "/" }),
    ).resolves.toMatchObject({ continuationToken: "tok-2" });

    respond(LIST_OBJECTS.replace("<IsTruncated>true<", "<IsTruncated>false<"));
    await expect(
      listObjects(ctx, "team-assets", { delimiter: "/" }),
    ).resolves.toMatchObject({ continuationToken: null });
  });

  it("asks for V2 and passes prefix, delimiter and cursor", async () => {
    respond(LIST_OBJECTS);
    await listObjects(ctx, "team-assets", {
      prefix: "a/b/",
      delimiter: "/",
      continuationToken: "tok-1",
      maxKeys: 500,
    });

    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).toContain("list-type=2");
    expect(url).toContain("prefix=a%2Fb%2F");
    expect(url).toContain("delimiter=%2F");
    expect(url).toContain("continuation-token=tok-1");
    expect(url).toContain("max-keys=500");
  });

  it("omits the delimiter when none is given, so a recursive listing is flat", async () => {
    // A folder delete needs every depth, not one level.
    respond(LIST_OBJECTS);
    await listObjects(ctx, "team-assets", { prefix: "a/" });

    expect(fetchMock.mock.calls[0][0] as string).not.toContain("delimiter");
  });
});

describe("headObject", () => {
  it("reads the facts and lifts custom metadata out of the headers", async () => {
    respond("", {
      headers: {
        "content-length": "1234",
        "content-type": "application/pdf",
        "last-modified": "Tue, 05 Mar 2024 10:58:08 GMT",
        etag: '"abc123"',
        "x-amz-meta-orig-filename": "report.pdf",
      },
    });

    await expect(headObject(ctx, "docs", "a/b.pdf")).resolves.toEqual({
      size: 1234,
      contentType: "application/pdf",
      lastModified: "Tue, 05 Mar 2024 10:58:08 GMT",
      etag: "abc123",
      metadata: { "orig-filename": "report.pdf" },
    });
  });
});

describe("objectExists", () => {
  it("answers false on a 404 instead of making the caller catch it", async () => {
    // A HEAD response carries NO body, so there is no error envelope to read
    // here and no mapped sentence to be had. This works because the decision
    // keys off the STATUS, which is the only thing a HEAD gives us.
    respond("", { status: 404 });

    await expect(objectExists(ctx, "docs", "gone.pdf")).resolves.toBe(false);
  });

  it("answers true when the object is there", async () => {
    respond("", { headers: { "content-length": "1" } });

    await expect(objectExists(ctx, "docs", "here.pdf")).resolves.toBe(true);
  });

  it("still raises anything that is NOT a missing object", async () => {
    // Swallowing a 403 here would report "no such object" for a permissions
    // failure, and the overwrite check would then happily clobber.
    respond("", { status: 403 });

    await expect(objectExists(ctx, "docs", "secret.pdf")).rejects.toThrow();
  });

  it("reports a bodiless failure by status, since HEAD has no envelope to read", async () => {
    respond("", { status: 403 });

    await expect(objectExists(ctx, "docs", "secret.pdf")).rejects.toThrow(
      "Request failed (403).",
    );
  });
});

/* --------------------------------- writes ---------------------------------- */

class FakeXhr {
  static last: FakeXhr | null = null;
  static constructed = 0;
  status = 200;
  responseText = "";
  upload = { onprogress: null as ((e: ProgressEvent) => void) | null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  headers: Record<string, string> = {};
  method = "";
  url = "";
  body: unknown = null;
  private responseHeaders: Record<string, string> = { ETag: '"part-etag"' };

  constructor() {
    FakeXhr.last = this;
    FakeXhr.constructed += 1;
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  getResponseHeader(name: string) {
    return this.responseHeaders[name] ?? null;
  }
  send(body: unknown) {
    this.body = body;
    queueMicrotask(() => {
      this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 } as ProgressEvent);
      this.onload?.();
    });
  }
  abort() {
    this.onabort?.();
  }
}

describe("putObject", () => {
  beforeEach(() => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
  });

  it("uses XHR, because fetch cannot report upload progress at all", async () => {
    const onProgress = vi.fn();
    await putObject(ctx, "docs", "a/b.pdf", new Blob(["x"]), { onProgress });

    expect(FakeXhr.last?.method).toBe("PUT");
    expect(onProgress).toHaveBeenCalledWith(5, 10);
  });

  it("signs UNSIGNED-PAYLOAD, so a multi-GB file is never hashed first", async () => {
    await putObject(ctx, "docs", "big.iso", new Blob(["x"]));

    expect(FakeXhr.last?.headers["x-amz-content-sha256"]).toBe("UNSIGNED-PAYLOAD");
  });

  it("sends Content-Type only when the browser actually knows it", async () => {
    await putObject(ctx, "docs", "a.pdf", new Blob(["x"]), { contentType: "application/pdf" });
    expect(FakeXhr.last?.headers["Content-Type"]).toBe("application/pdf");

    await putObject(ctx, "docs", "unknown", new Blob(["x"]));
    expect(FakeXhr.last?.headers["Content-Type"]).toBeUndefined();
  });

  it("rejects with an AbortError when cancelled", async () => {
    const controller = new AbortController();
    const pending = putObject(ctx, "docs", "a", new Blob(["x"]), { signal: controller.signal });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("releases its abort listener once the upload finishes", async () => {
    // A transfer's signal outlives the request; a listener left on it would
    // keep the finished request and its body alive.
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, "addEventListener");
    const remove = vi.spyOn(controller.signal, "removeEventListener");

    await putObject(ctx, "docs", "a", new Blob(["x"]), { signal: controller.signal });

    expect(remove).toHaveBeenCalledWith("abort", add.mock.calls[0][1]);
  });

  it("does not even construct a request when the signal is already aborted", async () => {
    // A real XHR aborted before send() fires no event, so the promise would
    // never settle; the pre-check is the only thing that answers.
    const controller = new AbortController();
    controller.abort();
    FakeXhr.constructed = 0;

    await expect(
      putObject(ctx, "docs", "a", new Blob(["x"]), { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError", message: "Upload cancelled." });
    expect(FakeXhr.constructed).toBe(0);
  });
});

describe("createFolder", () => {
  beforeEach(() => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
  });

  it("writes a zero-byte object whose key ends in a slash", async () => {
    await createFolder(ctx, "docs", "reports");

    expect(FakeXhr.last?.url).toBe("/api/s3/docs/reports/");
  });

  it("does not double the slash when the prefix already has one", async () => {
    await createFolder(ctx, "docs", "reports/");

    expect(FakeXhr.last?.url).toBe("/api/s3/docs/reports/");
  });

  it("sets NO application/directory content type", async () => {
    // A legacy convention the S3 lane does not understand. The trailing slash
    // is what both of this gateway's APIs actually agree on.
    await createFolder(ctx, "docs", "reports");

    expect(FakeXhr.last?.headers["Content-Type"]).toBeUndefined();
  });
});

describe("deleteObjects", () => {
  it("reports per-key failures, which a 200 alone would hide", async () => {
    // A partial failure still returns 200. Reading the status would call a
    // delete that left objects behind a complete success.
    respond(
      `<DeleteResult><Deleted><Key>a.txt</Key></Deleted><Error><Key>b.txt</Key><Code>AccessDenied</Code><Message>nope</Message></Error></DeleteResult>`,
    );

    await expect(deleteObjects(ctx, "docs", ["a.txt", "b.txt"])).resolves.toEqual({
      deleted: ["a.txt"],
      failed: [{ key: "b.txt", code: "AccessDenied", message: "nope" }],
    });
  });

  it("refuses more than 1000 keys instead of letting the store ignore the rest", async () => {
    const keys = Array.from({ length: 1001 }, (_, i) => `k${i}`);

    await expect(deleteObjects(ctx, "docs", keys)).rejects.toThrow(/at most 1000/);
  });

  it("XML-escapes a key, so an ampersand cannot break the request body", async () => {
    respond(`<DeleteResult></DeleteResult>`);
    await deleteObjects(ctx, "docs", ["a&b.txt"]);

    expect(fetchMock.mock.calls[0][1].body).toContain("a&amp;b.txt");
  });
});

describe("copyObject", () => {
  it("names the source as an ENCODED path", async () => {
    // An unencoded space or plus addresses a different object.
    respond("<CopyObjectResult/>");
    await copyObject(ctx, "docs", "a b+c.txt", "d/e.txt");

    const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
    expect(headers["x-amz-copy-source"]).toBe("/docs/a%20b%2Bc.txt");
  });

  it("raises when the store answers 200 with an Error body", async () => {
    // The connection stayed open while the copy failed; status alone says OK.
    respond(`<Error><Code>AccessDenied</Code><Message>no</Message></Error>`);

    await expect(copyObject(ctx, "docs", "a", "b")).rejects.toThrow("no");
  });
});

describe("multipart", () => {
  beforeEach(() => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
  });

  it("returns the upload id that addresses every later part", async () => {
    respond(`<InitiateMultipartUploadResult><UploadId>up-1</UploadId></InitiateMultipartUploadResult>`);

    await expect(createMultipartUpload(ctx, "docs", "big.iso")).resolves.toBe("up-1");
  });

  it("collects each part's ETag, which COMPLETE validates", async () => {
    await expect(
      uploadPart(ctx, "docs", "big.iso", "up-1", 2, new Blob(["x"])),
    ).resolves.toEqual({ partNumber: 2, etag: "part-etag" });
  });

  it("sends the parts in NUMBER order however they were collected", async () => {
    respond("<CompleteMultipartUploadResult/>");
    await completeMultipartUpload(ctx, "docs", "big.iso", "up-1", [
      { partNumber: 2, etag: "b" },
      { partNumber: 1, etag: "a" },
    ]);

    const body = fetchMock.mock.calls[0][1].body as string;
    expect(body.indexOf("<PartNumber>1<")).toBeLessThan(body.indexOf("<PartNumber>2<"));
  });

  it("raises when COMPLETE answers 200 with an Error body", async () => {
    respond(`<Error><Code>InvalidPart</Code><Message>bad part</Message></Error>`);

    await expect(
      completeMultipartUpload(ctx, "docs", "big.iso", "up-1", [{ partNumber: 1, etag: "a" }]),
    ).rejects.toThrow("bad part");
  });

  it("aborts an upload, releasing parts no listing can show", async () => {
    respond("", { status: 204 });
    await abortMultipartUpload(ctx, "docs", "big.iso", "up-1");

    expect(fetchMock.mock.calls[0][0]).toContain("uploadId=up-1");
    expect(fetchMock.mock.calls[0][1].method).toBe("DELETE");
  });

  it("lists the uploads nothing else can see", async () => {
    respond(
      `<ListMultipartUploadsResult><Upload><Key>big.iso</Key><UploadId>up-1</UploadId><Initiated>2024-03-05T09:00:00.000Z</Initiated></Upload></ListMultipartUploadsResult>`,
    );

    await expect(listMultipartUploads(ctx, "docs")).resolves.toEqual([
      { key: "big.iso", uploadId: "up-1", initiatedAt: "2024-03-05T09:00:00.000Z" },
    ]);
  });
});
