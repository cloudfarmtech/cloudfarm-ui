/**
 * @vitest-environment node
 */
/**
 * swift.test.ts — unit tests for the object-storage transport.
 *
 * What is worth pinning here, and why:
 *
 *  - **URL building.** Swift's account is the project spelled `AUTH_<id>` in
 *    the path, and every bucket name is one percent-encoded segment. A name
 *    with a space or a slash that leaked through unencoded would address a
 *    different bucket — or a different resource entirely.
 *  - **Both error shapes.** RGW answers some faults in Swift's plain text and
 *    others in an S3-style JSON envelope whose only content is a `Code`. The
 *    JSON one does not match `parseOpenStackError`'s nested-envelope shape, so
 *    without the dedicated branch the single fact in the response is lost.
 *  - **Listing pagination.** The account listing is cut at 10000 and continued
 *    by `marker`; a truncated bucket list looks exactly like a complete one.
 *  - **Delete's 409.** The one status with product-visible copy attached.
 *
 * Mocks `swiftBase` so tests need neither a browser nor a session, and mocks
 * the two transport primitives so nothing touches the network.
 */

import { vi, it, expect, describe, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    apiFetch: vi.fn(async () => undefined),
    apiRequest: vi.fn(async () => new Response(null, { status: 204 })),
  };
});
vi.mock("@/lib/openstack/catalog", () => ({
  swiftBase: () => "/api/openstack/RegionOne/swift/v1/AUTH_proj-a-0001",
}));

import { apiFetch, apiRequest, ApiError } from "@/lib/api";
import {
  BUCKET_NOT_EMPTY,
  BULK_DELETE_LIMIT,
  PUBLIC_READ_ACL,
  bulkDeleteObjects,
  createFolder,
  deleteObject,
  listObjects,
  objectPath,
  bucketMeta,
  bucketPath,
  createBucket,
  deleteBucket,
  encodeSegment,
  formatBucketDeleteError,
  formatSwiftError,
  isPublicAcl,
  listAllObjectNames,
  listBuckets,
  setBucketPublic,
  type SwiftContainer,
} from "./swift";

const mockApiFetch = vi.mocked(apiFetch);
const mockApiRequest = vi.mocked(apiRequest);
const ACCOUNT = "/api/openstack/RegionOne/swift/v1/AUTH_proj-a-0001";

beforeEach(() => {
  mockApiFetch.mockReset();
  mockApiRequest.mockReset();
  mockApiRequest.mockResolvedValue(new Response(null, { status: 204 }));
});

/** The (path, init) pair of the Nth `apiRequest` call. */
function requestCall(n = 0): [string, RequestInit & { headers?: Record<string, string> }] {
  return mockApiRequest.mock.calls[n] as unknown as [
    string,
    RequestInit & { headers?: Record<string, string> },
  ];
}

/* ------------------------------ URL building ------------------------------- */

describe("path building", () => {
  it("hangs the bucket off the AUTH_-prefixed account", () => {
    expect(bucketPath("photos")).toBe(`${ACCOUNT}/photos`);
  });

  it("percent-encodes the bucket name as ONE segment", () => {
    expect(bucketPath("my bucket")).toBe(`${ACCOUNT}/my%20bucket`);
    expect(bucketPath("réports")).toBe(`${ACCOUNT}/r%C3%A9ports`);
  });

  // The trap the object lane inherits: a name carrying `/` must not be split
  // across path segments, or it addresses something else entirely.
  it("encodes a slash rather than letting it become a path separator", () => {
    expect(encodeSegment("a/b")).toBe("a%2Fb");
    expect(bucketPath("a/b")).toBe(`${ACCOUNT}/a%2Fb`);
  });

  it("encodes the characters that would otherwise start a query or fragment", () => {
    expect(encodeSegment("a?b#c")).toBe("a%3Fb%23c");
  });
});

/* -------------------------------- listing ---------------------------------- */

