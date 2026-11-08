/**
 * client.ts — the S3 calls the object-storage surfaces need.
 *
 * Transport: the browser signs with SigV4 (`sigv4.ts`) for the GATEWAY host,
 * then sends to our own origin under `/api/s3/...`, which
 * `src/app/api/s3/[...path]/route.ts` forwards to the gateway unchanged. That
 * proxy resolves the gateway origin from the Keystone catalog — the same source
 * the signature's host comes from — so there is no configured value for the two
 * to drift apart on.
 *
 * Why this does NOT go through `apiFetch`/`apiRequest` like every other service
 * client, which is a deliberate exception and not an oversight:
 *
 *   - **No `X-Auth-Token`.** The S3 lane authenticates with an EC2 access key
 *     toward RGW. The proxy still authenticates the BROWSER, off the HttpOnly
 *     token cookie every same-origin request already carries — nothing here
 *     reads or sets a Keystone token header, and RGW never sees one beside an
 *     S3 `Authorization` header either way.
 *   - **No 401 sign-out.** `apiRequest` treats 401 as an expired session and
 *     signs the operator out everywhere. An S3 401/403 means the access key was
 *     rejected — a different failure with a different remedy, and signing them
 *     out of every other screen for it would be wrong.
 *   - **XML, not JSON.** `apiFetch` parses JSON; every response here is XML.
 *
 * Every in-band call is proxied because RGW supports CORS only per bucket,
 * through a call that is itself CORS-gated. The proxy is transparent to SigV4:
 * it sends the GATEWAY host upstream, strips only its mount, leaves the path's
 * percent-encoding and the query untouched, forwards `Authorization` and
 * `x-amz-*` verbatim, passes the body through with its `Content-Length`, and
 * returns response headers intact (the `x-rgw-*` counters included). The
 * caller names only a region, never the upstream — letting the browser supply
 * an origin would make the route an open proxy.
 *
 * Credentials are Keystone EC2 credentials
 * (`GET|POST /v3/users/{user_id}/credentials/OS-EC2`). The secret is
 * re-readable on every GET and long-lived, so it is held in memory only and
 * never persisted.
 *
 * Neither S3 nor Swift offers a server-side sort key: listings are lexical by
 * name, and any sort by size or date is client-side over the loaded page only.
 */

import { getObjectStoreEndpoint } from "@/lib/openstack/swift";
import { s3Error } from "./errors";
import {
  EMPTY_PAYLOAD_SHA256,
  UNSIGNED_PAYLOAD,
  objectPath,
  sha256Hex,
  signRequest,
  type S3Credentials,
} from "./sigv4";

/**
 * Where the browser sends in-band S3 calls.
 *
 * Served by `src/app/api/s3/[...path]/route.ts`, which resolves the gateway
 * origin from the Keystone catalog and forwards the request unchanged.
 */
export const S3_PROXY_BASE = "/api/s3";

/** Header naming the region whose object store to reach. Consumed by the proxy. */
export const REGION_HEADER = "x-cf-region";

/** `DeleteObjects` accepts at most this many keys in one request. */
export const DELETE_OBJECTS_LIMIT = 1000;

/** `ListObjectsV2`'s ceiling, and its default. */
export const LIST_OBJECTS_MAX_KEYS = 1000;

/* -------------------------------- context ---------------------------------- */

/** Everything a call needs to be signed and addressed. */
export interface S3Context {
  /**
   * The gateway's real origin, from the Keystone catalog.
   *
   * Used for two things and NEITHER of them is where in-band bytes go: it is
   * the host the signature is computed for, and the host a presigned URL points
   * at. In-band calls travel to `S3_PROXY_BASE` on our own origin.
   *
   * The proxy resolves this same value from the same catalog, independently —
   * which is the point. There is no configured origin for the two to disagree
   * about.
   */
  origin: string;
  /** Region, so the proxy knows which catalog entry to resolve. */
  region: string;
  credentials: S3Credentials;
}

/**
 * The gateway origin for a region, or `null` when it cannot be derived safely.
 *
 * Reuses the existing catalog derivation rather than repeating it: RGW serves
 * Swift under `/swift/` and S3 at the root, so the origin of the `object-store`
 * catalog URL is the S3 endpoint. That helper already refuses to guess when the
 * catalog path is not under `/swift/`, and that refusal is the right behaviour
 * here too.
 */
export async function resolveS3Origin(region: string | null): Promise<string | null> {
  return getObjectStoreEndpoint(region);
}

/* ------------------------------- transport --------------------------------- */

