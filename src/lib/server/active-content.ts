/**
 * active-content.ts — stop an upstream response RENDERING AS A DOCUMENT on the
 * console's own origin.
 *
 * THE SHAPE OF THE PROBLEM. The API proxies relay the upstream's `Content-Type`
 * and body verbatim, and answer on the same origin as the console. Object
 * storage lets any operator put arbitrary bytes into a bucket under a key they
 * choose. NO PUBLIC CONTAINER AND NO ANONYMOUS READ IS NEEDED for that to be a
 * threat: an authenticated operator uploads `payload.html` to their own bucket
 * and sends an ADMIN the proxied URL. The admin navigates to it, the bytes
 * render as a document on the console's origin, and the script in them acts as
 * that origin. The keystone token is not there to be read — it is an HttpOnly
 * cookie (`./session-cookie.ts`) — and that does not blunt this:
 * the browser attaches the cookie to every `/api/openstack/**` request the
 * injected script makes, so it drives the admin's whole cloud without ever
 * seeing the credential. Rendering on this origin is the capability; reading
 * page storage was only ever one way to use it.
 *
 * WHAT THIS STOPS, EXACTLY: rendering on NAVIGATION. `Content-Disposition` is
 * what a browser obeys when a URL is the top-level document, and that is the
 * one place it is obeyed — a subresource load ignores it entirely. So
 * `<script src>`, `<link rel=stylesheet>` and `new Worker()` against a proxied
 * object are NOT closed by this module, and the script and stylesheet media
 * types are deliberately outside the active set below (marking them would break
 * nothing today, but it would also fix nothing, and it would claim a guarantee
 * this module cannot give). An object stored as `text/javascript` remains a
 * same-origin script host. The complete fix for that is a separate origin for
 * untrusted bytes, which is a deployment change rather than a code change.
 */

/**
 * Media types that a browser will execute when navigated to.
 *
 * This set covers types that do not follow the XML family rule (see isActiveType).
 */
export const ACTIVE_TYPES: ReadonlySet<string> = new Set([
  "text/html",
  "text/xsl",
]);

/** `TEXT/HTML ;charset=UTF-8` → `text/html`. */
function mediaType(value: string): string {
  return value.split(";")[0]!.trim().toLowerCase();
}

/**
 * Check whether ONE media type — a single member of the header, parameters and
 * all — is one a browser will render as a document.
 *
 * Per WHATWG MIME sniffing rules, any type that is `text/xml`, `application/xml`,
 * or ends with `+xml` is routed to the XML parser. The document's root namespace —
 * not the outer `Content-Type` label — decides whether it renders as executable
 * XHTML or SVG. So any attacker-controlled `+xml` subtype is active, not just the
 * ones we can name. `nosniff` does not help here: it stops sniffing when a type is
 * undeclared or mismatched, but a correctly declared `+xml` type is honoured as
 * declared.
 */
function isActiveTypeSingle(type: string): boolean {
  const t = mediaType(type);
  return (
    t === "text/xml" ||
    t === "application/xml" ||
    t.endsWith("+xml") ||
    ACTIVE_TYPES.has(t)
  );
}

/**
 * Check whether a whole `Content-Type` HEADER VALUE can render as a document.
 *
 * A browser does not read the value as one media type. Fetch's "extract a MIME
 * type" splits the header on COMMAS and keeps the last member it can parse, so
 * `application/json, text/html` is `text/html` to the thing that renders it.
 * Two shapes produce such a value, and both reach a proxy:
 *
 *   - ONE stored header containing a comma. The same attacker-controlled channel
 *     as a `+xml` subtype: `src/lib/openstack/s3/client.ts` forwards an optional
 *     `contentType` verbatim and `src/hooks/use-s3-uploads.ts` passes the
 *     browser's `file.type`.
 *   - TWO `Content-Type` headers from the upstream, which `Headers.get()` hands
 *     back joined with `", "`. Reachable on the `fetch` transport only: given
 *     the header twice, undici reports `application/json, text/html`, while
 *     `node:http`'s `IncomingMessage` reports `application/json` alone,
 *     discarding the duplicate.
 *
 * So the test is not "what is the media type" but "is ANY member active" — the
 * conservative side of a value we are not going to re-implement Fetch to parse.
 * The cost of being wrong that way is an inert response offered as a download.
 */
function isActiveType(value: string): boolean {
  return value.split(",").some((part) => isActiveTypeSingle(part));
}

/**
 * Rewrite a Content-Disposition header to prevent rendering while preserving parameters.
 *
 * `inline; filename="report.html"` becomes `attachment; filename="report.html"`.
 */
function forceAttachmentDisposition(value: string): string {
  const semicolonIndex = value.indexOf(";");
  if (semicolonIndex === -1) {
    return "attachment";
  }
  return "attachment" + value.substring(semicolonIndex);
}

/**
 * Mutate `headers` so the response cannot render as a document on this origin.
 *
 * `nosniff` is set unconditionally — it costs nothing on JSON and is what stops
 * a browser from guessing a type the upstream did not declare. (It does not guard
 * against correctly declared `+xml` types, which are honoured as declared; the
 * media type family rule in isActiveType covers that.)
 *
 * An active type is marked as an attachment. `Content-Type` is never touched —
 * see the note in the function body for why.
 *
 * `declaredType` is the type as the UPSTREAM declared it, and a caller that
 * filters the upstream's headers must pass it. Both proxies build their response
 * drop set from the upstream's own `Connection` header — RFC 9110 §7.6.1 in the
 * correct direction — so an upstream `Connection: content-type` removes
 * `content-type` from the filtered bag `headers` is. Reading the type out of
 * that bag would then see `null` and disable this whole branch. It is not
 * reachable through stored object metadata (`Connection` is emitted by the HTTP
 * server, not by a PUT's metadata), so this is robustness, not a live hole. This
 * is not a per-caller option: the rule is the same for every caller, given its
 * authoritative input.
 */
export function neutralizeActiveContent(
  headers: Headers,
  declaredType: string | null = headers.get("content-type"),
): void {
  headers.set("x-content-type-options", "nosniff");

  const declared = declaredType;
  if (declared === null) return;
  if (!isActiveType(declared)) return;

  // `Content-Type` is deliberately LEFT ALONE. s3/client.ts reads it off a HEAD
  // and shows it to the operator as the object's type (use-bucket-objects.ts),
  // so rewriting it would corrupt the object browser. `attachment` is what
  // actually stops a browser rendering the response as a document, which is the
  // threat — and it costs nothing here, because no product flow navigates to a
  // proxy for object bytes (use-object-links.ts: downloads and shares are
  // presigned URLs on the gateway origin).
  //
  // An upstream `Content-Disposition` is rewritten to force attachment while
  // preserving any filename parameter. An attacker can set `Content-Disposition`
  // as freely as `Content-Type` (both are ordinary S3/Swift PUT metadata), so
  // honouring it as-is is a bypass: `Content-Type: text/html` plus
  // `Content-Disposition: inline; filename=…` renders on navigation.
  const disposition = headers.get("content-disposition");
  if (disposition === null) {
    headers.set("content-disposition", "attachment");
  } else {
    headers.set("content-disposition", forceAttachmentDisposition(disposition));
  }
}
