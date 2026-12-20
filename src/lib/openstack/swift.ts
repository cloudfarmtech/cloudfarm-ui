/**
 * swift.ts — OpenStack Object Storage client (Ceph RADOS Gateway, spoken to
 * over the Swift API).
 *
 * Transport: DIRECT to the object store via the proxy, authenticated by the
 * HttpOnly token cookie every same-origin call already carries, through
 * `swiftBase()` (see `catalog.ts`). **skyline-apiserver serves nothing for
 * object storage** — there is no `/api/v1` or `/extension` route for it, and
 * none should be looked for. The account listing is
 * `GET /api/openstack/<region>/swift/v1/AUTH_<project>?format=json`.
 *
 * Swift and S3 are ONE bucket namespace on RGW, not two: the same user in the
 * same project sees the identical set of buckets through both APIs, and a
 * bucket has no record of which protocol created it. Never split "Swift
 * buckets" from "S3 buckets"; the real distinction is service-owned versus
 * user buckets.
 *
 * Bucket names are unique per PROJECT, not cluster-wide, when RGW runs with
 * `rgw_keystone_implicit_tenants` — recognisable by the S3 owner coming back
 * as `<project_id>$<project_id>`. Never tell a user a name must be globally
 * unique, and never pre-check a name against anything but the project's own
 * listing.
 *
 * Terminology: the product noun is **Bucket**. Swift's own wire noun is
 * "container", so it survives in header names (`X-Container-Read`) and in the
 * raw response types below, but never reaches user copy.
 *
 * Scope: the account (bucket) listing, bucket create / delete, and the object
 * listing and bulk delete below. Object upload, folder create and single-object
 * delete go through the S3 client (`s3/client.ts`).
 *
 * `setBucketPublic()` and the ACL half of `bucketMeta()` ship here TESTED BUT
 * UNWIRED. Public-or-private has one source, a per-bucket `HEAD`, which
 * would be an N+1 fan-out across the list, and anonymous read of a public
 * bucket through RGW is unverified (upstream Ceph documents that an anonymous
 * request needs the `<project_id>:<bucket>` form). Shipping the toggle would
 * hand the operator a switch with no surface to see or reverse it.
 *
 * A container listing comes back with `Last-Modified` and NO `Cache-Control`.
 * Nothing here has to act on that, because `apiRequest` sends every read
 * `cache: "no-store"` — but if that ever moves, this lane goes stale first and
 * loudest. See `src/lib/api.ts`.
 *
 * THREE shapes of error come back from RGW — Swift plain text, S3 JSON and S3
 * XML — and the shape follows the internal handler, not the verb. See
 * `formatSwiftError`. Consequence, and it is the one that bites: every friendly
 * mapping keys off the HTTP STATUS, never off the body text.
 */

import { apiFetch, apiRequest, ApiError } from "@/lib/api";
import { serviceBase, swiftBase } from "@/lib/openstack/catalog";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { BUCKET_NOT_EMPTY, parseS3Fault, s3CodeMessage } from "@/lib/openstack/s3/errors";

/* ---------------------------------- types --------------------------------- */

/**
 * One row of `GET <account>?format=json` — the account (bucket) listing.
 *
 * `name` is always present, and `count`/`bytes` are already here, which is why
 * the list screen needs NO per-bucket `HEAD`. `last_modified` is not shown by
 * the list: see its own note.
 */
export interface SwiftContainer {
  name: string;
  /**
   * Objects in the bucket. OPTIONAL, and the optionality is load-bearing: RGW
   * only fills the counters when it has computed stats for the listing, and
   * they are eventually consistent with writes. A missing value means UNKNOWN
   * and must render as an em-dash — never as `0`, which would tell an operator
   * a bucket full of backups is empty and safe to delete.
   */
  count?: number;
  /** Bytes stored. Same optional/unknown contract as `count`. */
  bytes?: number;
  /**
   * Tracks changes to the container's METADATA and ACL (a metadata `POST`, a
   * change to `X-Container-Read`). It does not move when objects are written, and it
   * is not a creation time: it equals the creation time only until the metadata or access
   * is first changed. The creation time is the container `HEAD`'s `X-Timestamp`
   * (`SwiftBucketMeta.createdAt`).
   *
   * ISO-8601 WITH a trailing `Z`, unlike Trove/Cinder/Nova's naive datetimes.
   * Optional because RGW is not guaranteed to compute it.
   */
  last_modified?: string;
}

