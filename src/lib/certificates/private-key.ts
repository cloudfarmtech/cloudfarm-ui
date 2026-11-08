/**
 * private-key.ts — accept the private-key PEM formats operators actually
 * have, not only the one `pkijs.PrivateKeyInfo` understands natively.
 *
 * `PrivateKeyInfo.fromBER` only understands PKCS8 (`-----BEGIN PRIVATE
 * KEY-----`). Two other formats are common in the wild and both fail there
 * with a raw, unreadable pkijs message ("Cannot create 'PrivateKeyInfo' from
 * ASN.1 object") that names no cause an operator can act on:
 *
 *   - PKCS1 (`-----BEGIN RSA PRIVATE KEY-----`) — the traditional OpenSSL RSA
 *     format; `openssl genrsa -traditional` still produces it. (gitleaks:allow — PEM header prose, not a live key)
 *   - SEC1 (`-----BEGIN EC PRIVATE KEY-----`) — what `openssl ecparam
 *     -genkey` produces by default. Telling every EC operator to convert
 *     with `openssl pkcs8 -topk8` first would defeat the point of a
 *     paste-PEM import: most EC keys arrive in exactly this form.
 *
 * Both convert to PKCS8 losslessly: PKCS8 is just an `AlgorithmIdentifier`
 * plus the algorithm-specific key bytes wrapped in an OCTET STRING, and both
 * PKCS1 and SEC1 ARE that algorithm-specific structure already — nothing
 * about the key material itself changes, only the outer envelope.
 *
 * A password-protected key (`-----BEGIN ENCRYPTED PRIVATE KEY-----`) is
 * refused outright rather than converted: there is nowhere in this flow to
 * ask for the password, and Octavia's bundle can never carry one either (see
 * `pkcs12.ts`), so an encrypted key can never be used here regardless of
 * format.
 *
 * `pkijs` and `asn1js` are reached through `await import()` so they stay out
 * of the main bundle, matching every other module in this directory.
 */

import { pemToDer } from "./pem";

/** rsaEncryption — used as the `privateKeyAlgorithm` for a PKCS1 RSA key
 *  wrapped into PKCS8. RFC 3447 pins this OID with NULL parameters. */
const OID_RSA_ENCRYPTION = "1.2.840.113549.1.1.1";
/** id-ecPublicKey — used as the `privateKeyAlgorithm` for a SEC1 EC key
 *  wrapped into PKCS8; its parameters are the curve OID read out of the
 *  SEC1 structure itself, not a fixed value. */
const OID_EC_PUBLIC_KEY = "1.2.840.10045.2.1";

export class PrivateKeyFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrivateKeyFormatError";
  }
}

/**
 * Copy into a fresh, exactly-sized `ArrayBuffer`. Kept local rather than
 * imported from `pkcs12.ts` so this module has no dependency on it — a
 * `Uint8Array` view at a nonzero offset would otherwise hand pkijs the wrong
 * bytes, or fail the DOM lib's stricter `BufferSource` type. See the matching
 * note in `pkcs12.ts` and the precedent in `pem.ts`'s `parseDerCertificate`.
 */
function derBuffer(u: Uint8Array): ArrayBuffer {
  return u.slice().buffer as ArrayBuffer;
}

/** The label inside a PEM block's `-----BEGIN <label>-----` line, or `null`
 *  if `pem` does not contain one at all. */
function pemLabel(pem: string): string | null {
  const match = /-----BEGIN ([^-]+)-----/.exec(pem);
  return match ? match[1].trim() : null;
}

/**
 * The named curve OID inside a raw SEC1 `ECPrivateKey` DER structure —
 * `SEQUENCE { version INTEGER, privateKey OCTET STRING, [0] parameters
 * ECParameters OPTIONAL, [1] publicKey BIT STRING OPTIONAL }`. Read with
 * `asn1js.fromBER` directly rather than pkijs's own `ECPrivateKey`/
 * `ECPublicKey` classes: those hardcode a curve whitelist and throw for any
 * OID outside it (a `secp256k1` key, for one), and
 * this function only needs the OID string, not a validated key object.
 */
