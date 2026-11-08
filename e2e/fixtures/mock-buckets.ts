/**
 * Playwright route interception for Object Storage — the bucket list
 * (`/buckets`) and the object browser (`/buckets/[name]?prefix=…`).
 *
 * Bucket level: the account listing, create / delete, and the S3 access dialog's
 * catalog read. Object level: a container listing that emulates Swift's
 * `prefix`/`delimiter`/`marker`/`limit` semantics (including the 204-no-body
 * cursor exhaustion), the container `HEAD` the browser's totals and not-found
 * hang on, object `PUT`, and `?bulk-delete`.
 *
 * The screen reads DIRECT from Ceph RGW over the Swift API through the
 * OpenStack proxy (`/api/openstack/<region>/swift/v1/AUTH_<project>` +
 * X-Auth-Token). There is NO skyline `/api/v1` or `/extension/*` surface for
 * object storage.
 *
 * Wire shapes (see `SwiftContainer` and `SwiftObject` in src/lib/openstack/swift.ts):
 *
 *   GET <account>?format=json   → 200 [{ name, count, bytes, last_modified }]
 *                               → 204 NO BODY when the account has no buckets
 *   PUT <account>/<bucket>      → 201 created · 202 already existed
 *   DELETE <account>/<bucket>   → 204 deleted · 409 not empty · 404 already gone
 *   GET <keystone>/v3/auth/catalog → the object-store entry whose public URL's
 *                                    origin is the S3 endpoint
 *
 * A bucket's `last_modified` is the container's own mtime, not its creation time,
 * so the fixture timestamps are deliberately older than any object activity.
 */
import type { Page, Route } from "@playwright/test";

const REGION = "eu1";
const PROJECT = "proj-a-0001";

/* ---------------------------------- types --------------------------------- */

/** One entry of the Swift account listing. `count`/`bytes` are OPTIONAL — RGW
 *  fills them only when it has computed stats, and absent means unknown. */
export interface MockBucket {
  name: string;
  count?: number;
  bytes?: number;
  last_modified?: string;
}

/**
 * One object inside a bucket. `name` is the FULL key, exactly as Swift stores
 * it — folders are not stored, they are derived from these names by
 * `delimiter=/`, which is what makes a file and a folder able to share a name.
 */
export interface MockObject {
  name: string;
  bytes: number;
  content_type?: string;
  /** An OBJECT's last_modified is a true write time, unlike a container's. */
  last_modified?: string;
  hash?: string;
}

export interface BucketsMockInit {
  buckets?: MockBucket[];
  /** Objects held per bucket — a non-zero entry makes DELETE answer 409. */
  contents?: Record<string, number>;
  /** Object contents per bucket, for the browser. Full keys. */
  objects?: Record<string, MockObject[]>;
  delayMs?: number;
  fail?: {
    /** Non-200 on the account listing. */
    listStatus?: number | null;
    /** Non-2xx on PUT, with the body shape RGW would send. */
    createStatus?: number | null;
    createBody?: string | null;
    /** Drop the object-store entry from the catalog (S3 dialog degrades). */
    catalogMissing?: boolean;
    /** Serve a catalog URL that is NOT under /swift/ (S3 origin unknowable). */
    catalogNonSwiftPrefix?: boolean;
    /** Non-200 on a container (object) listing — the browser's load error. */
    objectListStatus?: number | null;
    /** 404 the container HEAD — the browser's not-found. */
    bucketMissing?: boolean;
    /** No EC2 credential exists — the S3 lane is blocked. */
    noEc2Credential?: boolean;
    /** Keys that already exist, so an upload hits the overwrite prompt. */
    existingOnUpload?: string[];
    /** Non-2xx on an object PUT, so a drop lands in the failure report. */
    uploadStatus?: number | null;
    /**
     * Fail only these object NAMES (the full key, prefix included) with a 403,
     * leaving every other PUT in the same drop to succeed — the partial-drop
     * shape `uploadStatus` cannot express, since that one fails every PUT.
     */
    failUploadNames?: string[];
    /** Object keys `?bulk-delete` refuses, as `[path, reason]`. */
    bulkDeleteRefuse?: Record<string, string>;
  };
}

