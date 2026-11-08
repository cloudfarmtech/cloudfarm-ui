/**
 * pem.ts — PEM handling for the certificate layer.
 *
 * `@peculiar/x509` is loaded through `await import()` so it stays out of the
 * main bundle; only the import dialog and the certificate pickers ever reach
 * this module, and both are far from first paint.
 *
 * `@peculiar/x509` uses `tsyringe` for its internal decorators, and `tsyringe`
 * throws at import time unless `Reflect.getMetadata` already exists globally —
 * neither package brings that polyfill itself, so every consumer has to. That
 * polyfill import is itself dynamic (see `loadX509` below), for the same
 * reason `@peculiar/x509` is: it must never enter the main bundle.
 *
 * `PemCertificateFormatError` (below) is what `parsePemCertificate`/
 * `parseDerCertificate` throw for anything that isn't a readable certificate,
 * following `private-key.ts`'s `PrivateKeyFormatError` precedent — a plain,
 * actionable sentence instead of whatever raw ASN.1/format complaint
 * `@peculiar/x509` produces (`Input buffer has zero length`, `Unsupported
 * format of 'raw' argument…`, an ASN.1 offset/length complaint for a
 * truncated block). None of those name anything an operator who pasted a
 * certificate can act on, and the second one leaks an internal parameter name
 * from the library's own API surface. `private-key.ts` takes the same approach
 * for a raw pkijs `PrivateKeyInfo` failure — see that file's header.
 */

import type { X509Certificate as X509CertificateType } from "@peculiar/x509";

import type { CertificateFacts, CrlFacts } from "./facts";

/**
 * The two-way binding between a loaded `@peculiar/x509` module and the
 * `getExtension` calls in `factsFromX509`. `getExtension` is overloaded to
 * accept the extension CLASS itself (not just its OID string) and return a
 * properly-typed instance — passing `SubjectAlternativeNameExtension` and
 * `BasicConstraintsExtension` this way, rather than their OIDs
 * (`2.5.29.17`/`2.5.29.19`) as bare strings, is what lets the compiler check
 * `.names.items[].value` and `.ca` instead of an `as` cast papering over a
 * guess at their shape.
 */
type X509Module = typeof import("@peculiar/x509");

/**
 * Every `-----BEGIN <tag>-----` block in `text`, in document order, each
 * returned with its own delimiters intact so it can be re-emitted verbatim.
 *
 * A pasted chain is one file with several certificates in it, and the operator
 * should not have to split it by hand.
 *
 * `tag` is INTERPOLATED into a `RegExp`, so it is narrowed to the closed set
 * of tags this product splits rather than left as `string`. That makes "no
 * caller can inject regex metacharacters" a fact the compiler enforces, not a
 * convention a future caller could quietly break. Adding a tag here is safe;
 * widening the parameter back to `string` is not, without escaping it first.
 */
export type PemBlockTag = "CERTIFICATE";

export function splitPemBlocks(text: string, tag: PemBlockTag): string[] {
  const re = new RegExp(`-----BEGIN ${tag}-----[\\s\\S]*?-----END ${tag}-----`, "g");
  return text.match(re) ?? [];
}

