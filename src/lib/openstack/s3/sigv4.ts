/**
 * sigv4.ts — AWS Signature Version 4, computed in the browser with WebCrypto.
 *
 * The product speaks S3 to a Ceph RADOS Gateway. RGW accepts SigV4 in both
 * forms this module produces:
 *
 *   - **header auth** (`signRequest`) for in-band calls — list, head, put,
 *     delete, copy, multipart. These travel through the same-origin
 *     `/api/s3/[...path]` ROUTE HANDLER — not a rewrite — which is
 *     byte-transparent to the signature: it forwards the destination `Host`,
 *     leaves the path and its percent-encoding untouched, and passes
 *     `Authorization` verbatim. So the signature is computed for the GATEWAY
 *     host, not ours. The ROUTER in front of the handler is a separate hop:
 *     Next's default trailing-slash handling answers a folder marker's
 *     trailing slash with a 308 onto a path the signature does not cover,
 *     which is why `next.config.ts` sets `skipTrailingSlashRedirect`.
 *   - **query auth** (`presignGetUrl`) for download and share. A presigned URL
 *     carries no `Authorization` header at all — a bare `GET` of one returns
 *     the object — which is what makes Download an ordinary link instead of a
 *     blob read.
 *
 * No AWS SDK. The whole algorithm is four HMACs and a hash, and pulling in a
 * signing library for it would cost more bundle than it saves code.
 */

/**
 * The signing region.
 *
 * RGW does not require a real region name — it validates the signature, and the
 * region is only an input to the key derivation, so any agreed constant works.
 * `us-east-1` is accepted and is what every S3 tool
 * defaults to, so an operator comparing our URL against `aws --debug` output
 * sees the same string.
 */
export const S3_SIGNING_REGION = "us-east-1";

export const S3_SERVICE = "s3";

/**
 * The gateway's hard ceiling on a presigned URL's lifetime, in seconds.
 *
 * `604800` (7 days) returns 200 and `604801` returns 403. The rejection carries `<Code>AccessDenied</Code>` with an EMPTY
 * `<Message>`, so a request that reached the gateway with too long an expiry
 * would surface a fault with nothing in it to show the user. That is why
 * `presignGetUrl` refuses locally rather than letting the gateway answer.
 */
export const MAX_PRESIGN_EXPIRY_SECONDS = 604800;

/** The refusal for an expiry outside 1 second to `MAX_PRESIGN_EXPIRY_SECONDS`. */
const EXPIRY_OUT_OF_RANGE = `A presigned URL must expire between 1 second and ${
  MAX_PRESIGN_EXPIRY_SECONDS / 86_400
} days.`;

/** The empty-payload hash, which is every GET's `x-amz-content-sha256`. */
export const EMPTY_PAYLOAD_SHA256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/**
 * Sent instead of a body hash on uploads.
 *
 * Hashing the payload would mean reading a multi-gigabyte `File` end to end
 * before a single byte could go on the wire. RGW accepts `UNSIGNED-PAYLOAD`,
 * so the signature covers the headers and the URL and the
 * transport covers the body.
 */
export const UNSIGNED_PAYLOAD = "UNSIGNED-PAYLOAD";

export interface S3Credentials {
  accessKey: string;
  secretKey: string;
}

/* ------------------------------- primitives -------------------------------- */

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function sha256Hex(input: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(input)));
}

async function hmac(key: ArrayBuffer | Uint8Array, message: string): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(message));
}

/**
 * RFC 3986 percent-encoding, which is NOT what `encodeURIComponent` does.
 *
 * `encodeURIComponent` leaves `!'()*` untouched. SigV4's canonical URI and
 * canonical query string must encode them, and a single mismatched character
 * produces `SignatureDoesNotMatch` — on exactly the object keys that happen to
 * contain one, which makes it a bug that hides until a user names a file
 * `don't panic (1).txt`.
 */
export function rfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Join path segments into an encoded absolute path.
 *
 * Each segment is encoded independently, so a `/` INSIDE a segment becomes
 * `%2F` rather than a separator. That distinction is load-bearing for object
 * keys, which may legitimately contain slashes as literal characters.
 */
