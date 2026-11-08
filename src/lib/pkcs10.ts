/**
 * pkcs10.ts — a PKCS#10 certificate-signing request (RFC 2986) built from a
 * WebCrypto key pair, with just enough DER to encode it.
 *
 * Why hand-rolled rather than a crypto dependency: the only structure we need
 * is `CertificationRequest`, and its one hard part — `SubjectPublicKeyInfo` —
 * is handed to us verbatim by `subtle.exportKey("spki", …)`, so it is spliced
 * in as an opaque blob and never constructed. What remains is a length encoder,
 * a TLV wrapper and two constant OIDs. The alternative (node-forge) adds a
 * megabyte of pure-JS RSA that generates a 2048-bit key on the main thread,
 * freezing the dialog for seconds; WebCrypto's keygen is native and off-thread.
 *
 * A request produced here passes `openssl req -verify` and is signed by
 * Magnum's `POST /certificates`; Kubernetes reads `CN=admin, O=system:masters`
 * on the resulting client certificate as cluster-admin.
 *
 * Everything except `generateClientKeyAndCsr` is pure and byte-exact, so the
 * encoder is unit-tested without touching WebCrypto.
 */

import { bytesToBase64 } from "@/lib/base64";

/* ------------------------------- DER writer ------------------------------- */

/** DER length: short form under 128, else `0x80|n` followed by n big-endian bytes. */
export function derLength(n: number): Uint8Array {
  if (n < 0x80) return Uint8Array.of(n);
  const bytes: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v % 256);
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** One DER tag-length-value. */
export function tlv(tag: number, content: Uint8Array): Uint8Array {
  const len = derLength(content.length);
  const out = new Uint8Array(1 + len.length + content.length);
  out[0] = tag;
  out.set(len, 1);
  out.set(content, 1 + len.length);
  return out;
}

const TAG_SEQUENCE = 0x30;
const TAG_SET = 0x31;
const TAG_UTF8_STRING = 0x0c;
const TAG_BIT_STRING = 0x03;

/** id-at-commonName (2.5.4.3), pre-encoded — no OID encoder needed. */
const OID_COMMON_NAME = Uint8Array.of(0x06, 0x03, 0x55, 0x04, 0x03);
/** id-at-organizationName (2.5.4.10). */
const OID_ORGANIZATION = Uint8Array.of(0x06, 0x03, 0x55, 0x04, 0x0a);
/** AlgorithmIdentifier for sha256WithRSAEncryption (1.2.840.113549.1.1.11) + NULL params. */
const ALG_SHA256_WITH_RSA = Uint8Array.of(
  0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b, 0x05, 0x00,
);
/** CertificationRequestInfo.version — v1 is the integer 0. */
const VERSION_V1 = Uint8Array.of(0x02, 0x01, 0x00);
/** `attributes [0] IMPLICIT SET OF Attribute` — required, and empty here. */
const EMPTY_ATTRIBUTES = Uint8Array.of(0xa0, 0x00);

/** One RelativeDistinguishedName: SET { SEQUENCE { OID, UTF8String } }. */
function rdn(oid: Uint8Array, value: string): Uint8Array {
  const encoded = tlv(TAG_UTF8_STRING, new TextEncoder().encode(value));
  return tlv(TAG_SET, tlv(TAG_SEQUENCE, concatBytes(oid, encoded)));
}

/* ------------------------------ CSR structure ----------------------------- */

export interface CsrSubject {
  commonName: string;
  /** Kubernetes reads group membership from O — `system:masters` for admin. */
  organization?: string;
}

/**
 * `CertificationRequestInfo ::= SEQUENCE { version, subject, subjectPKInfo,
 * attributes }` — the bytes that get signed. `spki` is passed straight through
 * from `subtle.exportKey("spki", publicKey)`.
 */
export function buildCertificationRequestInfo(
  spki: Uint8Array,
  subject: CsrSubject,
): Uint8Array {
  const name = tlv(
    TAG_SEQUENCE,
    concatBytes(
      rdn(OID_COMMON_NAME, subject.commonName),
      ...(subject.organization ? [rdn(OID_ORGANIZATION, subject.organization)] : []),
    ),
  );
  return tlv(TAG_SEQUENCE, concatBytes(VERSION_V1, name, spki, EMPTY_ATTRIBUTES));
}

/**
 * `CertificationRequest ::= SEQUENCE { certificationRequestInfo,
 * signatureAlgorithm, signature }`. The signature is a BIT STRING, so it takes
 * a leading zero "unused bits" octet.
 */
export function assembleCertificationRequest(
  requestInfo: Uint8Array,
  signature: Uint8Array,
): Uint8Array {
  const signatureBits = tlv(TAG_BIT_STRING, concatBytes(Uint8Array.of(0x00), signature));
  return tlv(TAG_SEQUENCE, concatBytes(requestInfo, ALG_SHA256_WITH_RSA, signatureBits));
}

/* --------------------------------- PEM ------------------------------------ */

// Re-exported from its neutral home (`@/lib/base64`): a secret's payload needs
// the same chunked encoder, and reaching it through a CSR builder read wrong.
export { bytesToBase64 };

/** DER → PEM with the conventional 64-column body. */
export function derToPem(der: Uint8Array, label: string): string {
  const body = bytesToBase64(der).match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${body.join("\n")}\n-----END ${label}-----\n`;
}

/* ----------------------------- WebCrypto wrapper -------------------------- */

export interface ClientKeyAndCsr {
  /** PKCS#10 request to hand to the signing API. */
  csrPem: string;
  /** PKCS#8 private key — the half that never leaves the browser. */
  clientKeyPem: string;
}

/**
 * The one impure function here: generate an RSA-2048 key pair and a signed CSR
 * for `subject`. RSASSA-PKCS1-v1_5 / SHA-256 is what `ALG_SHA256_WITH_RSA`
 * declares and what a Kubernetes CA expects — never RSA-PSS.
 */
export async function generateClientKeyAndCsr(
  subject: CsrSubject,
  subtle: SubtleCrypto = crypto.subtle,
): Promise<ClientKeyAndCsr> {
  const keys = await subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([0x01, 0x00, 0x01]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const spki = new Uint8Array(await subtle.exportKey("spki", keys.publicKey));
  const pkcs8 = new Uint8Array(await subtle.exportKey("pkcs8", keys.privateKey));

  const requestInfo = buildCertificationRequestInfo(spki, subject);
  const signature = new Uint8Array(
    // `requestInfo` is always backed by a plain ArrayBuffer here; the cast only
    // discards the SharedArrayBuffer half of the lib's `ArrayBufferLike`.
    await subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, requestInfo as BufferSource),
  );

  return {
    csrPem: derToPem(assembleCertificationRequest(requestInfo, signature), "CERTIFICATE REQUEST"),
    clientKeyPem: derToPem(pkcs8, "PRIVATE KEY"),
  };
}