/** `HEAD <account>/<bucket>` — the per-bucket facts that are NOT in the account
 *  listing. `readAcl` is the raw `X-Container-Read` value; `isPublic` is the
 *  interpreted answer. */
export interface SwiftBucketMeta {
  /**
   * Objects in the whole bucket, or `null` when RGW did not report the header.
   *
   * `null`, never `0`, for the same reason the account listing's `count` is
   * optional: RGW fills the counters only when it has computed stats, and a
   * bucket rendered "0 objects" that actually holds hundreds of backups is a
   * destructive misread. The object browser's root meta line is the one place
   * this number is spelled out, so the distinction has to survive the read.
   */
  objectCount: number | null;
  /** Bytes stored across the whole bucket. Same null-is-unknown contract. */
  bytesUsed: number | null;
  /** Raw `X-Container-Read`, e.g. `.r:*,.rlistings`. `null` when unset. */
  readAcl: string | null;
  /** `X-Container-Read` grants anonymous read (`.r:*`). */
  isPublic: boolean;
  /**
   * The bucket's creation time as ISO-8601 UTC, from `X-Timestamp` (Unix seconds with a
   * fraction). `null` when the header is absent or not a number. Unlike the listing's
   * `last_modified`, it never moves.
   */
  createdAt: string | null;
}

export interface CreateBucketInput {
  name: string;
  /** Grants anonymous read at creation time (`X-Container-Read:
   *  .r:*,.rlistings`). Omitted/false creates a private bucket.
   *
   *  NOT wired to any UI yet: a Public toggle needs the Access column and an
   *  anonymous-read check to ship with it. The transport keeps it so that work
   *  wires rather than writes it. */
  publicRead?: boolean;
}

export interface CreateBucketResult {
  /** `false` when the bucket already existed — Swift answered 202, not 201, and
   *  nothing was created. */
  created: boolean;
}

/* ------------------------------- path building ----------------------------- */

/**
 * The ACL value that makes a bucket world-readable. Two tokens, and both
 * matter: `.r:*` allows anonymous GET of objects, `.rlistings` additionally
 * allows listing the bucket. Granting only the first yields a bucket whose
 * objects are fetchable by exact name but whose index 403s — a state no UI
 * affordance here offers, so the two always travel together.
 */
export const PUBLIC_READ_ACL = ".r:*,.rlistings";

/**
 * Percent-encode ONE path segment.
 *
 * `encodeURIComponent` is correct per segment but leaves `!'()*` alone; none of
 * those are path-unsafe, so they pass through. What matters here is that `/`
 * IS encoded: a bucket name can never contain one, but an object name can, and
 * the object lane builds on this same helper — a name split across
 * segments would silently address a different object.
 */
export function encodeSegment(segment: string): string {
  return encodeURIComponent(segment);
}

/** `<account>/<bucket>`, bucket name percent-encoded. */
export function bucketPath(name: string): string {
  return `${swiftBase()}/${encodeSegment(name)}`;
}

/* --------------------------------- errors ---------------------------------- */