function container(name: string, over: Partial<SwiftContainer> = {}): SwiftContainer {
  return { name, count: 1, bytes: 10, last_modified: "2024-01-15T09:12:44.512340", ...over };
}

describe("listBuckets", () => {
  it("asks for JSON — without ?format=json Swift answers plain text with no counts", async () => {
    mockApiFetch.mockResolvedValueOnce([container("photos")] as never);
    await listBuckets();

    const url = mockApiFetch.mock.calls[0][0] as string;
    expect(url.startsWith(`${ACCOUNT}?`)).toBe(true);
    expect(new URLSearchParams(url.split("?")[1]).get("format")).toBe("json");
  });

  it("returns the listing rows unchanged (count/bytes/last_modified already present)", async () => {
    const rows = [container("photos", { count: 42, bytes: 1048576 }), container("logs")];
    mockApiFetch.mockResolvedValueOnce(rows as never);

    await expect(listBuckets()).resolves.toEqual(rows);
    // One page, one request — no per-bucket HEAD fan-out.
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });

  it("treats an empty account (204, no body) as an empty list, not a crash", async () => {
    mockApiFetch.mockResolvedValueOnce(undefined as never);
    await expect(listBuckets()).resolves.toEqual([]);
  });

  it("continues from `marker` until a short page — a truncated list looks complete", async () => {
    const full = Array.from({ length: 10000 }, (_, i) =>
      container(`b-${String(i).padStart(5, "0")}`),
    );
    mockApiFetch.mockResolvedValueOnce(full as never);
    mockApiFetch.mockResolvedValueOnce([container("z-tail")] as never);

    const all = await listBuckets();

    expect(all).toHaveLength(10001);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    // The marker is the LAST name of the previous page.
    const second = new URLSearchParams((mockApiFetch.mock.calls[1][0] as string).split("?")[1]);
    expect(second.get("marker")).toBe("b-09999");
  });

  it("stops at the page cap so a mocked endless listing cannot hang", async () => {
    const full = Array.from({ length: 10000 }, (_, i) => container(`b-${i}`));
    mockApiFetch.mockResolvedValue(full as never);

    await listBuckets({ maxPages: 3 });
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
  });
});

/* --------------------------------- HEAD ------------------------------------ */

describe("bucketMeta", () => {
  it("reads the answer out of response HEADERS (a HEAD has no body)", async () => {
    mockApiRequest.mockResolvedValueOnce(
      new Response(null, {
        status: 204,
        headers: {
          "x-container-object-count": "42",
          "x-container-bytes-used": "1048576",
          "x-container-read": PUBLIC_READ_ACL,
        },
      }),
    );

    await expect(bucketMeta("photos")).resolves.toEqual({
      objectCount: 42,
      bytesUsed: 1048576,
      readAcl: PUBLIC_READ_ACL,
      isPublic: true,
    });
    expect(requestCall()[0]).toBe(`${ACCOUNT}/photos`);
    expect(requestCall()[1].method).toBe("HEAD");
  });

  it("reads a private bucket (no X-Container-Read at all) as not public", async () => {
    mockApiRequest.mockResolvedValueOnce(
      new Response(null, {
        status: 204,
        headers: { "x-container-object-count": "0", "x-container-bytes-used": "0" },
      }),
    );

    await expect(bucketMeta("private")).resolves.toMatchObject({
      readAcl: null,
      isPublic: false,
    });
  });

  it("distinguishes a genuine zero from an ABSENT counter", async () => {
    // RGW fills the counters only when it has computed stats. The object
    // browser's root meta line spells this number out, so "0 objects" on a
    // bucket holding hundreds of backups is the destructive misread — absent must
    // survive the read as unknown, not arrive as zero.
    mockApiRequest.mockResolvedValueOnce(
      new Response(null, {
        status: 204,
        headers: { "x-container-object-count": "0", "x-container-bytes-used": "0" },
      }),
    );
    await expect(bucketMeta("really-empty")).resolves.toMatchObject({
      objectCount: 0,
      bytesUsed: 0,
    });

    mockApiRequest.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(bucketMeta("stats-pending")).resolves.toMatchObject({
      objectCount: null,
      bytesUsed: null,
    });
  });
});