export function encodeS3Path(segments: string[]): string {
  return `/${segments.map(rfc3986).join("/")}`;
}

/**
 * The path for a bucket, or for one object inside it.
 *
 * **Path-style, always.** Virtual-hosted-style (`bucket.host`) needs wildcard
 * DNS for the gateway, which cannot be assumed, so every URL this product
 * emits puts the bucket in the path.
 *
 * The key is split on `/` before encoding so its pseudo-folder separators stay
 * real separators, while any other reserved character in a segment is encoded.
 */
export function objectPath(bucket: string, key?: string): string {
  return encodeS3Path(key ? [bucket, ...key.split("/")] : [bucket]);
}

/** `{ amzDate, dateStamp }` in the two formats SigV4 wants. */
export function amzDates(now: Date): { amzDate: string; dateStamp: string } {
  const amzDate = `${now.toISOString().replace(/[-:]/g, "").split(".")[0]}Z`;
  return { amzDate, dateStamp: amzDate.slice(0, 8) };
}

/**
 * Canonicalise a query string: parameters sorted by name, each name and value
 * RFC 3986 encoded.
 *
 * Sorting is part of the signature, not a tidiness choice — the gateway
 * re-derives this string from what it receives, and an unsorted one signs
 * something the server will never reconstruct.
 */
export function canonicalQueryString(params: Record<string, string>): string {
  return Object.keys(params)
    .sort()
    .map((k) => `${rfc3986(k)}=${rfc3986(params[k])}`)
    .join("&");
}

function credentialScope(dateStamp: string, region: string, service: string): string {
  return `${dateStamp}/${region}/${service}/aws4_request`;
}

/* -------------------------------- signing ---------------------------------- */

export interface CalculateSignatureInput {
  method: string;
  /** Already-encoded absolute path, exactly as it will appear on the wire. */
  canonicalUri: string;
  /** Already-canonical query string, or "" when there is none. */
  canonicalQuery: string;
  /** The exact header set to sign, with lowercase names. */
  signedHeaders: Record<string, string>;
  payloadHash: string;
  credentials: S3Credentials;
  region?: string;
  service?: string;
  amzDate: string;
  dateStamp: string;
}

/**
 * The core of SigV4, shared by header auth and query auth.
 *
 * Exported because it is the one piece with external ground truth: AWS
 * publishes a test suite, and `sigv4.test.ts` drives this function directly
 * with the `get-vanilla` case. Everything above it is assembly.
 */
export async function calculateSignature({
  method,
  canonicalUri,
  canonicalQuery,
  signedHeaders,
  payloadHash,
  credentials,
  region = S3_SIGNING_REGION,
  service = S3_SERVICE,
  amzDate,
  dateStamp,
}: CalculateSignatureInput): Promise<{
  signature: string;
  signedHeaderList: string;
  credentialScope: string;
}> {
  const names = Object.keys(signedHeaders)
    .map((n) => n.toLowerCase())
    .sort();
  const signedHeaderList = names.join(";");
  const canonicalHeaders = names
    .map((n) => `${n}:${String(signedHeaders[n]).trim()}\n`)
    .join("");

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaderList,
    payloadHash,
  ].join("\n");

  const scope = credentialScope(dateStamp, region, service);
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    await sha256Hex(canonicalRequest),
  ].join("\n");

  let key: ArrayBuffer | Uint8Array = encoder.encode(`AWS4${credentials.secretKey}`);
  key = await hmac(key, dateStamp);
  key = await hmac(key, region);
  key = await hmac(key, service);
  key = await hmac(key, "aws4_request");

  return {
    signature: toHex(await hmac(key, stringToSign)),
    signedHeaderList,
    credentialScope: scope,
  };
}