export interface BucketsMockCtx {
  buckets: MockBucket[];
  contents: Record<string, number>;
  objects: Record<string, MockObject[]>;
  calls: {
    list: number;
    create: number;
    delete: number;
    catalog: number;
    objectList: number;
    head: number;
    upload: number;
    bulkDelete: number;
  };
  /** Names passed to PUT, in order — proves what the UI actually sent. */
  created: string[];
  deleted: string[];
  /** Full object keys the UI uploaded, in order. */
  uploaded: string[];
  /** Keys the UI probed for a conflict before uploading. */
  headed: string[];
  /** Full object keys the UI asked `?bulk-delete` to remove, in order. */
  bulkDeleted: string[];
  /** Every container-listing query string, so a spec can assert the cursor. */
  objectListQueries: string[];
}

/* -------------------------------- defaults -------------------------------- */

export const BUCKET = {
  assets: "project-assets",
  site: "static-site",
  unknown: "stats-pending",
  volumeBackups: "volumebackups",
  dbBackups: "database_backups",
} as const;

export function defaultBuckets(): MockBucket[] {
  return [
    {
      name: BUCKET.assets,
      count: 1240,
      bytes: 5_368_709_120,
      last_modified: "2025-01-15T09:30:00.000Z",
    },
    {
      name: BUCKET.site,
      count: 88,
      bytes: 10_485_760,
      last_modified: "2025-01-20T11:00:00.000Z",
    },
    // RGW returned no stats for this one: both counters must render as an
    // em-dash, never as 0.
    { name: BUCKET.unknown, last_modified: "2025-01-25T08:00:00.000Z" },
    // Service-owned → System marker, delete withheld.
    {
      name: BUCKET.volumeBackups,
      count: 617,
      bytes: 3_460_073_249,
      last_modified: "2025-01-10T17:50:00.000Z",
    },
  ];
}

/**
 * The object browser's default fixture.
 *
 * The collisions are deliberate: `report` the object sits beside `report/` the
 * prefix (Swift allows both, and the browser must show both), and the folders
 * exist ONLY as a consequence of these keys — nothing here stores a directory.
 */
export function defaultObjects(): MockObject[] {
  return [
    { name: "favicon.ico", bytes: 15_086, last_modified: "2026-02-18T09:14:00Z", content_type: "image/x-icon" },
    { name: "index.html", bytes: 18_324, last_modified: "2026-08-01T10:02:00Z", content_type: "text/html" },
    { name: "releases/2026-07/app-bundle.tar.gz", bytes: 832_438_272, last_modified: "2026-07-28T15:10:00Z" },
    { name: "releases/2026-08/app-bundle.tar.gz", bytes: 851_443_712, last_modified: "2026-08-04T16:22:00Z" },
    { name: "releases/2026-08/checksums.txt", bytes: 1_126, last_modified: "2026-08-04T16:22:00Z" },
    { name: "releases/2026-08/images/hero@2x.png", bytes: 4_404_019, last_modified: "2026-08-03T12:00:00Z" },
    { name: "releases/2026-08/images/logo.svg", bytes: 8_402, last_modified: "2026-08-03T12:00:00Z" },
    // A file and a folder sharing a name — both must render.
    { name: "releases/2026-08/report", bytes: 2_202_009, last_modified: "2026-08-05T07:40:00Z" },
    { name: "releases/2026-08/report/summary.csv", bytes: 48_219, last_modified: "2026-08-05T07:41:00Z" },
  ];
}

/* --------------------------- Swift listing emulation ----------------------- */

type ListingEntry = ({ subdir: string } | MockObject) & { _key: string };

/**
 * One page of a container listing, the way Swift actually computes it.
 *
 * Written out rather than faked because three of its properties are exactly
 * what the browser's correctness rests on: `delimiter` collapses everything
 * below the level into `subdir` entries (so a bucket of three million objects
 * is browsable), subdirs and objects share ONE name-ordered stream (so the
 * cursor is a single marker across both), and a short page is the only signal
 * that the listing is exhausted.
 */