/* ------------------------- recursive prefix expansion ---------------------- */

describe("listAllObjectNames", () => {
  it("passes NO delimiter — a folder delete needs every depth, not one level", async () => {
    mockApiFetch.mockResolvedValueOnce([{ name: "a/b/c.txt", bytes: 1 }]);
    await listAllObjectNames("assets", "a/");

    const url = mockApiFetch.mock.calls[0][0] as string;
    expect(url).not.toContain("delimiter");
    expect(url).toContain("prefix=a%2F");
  });

  it("returns the folder MARKER as well as the objects under it", async () => {
    // An empty folder IS its zero-byte marker; deleting the contents and
    // leaving the marker would empty a folder that stayed in the listing.
    mockApiFetch.mockResolvedValueOnce([
      { name: "a/", bytes: 0 },
      { name: "a/one.txt", bytes: 12 },
      { name: "a/deep/two.txt", bytes: 34 },
    ]);
    await expect(listAllObjectNames("assets", "a/")).resolves.toEqual([
      "a/",
      "a/one.txt",
      "a/deep/two.txt",
    ]);
  });

  it("follows the marker cursor until a short page ends the listing", async () => {
    mockApiFetch
      .mockResolvedValueOnce([{ name: "a/1", bytes: 1 }, { name: "a/2", bytes: 1 }])
      .mockResolvedValueOnce([{ name: "a/3", bytes: 1 }]);

    await expect(listAllObjectNames("assets", "a/", { limit: 2 })).resolves.toEqual([
      "a/1",
      "a/2",
      "a/3",
    ]);
    expect(mockApiFetch.mock.calls[1][0]).toContain("marker=a%2F2");
  });

  it("treats a 204 (no body) as an exhausted cursor, not a failure", async () => {
    mockApiFetch
      .mockResolvedValueOnce([{ name: "a/1", bytes: 1 }])
      .mockResolvedValueOnce(undefined);

    await expect(listAllObjectNames("assets", "a/", { limit: 1 })).resolves.toEqual(["a/1"]);
  });

  it("THROWS rather than returning a truncated list when the page cap is hit", async () => {
    // The returned count is what the delete confirm shows AND what the delete
    // then removes. Silently returning a short list would understate the
    // consequence and delete only part of the subtree, with no error — so the
    // cap must fail closed. `expansionFailed` in the dialog keeps the confirm
    // shut, which is the behaviour this guarantees.
    mockApiFetch.mockResolvedValue([{ name: "a/1", bytes: 1 }]); // never a short page

    await expect(listAllObjectNames("assets", "a/", { limit: 1, maxPages: 3 })).rejects.toThrow(
      /too many objects/i,
    );
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
  });

  it("does not throw when the last allowed page is also the last real page", async () => {
    // Boundary: exhausting the listing exactly at the cap is success, not
    // truncation. An off-by-one here would refuse a delete that is fine.
    mockApiFetch
      .mockResolvedValueOnce([{ name: "a/1", bytes: 1 }])
      .mockResolvedValueOnce([{ name: "a/2", bytes: 1 }])
      .mockResolvedValueOnce([]);

    await expect(
      listAllObjectNames("assets", "a/", { limit: 1, maxPages: 3 }),
    ).resolves.toEqual(["a/1", "a/2"]);
  });
});