async function s3Fetch(
  ctx: S3Context,
  method: string,
  path: string,
  options: { query?: Record<string, string>; payloadHash?: string; signal?: AbortSignal } = {},
): Promise<Response> {
  const query = options.query
    ? new URLSearchParams(options.query).toString()
    : "";

  const headers = await signRequest({
    method,
    host: new URL(ctx.origin).host,
    path,
    query,
    credentials: ctx.credentials,
    payloadHash: options.payloadHash ?? EMPTY_PAYLOAD_SHA256,
  });

  // The proxy authenticates the CALLER off the HttpOnly token cookie, which
  // `fetch` sends automatically on this same-origin request — there is no
  // Keystone token for this module to read or set as a header, and RGW never
  // sees one beside an S3 signature either way.
  headers[REGION_HEADER] = ctx.region;

  let res: Response;
  try {
    res = await fetch(`${S3_PROXY_BASE}${path}${query ? `?${query}` : ""}`, {
      method,
      headers,
      signal: options.signal,
      // Same rule as `apiRequest`: no console read is ever answered from the
      // browser HTTP cache. On this lane it is `HeadObject` that carries
      // `Last-Modified` and `ETag` with no `Cache-Control`, and
      // `objectExists()` is what decides whether an upload
      // overwrites — a cached "it exists" would ask about a file already gone.
      cache: "no-store",
    });
  } catch {
    throw s3Error(0, undefined);
  }

  if (!res.ok) {
    throw s3Error(res.status, await res.text().catch(() => undefined));
  }
  return res;
}

async function s3Xml(
  ctx: S3Context,
  method: string,
  path: string,
  options?: { query?: Record<string, string>; signal?: AbortSignal },
): Promise<Document> {
  const res = await s3Fetch(ctx, method, path, options);
  return new DOMParser().parseFromString(await res.text(), "application/xml");
}

/** XML-escape a value going into a request body — an object key may hold `&`. */
function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function text(node: Element | Document | null, tag: string): string | undefined {
  const value = node?.querySelector(tag)?.textContent ?? undefined;
  return value === undefined ? undefined : value;
}

/**
 * A header that RGW may or may not have computed.
 *
 * `null` means UNKNOWN, and it is never collapsed to `0`. RGW fills its
 * counters only when it has stats for the bucket, and a bucket rendered
 * "0 objects" that actually holds backups is a destructive misread — the same
 * contract the Swift lane held.
 */