/**
 * The user-facing message for a failed object-storage call.
 *
 * Shape-agnostic by design — it tries every serialization on every call rather
 * than branching by operation, because the shape follows RGW's internal
 * handler and is not predictable from the verb. Order: S3 `Message` → the
 * mapped sentence for an S3 `Code` (both read by the S3 lane's `parseS3Fault`,
 * which understands the XML and the flat JSON form) → Swift plain text/HTML
 * (delegated to `parseOpenStackError`, which strips tags, collapses whitespace
 * and caps length) → the caller's fallback.
 *
 * The S3 shapes CANNOT go through `parseOpenStackError` alone: a flat
 * string-valued `Code` matches no envelope there, and `Code` is a raw API enum
 * that user copy never shows (`docs/UI-CONVENTIONS.md`, "Copy, casing and
 * terminology"), so the sentence table is the only honest rendering of it.
 */
export function formatSwiftError(err: unknown, fallback?: string): string {
  if (err instanceof ApiError) {
    const fault = parseS3Fault(err.body);
    // The service's own sentence beats our map.
    if (fault?.message) return fault.message;
    if (fault?.code) {
      // A code we have no sentence for falls through WITHOUT the body, rather
      // than print the raw enum (`docs/UI-CONVENTIONS.md`, "Copy, casing and
      // terminology").
      return (
        s3CodeMessage(fault.code) ||
        parseOpenStackError(new ApiError(err.message, err.status, err.code), fallback).message
      );
    }
  }
  return parseOpenStackError(err, fallback).message;
}

/* --------------------------------- reads ----------------------------------- */

/**
 * One page of a Swift JSON listing. An empty account, bucket or exhausted
 * cursor answers 204 with no body, which `apiFetch` resolves as `undefined` —
 * not an empty array — so it is normalised here once.
 */
async function swiftList<T>(url: string): Promise<T[]> {
  return (await apiFetch<T[] | undefined>(url)) ?? [];
}

interface ListBucketsOptions {
  /** Test seam — caps how many pages are walked so a mocked endless listing
   *  cannot hang a test. Never set in product code. */
  maxPages?: number;
}

/**
 * Every bucket in the project, paged to exhaustion.
 *
 * Swift cuts the account listing at `limit` (10000 max) and continues from
 * `marker=<last name>`, ordered by name. A project with more buckets than one
 * page is unlikely but not impossible, and a silently truncated list is worse
 * than a slightly slower one — the same call `listConfigurations()` makes.
 *
 * `?format=json` is required: without it Swift answers with a newline-separated
 * plain-text name list and none of the counts.
 *
 * The page cap is a runaway backstop: reaching it while pages are still full
 * THROWS rather than returning a short list that looks complete.
 */
export async function listBuckets(
  options: ListBucketsOptions = {},
): Promise<SwiftContainer[]> {
  const base = swiftBase();
  const maxPages = options.maxPages ?? 100;
  const all: SwiftContainer[] = [];
  let marker: string | null = null;

  for (let page = 0; page < maxPages; page += 1) {
    const query = new URLSearchParams({ format: "json", limit: String(OBJECT_LISTING_LIMIT) });
    if (marker) query.set("marker", marker);

    const batch = await swiftList<SwiftContainer>(`${base}?${query.toString()}`);
    all.push(...batch);
    // An empty or short page means the listing is exhausted.
    if (batch.length < OBJECT_LISTING_LIMIT) return all;
    marker = batch[batch.length - 1].name;
  }

  throw new Error(`Couldn’t list every bucket: stopped after ${maxPages} pages.`);
}

/**
 * Per-bucket facts that the account listing does not carry — above all
 * `X-Container-Read`, the ONLY source of "is this bucket public".
 *
 * `HEAD` returns no body at all: the entire answer is response headers, which
 * is why this goes through `apiRequest` rather than `apiFetch`.
 *
 * NOT called from the bucket LIST — one `HEAD` per row is an N+1 fan-out over a
 * collection whose whole point is that it already arrives complete. The object
 * browser calls it once, for the bucket it is showing: it is the only source of
 * the whole-bucket totals (the listing is per prefix and has no count header)
 * and, because it 404s, the authoritative answer to "does this bucket exist" —
 * which a folder listing failure must not be allowed to imitate.
 *
 * `readAcl`/`isPublic` stay unwired until the public-or-private control ships.
 */