describe("isPublicAcl", () => {
  it("is true only for the anonymous-read token", () => {
    expect(isPublicAcl(PUBLIC_READ_ACL)).toBe(true);
    expect(isPublicAcl(".r:*")).toBe(true);
    expect(isPublicAcl(" .r:* , .rlistings ")).toBe(true);
  });

  it("is false for no ACL at all", () => {
    expect(isPublicAcl(null)).toBe(false);
    expect(isPublicAcl(undefined)).toBe(false);
    expect(isPublicAcl("")).toBe(false);
  });

  // A share is not a public bucket. Reporting one as public would tell the
  // operator their data is world-readable when it is not, and vice versa.
  it("is false for an ACL that names specific projects, users or roles", () => {
    expect(isPublicAcl("AUTH_abc123")).toBe(false);
    expect(isPublicAcl("AUTH_abc123:*,AUTH_def456:alice")).toBe(false);
    expect(isPublicAcl("reader")).toBe(false);
  });

  // `.r:*.example.com` is a referrer RESTRICTION — anonymous read only from
  // that host. A prefix match on ".r:*" would misread it as fully public.
  it("is false for a referrer-restricted ACL", () => {
    expect(isPublicAcl(".r:*.example.com,.rlistings")).toBe(false);
  });
});

/* ------------------------------- mutations --------------------------------- */

describe("createBucket", () => {
  it("PUTs the bucket and sends NO read ACL for a private bucket", async () => {
    mockApiRequest.mockResolvedValueOnce(new Response(null, { status: 201 }));
    await createBucket({ name: "photos" });

    const [url, init] = requestCall();
    expect(url).toBe(`${ACCOUNT}/photos`);
    expect(init.method).toBe("PUT");
    expect(init.headers?.["X-Container-Read"]).toBeUndefined();
  });

  it("reports a 201 as a real create", async () => {
    mockApiRequest.mockResolvedValueOnce(new Response(null, { status: 201 }));
    await expect(createBucket({ name: "photos" })).resolves.toEqual({ created: true });
  });

  // Swift's PUT is idempotent: an existing bucket answers 202 and nothing
  // happens. Announcing that as a fresh create would name a bucket the user
  // never made.
  it("reports a 202 as NOT created — the bucket was already there", async () => {
    mockApiRequest.mockResolvedValueOnce(new Response(null, { status: 202 }));
    await expect(createBucket({ name: "photos" })).resolves.toEqual({ created: false });
  });

  // Not wired to any UI yet, but the transport is pinned so the Public
  // toggle wires rather than writes it.
  it("grants anonymous read AND listing when public", async () => {
    mockApiRequest.mockResolvedValueOnce(new Response(null, { status: 201 }));
    await createBucket({ name: "photos", publicRead: true });
    expect(requestCall()[1].headers?.["X-Container-Read"]).toBe(".r:*,.rlistings");
  });

  it("encodes the name it was given", async () => {
    mockApiRequest.mockResolvedValueOnce(new Response(null, { status: 201 }));
    await createBucket({ name: "my bucket" });
    expect(requestCall()[0]).toBe(`${ACCOUNT}/my%20bucket`);
  });
});

describe("deleteBucket", () => {
  it("DELETEs the encoded bucket path", async () => {
    await deleteBucket("photos");
    const [url, init] = requestCall();
    expect(url).toBe(`${ACCOUNT}/photos`);
    expect(init.method).toBe("DELETE");
  });

  // The user's intent is satisfied either way, so a race with another client
  // is a success, not an error to word.
  it("resolves on a 404 — the bucket is already gone", async () => {
    mockApiRequest.mockRejectedValueOnce(
      new ApiError("Request failed (404).", 404, "unknown", "Not Found"),
    );
    await expect(deleteBucket("photos")).resolves.toBeUndefined();
  });

  it("rethrows anything that is not a 404", async () => {
    mockApiRequest.mockRejectedValueOnce(
      new ApiError("Request failed (409).", 409, "unknown", "Conflict"),
    );
    await expect(deleteBucket("photos")).rejects.toMatchObject({ status: 409 });
  });
});

