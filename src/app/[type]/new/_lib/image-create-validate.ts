/**
 * image-create-validate.ts — pure client-side validation for the Image (Glance
 * v2) create form.
 *
 * Side-effect-free and Node-import-safe so unit tests can assert every branch
 * without a browser or backend. The ImagesCreateClient imports these helpers —
 * it must NOT duplicate the logic inline.
 *
 * Every rule here COMPOSES `src/lib/validation/field-rules.ts`; this file owns no
 * regex of its own (docs/UI-CONVENTIONS.md, "Field validation"). The source URL
 * scheme allow-list is `httpUrlError`'s — `not a url at all`, `javascript:alert(1)`,
 * `file:///etc/passwd` and `ftp://example.com/x.img` are refused with its one-clause
 * wording.
 *
 * Field rules:
 *  1. Name — required (non-empty after trim), at most `IMAGE_NAME_MAX` (255)
 *     characters, and free of astral-plane (4-byte UTF-8) characters. Glance
 *     answers a 260-character name with a schema 400 that names no field, and
 *     an emoji name with `400 Name can't contain 4 byte unicode characters`.
 *     Deliberately NOT a character allow-list:
 *     Cyrillic, CJK and `<script>alert(1)</script>` are all accepted by Glance
 *     and must keep submitting.
 *  2. Source URL — required for the "From URL" source only; must be an http(s)
 *     URL. Ignored when the source is "Upload file".
 *  3. Image file — required for the "Upload file" source only. Ignored for URL.
 *  4. Disk format — always required.
 *  5. Min disk / Min RAM — optional; a whole number ≥ 0 when present. Blank and
 *     `0` are both VALID (Glance's own default is 0), so neither is required and
 *     neither has a floor of 1.
 *
 * NOT a blocker: `urlWarning`. A source URL on an internal/link-local range
 * (`http://169.254.169.254/…`) is legitimate on a single-tenant cloud — an
 * internal image mirror is a real deployment — so it warns and never blocks. It
 * is a caution under the field, never an error: it sets no `aria-invalid`, never
 * enters `reasons`, and never gates the CTA.
 *
 * `validateImageCreate` is the single resolver the component reads for the
 * per-field messages, the blocking `formBad`, and the CTA `reason`. The SAME
 * string feeds the inline message and the footer reason — the screen renders
 * these, never a literal of its own.
 */

import {
  astralCharError,
  httpUrlError,
  internalHostWarning,
  maxLengthError,
  numberRangeError,
  requiredError,
} from "@/lib/validation/field-rules";

/**
 * Glance's image schema caps `name` at 255 characters; past it the service
 * answers `400 Bad Request Provided object does not match schema 'image'`,
 * which names no field. 255 is the same ceiling every other create surface
 * states locally.
 */
export const IMAGE_NAME_MAX = 255;

/** True for a syntactically valid http(s) source URL (after trim). */
export function isValidSourceUrl(url: string): boolean {
  return !!url.trim() && httpUrlError(url, "Source URL") === undefined;
}

// ─── form resolver ────────────────────────────────────────────────────────────

/** The validation-relevant slice of the create-image form. */
export interface ImageCreateForm {
  name: string;
  /** The gated source is "Upload file" (vs "From URL"). */
  isUpload: boolean;
  sourceUrl: string;
  /** A file has been selected for upload. */
  hasFile: boolean;
  diskFormat: string;
  /** Raw Min disk (GiB) input — blank means "not set", which is valid. */
  minDisk: string;
  /** Raw Min RAM (MiB) input — blank means "not set", which is valid. */
  minRam: string;
}

export interface ImageCreateValidation {
  /** Name is empty. */
  nameBad: boolean;
  /** Source is "From URL" and the URL is empty or malformed. */
  urlBad: boolean;
  /** Source is "Upload file" and no file is selected. */
  fileBad: boolean;
  /** No disk format chosen. */
  fmtBad: boolean;
  /** The message for each open field, or `undefined` when the field is fine. */
  nameError?: string;
  urlError?: string;
  fileError?: string;
  fmtError?: string;
  minDiskError?: string;
  minRamError?: string;
  /**
   * A non-blocking caution for the source URL: the host is internal/link-local,
   * so the image service may not reach it. NEVER an error (warn, don't block), so
   * it is absent from `reasons` and from `formBad`.
   */
  urlWarning?: string;
  /** Any blocking error — gates the Create CTA. */
  formBad: boolean;
  /** Human-readable reason for a blocked submit ("" when the form is valid). */
  reason: string;
  /**
   * Every open field's message, in form order. The footer prints ONE aggregate
   * — the count when more than one field is open, the single message otherwise
   * — and the messages themselves live on the fields. `reason` is the
   * first-error string used for the hover title; this is the whole list, so
   * the footer can say how many rather than naming one of several.
   */
  reasons: string[];
}

/**
 * Resolve the full validation state for the create-image form in one pass. The
 * URL and file rules are mutually exclusive: only the gated source's rule
 * applies, mirroring the form's source tabs.
 */
export function validateImageCreate(form: ImageCreateForm): ImageCreateValidation {
  // Composition rule: only `requiredError` reports emptiness, so the chain shows
  // "is required" OR the shape message, never both.
  const nameError =
    requiredError(form.name, "Name") ??
    maxLengthError(form.name, IMAGE_NAME_MAX, "Name") ??
    astralCharError(form.name, "Name");
  const fmtError = requiredError(form.diskFormat, "Disk format");

  const urlError = form.isUpload
    ? undefined
    : (requiredError(form.sourceUrl, "Source URL") ?? httpUrlError(form.sourceUrl, "Source URL"));
  const fileError = form.isUpload && !form.hasFile ? "Select a file to upload" : undefined;

  // Glance stores min_disk/min_ram as non-negative integers; `-1` and `1.5`
  // are refused by Glance with a 400, so they are refused here.
  const minDiskError = numberRangeError(form.minDisk, { min: 0, integer: true }, "Min disk");
  const minRamError = numberRangeError(form.minRam, { min: 0, integer: true }, "Min RAM");

  // Warning only, and only for a URL we would actually submit — a malformed URL
  // already carries its own error, and stacking a caution under it says nothing.
  const urlWarning = !form.isUpload && !urlError ? internalHostWarning(form.sourceUrl) : undefined;

  const reasons = [
    nameError,
    fileError,
    urlError,
    fmtError,
    minDiskError,
    minRamError,
  ].filter((r): r is string => r !== undefined);

  return {
    nameBad: !!nameError,
    urlBad: !!urlError,
    fileBad: !!fileError,
    fmtBad: !!fmtError,
    nameError,
    urlError,
    fileError,
    fmtError,
    minDiskError,
    minRamError,
    urlWarning,
    formBad: reasons.length > 0,
    reason: reasons[0] ?? "",
    reasons,
  };
}