function numericHeader(res: Response, name: string): number | null {
  const raw = res.headers.get(name);
  if (raw == null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/* --------------------------------- buckets --------------------------------- */

export interface S3Bucket {
  name: string;
  /**
   * The bucket's creation time, and unlike the Swift lane's `last_modified`
   * this one is trustworthy.
   *
   * The two agree to the millisecond on quiet buckets but diverge by months on
   * a bucket written to recently, because Swift's value moves on write. This is
   * why the column can honestly say "Created".
   */
  createdAt: string | null;
}

/**
 * Every bucket in the project.
 *
 * `Name` comes back WITHOUT a tenant prefix, so bucket names have the same
 * shape on both lanes. The owner id is `<project_id>$<project_id>`, and
 * `ListBucketResult` carries an extra non-standard `<Tenant>` element.
 *
 * Note what is NOT here: object count and size. `ListBuckets` returns only the
 * name and creation date, where the Swift account listing returned counts for
 * free. Recovering them costs one `headBucket` per bucket — see that function.
 */
export async function listBuckets(ctx: S3Context): Promise<S3Bucket[]> {
  const doc = await s3Xml(ctx, "GET", "/");
  return Array.from(doc.querySelectorAll("Buckets > Bucket")).map((node) => ({
    name: text(node, "Name") ?? "",
    createdAt: text(node, "CreationDate") ?? null,
  }));
}

export interface S3BucketStats {
  objectCount: number | null;
  bytesUsed: number | null;
  /** `-1` from RGW means unlimited; `null` means the header was absent. */
  quotaBytes: number | null;
  quotaObjects: number | null;
}

/**
 * One bucket's counters, read from `HEAD` response headers.
 *
 * RGW returns these as extension headers (`x-rgw-object-count`,
 * `x-rgw-bytes-used`) and they match the Swift listing's numbers exactly. The
 * quota headers come along for free (`-1` means unlimited) and the Swift lane
 * never exposed them.
 *
 * Doubles as the authoritative existence check: a missing bucket 404s here.
 */
export async function headBucket(ctx: S3Context, bucket: string): Promise<S3BucketStats> {
  const res = await s3Fetch(ctx, "HEAD", objectPath(bucket));
  return {
    objectCount: numericHeader(res, "x-rgw-object-count"),
    bytesUsed: numericHeader(res, "x-rgw-bytes-used"),
    quotaBytes: numericHeader(res, "x-rgw-quota-bucket-size"),
    quotaObjects: numericHeader(res, "x-rgw-quota-bucket-objects"),
  };
}

/* --------------------------------- objects --------------------------------- */

export interface S3Object {
  key: string;
  size: number;
  lastModified: string | null;
  /**
   * The object's ETag, with RGW's surrounding quotes stripped.
   *
   * Labelled ETag and never "MD5": a multipart object's ETag is `<md5>-<N>` and
   * is not the object's MD5 at all, so an "MD5" label would be a lie for
   * exactly the large files multipart upload introduces.
   */
  etag: string | null;
}

export interface ListObjectsResult {
  objects: S3Object[];
  /** Pseudo-folders, from `CommonPrefixes`. */
  folders: string[];
  /** Cursor for the next page, or `null` when the listing is exhausted. */
  continuationToken: string | null;
}

/**
 * One page of a bucket's contents.
 *
 * `delimiter: "/"` is what turns a flat key space into folders: keys below the
 * current level collapse into `CommonPrefixes` instead of being listed, so a
 * bucket with three million objects stays browsable.
 *
 * There is NO sort parameter, on this API or on Swift's. Listings are lexical
 * by key, always — which is why a UI must not offer a global "sort by size".
 */
export async function listObjects(
  ctx: S3Context,
  bucket: string,
  options: {
    prefix?: string;
    delimiter?: string;
    maxKeys?: number;
    continuationToken?: string | null;
    signal?: AbortSignal;
  } = {},
): Promise<ListObjectsResult> {
  const query: Record<string, string> = {
    "list-type": "2",
    "max-keys": String(options.maxKeys ?? LIST_OBJECTS_MAX_KEYS),
  };
  if (options.prefix) query.prefix = options.prefix;
  if (options.delimiter !== undefined) query.delimiter = options.delimiter;
  if (options.continuationToken) query["continuation-token"] = options.continuationToken;

  const doc = await s3Xml(ctx, "GET", objectPath(bucket), { query, signal: options.signal });

  const folders = Array.from(doc.querySelectorAll("CommonPrefixes > Prefix"))
    .map((n) => n.textContent ?? "")
    .filter(Boolean);

  const objects = Array.from(doc.querySelectorAll("ListBucketResult > Contents")).map((node) => ({
    key: text(node, "Key") ?? "",
    size: Number(text(node, "Size") ?? 0),
    lastModified: text(node, "LastModified") ?? null,
    etag: (text(node, "ETag") ?? "").replace(/^"|"$/g, "") || null,
  }));

  return {
    objects,
    folders,
    continuationToken:
      text(doc, "IsTruncated") === "true" ? (text(doc, "NextContinuationToken") ?? null) : null,
  };
}

export interface S3ObjectHead {
  size: number | null;
  contentType: string | null;
  lastModified: string | null;
  etag: string | null;
  /** Custom `x-amz-meta-*` values, with the prefix stripped from each name. */
  metadata: Record<string, string>;
}

/**
 * One object's facts, without fetching its bytes.
 *
 * Also the cheap pre-check for an upload that would overwrite something: this
 * is what the Swift-era code never did, which is why a `PUT` silently clobbered
 * an existing object.
 */
export async function headObject(
  ctx: S3Context,
  bucket: string,
  key: string,
): Promise<S3ObjectHead> {
  const res = await s3Fetch(ctx, "HEAD", objectPath(bucket, key));

  const metadata: Record<string, string> = {};
  res.headers.forEach((value, name) => {
    if (name.toLowerCase().startsWith("x-amz-meta-")) {
      metadata[name.slice("x-amz-meta-".length)] = value;
    }
  });

  return {
    size: numericHeader(res, "content-length"),
    contentType: res.headers.get("content-type"),
    lastModified: res.headers.get("last-modified"),
    etag: (res.headers.get("etag") ?? "").replace(/^"|"$/g, "") || null,
    metadata,
  };
}

/**
 * Whether an object exists, without throwing on the ordinary "no" answer.
 *
 * The overwrite check wants a boolean, not an exception: a missing object is
 * the good case there, and making the caller catch a 404 to discover it would
 * invite swallowing real failures alongside it.
 */
export async function headObjectIfExists(
  ctx: S3Context,
  bucket: string,
  key: string,
): Promise<S3ObjectHead | null> {
  try {
    return await headObject(ctx, bucket, key);
  } catch (error) {
    if (error instanceof Error && "status" in error && error.status === 404) return null;
    throw error;
  }
}

/** Whether an object exists. Thin reading of `headObjectIfExists`. */
export async function objectExists(
  ctx: S3Context,
  bucket: string,
  key: string,
): Promise<boolean> {
  return (await headObjectIfExists(ctx, bucket, key)) != null;
}

/* ---------------------------------- writes --------------------------------- */

/**
 * Upload one object.
 *
 * **XHR, not `fetch`, and that is not a preference.** `fetch` exposes no upload
 * progress in any browser — request-body streams need HTTP/2 plus
 * `duplex: "half"` and still emit no progress events — so a file that takes
 * minutes would show nothing at all. `XMLHttpRequest.upload.onprogress` is the
 * only source of transferred bytes there has ever been.
 *
 * The payload is signed as `UNSIGNED-PAYLOAD`: hashing it would mean reading a
 * multi-gigabyte `File` end to end before a single byte could go on the wire.
 */
export async function putObject(
  ctx: S3Context,
  bucket: string,
  key: string,
  body: Blob,
  options: {
    contentType?: string;
    signal?: AbortSignal;
    onProgress?: (loaded: number, total: number) => void;
  } = {},
): Promise<void> {
  const path = objectPath(bucket, key);
  const headers = await signRequest({
    method: "PUT",
    host: new URL(ctx.origin).host,
    path,
    credentials: ctx.credentials,
    payloadHash: UNSIGNED_PAYLOAD,
  });

  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `${S3_PROXY_BASE}${path}`, true);

    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.setRequestHeader(REGION_HEADER, ctx.region);
    // Only when the browser actually knows the type: a typeless file sent with
    // an invented Content-Type would be served back under the wrong one.
    if (options.contentType) xhr.setRequestHeader("Content-Type", options.contentType);

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) options.onProgress?.(e.loaded, e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(s3Error(xhr.status, xhr.responseText));
    };
    xhr.onerror = () => reject(s3Error(0, undefined));
    xhr.onabort = () => reject(new DOMException("Upload cancelled.", "AbortError"));

    if (options.signal) {
      if (options.signal.aborted) {
        xhr.abort();
        return;
      }
      options.signal.addEventListener("abort", () => xhr.abort(), { once: true });
    }

    xhr.send(body);
  });
}