// Swift has no recursive delete, so 409 is a real, reachable dead end the UI
// has to name rather than retry. The mapping keys off the STATUS because RGW
// serializes that same 409 three different ways.
describe("formatBucketDeleteError", () => {
  it.each([
    ["Swift plain text", "Conflict"],
    ["S3 JSON", '{"Code":"BucketNotEmpty"}'],
    ["S3 XML", "<Error><Code>BucketNotEmpty</Code></Error>"],
    ["an empty body", ""],
  ])("words a 409 as the not-empty sentence regardless of body shape (%s)", (_label, body) => {
    const err = new ApiError("Request failed (409).", 409, "unknown", body);
    expect(formatBucketDeleteError(err)).toBe(BUCKET_NOT_EMPTY);
  });

  it("falls back to the shared parser for any other status", () => {
    const err = new ApiError("Request failed (403).", 403, "auth", "Forbidden");
    expect(formatBucketDeleteError(err)).toBe("Forbidden");
  });
});

describe("setBucketPublic", () => {
  it("POSTs the public ACL when turning access on", async () => {
    await setBucketPublic("photos", true);
    const [, init] = requestCall();
    expect(init.method).toBe("POST");
    expect(init.headers?.["X-Container-Read"]).toBe(".r:*,.rlistings");
  });

  // Omitting the header leaves the existing ACL untouched — a "make private"
  // that dropped it would report success and change nothing.
  it("sends an EMPTY header to clear the ACL, never omits it", async () => {
    await setBucketPublic("photos", false);
    const [, init] = requestCall();
    expect(init.headers).toHaveProperty("X-Container-Read");
    expect(init.headers?.["X-Container-Read"]).toBe("");
  });
});

/* --------------------------------- errors ---------------------------------- */

describe("formatSwiftError", () => {
  // Shape 1: the S3 JSON envelope. `parseOpenStackError` looks for a NESTED
  // `{ key: { message } }`, so a flat string `Code` matches nothing there.
  it("maps an S3-style JSON Code to a sentence", () => {
    const err = new ApiError("Request failed (409).", 409, "unknown", '{"Code":"BucketNotEmpty"}');
    expect(formatSwiftError(err)).toBe(BUCKET_NOT_EMPTY);
  });

  // Shape 3: RGW's S3 API emits XML by default and JSON only on some paths.
  it("reads an S3-style XML fault", () => {
    const err = new ApiError(
      "Request failed (404).",
      404,
      "unknown",
      "<?xml version=\"1.0\"?><Error><Code>NoSuchBucket</Code><BucketName>gone</BucketName></Error>",
    );
    expect(formatSwiftError(err)).toBe("That bucket no longer exists.");
  });

  // The service's own words beat our map whenever it supplies them.
  it("prefers an S3 Message over the code map", () => {
    const err = new ApiError(
      "Request failed (403).",
      403,
      "auth",
      "<Error><Code>AccessDenied</Code><Message>Signature did not match.</Message></Error>",
    );
    expect(formatSwiftError(err)).toBe("Signature did not match.");
  });

  it("reads the Code out of a full RGW envelope, not just a bare one", () => {
    const body = JSON.stringify({
      Code: "NoSuchBucket",
      BucketName: "gone",
      RequestId: "tx0000",
      HostId: "abcd",
    });
    const err = new ApiError("Request failed (404).", 404, "unknown", body);
    expect(formatSwiftError(err)).toBe("That bucket no longer exists.");
  });

  // Deliberate: an unmapped enum is NOT turned into prose. User copy never
  // shows a raw API token (`docs/UI-CONVENTIONS.md`, "Copy, casing and terminology"), and
  // de-camel-casing an unseen code invents a sentence nobody approved.
  it("falls back to the generic message for a Code it has no sentence for", () => {
    const err = new ApiError("Request failed (500).", 500, "unavailable", '{"Code":"SlowDown"}');
    expect(formatSwiftError(err)).toBe("Request failed (500).");
    expect(formatSwiftError(err)).not.toContain("SlowDown");
  });

  // Shape 2: Swift's own plain text.
  it("passes Swift plain text through the shared parser", () => {
    const err = new ApiError("Request failed (404).", 404, "unknown", "Not Found");
    expect(formatSwiftError(err)).toBe("Not Found");
  });

  it("strips an HTML error page down to its text", () => {
    const err = new ApiError(
      "Request failed (403).",
      403,
      "auth",
      "<html><head><title>403</title></head><body><h1>Forbidden</h1></body></html>",
    );
    expect(formatSwiftError(err)).toBe("Forbidden");
  });

  it("uses the caller's fallback for a throw carrying nothing usable", () => {
    expect(formatSwiftError({}, "Couldn’t reach object storage.")).toBe(
      "Couldn’t reach object storage.",
    );
  });
});

