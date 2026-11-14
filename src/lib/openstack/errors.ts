/**
 * errors.ts — THE canonical parser for OpenStack service error bodies.
 *
 * Every OpenStack service words its error envelope differently; this module is
 * the single place that understands all of them, so a caller never re-implements
 * body parsing. `parseOpenStackError` gives the message (and code) for a toast;
 * `formatServiceError` is the one inline rendering, "Message (HTTP N)".
 *
 * Envelopes handled (confirmed against source/api-ref):
 *  - Nova / Cinder / Trove — single-key-by-fault-class:
 *      `{ badRequest | conflictingRequest | itemNotFound | forbidden | overLimit
 *         | computeFault | <FaultClass> : { message, code } }`
 *  - Neutron — `{ NeutronError: { type, message, detail } }`
 *  - Keystone / generic — `{ error: { code, message, title } }`
 *  - Octavia (WSME) — `{ faultstring, faultcode, debuginfo }` (faultcode is a
 *      string "Client"/"Server"; no numeric code in the body → use HTTP status)
 *  - Magnum (Pecan/WSME REST framework) — `{ errors: [{ title, detail, status,
 *      code, request_id, links }] }`; `code` here is a string ("client"/
 *      "server"), not a numeric HTTP code (see `errors.test.ts` for the wire
 *      bodies).
 *  - Barbican (Pecan) — FLAT `{ code, title, description }`; the message lives
 *      in `description` and nothing is nested.
 *  - This console's own API routes — FLAT `{ error: "<sentence>" }`.
 *  - Glance (and the image-upload proxy) — FLAT `{ message: "<sentence>" }`.
 *  - Glance / Swift / anything else — HTML or plain text, degraded to trimmed,
 *      tag-stripped, length-capped text.
 *
 * `faultClass` is INTERNAL (logs / future filtering) — never render it as the
 * user-facing message (docs/UI-CONVENTIONS.md, "Copy, casing and terminology": no raw fault-class
 * enums in user copy).
 */

import { ApiError } from "@/lib/api";

export interface OpenStackFault {
  /** Best human-readable message, verbatim from the service. */
  message: string;
  /** Fault code from the body, else the HTTP status. Absent for a generic fallback. */
  code?: number;
  /** Neutron exception type / envelope key / Octavia faultcode. Internal only. */
  faultClass?: string;
  /** Extra Neutron `detail`, when present. */
  detail?: string;
}

const DEFAULT_MESSAGE = "We couldn't complete that request. Please try again.";
const MAX_LEN = 300;

/**
 * Decode the character references an HTML error page escapes its message with.
 *
 * Glance/webob render their faults as HTML and escape every quote in the
 * message body, so the schema fault for an over-long tag arrives as
 * `does not match schema &#x27;image&#x27;` — strip the tags without this and
 * the operator reads the entity, not the apostrophe. The product's rule is that
 * a mutation failure shows the VERBATIM backend fault, and `&#x27;image&#x27;`
 * is not verbatim.
 *
 * Deliberately a fixed table plus numeric references rather than a DOM decode:
 * this module is Node-import-safe and pure (it is unit-tested without a
 * browser), and `document.createElement` in a decoder is the classic way to
 * turn an error body into script execution. The five named refs below are the
 * only ones an escaper emits; anything else is left exactly as it arrived.
 *
 * `&amp;` is applied LAST, so `&amp;#x27;` — an escaped literal `&#x27;` —
 * decodes to the text `&#x27;` and not to an apostrophe.
 */