/**
 * Create a folder — a zero-byte object whose key ends in `/`.
 *
 * Object storage has no directories. This marker is what makes an EMPTY folder
 * visible at all; a folder holding objects is implied by their keys and needs
 * no marker, which is why an empty one can vanish on its own once its last
 * object goes.
 *
 * Deliberately NO `Content-Type: application/directory`. That is a legacy
 * convention the S3 lane does not understand, and the trailing slash is what
 * every client — and both of this gateway's APIs — actually agree on.
 */
export async function createFolder(ctx: S3Context, bucket: string, prefix: string): Promise<void> {
  const key = prefix.endsWith("/") ? prefix : `${prefix}/`;
  await putObject(ctx, bucket, key, new Blob([]));
}

/**
 * Delete one object.
 *
 * A 404 resolves rather than raising: the caller's intent — that this object is
 * gone — is already satisfied, and reporting a failure would send them looking
 * for something that is not there.
 */
export async function deleteObject(ctx: S3Context, bucket: string, key: string): Promise<void> {
  try {
    await s3Fetch(ctx, "DELETE", objectPath(bucket, key));
  } catch (error) {
    if (error instanceof Error && "status" in error && error.status === 404) return;
    throw error;
  }
}

export interface DeleteObjectsResult {
  deleted: string[];
  /** One entry per key the store refused, with its own reason. */
  failed: Array<{ key: string; code: string; message: string }>;
}

/**
 * Delete up to 1000 objects in one request.
 *
 * The cap is the S3 hard limit and RGW's `rgw_delete_multi_obj_max_num`
 * default (S3 specification and Ceph defaults; upstream source; not
 * observed). Throwing above it is mandatory rather than defensive: the store
 * silently ignores the overflow, so a caller that passed 1500 keys would be
 * told 1500 were deleted while 500 survived.
 *
 * **The outcome is read from the per-key list, never from the HTTP status.** A
 * partial failure still returns 200, so status alone would report a delete that
 * left objects behind as a complete success.
 */