/** The DER bytes inside one PEM block. */
export function pemToDer(pem: string): Uint8Array {
  const body = pem.replace(/-----(BEGIN|END)[^-]*-----/g, "").replace(/\s+/g, "");
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * "RSA 2048", "EC P-256" — the Key row the `technical` group carries.
 * `publicKey.algorithm` is a WebCrypto `Algorithm`: RSA
 * variants (`RSASSA-PKCS1-v1_5`, `RSA-PSS`, `RSA-OAEP`) carry `modulusLength`;
 * EC variants (`ECDSA`, `ECDH`) carry `namedCurve` instead. Anything else
 * (Ed25519, X25519 — `algorithm.name` alone is already the whole story for
 * those) falls back to the bare algorithm name rather than guessing at a
 * parameter it does not have.
 */
function describeKeyAlgorithm(algorithm: Algorithm): string {
  const name = algorithm.name;
  if (name.startsWith("RSA")) {
    const modulusLength = (algorithm as { modulusLength?: number }).modulusLength;
    return modulusLength ? `RSA ${modulusLength}` : "RSA";
  }
  if (name.startsWith("EC")) {
    const namedCurve = (algorithm as { namedCurve?: string }).namedCurve;
    return namedCurve ? `EC ${namedCurve}` : "EC";
  }
  return name;
}

/** Uppercase colon-separated hex — the exact shape `openssl x509 -fingerprint
 *  -sha256` prints, so an operator can compare the two directly. */
function formatFingerprint(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
    .join(":");
}

async function factsFromX509(
  cert: X509CertificateType,
  x509: X509Module,
): Promise<CertificateFacts> {
  const cn = cert.subjectName.getField("CN")[0] ?? "";
  // Subject Alternative Name (OID 2.5.29.17). Absent on a certificate with no
  // SANs at all, hence the null check rather than an empty-extension default.
  const sanExt = cert.getExtension(x509.SubjectAlternativeNameExtension);
  const sans = sanExt ? sanExt.names.items.map((n) => n.value) : [];
  // Basic Constraints (OID 2.5.29.19). Absent on a certificate that never
  // declares itself either way, which this product treats as "not a CA".
  const basic = cert.getExtension(x509.BasicConstraintsExtension);
  // SHA-256 thumbprint — the same digest `openssl x509 -fingerprint -sha256`
  // reports, over the DER encoding `getThumbprint` reads directly off the
  // parsed certificate (no re-serialisation of the pasted/bundled bytes).
  const thumbprint = await cert.getThumbprint("SHA-256");
  return {
    commonName: cn || sans[0] || cert.serialNumber,
    subjectAltNames: sans,
    issuer: cert.issuer,
    // Self-signed means the certificate vouches for itself: its issuer IS its
    // subject. Compared as the two full X.500 DN strings the library exposes,
    // NOT as `commonName` against `issuer` — `commonName` already falls back
    // to a SAN and then to the serial above, so those two agree only usually,
    // and "usually" is the wrong basis for a claim the operator reads as a
    // property of the record (`certificate-config.tsx`, `ViewCertificateDialog`).
    //
    // This is a derived fact, deliberately not a flag the creating screen sets:
    // a certificate imported from outside that happens to be self-signed is
    // exactly as self-signed as one this console issued, and must say so.
    isSelfSigned: cert.subject === cert.issuer,
    notBefore: cert.notBefore,
    notAfter: cert.notAfter,
    serial: cert.serialNumber,
    isCa: basic?.ca === true,
    keyAlgorithm: describeKeyAlgorithm(cert.publicKey.algorithm),
    fingerprint: formatFingerprint(thumbprint),
  };
}

/**
 * Load `@peculiar/x509`, polyfilling the `tsyringe` decorator metadata it
 * needs first. Both imports are dynamic so neither reaches the main bundle.
 */
async function loadX509(): Promise<X509Module> {
  await import("reflect-metadata");
  return import("@peculiar/x509");
}

/**
 * Thrown by `parsePemCertificate`/`parseDerCertificate` for anything that
 * isn't a readable certificate — an empty paste, plain text, a truncated PEM
 * block, corrupted base64 inside otherwise-correct delimiters. Deliberately
 * ONE message: the underlying library's own failures don't distinguish these
 * cases in any way an operator could act on differently, so a "which exact
 * flavor of unparsable" branch here would only add words, not help. The
 * original error is kept as `cause` for a developer, never shown to the
 * operator and never containing key material — only the certificate library
 * ever reaches this constructor, and a certificate's own parse failure has no
 * private key material to leak in the first place.
 */
export class PemCertificateFormatError extends Error {
  constructor(cause?: unknown) {
    super(
      "This does not look like a PEM certificate. Check that it starts with " +
        "'-----BEGIN CERTIFICATE-----', ends with '-----END CERTIFICATE-----', and " +
        "hasn't been truncated or corrupted in the paste.",
      { cause },
    );
    this.name = "PemCertificateFormatError";
  }
}

/** Parse one PEM certificate. Throws `PemCertificateFormatError` on anything
 *  that is not one. */
export async function parsePemCertificate(pem: string): Promise<CertificateFacts> {
  const x509 = await loadX509();
  try {
    return await factsFromX509(new x509.X509Certificate(pem), x509);
  } catch (cause) {
    throw new PemCertificateFormatError(cause);
  }
}

/** Parse DER bytes that are already known to be a certificate. Throws
 *  `PemCertificateFormatError` on anything that is not one. */
export async function parseDerCertificate(der: Uint8Array): Promise<CertificateFacts> {
  const x509 = await loadX509();
  try {
    // `.slice()` copies into a fresh, non-shared ArrayBuffer: `der` may be a view
    // over a SharedArrayBuffer-typed buffer, which the library's stricter
    // `BufferSource` type does not accept directly.
    return await factsFromX509(new x509.X509Certificate(der.slice()), x509);
  } catch (cause) {
    throw new PemCertificateFormatError(cause);
  }
}

/**
 * Thrown by `parsePemCrl` for anything that is not a readable revocation
 * list. Same single-message reasoning as `PemCertificateFormatError` — see
 * its own note. A CRL is public data end to end, so nothing here can leak key
 * material either.
 */
export class PemCrlFormatError extends Error {
  constructor(cause?: unknown) {
    super(
      "This does not look like a PEM revocation list. Check that it starts with " +
        "'-----BEGIN X509 CRL-----', ends with '-----END X509 CRL-----', and " +
        "hasn't been truncated or corrupted.",
      { cause },
    );
    this.name = "PemCrlFormatError";
  }
}

/**
 * Parse one PEM certificate revocation list. Throws `PemCrlFormatError` on
 * anything that is not one — INCLUDING a certificate.
 *
 * A certificate and a CRL are unambiguously distinguishable, which is what
 * makes the "certificate first, CRL second" fallback in `use-certificates.ts`
 * safe rather than a guess: they are different ASN.1 top-level structures
 * (`Certificate` vs `CertificateList`) under different PEM tags, and each
 * parser rejects the other outright rather than mis-reading it. Both
 * directions are asserted in `pem.test.ts` against a real openssl-generated
 * pair.
 *
 * Only public facts come back (`CrlFacts`): the issuer and the update window.
 * The revoked-serial list is deliberately NOT read — `X509Crl.entries` parses
 * every revoked certificate, which the library's own doc warns is slow on a
 * large CRL, and no surface in this product shows it.
 */
export async function parsePemCrl(pem: string): Promise<CrlFacts> {
  const x509 = await loadX509();
  try {
    const crl = new x509.X509Crl(pem);
    return {
      issuer: crl.issuer,
      thisUpdate: crl.thisUpdate,
      nextUpdate: crl.nextUpdate ?? null,
    };
  } catch (cause) {
    throw new PemCrlFormatError(cause);
  }
}

/**
 * True when a `text/plain` payload announces itself as something that is NOT
 * a certificate and must never be offered as one — a private key, or a
 * certificate signing request.
 *
 * WHY THIS EXISTS, given `classifySecret`'s stance. That function refuses to
 * trust `secret_type` because Barbican never validates a payload against it,
 * so metadata cannot POSITIVELY identify what bytes are. This predicate is
 * the opposite move and the one this module already sanctions: it reads the
 * PAYLOAD, exactly as `parsePemCertificate`/`parsePemCrl` do, and only the
 * PEM label — the block's own self-description, which travels with the bytes
 * and cannot be set independently of them. Nothing inside the block is
 * decoded, so no key material is touched, let alone rendered.
 *
 * WHY A GUARD AND NOT JUST "the parses failed". A payload that parses as
 * neither a certificate nor a CRL stays SELECTABLE as `unreadable` on
 * purpose: Octavia is the authority on whether a ref works, and hiding an
 * opaque blob would be a client rule stricter than the backend. That
 * reasoning does not extend to a private key. Octavia will never accept one,
 * and offering it invites an operator to point a listener at their own key
 * material. So this is the ONE narrow exception to "unreadable keeps its
 * place", stated as a fact about the payload rather than as a guess.
 *
 * The pending-record path (`pending.ts`) already hides both member secrets by
 * container membership. This is the second layer, and it is load-bearing
 * rather than belt-and-braces: `generateSigningRequest`'s three writes are
 * not atomic, so a failed container write ORPHANS a private-key secret that
 * belongs to no container at all — and the container list is read
 * non-fatally, so a Barbican refusal there leaves membership unknown. In both
 * cases this predicate is the only thing standing between a stored private
 * key and a certificate authority picker.
 */
const NON_CERTIFICATE_PEM_LABEL =
  /-----BEGIN (?:(?:RSA |EC |DSA |ENCRYPTED )?PRIVATE KEY|(?:NEW )?CERTIFICATE REQUEST)-----/;

export function isNonCertificatePem(text: string): boolean {
  return NON_CERTIFICATE_PEM_LABEL.test(text);
}