function listContainer(
  objects: MockObject[],
  opts: { prefix: string; delimiter: string | null; marker: string | null; limit: number },
): ListingEntry[] {
  const { prefix, delimiter, marker, limit } = opts;
  const seenDirs = new Set<string>();
  const entries: ListingEntry[] = [];

  for (const object of [...objects].sort((a, b) => a.name.localeCompare(b.name))) {
    if (prefix && !object.name.startsWith(prefix)) continue;
    const rest = object.name.slice(prefix.length);
    if (delimiter) {
      const cut = rest.indexOf(delimiter);
      if (cut >= 0) {
        // Note this also swallows a folder MARKER (a zero-byte object whose
        // name IS `prefix + seg + "/"`) into its own subdir entry — real Swift
        // behaviour, and the reason the client filters `name === prefix`.
        const sub = `${prefix}${rest.slice(0, cut + 1)}`;
        if (!seenDirs.has(sub)) {
          seenDirs.add(sub);
          entries.push({ subdir: sub, _key: sub });
        }
        continue;
      }
    }
    entries.push({ ...object, _key: object.name });
  }

  entries.sort((a, b) => a._key.localeCompare(b._key));
  const afterMarker = marker ? entries.filter((e) => e._key > marker) : entries;
  return afterMarker.slice(0, limit).map((e) => {
    const { _key, ...rest } = e;
    void _key;
    return rest as ListingEntry;
  });
}

/* -------------------------------- utilities ------------------------------- */

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function seedBucketsEnv(page: Page, region = REGION) {
  await page.addInitScript(
    ([r, p]) => {
      const base = `/api/openstack/${r}`;
      window.localStorage.setItem("cloudfarm.region", r as string);
      window.localStorage.setItem(
        "cloudfarm.catalog",
        JSON.stringify({
          nova: `${base}/nova`,
          glance: `${base}/glance`,
          neutron: `${base}/neutron`,
          cinder: `${base}/cinder`,
          keystone: `${base}/keystone`,
          swift: `${base}/swift`,
        }),
      );
      const session = {
        region: r,
        exp: Math.floor(Date.now() / 1000) + 60 * 60,
        user: { id: "u-1001", name: "john", domain: { id: "default", name: "Default" } },
        project: { id: p, name: "Platform Team", domain: { id: "default", name: "Default" } },
        projects: [{ id: p, name: "Platform Team", enabled: true, domain_id: "default", description: "Primary" }],
        defaultProjectId: p,
        roles: ["member"],
      };
      window.sessionStorage.setItem("cloudfarm.session", JSON.stringify(session));
    },
    [region, PROJECT] as const,
  );
}

/**
 * Seed the environment WITHOUT a `swift` catalog entry — the only way to reach
 * the non-retryable `unavailable` state, which is gated on an explicit
 * `hasService("swift")` probe rather than on any error shape.
 */
export async function seedBucketsEnvWithoutSwift(page: Page, region = REGION) {
  await page.addInitScript(
    ([r, p]) => {
      const base = `/api/openstack/${r}`;
      window.localStorage.setItem("cloudfarm.region", r as string);
      window.localStorage.setItem(
        "cloudfarm.catalog",
        JSON.stringify({ nova: `${base}/nova`, keystone: `${base}/keystone` }),
      );
      window.sessionStorage.setItem(
        "cloudfarm.session",
        JSON.stringify({
          region: r,
          exp: Math.floor(Date.now() / 1000) + 60 * 60,
          user: { id: "u-1001", name: "john", domain: { id: "default", name: "Default" } },
          project: { id: p, name: "Platform Team", domain: { id: "default", name: "Default" } },
          projects: [{ id: p, name: "Platform Team", enabled: true, domain_id: "default", description: "Primary" }],
          defaultProjectId: p,
          roles: ["member"],
        }),
      );
    },
    [region, PROJECT] as const,
  );
}