function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (m, hex: string) => codePoint(parseInt(hex, 16), m))
    .replace(/&#(\d+);/g, (m, dec: string) => codePoint(parseInt(dec, 10), m))
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

/** A numeric reference → its character, or the reference untouched when it is
 *  out of range or a C0 control that would corrupt the one-line message. */
function codePoint(n: number, original: string): string {
  return n >= 0x20 && n <= 0x10ffff ? String.fromCodePoint(n) : original;
}

/** Strip HTML tags, decode character references, collapse whitespace, trim, and
 *  cap length. Decoding runs AFTER tag-stripping, so a `&lt;script&gt;` in the
 *  fault text becomes inert literal text rather than a tag this then strips. */
function stripToText(raw: string): string {
  return decodeEntities(
    raw
      // Drop non-content blocks first so their text (e.g. a `<title>413</title>`
      // on a Glance/webob error page) doesn't leak into the message.
      .replace(/<(head|script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_LEN);
}

/** A string value trimmed, or "" for anything that is not a string. */
function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Parse a raw response body into a fault, or null if nothing usable is found. */
function parseBody(body: string, status: number): OpenStackFault | null {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    const text = stripToText(body);
    return text ? { message: text, code: status } : null;
  }

  // Valid JSON but no usable envelope: return null so the caller falls back
  // to the ApiError's own message — never dump the raw JSON onto a toast.
  if (!json || typeof json !== "object") return null;
  const obj = json as Record<string, unknown>;

  // Octavia (WSME): top-level `faultstring` string + string `faultcode`.
  const faultstring = trimmed(obj.faultstring);
  if (faultstring) {
    const faultClass = typeof obj.faultcode === "string" ? obj.faultcode : undefined;
    return { message: faultstring, code: status, faultClass };
  }

  // Magnum (Pecan/WSME REST framework): top-level `errors` array, one entry
  // per fault. Prefer `detail` (the fuller, field-specific message); fall
  // back to `title`. `code` is a string fault class ("client"/"server"),
  // never a numeric HTTP code, so `status` (else the HTTP status) is used
  // for the outward `code`.
  // An entry that is not an object (`null`, a bare string) is not this
  // envelope; the remaining branches get their turn.
  const first: unknown = Array.isArray(obj.errors) ? obj.errors[0] : undefined;
  if (first && typeof first === "object") {
    const entry = first as Record<string, unknown>;
    const title = trimmed(entry.title);
    const detail = trimmed(entry.detail);
    const text = detail || title;
    if (text) {
      const code = typeof entry.status === "number" ? entry.status : status;
      const faultClass = typeof entry.code === "string" ? entry.code : undefined;
      return { message: text, code, faultClass, detail: detail || undefined };
    }
  }

  // This console's own API routes answer `{ error: "<sentence>" }` — the
  // skyline proxy, the sign-in exchange and the feedback route. The object
  // form `{ error: { message } }` is matched below.
  const flatError = trimmed(obj.error);
  if (flatError) return { message: flatError, code: status };

  // Single-key-by-fault-class: Nova/Cinder/Trove/Keystone/Neutron all nest
  // `{ <key>: { message, code, type?, detail?, title? } }`.
  for (const [key, value] of Object.entries(obj)) {
    if (!value || typeof value !== "object") continue;
    const inner = value as Record<string, unknown>;
    const isNeutron = key === "NeutronError";
    const message = trimmed(inner.message);
    const detail = trimmed(inner.detail);
    // `detail` is a Neutron-specific fallback; for every other envelope the
    // human message lives in `message`, so a stray `{ x: { detail } }` must NOT
    // be mistaken for a fault (it falls back to the ApiError's own message).
    const text = isNeutron ? message || detail : message;
    if (!text) continue;

    // Neutron surfaces the exception class in `type`; everyone else uses the
    // envelope key (Keystone's `title` is friendlier when present).
    const faultClass =
      isNeutron && typeof inner.type === "string"
        ? inner.type
        : typeof inner.title === "string"
          ? inner.title
          : key;
    const code = typeof inner.code === "number" ? inner.code : status;
    return { message: text, code, faultClass, detail: detail || undefined };
  }

  // Barbican (Pecan/`barbican.api.controllers`) — a FLAT envelope, the only
  // one in the corpus that nests nothing:
  //   { "code": 404, "title": "Not Found", "description": "Secret not found." }
  // The human sentence is in `description`, not `message`, so every branch
  // above misses it and the caller would fall back to ApiError's own
  // "Request failed (404)." — losing the verbatim fault the mutation-failure
  // rule requires.
  //
  // Deliberately LAST, immediately before the give-up: it is gated on a
  // top-level string `description`, which no other envelope here carries, and
  // running it after the nested-key loop means an envelope that any other
  // service could produce still wins. Keystone's own 401
  // (`{ error: { code, title, message } }`) is NOT this shape and is already
  // matched by the nested loop above.
  const description = trimmed(obj.description);
  if (description) {
    const code = typeof obj.code === "number" ? obj.code : status;
    const faultClass = typeof obj.title === "string" ? obj.title : undefined;
    return { message: description, code, faultClass };
  }

  // Glance's JSON envelope is FLAT — `{ "message": "Image is protected." }` —
  // and so is the image-upload proxy's. LAST of all, so any envelope that
  // nests its message, or carries a Barbican `description`, wins first.
  const flatMessage = trimmed(obj.message);
  if (flatMessage) return { message: flatMessage, code: status };

  return null;
}

/**
 * Pull a user-facing fault off an unknown throw, preferring the service's own
 * message from the response body. Precedence: parsed body → the ApiError's own
 * message (no code — the generic "Request failed (N)." already encodes failure)
 * → the caller `fallback` → a generic default.
 */
export function parseOpenStackError(err: unknown, fallback?: string): OpenStackFault {
  if (err instanceof ApiError && err.body) {
    const fault = parseBody(err.body, err.status);
    if (fault) return fault;
  }
  const message = err instanceof Error ? err.message.trim() : "";
  return { message: message || (fallback ?? DEFAULT_MESSAGE) };
}

/** The sentence `apiFetch` gives an `ApiError` whose body is unread; it already names the status. */
const GENERIC_REQUEST_FAILED = /^Request failed \(\d+\)\.$/;

/**
 * Render a fault for inline display: "Message (HTTP 400)". The code is left off
 * when it is absent or 0 (a network failure has no HTTP status), when the
 * message is the generic "Request failed (N).", and when the message already
 * opens with the code — a webob HTML page reads "409 Conflict …".
 */
export function formatFault(fault: { message: string; code?: number }): string {
  const { message, code } = fault;
  if (!code || GENERIC_REQUEST_FAILED.test(message) || message.startsWith(`${code} `)) return message;
  return `${message} (HTTP ${code})`;
}

/**
 * The message-plus-code contract for inline display: `parseOpenStackError`'s
 * fault, where an `ApiError` always carries a code (the HTTP status when the
 * body has none) and a plain `Error` carries none.
 */
export function serviceErrorMessage(
  err: unknown,
  fallback?: string,
): { message: string; code?: number } {
  const { message, code } = parseOpenStackError(err, fallback);
  const status = code ?? (err instanceof ApiError ? err.status : undefined);
  return status === undefined ? { message } : { message, code: status };
}

/**
 * THE inline rendering of a thrown error: the service's own message with its
 * code, e.g. "Snapshot has dependent volumes. (HTTP 400)". See `formatFault`
 * for when the code is left off.
 */
export function formatServiceError(err: unknown, fallback?: string): string {
  return formatFault(serviceErrorMessage(err, fallback));
}
