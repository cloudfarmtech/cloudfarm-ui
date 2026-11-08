/**
 * errors.ts — THE canonical parser for OpenStack service error bodies.
 *
 * Every OpenStack service words its error envelope differently; this module is
 * the single place that understands all of them, so a caller never re-implements
 * body parsing (`novaErrorMessage` and `cinderErrorMessage` are thin wrappers
 * over this).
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
  if (!Number.isFinite(n) || n < 0x20 || n > 0x10ffff) return original;
  try {
    return String.fromCodePoint(n);
  } catch {
    return original;
  }
}

/** Strip HTML tags, decode character references, collapse whitespace, trim, and
 *  cap length. Decoding runs AFTER tag-stripping, so a `&lt;script&gt;` in the
 *  fault text becomes inert literal text rather than a tag this then strips. */
function stripToText(raw: string): string {
  const text = decodeEntities(
    raw
      // Drop non-content blocks first so their text (e.g. a `<title>413</title>`
      // on a Glance/webob error page) doesn't leak into the message.
      .replace(/<(head|script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  )
    .replace(/\s+/g, " ")
    .trim();
  return text.length > MAX_LEN ? text.slice(0, MAX_LEN) : text;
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

  if (json && typeof json === "object") {
    const obj = json as Record<string, unknown>;

    // Octavia (WSME): top-level `faultstring` string + string `faultcode`.
    if (typeof obj.faultstring === "string" && obj.faultstring.trim()) {
      const faultClass = typeof obj.faultcode === "string" ? obj.faultcode : undefined;
      return { message: obj.faultstring.trim(), code: status, faultClass };
    }

    // Magnum (Pecan/WSME REST framework): top-level `errors` array, one entry
    // per fault. Prefer `detail` (the fuller, field-specific message); fall
    // back to `title`. `code` is a string fault class ("client"/"server"),
    // never a numeric HTTP code, so `status` (else the HTTP status) is used
    // for the outward `code`.
    if (Array.isArray(obj.errors) && obj.errors.length > 0) {
      const first = obj.errors[0] as {
        title?: unknown;
        detail?: unknown;
        status?: unknown;
        code?: unknown;
      };
      const title = typeof first.title === "string" ? first.title.trim() : "";
      const detail = typeof first.detail === "string" ? first.detail.trim() : "";
      const text = detail || title;
      if (text) {
        const code = typeof first.status === "number" ? first.status : status;
        const faultClass = typeof first.code === "string" ? first.code : undefined;
        return { message: text, code, faultClass, detail: detail || undefined };
      }
    }

    // Single-key-by-fault-class: Nova/Cinder/Trove/Keystone/Neutron all nest
    // `{ <key>: { message, code, type?, detail?, title? } }`.
    for (const [key, value] of Object.entries(obj)) {
      if (!value || typeof value !== "object") continue;
      const inner = value as {
        message?: unknown;
        detail?: unknown;
        code?: unknown;
        type?: unknown;
        title?: unknown;
      };
      const message = typeof inner.message === "string" ? inner.message.trim() : "";
      const detail = typeof inner.detail === "string" ? inner.detail.trim() : "";
      // `detail` is a Neutron-specific fallback; for every other envelope the
      // human message lives in `message`, so a stray `{ x: { detail } }` must NOT
      // be mistaken for a fault (it falls back to the ApiError's own message).
      const text = key === "NeutronError" ? message || detail : message;
      if (!text) continue;

      // Neutron surfaces the exception class in `type`; everyone else uses the
      // envelope key (Keystone's `title` is friendlier when present).
      const faultClass =
        key === "NeutronError" && typeof inner.type === "string"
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
    if (typeof obj.description === "string" && obj.description.trim()) {
      const code = typeof obj.code === "number" ? obj.code : status;
      const faultClass = typeof obj.title === "string" ? obj.title : undefined;
      return { message: obj.description.trim(), code, faultClass };
    }

    // Valid JSON but no usable envelope: return null so the caller falls back
    // to the ApiError's own message — never dump the raw JSON onto a toast.
    return null;
  }

  return null;
}

/**
 * Pull a user-facing fault off an unknown throw, preferring the service's own
 * message from the response body. Precedence: parsed body → the ApiError's own
 * message (no code — the generic "Request failed (N)." already encodes failure)
 * → the caller `fallback` → a generic default.
 */
export function parseOpenStackError(err: unknown, fallback?: string): OpenStackFault {
  const fallbackMessage = fallback ?? DEFAULT_MESSAGE;

  if (err instanceof ApiError) {
    if (err.body) {
      const fault = parseBody(err.body, err.status);
      if (fault) return fault;
    }
    const message = err.message?.trim();
    if (message) return { message };
    return { message: fallbackMessage };
  }

  if (err instanceof Error && err.message.trim()) {
    return { message: err.message.trim() };
  }

  return { message: fallbackMessage };
}

/** Render a fault for inline/verbatim display: "Message (HTTP 400)". */
export function formatFault(fault: OpenStackFault): string {
  return fault.code != null ? `${fault.message} (HTTP ${fault.code})` : fault.message;
}