/** Quiet stubs for the console-shell sidebar count surfaces. */
async function installShellStubs(page: Page) {
  await page.route("**/api/v1/extension/servers**", (route) => json(route, { servers: [] }));
  await page.route("**/api/v1/extension/volumes", (route) => json(route, { count: 0, volumes: [] }));
  await page.route("**/api/v1/extension/volume_snapshots", (route) =>
    json(route, { count: 0, volume_snapshots: [] }),
  );
  await page.route("**/api/v1/contrib/regions", (route) => json(route, [REGION]));
  await page.route("**/api/v1/query**", (route) =>
    json(route, {
      status: "success",
      data: { resultType: "vector", result: [{ metric: {}, value: [1_718_900_000, "1"] as [number, string] }] },
    }),
  );
}

/* --------------------------------- install -------------------------------- */

export async function installBucketsMock(
  page: Page,
  init: BucketsMockInit = {},
): Promise<BucketsMockCtx> {
  const ctx: BucketsMockCtx = {
    buckets: init.buckets ?? defaultBuckets(),
    contents: init.contents ?? {},
    objects: init.objects ?? {},
    calls: { list: 0, create: 0, delete: 0, catalog: 0, objectList: 0, head: 0, upload: 0, bulkDelete: 0 },
    created: [],
    deleted: [],
    uploaded: [],
    headed: [],
    bulkDeleted: [],
    objectListQueries: [],
  };
  const delayMs = init.delayMs ?? 0;
  const fail = init.fail ?? {};
  const pageLimit = 10_000;
  const objectsIn = (bucket: string) => (ctx.objects[bucket] ??= []);

  await page.route("**/api/v1/**", (route) => json(route, {}, 404));
  await installShellStubs(page);

  // The S3 lane. Uploads go here rather than to the Swift proxy: the browser
  // signs SigV4 and posts to our own origin, which the route handler forwards
  // to the gateway.
  await page.route("**/api/s3/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const path = new URL(req.url()).pathname.replace(/^\/api\/s3/, "");
    const tail = path.replace(/^\//, "");
    const cut = tail.indexOf("/");
    const bucket = cut === -1 ? decodeURIComponent(tail) : decodeURIComponent(tail.slice(0, cut));
    const key =
      cut === -1 ? "" : tail.slice(cut + 1).split("/").map(decodeURIComponent).join("/");

    if (method === "HEAD") {
      ctx.headed.push(key);
      // 404 is the ordinary answer and the good one: nothing is being
      // overwritten, so the upload proceeds without a prompt.
      const exists =
        (fail.existingOnUpload ?? []).includes(key) ||
        objectsIn(bucket).some((o) => o.name === key);
      return route.fulfill({
        status: exists ? 200 : 404,
        headers: { "content-length": "1024", "last-modified": "Mon, 03 Aug 2026 12:00:00 GMT" },
        body: "",
      });
    }

    if (method === "PUT") {
      if (delayMs) await sleep(delayMs);
      const status = fail.uploadStatus ?? (fail.failUploadNames?.includes(key) ? 403 : 201);
      if (status >= 400) {
        return route.fulfill({
          status,
          contentType: "application/xml",
          body: `<Error><Code>AccessDenied</Code><Message>The object store refused it.</Message></Error>`,
        });
      }
      ctx.uploaded.push(key);
      ctx.objects[bucket] = objectsIn(bucket).concat([
        { name: key, bytes: 5, last_modified: "2026-08-23T10:00:00.000Z", hash: "h", content_type: "text/plain" },
      ]);
      return route.fulfill({ status: 201, body: "" });
    }

    return route.fulfill({ status: 204, body: "" });
  });

  await page.route("**/api/openstack/**", async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const path = url.pathname;

    // EC2 credentials — the S3 lane's key. Without one `useS3Context` reports
    // `blocked` and no upload, download or share is possible at all.
    if (/\/keystone\/.*\/credentials\/OS-EC2$/.test(path)) {
      if (method === "GET") {
        return json(route, {
          credentials: fail.noEc2Credential
            ? []
            : [
                {
                  access: "e2e-access-key",
                  secret: "e2e-secret-key",
                  user_id: "e2e-user",
                  tenant_id: PROJECT,
                },
              ],
        });
      }
    }

    // Keystone catalog — the S3 access dialog's endpoint derivation.
    if (method === "GET" && /\/keystone\/.*\/auth\/catalog$/.test(path)) {
      ctx.calls.catalog += 1;
      if (delayMs) await sleep(delayMs);
      if (fail.catalogMissing) return json(route, { catalog: [] });
      const swiftUrl = fail.catalogNonSwiftPrefix
        ? `https://rgw.example.net:8080/v1/AUTH_${PROJECT}`
        : `https://rgw.example.net:8080/swift/v1/AUTH_${PROJECT}`;
      return json(route, {
        catalog: [
          {
            type: "object-store",
            name: "radosgw",
            endpoints: [
              { interface: "public", region_id: REGION, region: REGION, url: swiftUrl },
              {
                interface: "internal",
                region_id: REGION,
                region: REGION,
                url: `https://internal.rgw.example.net:8080/swift/v1/AUTH_${PROJECT}`,
              },
            ],
          },
        ],
      });
    }

    const swiftMatch = /\/swift\/v1\/AUTH_[^/]+(?:\/(.*))?$/.exec(path);
    if (swiftMatch) {
      // A bucket name can never contain a slash, so the FIRST segment is the
      // bucket and everything after it is one object name — which very much
      // can contain slashes, because that is what makes prefixes work.
      const tail = swiftMatch[1] ?? "";
      const cut = tail.indexOf("/");
      const bucket = tail === "" ? null : decodeURIComponent(cut === -1 ? tail : tail.slice(0, cut));
      const objectName =
        cut === -1
          ? null
          : tail
              .slice(cut + 1)
              .split("/")
              .map(decodeURIComponent)
              .join("/");

      /* ----------------------------- object level ------------------------- */

      // `?bulk-delete` is posted to the ACCOUNT, with newline-separated
      // `/<bucket>/<object>` paths in the body.
      if (method === "POST" && !bucket && url.search.includes("bulk-delete")) {
        ctx.calls.bulkDelete += 1;
        if (delayMs) await sleep(delayMs);
        const paths = (req.postData() ?? "").split("\n").filter(Boolean);
        const errors: Array<[string, string]> = [];
        let deleted = 0;
        let notFound = 0;
        for (const raw of paths) {
          const decoded = raw.split("/").map(decodeURIComponent).join("/");
          const [, targetBucket, ...rest] = decoded.split("/");
          const key = rest.join("/");
          ctx.bulkDeleted.push(key);
          const refusal = fail.bulkDeleteRefuse?.[key];
          if (refusal) {
            errors.push([raw, refusal]);
            continue;
          }
          const before = objectsIn(targetBucket).length;
          ctx.objects[targetBucket] = objectsIn(targetBucket).filter((o) => o.name !== key);
          // Swift reports the two separately, and the client folds them
          // together — an object that was already gone is still gone.
          if (ctx.objects[targetBucket].length < before) deleted += 1;
          else notFound += 1;
        }
        // 200 EVEN WHEN individual deletions failed — the failures live in the
        // body, which is exactly why the client cannot trust the status alone.
        return json(route, {
          "Number Deleted": deleted,
          "Number Not Found": notFound,
          Errors: errors,
        });
      }

      if (bucket && objectName != null) {
        if (method === "PUT") {
          ctx.calls.upload += 1;
          ctx.uploaded.push(objectName);
          if (delayMs) await sleep(delayMs);
          if (fail.uploadStatus != null || fail.failUploadNames?.includes(objectName)) {
            return route.fulfill({
              status: fail.uploadStatus ?? 403,
              contentType: "application/json",
              body: JSON.stringify({ Code: "AccessDenied", Key: objectName }),
            });
          }
          const store = objectsIn(bucket);
          const existing = store.findIndex((o) => o.name === objectName);
          const record: MockObject = {
            name: objectName,
            bytes: Number(req.headers()["content-length"] ?? 0),
            last_modified: "2026-08-07T09:00:00Z",
          };
          if (existing >= 0) store[existing] = record;
          else store.push(record);
          return route.fulfill({ status: 201, body: "" });
        }

        if (method === "DELETE") {
          ctx.objects[bucket] = objectsIn(bucket).filter((o) => o.name !== objectName);
          return route.fulfill({ status: 204, body: "" });
        }
      }

      // Container listing — the object browser's read.
      if (method === "GET" && bucket && objectName == null && url.searchParams.has("format")) {
        ctx.calls.objectList += 1;
        ctx.objectListQueries.push(url.search);
        if (delayMs) await sleep(delayMs);
        if (fail.objectListStatus != null) {
          return route.fulfill({ status: fail.objectListStatus, body: "Service Unavailable" });
        }
        const requested = Number(url.searchParams.get("limit") ?? pageLimit);
        const page = listContainer(objectsIn(bucket), {
          prefix: url.searchParams.get("prefix") ?? "",
          delimiter: url.searchParams.get("delimiter"),
          marker: url.searchParams.get("marker"),
          limit: Math.min(requested, pageLimit),
        });
        // An empty bucket, an empty prefix or an exhausted cursor all answer
        // 204 with NO BODY — never `200 []`.
        if (page.length === 0) return route.fulfill({ status: 204, body: "" });
        return json(route, page);
      }

      /* --------------------------- bucket level --------------------------- */

      // Account listing.
      if (method === "GET" && !bucket) {
        ctx.calls.list += 1;
        if (delayMs) await sleep(delayMs);
        if (fail.listStatus != null) {
          return route.fulfill({ status: fail.listStatus, body: "Service Unavailable" });
        }
        // An EMPTY account answers 204 with no body at all — not `200 []`.
        // Parsing that as JSON is the single most likely defect on this screen.
        if (ctx.buckets.length === 0) return route.fulfill({ status: 204, body: "" });
        return json(route, ctx.buckets);
      }

      if (method === "PUT" && bucket) {
        ctx.calls.create += 1;
        ctx.created.push(bucket);
        if (delayMs) await sleep(delayMs);
        if (fail.createStatus != null) {
          return route.fulfill({
            status: fail.createStatus,
            body: fail.createBody ?? "Conflict",
          });
        }
        // Swift PUT is idempotent: an existing bucket answers 202, not 201.
        const existed = ctx.buckets.some((b) => b.name === bucket);
        if (!existed) {
          ctx.buckets.push({
            name: bucket,
            count: 0,
            bytes: 0,
            last_modified: "2026-08-06T12:00:00.000Z",
          });
        }
        return route.fulfill({ status: existed ? 202 : 201, body: "" });
      }

      if (method === "DELETE" && bucket) {
        ctx.calls.delete += 1;
        ctx.deleted.push(bucket);
        if (delayMs) await sleep(delayMs);
        const held = ctx.contents[bucket] ?? 0;
        if (held > 0) {
          // The S3 JSON shape — deliberately NOT the Swift plain-text one, so
          // the spec proves the friendly copy keys off the status rather than
          // off a body it happens to recognise.
          return route.fulfill({
            status: 409,
            contentType: "application/json",
            body: JSON.stringify({ Code: "BucketNotEmpty", BucketName: bucket }),
          });
        }
        ctx.buckets = ctx.buckets.filter((b) => b.name !== bucket);
        return route.fulfill({ status: 204, body: "" });
      }

      // Container HEAD — the browser's whole-bucket totals AND its
      // authoritative not-found. A bucket whose entry carries no counters
      // answers with the headers ABSENT, not with "0": the browser must render
      // that as unknown.
      if (method === "HEAD" && bucket) {
        ctx.calls.head += 1;
        if (delayMs) await sleep(delayMs);
        const entry = ctx.buckets.find((b) => b.name === bucket);
        if (fail.bucketMissing || !entry) {
          return route.fulfill({ status: 404, body: "" });
        }
        const headers: Record<string, string> = {};
        if (entry.count != null) headers["x-container-object-count"] = String(entry.count);
        if (entry.bytes != null) headers["x-container-bytes-used"] = String(entry.bytes);
        return route.fulfill({ status: 204, headers, body: "" });
      }

      if (method === "HEAD") return route.fulfill({ status: 204, body: "" });
    }

    return json(route, {}, 200);
  });

  return ctx;
}