export interface SignRequestInput {
  method: string;
  /** The GATEWAY host, including port — never our own origin. See the header. */
  host: string;
  /** Already-encoded absolute path (use `objectPath`). */
  path: string;
  /** Raw query string as it will appear on the wire, or omitted. */
  query?: string;
  credentials: S3Credentials;
  /** Defaults to the empty-body hash; pass `UNSIGNED_PAYLOAD` for uploads. */
  payloadHash?: string;
  region?: string;
  now?: Date;
}

/**
 * Sign an in-band request, returning the headers to add to it.
 *
 * The caller sends these to `/api/s3/...` on our own origin; the proxy route
 * forwards them to the gateway unchanged and lets fetch set `Host` to the
 * gateway, which is what `host` here must already be.
 */
export async function signRequest({
  method,
  host,
  path,
  query = "",
  credentials,
  payloadHash = EMPTY_PAYLOAD_SHA256,
  region = S3_SIGNING_REGION,
  now = new Date(),
}: SignRequestInput): Promise<Record<string, string>> {
  const { amzDate, dateStamp } = amzDates(now);

  // Re-canonicalise whatever the caller passed, so the signature is computed
  // over the sorted form regardless of how the query was assembled.
  const params = Object.fromEntries(new URLSearchParams(query));
  const canonicalQuery = canonicalQueryString(params);

  const signedHeaders = {
    host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };

  const { signature, signedHeaderList, credentialScope } = await calculateSignature({
    method,
    canonicalUri: path,
    canonicalQuery,
    signedHeaders,
    payloadHash,
    credentials,
    region,
    amzDate,
    dateStamp,
  });

  return {
    "x-amz-date": amzDate,
    "x-amz-content-sha256": payloadHash,
    Authorization:
      `AWS4-HMAC-SHA256 Credential=${credentials.accessKey}/${credentialScope}, ` +
      `SignedHeaders=${signedHeaderList}, Signature=${signature}`,
  };
}

export interface PresignGetUrlInput {
  /** The gateway origin, e.g. `https://openstack.example.com:8080`. */
  origin: string;
  bucket: string;
  key: string;
  expiresIn: number;
  credentials: S3Credentials;
  /**
   * When set, the link downloads under this name instead of rendering.
   *
   * It has to be signed rather than added afterwards, and it cannot be left to
   * the HTML `download` attribute, which browsers ignore for cross-origin URLs.
   */
  downloadFilename?: string;
  region?: string;
  now?: Date;
}

/**
 * A presigned GET URL — the whole of Download, and the whole of Share.
 *
 * Signed for the GATEWAY ORIGIN, never for `/api/s3`: a share link is opened by
 * someone outside our network who cannot reach our proxy, and Download opens as
 * a top-level navigation, which is not a CORS request and so needs no proxy
 * either.
 */
export async function presignGetUrl({
  origin,
  bucket,
  key,
  expiresIn,
  credentials,
  downloadFilename,
  region = S3_SIGNING_REGION,
  now = new Date(),
}: PresignGetUrlInput): Promise<string> {
  if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > MAX_PRESIGN_EXPIRY_SECONDS) {
    throw new Error(EXPIRY_OUT_OF_RANGE);
  }

  const { amzDate, dateStamp } = amzDates(now);
  const host = new URL(origin).host;

  const params: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${credentials.accessKey}/${credentialScope(dateStamp, region, S3_SERVICE)}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expiresIn),
    "X-Amz-SignedHeaders": "host",
  };

  if (downloadFilename) {
    // RFC 5987, so a non-ASCII name survives. RGW echoes this header back
    // verbatim, non-Latin scripts included.
    params["response-content-disposition"] =
      `attachment; filename*=UTF-8''${rfc3986(downloadFilename)}`;
  }

  const path = objectPath(bucket, key);
  const query = canonicalQueryString(params);
  const { signature } = await calculateSignature({
    method: "GET",
    canonicalUri: path,
    canonicalQuery: query,
    signedHeaders: { host },
    // Query auth signs no body at all.
    payloadHash: UNSIGNED_PAYLOAD,
    credentials,
    region,
    amzDate,
    dateStamp,
  });

  return `${origin}${path}?${query}&X-Amz-Signature=${signature}`;
}