export async function deleteObjects(
  ctx: S3Context,
  bucket: string,
  keys: string[],
): Promise<DeleteObjectsResult> {
  if (keys.length > DELETE_OBJECTS_LIMIT) {
    throw new Error(`A single delete request takes at most ${DELETE_OBJECTS_LIMIT} objects.`);
  }

  const body =
    `<?xml version="1.0" encoding="UTF-8"?><Delete>` +
    keys.map((k) => `<Object><Key>${escapeXml(k)}</Key></Object>`).join("") +
    `</Delete>`;

  const payloadHash = await sha256Hex(body);
  const path = objectPath(bucket);
  const query = "delete=";

  const headers = await signRequest({
    method: "POST",
    host: new URL(ctx.origin).host,
    path,
    query,
    credentials: ctx.credentials,
    payloadHash,
  });

  headers[REGION_HEADER] = ctx.region;
  headers["Content-Type"] = "application/xml";

  let res: Response;
  try {
    res = await fetch(`${S3_PROXY_BASE}${path}?${query}`, { method: "POST", headers, body });
  } catch {
    throw s3Error(0, undefined);
  }
  const xml = await res.text();
  if (!res.ok) throw s3Error(res.status, xml);

  const doc = new DOMParser().parseFromString(xml, "application/xml");
  return {
    deleted: Array.from(doc.querySelectorAll("Deleted > Key")).map((n) => n.textContent ?? ""),
    failed: Array.from(doc.querySelectorAll("Error")).map((node) => ({
      key: text(node, "Key") ?? "",
      code: text(node, "Code") ?? "",
      message: text(node, "Message") ?? "",
    })),
  };
}

/**
 * Copy an object server-side. No bytes travel through the browser, so size does
 * not slow it.
 *
 * This is half of both Rename and Move — neither has a native verb, and both
 * are copy-then-delete. That makes them NON-ATOMIC, which the surfaces have to
 * say: a failure between the two steps leaves both copies.
 */
export async function copyObject(
  ctx: S3Context,
  bucket: string,
  sourceKey: string,
  destinationKey: string,
): Promise<void> {
  const path = objectPath(bucket, destinationKey);
  const headers = await signRequest({
    method: "PUT",
    host: new URL(ctx.origin).host,
    path,
    credentials: ctx.credentials,
  });

  // The source is a PATH, and it must be encoded the same way the canonical URI
  // is — an unencoded space or plus here addresses a different object.
  headers["x-amz-copy-source"] = objectPath(bucket, sourceKey);
  headers[REGION_HEADER] = ctx.region;

  let res: Response;
  try {
    res = await fetch(`${S3_PROXY_BASE}${path}`, { method: "PUT", headers });
  } catch {
    throw s3Error(0, undefined);
  }
  const xml = await res.text();
  if (!res.ok) throw s3Error(res.status, xml);

  // CopyObject can answer 200 with an <Error> body — the connection stayed open
  // while the copy failed. Reading only the status would report success.
  if (xml.includes("<Error")) throw s3Error(200, xml);
}

/* -------------------------------- multipart -------------------------------- */

/**
 * The floor on every part but the last. Below it the store rejects the upload
 * at COMPLETE time — after every byte has already been sent — so the split is
 * decided here rather than discovered then. 5 MiB is the S3 specification's
 * minimum (upstream source; not observed).
 */
export const MIN_PART_SIZE = 5 * 1024 * 1024;

/** Above this, a single PUT is refused and the upload must be multipart. */
export const MAX_SINGLE_PUT_BYTES = 5 * 1024 * 1024 * 1024;

export interface UploadedPart {
  partNumber: number;
  etag: string;
}

/** Begin a multipart upload; the returned id addresses every later part. */
export async function createMultipartUpload(
  ctx: S3Context,
  bucket: string,
  key: string,
  contentType?: string,
): Promise<string> {
  const path = objectPath(bucket, key);
  const headers = await signRequest({
    method: "POST",
    host: new URL(ctx.origin).host,
    path,
    query: "uploads=",
    credentials: ctx.credentials,
  });
  headers[REGION_HEADER] = ctx.region;
  if (contentType) headers["Content-Type"] = contentType;

  let res: Response;
  try {
    res = await fetch(`${S3_PROXY_BASE}${path}?uploads=`, { method: "POST", headers });
  } catch {
    throw s3Error(0, undefined);
  }
  const xml = await res.text();
  if (!res.ok) throw s3Error(res.status, xml);

  const id = text(new DOMParser().parseFromString(xml, "application/xml"), "UploadId");
  if (!id) throw s3Error(res.status, xml);
  return id;
}