/* ================================ objects ================================= */

describe("objectPath", () => {
  // Per-SEGMENT encoding: the slashes in an object name are real path
  // separators (that is what makes prefixes work), everything else is escaped.
  it("keeps slashes as separators and escapes the rest", () => {
    expect(objectPath("photos", "2026/08/my file.jpg")).toBe(
      `${ACCOUNT}/photos/2026/08/my%20file.jpg`,
    );
  });

  it("escapes characters that would otherwise start a query", () => {
    expect(objectPath("photos", "a?b.txt")).toBe(`${ACCOUNT}/photos/a%3Fb.txt`);
  });

  it("encodes the bucket segment too", () => {
    expect(objectPath("my bucket", "x.txt")).toBe(`${ACCOUNT}/my%20bucket/x.txt`);
  });
});

describe("listObjects", () => {
  it("asks for a delimited listing — without it a huge bucket returns everything", async () => {
    mockApiFetch.mockResolvedValueOnce([] as never);
    await listObjects("photos", { prefix: "2026/" });

    const q = new URLSearchParams((mockApiFetch.mock.calls[0][0] as string).split("?")[1]);
    expect(q.get("delimiter")).toBe("/");
    expect(q.get("format")).toBe("json");
    expect(q.get("prefix")).toBe("2026/");
  });

  it("splits subdirs from objects", async () => {
    mockApiFetch.mockResolvedValueOnce([
      { subdir: "2026/08/" },
      { name: "2026/notes.txt", bytes: 12, last_modified: "2024-01-15T16:33:26.315Z" },
    ] as never);

    const page = await listObjects("photos", { prefix: "2026/" });
    expect(page.folders).toEqual(["2026/08/"]);
    expect(page.objects.map((o) => o.name)).toEqual(["2026/notes.txt"]);
  });

  // The zero-byte marker that makes an empty folder visible is already
  // represented by its subdir entry; listing it again shows the folder twice.
  it("drops the folder's own marker object from its contents", async () => {
    mockApiFetch.mockResolvedValueOnce([
      { name: "2026/", bytes: 0 },
      { name: "2026/notes.txt", bytes: 12 },
    ] as never);

    const page = await listObjects("photos", { prefix: "2026/" });
    expect(page.objects.map((o) => o.name)).toEqual(["2026/notes.txt"]);
  });

  it("treats a 204 (no body) as an empty folder", async () => {
    mockApiFetch.mockResolvedValueOnce(undefined as never);
    await expect(listObjects("photos")).resolves.toEqual({
      folders: [],
      objects: [],
      nextMarker: null,
    });
  });

  it("reports no cursor when the page is short", async () => {
    mockApiFetch.mockResolvedValueOnce([{ name: "a.txt", bytes: 1 }] as never);
    const page = await listObjects("photos", { limit: 10 });
    expect(page.nextMarker).toBeNull();
  });

  it("cursors on the last NAME when the page is full", async () => {
    const full = Array.from({ length: 3 }, (_, i) => ({ name: `f-${i}.txt`, bytes: 1 }));
    mockApiFetch.mockResolvedValueOnce(full as never);
    const page = await listObjects("photos", { limit: 3 });
    expect(page.nextMarker).toBe("f-2.txt");
  });

  it("cursors on the PREFIX when the last entry is a subdir", async () => {
    const full = [{ name: "a.txt", bytes: 1 }, { name: "b.txt", bytes: 1 }, { subdir: "c/" }];
    mockApiFetch.mockResolvedValueOnce(full as never);
    const page = await listObjects("photos", { limit: 3 });
    expect(page.nextMarker).toBe("c/");
  });

  it("passes the marker through", async () => {
    mockApiFetch.mockResolvedValueOnce([] as never);
    await listObjects("photos", { marker: "f-2.txt" });
    const q = new URLSearchParams((mockApiFetch.mock.calls[0][0] as string).split("?")[1]);
    expect(q.get("marker")).toBe("f-2.txt");
  });
});