function sec1CurveOid(
  asn1js: typeof import("asn1js"),
  sec1Der: Uint8Array,
): string | null {
  const parsed = asn1js.fromBER(derBuffer(sec1Der));
  if (parsed.offset === -1 || !(parsed.result instanceof asn1js.Sequence)) return null;
  const parametersField = parsed.result.valueBlock.value.find(
    (block): block is InstanceType<typeof asn1js.Constructed> =>
      block instanceof asn1js.Constructed &&
      block.idBlock.tagClass === 3 &&
      block.idBlock.tagNumber === 0,
  );
  const curveOid = parametersField?.valueBlock.value[0];
  return curveOid instanceof asn1js.ObjectIdentifier ? curveOid.valueBlock.toString() : null;
}

/** Wrap a PKCS1 RSA key's DER, unchanged, into a PKCS8 `PrivateKeyInfo`. */
async function pkcs1ToPkcs8Der(pkcs1Der: Uint8Array): Promise<Uint8Array> {
  const [pkijs, asn1js] = await Promise.all([import("pkijs"), import("asn1js")]);
  const privateKeyAlgorithm = new pkijs.AlgorithmIdentifier({
    algorithmId: OID_RSA_ENCRYPTION,
    algorithmParams: new asn1js.Null(),
  });
  const pkcs8 = new pkijs.PrivateKeyInfo({
    privateKeyAlgorithm,
    privateKey: new asn1js.OctetString({ valueHex: derBuffer(pkcs1Der) }),
  });
  return new Uint8Array(pkcs8.toSchema().toBER(false));
}

/** Wrap a SEC1 EC key's DER, unchanged, into a PKCS8 `PrivateKeyInfo`, with
 *  the curve read out of the SEC1 structure's own `[0]` parameters field. */
async function sec1ToPkcs8Der(sec1Der: Uint8Array): Promise<Uint8Array> {
  const [pkijs, asn1js] = await Promise.all([import("pkijs"), import("asn1js")]);
  const curveOid = sec1CurveOid(asn1js, sec1Der);
  if (!curveOid) {
    throw new PrivateKeyFormatError(
      "This EC private key does not include its curve parameters, so it cannot be converted. " +
        "Re-export it with the curve name included (the default for `openssl ecparam -genkey`), " +
        "or supply a PKCS8-encoded key instead.",
    );
  }
  const privateKeyAlgorithm = new pkijs.AlgorithmIdentifier({
    algorithmId: OID_EC_PUBLIC_KEY,
    algorithmParams: new asn1js.ObjectIdentifier({ value: curveOid }),
  });
  const pkcs8 = new pkijs.PrivateKeyInfo({
    privateKeyAlgorithm,
    privateKey: new asn1js.OctetString({ valueHex: derBuffer(sec1Der) }),
  });
  return new Uint8Array(pkcs8.toSchema().toBER(false));
}

/**
 * Accept a private key PEM in any of the formats an operator is likely to
 * have — PKCS8, PKCS1 RSA, or SEC1 EC — and return PKCS8 DER, which is the
 * only form `pkijs.PrivateKeyInfo.fromBER` understands. Throws
 * `PrivateKeyFormatError` with a message an operator can act on for a
 * password-protected key or anything else this function does not recognise
 * as a private key at all; the raw pkijs ASN.1 error never reaches the
 * caller for these known cases.
 */
export async function privateKeyPemToPkcs8Der(pem: string): Promise<Uint8Array> {
  const label = pemLabel(pem);

  switch (label) {
    case "PRIVATE KEY":
      return pemToDer(pem);
    case "RSA PRIVATE KEY":
      return pkcs1ToPkcs8Der(pemToDer(pem));
    case "EC PRIVATE KEY":
      return sec1ToPkcs8Der(pemToDer(pem));
    case "ENCRYPTED PRIVATE KEY":
      throw new PrivateKeyFormatError(
        "This private key is password-protected, so it cannot be used here. " +
          "Export it without a password first, for example with " +
          "`openssl pkcs8 -topk8 -nocrypt -in key.pem -out key-out.pem`.",
      );
    default:
      throw new PrivateKeyFormatError(
        "This does not look like a private key. Expected a PEM block beginning with " +
          "'-----BEGIN PRIVATE KEY-----', '-----BEGIN RSA PRIVATE KEY-----', or " +
          "'-----BEGIN EC PRIVATE KEY-----'.",
      );
  }
}
