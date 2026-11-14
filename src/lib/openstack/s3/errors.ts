/**
 * errors.ts — turning an S3 fault into something a person can read.
 *
 * RGW answers a failed S3 call with an XML envelope:
 *
 *   <Error><Code>NoSuchBucket</Code><Message>…</Message>
 *          <BucketName>…</BucketName><RequestId>…</RequestId></Error>
 *
 * Two things about it drive everything here.
 *
 * **`Message` is frequently empty.** An over-long presigned expiry comes back
 * as `<Code>AccessDenied</Code>` with `<Message></Message>`. The house rule
 * (`CONTRIBUTING.md`, "Required states") is that a mutation failure shows the
 * VERBATIM backend fault — but when the backend sends no sentence there is
 * nothing verbatim to show, and `Code` is a raw API enum, which the copy rules
 * forbid in user-facing text. So a small map of mapped sentences is the only
 * honest rendering for those. When a `Message` IS present it always wins: it is
 * the service's own words.
 *
 * **Friendly mappings key off the HTTP STATUS, never the body text.** Same
 * lesson the Swift lane learned: the body shape follows RGW's internal handler
 * rather than the logical operation, so matching on text is matching on an
 * implementation detail.
 */

import { ApiError } from "@/lib/api";

/** `{ code, message }` lifted out of an S3 XML error body. */
export interface S3Fault {
  code?: string;
  message?: string;
  requestId?: string;
}

/**
 * A bucket delete refused because the bucket still holds objects. Swift and S3
 * have no recursive bucket delete, so the sentence names the way out.
 */
export const BUCKET_NOT_EMPTY = "The bucket still has objects in it. Delete them first.";

/**
 * Codes the object-storage verbs can actually produce, mapped to sentences.
 *
 * Deliberately SMALL. An unmapped code degrades to a generic sentence rather
 * than inventing copy out of an enum nobody has seen on the wire.
 */
const S3_CODE_MESSAGES: Record<string, string> = {
  NoSuchBucket: "That bucket no longer exists.",
  NoSuchKey: "That object no longer exists.",
  BucketNotEmpty: BUCKET_NOT_EMPTY,
  BucketAlreadyExists: "That name is taken by another project.",
  BucketAlreadyOwnedByYou: "You already have a bucket with that name.",
  InvalidBucketName: "That bucket name isn’t valid.",
  AccessDenied: "You don’t have permission to do that.",
  SignatureDoesNotMatch:
    "The request couldn’t be signed. Check that this device’s clock is correct.",
  RequestTimeTooSkewed:
    "This device’s clock is too far from the server’s for the request to be accepted.",
  EntityTooLarge: "That file is larger than the object store accepts.",
  NoSuchUpload: "That upload has already finished or been cancelled.",
  InvalidPart: "One of the uploaded parts is missing or has changed.",
};

/** The mapped sentence for an S3 fault code, or `undefined` for a code with none. */
export function s3CodeMessage(code: string | undefined): string | undefined {
  return code && Object.hasOwn(S3_CODE_MESSAGES, code) ? S3_CODE_MESSAGES[code] : undefined;
}

/**
 * Read an S3 fault out of a response body.
 *
 * The XML envelope is the S3 API's own. RGW's Swift handlers answer some faults
 * with the same fields as flat JSON — `{"Code":"BucketNotEmpty","BucketName":…}`
 * — so that form is read too.
 *
 * Uses `DOMParser` rather than a regex because an object key echoed back inside
 * `<Message>` can contain angle brackets. Returns `null` for a body that is not
 * an S3 error envelope at all — an HTML error page from something in front of
 * the gateway, most likely — so the caller can fall back rather than surface
 * markup as a sentence.
 */
export function parseS3Fault(body: string | undefined): S3Fault | null {
  if (!body) return null;
  const trimmed = body.trim();
  if (trimmed.startsWith("{")) return parseJsonS3Fault(trimmed);
  if (!trimmed.startsWith("<")) return null;

  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(trimmed, "application/xml");
  } catch {
    return null;
  }
  if (doc.querySelector("parsererror")) return null;

  const root = doc.documentElement;
  if (root.nodeName !== "Error") return null;

  const text = (tag: string): string | undefined =>
    root.querySelector(tag)?.textContent?.trim() || undefined;

  return { code: text("Code"), message: text("Message"), requestId: text("RequestId") };
}

/** The flat JSON form: string `Code` / `Message` / `RequestId`, or `null` when it carries neither code nor message. */
function parseJsonS3Fault(body: string): S3Fault | null {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  if (!json || typeof json !== "object") return null;
  const obj = json as Record<string, unknown>;
  const text = (key: string): string | undefined => {
    const value = obj[key];
    return typeof value === "string" ? value.trim() || undefined : undefined;
  };
  const code = text("Code");
  const message = text("Message");
  return code || message ? { code, message, requestId: text("RequestId") } : null;
}

/**
 * The sentence to show for a failed S3 call.
 *
 * Order of preference, and it is the whole point of this function:
 *   1. the service's own `Message`, verbatim;
 *   2. a mapped sentence for a known `Code`, when the service sent no message;
 *   3. a generic sentence carrying the status, when it sent neither.
 */
export function formatS3Error(status: number, body: string | undefined): string {
  const fault = parseS3Fault(body);

  if (fault?.message) return fault.message;
  const mapped = s3CodeMessage(fault?.code);
  if (mapped) return mapped;

  if (status === 0) return "The object store is temporarily unavailable.";
  return `Request failed (${status}).`;
}

/**
 * Normalise a failed S3 response into the `ApiError` the rest of the product
 * already knows how to render.
 *
 * Note what this deliberately does NOT do: it never calls
 * `handleSessionExpired()`. An S3 403 means the access key was rejected, which
 * is a different thing from an expired Keystone token, and signing the operator
 * out of every other screen because one object-store call was refused would be
 * both wrong and confusing.
 */
export function s3Error(status: number, body: string | undefined): ApiError {
  const code: ApiError["code"] =
    status === 0 ? "unavailable" : status === 400 ? "validation" : "unknown";
  // The raw envelope is kept on `body`, as everywhere else, so a caller that
  // wants the service's exact words can still reach them.
  return new ApiError(formatS3Error(status, body), status, code, body);
}