describe("createFolder", () => {
  it("PUTs a zero-byte object whose name ends in a slash", async () => {
    await createFolder("photos", "2026/08");
    const [url, init] = requestCall();
    expect(url).toBe(`${ACCOUNT}/photos/2026/08/`);
    expect(init.method).toBe("PUT");
  });

  it("does not double the trailing slash", async () => {
    await createFolder("photos", "2026/08/");
    expect(requestCall()[0]).toBe(`${ACCOUNT}/photos/2026/08/`);
  });
});

describe("deleteObject", () => {
  it("DELETEs the encoded object path", async () => {
    await deleteObject("photos", "2026/a b.txt");
    const [url, init] = requestCall();
    expect(url).toBe(`${ACCOUNT}/photos/2026/a%20b.txt`);
    expect(init.method).toBe("DELETE");
  });

  it("resolves on a 404 — already gone is the outcome the user wanted", async () => {
    mockApiRequest.mockRejectedValueOnce(
      new ApiError("Request failed (404).", 404, "unknown", "Not Found"),
    );
    await expect(deleteObject("photos", "gone.txt")).resolves.toBeUndefined();
  });
});

describe("bulkDeleteObjects", () => {
  it("sends newline-separated /bucket/object paths", async () => {
    mockApiRequest.mockResolvedValueOnce(
      new Response(JSON.stringify({ "Number Deleted": 2, Errors: [] }), { status: 200 }),
    );
    await bulkDeleteObjects("photos", ["a.txt", "2026/b c.txt"]);

    const [url, init] = requestCall();
    expect(url).toBe(`${ACCOUNT}?bulk-delete`);
    expect(init.method).toBe("POST");
    expect(init.body).toBe("/photos/a.txt\n/photos/2026/b%20c.txt");
  });

  // Swift answers 200 even when individual deletions failed. A caller checking
  // only the status would report a clean sweep over a partial one.
  it("surfaces per-path errors from a 200 response", async () => {
    mockApiRequest.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          "Number Deleted": 1,
          Errors: [["/photos/locked.txt", "409 Conflict"]],
        }),
        { status: 200 },
      ),
    );

    const result = await bulkDeleteObjects("photos", ["a.txt", "locked.txt"]);
    expect(result.deleted).toBe(1);
    expect(result.errors).toEqual([["/photos/locked.txt", "409 Conflict"]]);
  });

  it("counts not-found as deleted — gone either way", async () => {
    mockApiRequest.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ "Number Deleted": 1, "Number Not Found": 2, Errors: [] }),
        { status: 200 },
      ),
    );
    await expect(bulkDeleteObjects("photos", ["a", "b", "c"])).resolves.toMatchObject({
      deleted: 3,
    });
  });

  it("does nothing for an empty list", async () => {
    await expect(bulkDeleteObjects("photos", [])).resolves.toEqual({ deleted: 0, errors: [] });
    expect(mockApiRequest).not.toHaveBeenCalled();
  });

  it("refuses more than the server's per-request cap rather than silently truncating", async () => {
    const many = Array.from({ length: BULK_DELETE_LIMIT + 1 }, (_, i) => `f-${i}`);
    await expect(bulkDeleteObjects("photos", many)).rejects.toThrow(/at most 1000/);
    expect(mockApiRequest).not.toHaveBeenCalled();
  });
});