export async function bucketMeta(name: string): Promise<SwiftBucketMeta> {
  const res = await apiRequest(bucketPath(name), { method: "HEAD" });
  const readAcl = res.headers.get("x-container-read");
  return {
    objectCount: headerCount(res.headers.get("x-container-object-count")),
    bytesUsed: headerCount(res.headers.get("x-container-bytes-used")),
    readAcl,
    isPublic: isPublicAcl(readAcl),
    createdAt: headerTimestamp(res.headers.get("x-timestamp")),
  };
}

/** An `X-Timestamp` header (Unix seconds, optionally fractional) as ISO-8601 UTC, or `null`
 *  when it is absent, unparseable or outside the range of a date. */
function headerTimestamp(raw: string | null): string | null {
  const seconds = headerCount(raw);
  if (seconds == null || seconds <= 0) return null;
  const date = new Date(seconds * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * A numeric Swift header, or `null` when it is absent or unparseable.
 *
 * Deliberately NOT `Number(x) || 0`: that collapses a missing header and a
 * genuine zero into the same answer, and only one of them is safe to print.
 */
function headerCount(raw: string | null): number | null {
  if (raw == null || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * Does this `X-Container-Read` value grant anonymous read?
 *
 * Matches the `.r:*` referrer token only — an ACL naming specific projects or
 * users ("AUTH_abc:*", a role name) is a share, not a public bucket, and must
 * not be reported as one. `.r:*.example.com` is a referrer RESTRICTION, so a
 * bare `.r:*` is required rather than a prefix match.
 */
export function isPublicAcl(acl: string | null | undefined): boolean {
  if (!acl) return false;
  return acl
    .split(",")
    .map((token) => token.trim())
    .includes(".r:*");
}

/* -------------------------------- mutations -------------------------------- */

/**
 * Create a bucket.
 *
 * `PUT` is idempotent in Swift: creating a bucket that already exists in the
 * caller's own account answers 202 Accepted, NOT a conflict. So this cannot be
 * relied on to reject a duplicate name — the create form checks the loaded
 * list instead. A name owned by ANOTHER tenant is a 409 whose backend message
 * is surfaced; availability is never pre-promised.
 *
 * THROWS the `ApiError` so the Create dialog can render RGW's own reason inline
 * (the server-groups create contract).
 */
export async function createBucket(
  input: CreateBucketInput,
): Promise<CreateBucketResult> {
  const headers: Record<string, string> = {};
  if (input.publicRead) headers["X-Container-Read"] = PUBLIC_READ_ACL;

  // `apiRequest`, not `apiFetch`: every Swift mutation answers with an empty
  // or plain-text body, and `apiFetch` would hand a non-empty one to
  // `JSON.parse` and turn a SUCCESSFUL write into a thrown SyntaxError.
  const res = await apiRequest(bucketPath(input.name), { method: "PUT", headers });

  // 201 = created. 202 = the bucket was already there and nothing happened —
  // Swift's PUT is idempotent. Reporting a 202 as a fresh create would announce
  // a bucket the user did not make, so the caller is told the difference.
  return { created: res.status === 201 };
}

/**
 * Delete a bucket.
 *
 * Swift refuses to delete a non-empty bucket with 409 and offers no recursive
 * variant — there is no "delete with contents" verb to expose, and building one
 * before the object browser ships would run an unbounded destructive action
 * over contents the user cannot see.
 *
 * A 404 RESOLVES rather than throws: the bucket is already gone, so the user's
 * intent is satisfied and the only honest outcome is success plus a refresh.
 * Every other status throws for `formatBucketDeleteError` to word.
 */
export async function deleteBucket(name: string): Promise<void> {
  await deleteResolvingNotFound(bucketPath(name));
}

/** `DELETE` a path; a 404 resolves, because what was asked for is already gone. */
async function deleteResolvingNotFound(path: string): Promise<void> {
  try {
    await apiRequest(path, { method: "DELETE" });
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return;
    throw err;
  }
}

/**
 * Word a failed bucket delete.
 *
 * Keys the not-empty case off the STATUS, never off the body: RGW may answer
 * that same 409 as Swift plain text, as S3 JSON or as S3 XML depending on which
 * handler the request lands in, so a body-shape match would word it correctly
 * only some of the time.
 */
export function formatBucketDeleteError(err: unknown): string {
  if (err instanceof ApiError && err.status === 409) return BUCKET_NOT_EMPTY;
  return formatSwiftError(err);
}

/**
 * Turn anonymous read on or off.
 *
 * `POST` on a container REPLACES the headers it names. Sending an EMPTY
 * `X-Container-Read` is how Swift clears an ACL — omitting the header entirely
 * would leave the existing ACL untouched, so a "make private" that dropped the
 * header would silently do nothing.
 */
export async function setBucketPublic(name: string, isPublic: boolean): Promise<void> {
  await apiRequest(bucketPath(name), {
    method: "POST",
    headers: { "X-Container-Read": isPublic ? PUBLIC_READ_ACL : "" },
  });
}

/* ---------------------------- S3-compatible access -------------------------- */

/** One `GET /v3/auth/catalog` service entry (only the fields used here). */
interface CatalogService {
  type: string;
  endpoints?: Array<{ interface?: string; region_id?: string; region?: string; url?: string }>;
}

/**
 * The S3-compatible endpoint for this region, or `null` when it cannot be
 * derived safely.
 *
 * Why the Keystone catalog and not the profile catalog: skyline stores its
 * catalog values as PATHS, discarding the real host, because everything the app
 * calls goes through its own proxy. The `aws` CLI does not — it needs the real
 * origin, which only Keystone still knows.
 *
 * Why the origin IS the S3 endpoint: RGW serves Swift under
 * `rgw_swift_url_prefix` (default `swift`) precisely so the two APIs do not
 * collide, and Ceph documents that they cannot share a root. A catalog URL of
 * `https://host:8080/swift/v1/AUTH_<id>` therefore places S3 at
 * `https://host:8080`. There is no `s3` service type in the Keystone catalog,
 * so nothing publishes this address directly.
 *
 * That reasoning is also the GUARD. If the path does not start with `/swift/`,
 * the gateway is not using the default prefix, the origin is not known to
 * be an S3 root, and the honest answer is `null` — the dialog degrades rather
 * than printing a host that will not work.
 */
export async function getObjectStoreEndpoint(region: string | null): Promise<string | null> {
  const { catalog } = await apiFetch<{ catalog: CatalogService[] }>(
    `${serviceBase("keystone")}/auth/catalog`,
  );

  const service = catalog?.find((s) => s.type === "object-store");
  const endpoint = service?.endpoints?.find(
    (e) => e.interface === "public" && (region == null || e.region_id === region || e.region === region),
  );
  if (!endpoint?.url) return null;

  let parsed: URL;
  try {
    parsed = new URL(endpoint.url);
  } catch {
    return null;
  }

  if (!parsed.pathname.startsWith("/swift/")) return null;
  return parsed.origin;
}

/* ================================ objects ================================= */
/*
 * The object browser's transport.
 *
 * The limits below are what the gateway's `GET /info` reports:
 *   max_file_size ............ 5 GiB   (a single PUT; larger needs SLO)
 *   container_listing_limit .. 10000
 *   max_object_name_size ..... 1024
 *   bulk_delete .............. 1000 per request
 */

/** Swift's hard ceiling on one listing page, account or bucket. */
export const OBJECT_LISTING_LIMIT = 10000;
/** `bulk_delete` refuses more than this many paths in one request. */
export const BULK_DELETE_LIMIT = 1000;
/**
 * The longest object key, in bytes of UTF-8, counting the whole path. The
 * gateway reports it as `max_object_name_size` and enforces it on both the S3
 * and the Swift API (`MAX_OBJ_NAME_LEN` in the upstream Ceph source; the S3
 * lane is not observed separately).
 */
export const OBJECT_KEY_MAX_BYTES = 1024;
/** A single PUT cannot exceed this; anything larger needs a segmented upload. */
export const MAX_SINGLE_PUT_BYTES = 5 * 1024 * 1024 * 1024;

/** A real object in a bucket. */
export interface SwiftObject {
  name: string;
  bytes: number;
  content_type?: string;
  hash?: string;
  /** ISO-8601. Unlike the container's, an OBJECT's `last_modified` is a true
   *  write time. */
  last_modified?: string;
}

/** A pseudo-directory, synthesised by Swift when `delimiter=/` is passed. */
export interface SwiftSubdir {
  subdir: string;
}

export type SwiftListingEntry = SwiftObject | SwiftSubdir;

export function isSubdir(entry: SwiftListingEntry): entry is SwiftSubdir {
  return "subdir" in entry;
}

/** One page of a folder listing, plus the cursor to continue from. */
export interface ObjectPage {
  folders: string[];
  objects: SwiftObject[];
  /** Pass as `marker` to fetch the next page; null when the listing is done. */
  nextMarker: string | null;
}

/**
 * An object name encoded PER SEGMENT, so a name containing `/` keeps its
 * slashes as real path separators (which is what makes prefixes work) while
 * every other character is escaped. `encodeSegment` on the whole name would
 * turn `a/b.txt` into one segment called `a%2Fb.txt` — a different object.
 */
function encodeObjectName(name: string): string {
  return name.split("/").map(encodeSegment).join("/");
}

/**
 * ONE page of a folder's contents.
 *
 * `delimiter=/` is what makes Swift behave like a filesystem: everything below
 * the current prefix collapses into `subdir` entries instead of returning every
 * object in the bucket. Without it, opening a bucket with 3 million objects
 * would try to list all of them.
 *
 * Pagination is a CURSOR, not an offset — `marker` is the last name seen, so
 * there is no way to jump to an arbitrary page and no total to count towards.
 */
export async function listObjects(
  bucket: string,
  options: { prefix?: string; marker?: string | null; limit?: number } = {},
): Promise<ObjectPage> {
  const limit = options.limit ?? OBJECT_LISTING_LIMIT;
  const query = new URLSearchParams({
    format: "json",
    delimiter: "/",
    limit: String(limit),
  });
  if (options.prefix) query.set("prefix", options.prefix);
  if (options.marker) query.set("marker", options.marker);

  const entries = await swiftList<SwiftListingEntry>(`${bucketPath(bucket)}?${query.toString()}`);

  const folders: string[] = [];
  const objects: SwiftObject[] = [];
  for (const entry of entries) {
    if (isSubdir(entry)) folders.push(entry.subdir);
    // A zero-byte object whose name IS the prefix is the folder marker created
    // by "New folder". It is already represented by its `subdir` entry, so
    // listing it again would show the folder twice — once as itself and once as
    // an empty file with a blank name.
    else if (entry.name !== options.prefix) objects.push(entry);
  }

  // A short page means the listing is exhausted. Otherwise the cursor is the
  // last NAME in the page — for a subdir that is the prefix itself.
  const last = entries[entries.length - 1];
  let nextMarker: string | null = null;
  if (last && entries.length >= limit) nextMarker = isSubdir(last) ? last.subdir : last.name;

  return { folders, objects, nextMarker };
}

/**
 * Every object name under `prefix`, recursively, paged to exhaustion.
 *
 * NO `delimiter` — that is the whole point. `listObjects` collapses everything
 * below the current level into `subdir` entries so a bucket with three million
 * objects can be browsed; this does the opposite, because deleting a folder
 * means deleting every real object underneath it, at any depth. Swift has no
 * recursive prefix delete, so the expansion has to happen client-side.
 *
 * It also returns the folder MARKER itself (the zero-byte `prefix/` object)
 * when one exists — an empty folder is nothing but that marker, and leaving it
 * behind would delete a folder's contents while the folder stayed in the list.
 *
 * The count this returns is what the confirm shows before the destructive act.
 * Listing first and confirming against a real number is the difference between
 * this and an unbounded "delete with contents" for buckets, which this product
 * does not offer: the user is told how many objects go, not merely that some
 * will.
 */
export async function listAllObjectNames(
  bucket: string,
  prefix: string,
  options: { maxPages?: number; limit?: number } = {},
): Promise<string[]> {
  const limit = options.limit ?? OBJECT_LISTING_LIMIT;
  const maxPages = options.maxPages ?? 1000;
  const names: string[] = [];
  let marker: string | null = null;

  for (let page = 0; page < maxPages; page += 1) {
    const query = new URLSearchParams({ format: "json", limit: String(limit) });
    if (prefix) query.set("prefix", prefix);
    if (marker) query.set("marker", marker);

    const batch = await swiftList<SwiftObject>(`${bucketPath(bucket)}?${query.toString()}`);
    for (const entry of batch) names.push(entry.name);
    // An empty or short page means the listing is exhausted.
    if (batch.length < limit || batch.length === 0) return names;
    marker = batch[batch.length - 1].name;
  }

  // Reaching here means the page cap ran out first. The cap is a runaway
  // backstop, and running into it must FAIL rather than return a short list.
  //
  // This function's result is used twice over: the confirm prints its length as
  // "N objects will be deleted", and the delete then removes exactly those
  // names. A truncated return therefore understates the consequence AND deletes
  // only part of the subtree — quietly, with no error and no partial-result
  // signal. Throwing is what makes it loud: `useDeleteExpansion` surfaces it as
  // `expansionFailed`, which holds the confirm shut, so an uncountable folder
  // cannot be deleted at all rather than being half-deleted.
  throw new Error(
    `Couldn’t count this folder: it holds too many objects to list ` +
      `(stopped after ${maxPages} pages of ${limit}).`,
  );
}

export interface BulkDeleteResult {
  deleted: number;
  /** `[path, reason]` for each object the server refused. */
  errors: Array<[string, string]>;
}

/**
 * Delete many objects in ONE request (`?bulk-delete`).
 *
 * The body is newline-separated `/<bucket>/<object>` paths, percent-encoded.
 * Swift answers **200 even when individual deletions failed**, reporting them in
 * the body — so a caller that only checks the status will report a clean sweep
 * over a partial one. That is why this returns the per-path errors rather than
 * throwing.
 *
 * Caps at `BULK_DELETE_LIMIT` per request; the caller chunks.
 */
export async function bulkDeleteObjects(
  bucket: string,
  names: string[],
): Promise<BulkDeleteResult> {
  if (names.length === 0) return { deleted: 0, errors: [] };
  if (names.length > BULK_DELETE_LIMIT) {
    throw new Error(
      `bulk_delete accepts at most ${BULK_DELETE_LIMIT} objects per request; chunk the list first.`,
    );
  }

  const body = names
    .map((n) => `/${encodeSegment(bucket)}/${encodeObjectName(n)}`)
    .join("\n");

  const res = await apiRequest(`${swiftBase()}?bulk-delete`, {
    method: "POST",
    headers: { "Content-Type": "text/plain", Accept: "application/json" },
    body,
  });

  const text = await res.text();
  if (!text) return { deleted: names.length, errors: [] };
  try {
    const parsed = JSON.parse(text) as {
      "Number Deleted"?: number;
      "Number Not Found"?: number;
      Errors?: Array<[string, string]>;
    };
    return {
      // "Not Found" counts as done: the object is gone either way.
      deleted: (parsed["Number Deleted"] ?? 0) + (parsed["Number Not Found"] ?? 0),
      errors: parsed.Errors ?? [],
    };
  } catch {
    // A non-JSON body means the request itself succeeded but the summary is
    // unreadable; treat it as done rather than inventing failures.
    return { deleted: names.length, errors: [] };
  }
}