/**
 * Send one part and return its ETag.
 *
 * The ETags have to be collected in order and handed back at COMPLETE — the
 * store validates them, so a part whose ETag is dropped fails the whole upload
 * after every byte is already stored.
 */
export async function uploadPart(
  ctx: S3Context,
  bucket: string,
  key: string,
  uploadId: string,
  partNumber: number,
  body: Blob,
  options: { signal?: AbortSignal; onProgress?: (loaded: number, total: number) => void } = {},
): Promise<UploadedPart> {
  const path = objectPath(bucket, key);
  const query = `partNumber=${partNumber}&uploadId=${encodeURIComponent(uploadId)}`;
  const headers = await signRequest({
    method: "PUT",
    host: new URL(ctx.origin).host,
    path,
    query,
    credentials: ctx.credentials,
    payloadHash: UNSIGNED_PAYLOAD,
  });

  return new Promise<UploadedPart>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `${S3_PROXY_BASE}${path}?${query}`, true);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.setRequestHeader(REGION_HEADER, ctx.region);

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) options.onProgress?.(e.loaded, e.total);
    };
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(s3Error(xhr.status, xhr.responseText));
        return;
      }
      const etag = (xhr.getResponseHeader("ETag") ?? "").replace(/^"|"$/g, "");
      resolve({ partNumber, etag });
    };
    xhr.onerror = () => reject(s3Error(0, undefined));
    xhr.onabort = () => reject(new DOMException("Upload cancelled.", "AbortError"));

    if (options.signal) {
      if (options.signal.aborted) {
        xhr.abort();
        return;
      }
      options.signal.addEventListener("abort", () => xhr.abort(), { once: true });
    }
    xhr.send(body);
  });
}

/** Assemble the parts into the finished object. */
export async function completeMultipartUpload(
  ctx: S3Context,
  bucket: string,
  key: string,
  uploadId: string,
  parts: UploadedPart[],
): Promise<void> {
  const body =
    `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload>` +
    [...parts]
      .sort((a, b) => a.partNumber - b.partNumber)
      .map(
        (p) =>
          `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>&quot;${p.etag}&quot;</ETag></Part>`,
      )
      .join("") +
    `</CompleteMultipartUpload>`;

  const path = objectPath(bucket, key);
  const query = `uploadId=${encodeURIComponent(uploadId)}`;
  const headers = await signRequest({
    method: "POST",
    host: new URL(ctx.origin).host,
    path,
    query,
    credentials: ctx.credentials,
    payloadHash: await sha256Hex(body),
  });
  headers[REGION_HEADER] = ctx.region;
  headers["Content-Type"] = "application/xml";

  let res: Response;
  try {
    res = await fetch(`${S3_PROXY_BASE}${path}?${query}`, { method: "POST", headers, body });
  } catch {
    throw s3Error(0, undefined);
  }
  const xml = await res.text();
  if (!res.ok) throw s3Error(res.status, xml);
  // Same trap as CopyObject: COMPLETE answers 200 while the assembly failed.
  if (xml.includes("<Error")) throw s3Error(200, xml);
}

/**
 * Abandon a multipart upload and release its parts.
 *
 * Without this the parts are invisible in every listing and are stored forever
 * — `listMultipartUploads` is the only thing that can see them.
 */
export async function abortMultipartUpload(
  ctx: S3Context,
  bucket: string,
  key: string,
  uploadId: string,
): Promise<void> {
  await s3Fetch(ctx, "DELETE", objectPath(bucket, key), {
    query: { uploadId },
  });
}

export interface MultipartUpload {
  key: string;
  uploadId: string;
  initiatedAt: string | null;
}

/**
 * Every multipart upload begun and never finished.
 *
 * The ONLY way to see them. A user who closes the tab mid-upload leaves parts
 * that appear in no object listing, count against storage, and stay until
 * something aborts them.
 */
export async function listMultipartUploads(
  ctx: S3Context,
  bucket: string,
): Promise<MultipartUpload[]> {
  const doc = await s3Xml(ctx, "GET", objectPath(bucket), { query: { uploads: "" } });
  return Array.from(doc.querySelectorAll("Upload")).map((node) => ({
    key: text(node, "Key") ?? "",
    uploadId: text(node, "UploadId") ?? "",
    initiatedAt: text(node, "Initiated") ?? null,
  }));
}
