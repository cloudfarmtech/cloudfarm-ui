/**
 * facts.ts — what this product shows about a certificate, and how it decides
 * which Barbican secrets can hold one.
 *
 * A certificate is a DERIVED concept here: Barbican stores opaque bytes and
 * reports nothing about their contents, so every fact on this type comes from
 * parsing the payload in the browser. Nothing here reads a private key's
 * material; a bundle's key is parsed only to be re-serialised, never surfaced.
 */

export interface CertificateFacts {
  /** Subject CN, or the first SAN when the subject carries no CN. Never blank —
   *  falls back to the serial so a picker row always has something to name. */
  commonName: string;
  subjectAltNames: string[];
  issuer: string;
  /**
   * True only when the certificate's own issuer name is its own subject name
   * — the X.500 DISTINGUISHED-NAME strings the parser reads off the ASN.1
   * structure (`cert.subject`/`cert.issuer` in `pem.ts`), never `commonName`
   * (a CN-or-SAN-fallback display string) compared against `issuer` (a
   * display string too): those two are different shapes and would only
   * usually agree, which is exactly the false positive/negative this field
   * exists to rule out. `false` or absent is the safe default for a
   * certificate whose producer has not evaluated it, not "known not
   * self-signed".
   *
   * `pem.ts`'s `factsFromX509` (the only place a real `CertificateFacts` is
   * built) sets it from `cert.subject === cert.issuer`; hand-built facts in
   * tests may omit it.
   */
  isSelfSigned?: boolean;
  notBefore: Date;
  notAfter: Date;
  serial: string;
  isCa: boolean;
  /** "RSA 2048", "EC P-256" — the `technical` group's "Key" row. Derived from
   *  the public key's WebCrypto `algorithm`. */
  keyAlgorithm: string;
  /** SHA-256, uppercase colon-separated hex — the exact shape `openssl x509
   *  -fingerprint -sha256` prints, so an operator can compare the two
   *  directly. */
  fingerprint: string;
}

/**
 * What this product shows about a certificate REVOCATION LIST.
 *
 * A CRL is a different ASN.1 structure from a certificate, not a variant of
 * one: Octavia parses it with `load_pem_x509_crl` and checks its signature
 * against the client CA (`octavia/api/v2/controllers/base.py:330`), so a
 * secret holding one is a genuinely different thing from a secret holding a
 * CA. It has no subject, no SANs and no notBefore/notAfter — only the issuer
 * that signed it and the window it claims to cover. All three are public
 * facts off the signed structure; a CRL carries no key material to begin
 * with. `nextUpdate` is OPTIONAL in RFC 5280, so it stays nullable here
 * rather than being invented.
 */
export interface CrlFacts {
  issuer: string;
  thisUpdate: Date;
  /** Absent on a CRL that declares no next issue date. */
  nextUpdate: Date | null;
}

const DAY_MS = 86_400_000;

export function isExpired(f: CertificateFacts, now: Date = new Date()): boolean {
  return f.notAfter.getTime() <= now.getTime();
}

/**
 * True only for a certificate that is still valid AND runs out inside the
 * window. An already-expired certificate is a different state with its own
 * treatment, so it deliberately does not also read as "expiring soon".
 */
export function expiresWithinDays(
  f: CertificateFacts,
  days: number,
  now: Date = new Date(),
): boolean {
  const remaining = f.notAfter.getTime() - now.getTime();
  return remaining > 0 && remaining <= days * DAY_MS;
}

/**
 * Days remaining until `notAfter`, floored at 1 — the picker singularises
 * ("Expires in 1 day", never "0 days" or "-3 days"), so this is the one place
 * that rounding lives. An already-expired certificate never reaches this
 * label; `isExpired` routes it to the "Expired <date>" tier instead. Always
 * call this on a certificate already known to be in the "soon" tier
 * (`expiresWithinDays`); it does not itself check that the input is still in
 * date.
 */
export function daysUntilExpiry(f: CertificateFacts, now: Date = new Date()): number {
  return Math.max(1, Math.ceil((f.notAfter.getTime() - now.getTime()) / DAY_MS));
}

/** "1 day" / "9 days" — the shared plural, so no call site hardcodes "days". */
export function formatDaysRemaining(days: number): string {
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/**
 * Which certificate role a secret's payload could fill.
 *
 * Decided from `content_types`, which Barbican sets from the write and which
 * appears ONLY once a payload has been stored — so a payload-less secret is
 * `unknown` rather than being guessed at. `secret_type` is deliberately not
 * trusted on its own: Barbican never validates a payload against it (see
 * `BarbicanSecretCreateBody` in src/lib/openstack/barbican.ts), so
 * `certificate` carrying prose is a clean 201.
 * It stays in the input type because a raw Barbican secret always carries it
 * and callers pass the record straight through — it is ACCEPTED AND IGNORED
 * on purpose, never read below.
 *
 * There is no separate CRL variant, and there cannot be one HERE: a CA and a
 * revocation list are both stored as `text/plain`, so this function — which
 * sees only the metadata — genuinely cannot tell them apart. Which of the two
 * a payload holds is settled one layer up, by parsing it
 * (`parsePemCertificate`, then `parsePemCrl`), not by classifying it.
 */
export type SecretFormat = "pkcs12" | "pem-certificate" | "unknown";

export function classifySecret(s: {
  /** Accepted and ignored — see above. */
  secret_type: string | null;
  content_types?: Record<string, string>;
}): SecretFormat {
  const mime = s.content_types?.default;
  if (!mime) return "unknown";
  if (mime === "application/octet-stream" || mime === "application/pkcs8") return "pkcs12";
  if (mime === "text/plain") return "pem-certificate";
  return "unknown";
}
