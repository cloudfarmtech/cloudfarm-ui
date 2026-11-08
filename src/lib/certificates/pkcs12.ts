/**
 * pkcs12.ts — assemble and read the PKCS12 bundle Octavia expects.
 *
 * Octavia's barbican cert manager parses a listener's certificate with
 * `cryptography.pkcs12.load_pkcs12(bytes, None)` — it supplies NO password,
 * ever, and `store_cert` refuses a passphrase-protected bundle outright. So the
 * shape below is a hard requirement, not a default:
 *
 *   - SafeContents are UNENCRYPTED (privacyMode 0)
 *   - the key rides in a plain `keyBag`, never a `PKCS8ShroudedKeyBag`
 *   - the MAC is HMAC-SHA256 over an EMPTY password
 *
 * That combination matches what `openssl pkcs12 -export -passout pass:`
 * produces — which is what lets an operator verify a bundle we assembled using
 * the command they would have run themselves.
 *
 * The `localKeyID` attribute is what marks the IDENTITY certificate. The leaf
 * and the private key carry it; intermediates must NOT. Getting that wrong
 * produces a bundle that parses cleanly and serves the wrong certificate.
 *
 * `pkijs` and `asn1js` are reached through `await import()` so they stay out of
 * the main bundle.
 */

import type { CertificateFacts } from "./facts";
import { parseDerCertificate, pemToDer, splitPemBlocks } from "./pem";
import { privateKeyPemToPkcs8Der } from "./private-key";

/** OIDs, spelled out because a wrong digit here is a silent behaviour change. */
const OID_KEY_BAG = "1.2.840.113549.1.12.10.1.1";
const OID_CERT_BAG = "1.2.840.113549.1.12.10.1.3";
/** A key encrypted individually, independent of its SafeContents' own
 *  encryption -- this is what `openssl pkcs12 -export` shrouds the key with
 *  by default even when the certificates sit in their own encrypted
 *  container (see `parsePkcs12`). */
const OID_SHROUDED_KEY_BAG = "1.2.840.113549.1.12.10.1.2";
const OID_LOCAL_KEY_ID = "1.2.840.113549.1.9.21";
/** The content type an unencrypted AuthenticatedSafe entry uses. Anything
 *  else — `EncryptedData` (1.2.840.113549.1.7.6) or `EnvelopedData`
 *  (1.2.840.113549.1.7.3) — means that entry NEEDS AN ATTEMPT to open, not an
 *  automatic rejection: Octavia's `load_pkcs12(data, None)` opens exactly the
 *  entries an empty password can open, and standard `openssl pkcs12 -export
 *  -passout pass:` output IS encrypted this way. See `parsePkcs12`. */
const OID_CONTENT_DATA = "1.2.840.113549.1.7.1";

/** Any non-empty value works — it only has to be the SAME on the key and leaf. */
const LOCAL_KEY_ID = new Uint8Array([0x01, 0x02, 0x03, 0x04]);

/**
 * Copy into a fresh, exactly-sized `ArrayBuffer`. A `Uint8Array` may be a view
 * at a nonzero offset into a larger (or `SharedArrayBuffer`-typed) buffer —
 * handing pkijs `.buffer` directly would then include unrelated bytes before
 * and after the view, or fail the DOM lib's stricter `BufferSource` type.
 * Matches the precedent `parseDerCertificate` already set with `.slice()`.
 */
function derBuffer(u: Uint8Array): ArrayBuffer {
  return u.slice().buffer as ArrayBuffer;
}

export class Pkcs12PasswordProtectedError extends Error {
  constructor() {
    // An empty password is tried automatically before this is ever thrown
    // (see `parsePkcs12`) -- so if this fires, the bundle genuinely needs a
    // real password, and re-exporting with an empty one is not the fix an
    // operator already tried. This product has no prompt to collect one.
    super(
      "This bundle is protected by a password, and this product has no way to supply one. " +
        "Export it without a password, or paste the certificate and private key as separate PEM files instead.",
    );
    this.name = "Pkcs12PasswordProtectedError";
  }
}

export interface Pkcs12Contents {
  leaf: CertificateFacts;
  intermediates: CertificateFacts[];
}

export async function buildPkcs12(input: {
  certificatePem: string;
  privateKeyPem: string;
  chainPem?: string;
}): Promise<Uint8Array> {
  const [pkijs, asn1js] = await Promise.all([import("pkijs"), import("asn1js")]);

  const leafDer = pemToDer(input.certificatePem);
  // Accepts PKCS8 as-is and converts PKCS1 RSA / SEC1 EC to PKCS8 first --
  // `PrivateKeyInfo.fromBER` below only understands PKCS8, but an operator's
  // key rarely arrives in that form (see `private-key.ts`).
  const keyDer = await privateKeyPemToPkcs8Der(input.privateKeyPem);
  const chain = splitPemBlocks(input.chainPem ?? "", "CERTIFICATE").map(pemToDer);

  const leaf = pkijs.Certificate.fromBER(derBuffer(leafDer));
  const key = pkijs.PrivateKeyInfo.fromBER(derBuffer(keyDer));

  await assertKeyMatchesCertificate(pkijs, asn1js, leaf.subjectPublicKeyInfo, key);

  const identityAttrs = () => [
    new pkijs.Attribute({
      type: OID_LOCAL_KEY_ID,
      values: [new asn1js.OctetString({ valueHex: LOCAL_KEY_ID.buffer as ArrayBuffer })],
    }),
  ];

  const safeBags = [
    new pkijs.SafeBag({ bagId: OID_KEY_BAG, bagValue: key, bagAttributes: identityAttrs() }),
    new pkijs.SafeBag({
      bagId: OID_CERT_BAG,
      bagValue: new pkijs.CertBag({ parsedValue: leaf }),
      bagAttributes: identityAttrs(),
    }),
    // No localKeyID: these are chain, not identity.
    ...chain.map(
      (der) =>
        new pkijs.SafeBag({
          bagId: OID_CERT_BAG,
          bagValue: new pkijs.CertBag({ parsedValue: pkijs.Certificate.fromBER(derBuffer(der)) }),
        }),
    ),
  ];

  const pfx = new pkijs.PFX({
    parsedValue: {
      integrityMode: 0,
      authenticatedSafe: new pkijs.AuthenticatedSafe({
        parsedValue: {
          safeContents: [{ privacyMode: 0, value: new pkijs.SafeContents({ safeBags }) }],
        },
      }),
    },
  });

  await pfx.parsedValue!.authenticatedSafe!.makeInternalValues({ safeContents: [{}] });
  await pfx.makeInternalValues({
    password: new ArrayBuffer(0),
    iterations: 2048,
    pbkdf2HashAlgorithm: "SHA-256",
    hmacHashAlgorithm: "SHA-256",
  });

  return new Uint8Array(pfx.toSchema().toBER(false));
}

/**
 * The WebCrypto algorithms this function knows how to cross-check a PKCS8 key
 * against a certificate's SPKI with. RSA and P-256/P-384/P-521 EC keys are
 * universally supported; Ed25519 support varies by runtime, so it is
 * attempted last and its failure is treated as "cannot check", never as a
 * mismatch — `importKey` rejecting is exactly what an unsupported algorithm
 * looks like, and that must not be confused with a rejection caused by the
 * bytes genuinely being the wrong shape for a SUPPORTED algorithm.
 */
const CROSS_CHECK_ALGORITHMS: readonly (
  | RsaHashedImportParams
  | EcKeyImportParams
  | { name: "Ed25519" }
)[] = [
  { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
  { name: "ECDSA", namedCurve: "P-256" },
  { name: "ECDSA", namedCurve: "P-384" },
  { name: "ECDSA", namedCurve: "P-521" },
  { name: "Ed25519" },
];

/**
 * Import `pkcs8` under one candidate algorithm and export it back out as
 * `spki`, or `null` if this key is not that algorithm (or the runtime does
 * not support it). A successful import is a strong signal: WebCrypto's
 * `importKey("pkcs8", …)` validates the key material against the algorithm
 * and curve it is told to expect, so a key of the wrong algorithm or the
 * wrong EC curve fails to import rather than importing incorrectly.
 */
async function tryExportSpki(
  pkijs: typeof import("pkijs"),
  pkcs8: ArrayBuffer,
  algorithm: (typeof CROSS_CHECK_ALGORITHMS)[number],
): Promise<Uint8Array | null> {
  try {
    const imported = await pkijs.getCrypto(true).importKey("pkcs8", pkcs8, algorithm, true, [
      "sign",
    ]);
    const spki = await pkijs.getCrypto(true).exportKey("spki", imported);
    return new Uint8Array(spki as ArrayBuffer);
  } catch {
    return null;
  }
}

/** The curve OID inside an `AlgorithmIdentifier`, when it names one — present
 *  on an EC key's `privateKeyAlgorithm` and an EC certificate's
 *  `subjectPublicKeyInfo.algorithm`. `null` for every other algorithm. */
function ecCurveOid(
  asn1js: typeof import("asn1js"),
  algorithm: InstanceType<typeof import("pkijs").AlgorithmIdentifier>,
): string | null {
  const params = algorithm.algorithmParams;
  return params instanceof asn1js.ObjectIdentifier ? params.valueBlock.toString() : null;
}

/**
 * A certificate and key that do not belong together produce a bundle Octavia
 * accepts and a listener that serves a broken handshake. Catching it here is
 * the only place it is cheap.
 *
 * WebCrypto needs the algorithm (and, for EC, the curve) named up front to
 * import a PKCS8 key, so this tries every algorithm this product expects to
 * see — RSA, the three NIST curves, then Ed25519 — and compares the derived
 * public key against the certificate's SPKI byte-for-byte. Only when NONE of
 * those imports succeed (an algorithm this function does not know, or one
 * the runtime does not support) does it fall back to comparing the PKCS8's
 * declared algorithm OID against the certificate's: that cannot prove the
 * pair matches, but it still catches an operator who picked the wrong file
 * outright, across every algorithm. A mismatch is thrown only when a
 * comparison — cryptographic or OID — actually ran and disagreed; every
 * "cannot check" path returns silently rather than guessing.
 *
 * Takes the certificate's `PublicKeyInfo` rather than the whole `Certificate`
 * — that is all this function ever reads from it, and it is also what makes
 * the algorithm-OID fallback branch reachable from a test: no fixture in this
 * environment exercises it end-to-end (see `pkcs12.test.ts` for why), so the
 * test constructs a `PublicKeyInfo`/`PrivateKeyInfo` pair directly instead of
 * a full certificate.
 *
 * Exported for that test only — `buildPkcs12` is still the real entry point.
 */
export async function assertKeyMatchesCertificate(
  pkijs: typeof import("pkijs"),
  asn1js: typeof import("asn1js"),
  certPublicKeyInfo: InstanceType<typeof import("pkijs").PublicKeyInfo>,
  key: InstanceType<typeof import("pkijs").PrivateKeyInfo>,
): Promise<void> {
  const certSpki = new Uint8Array(certPublicKeyInfo.toSchema().toBER(false));
  const pkcs8 = key.toSchema().toBER(false);

  for (const algorithm of CROSS_CHECK_ALGORITHMS) {
    const derivedSpki = await tryExportSpki(pkijs, pkcs8, algorithm);
    if (!derivedSpki) continue; // not this algorithm (or unsupported here) — try the next one
    const same =
      derivedSpki.length === certSpki.length && derivedSpki.every((b, i) => b === certSpki[i]);
    if (!same) throw new Error("The private key does not match the certificate.");
    return; // cryptographically confirmed
  }

  // No algorithm above could even import this key: it is neither RSA nor one
  // of the EC curves we check, or the runtime lacks Ed25519 support. Fall
  // back to comparing declared algorithms, which needs no import at all.
  const keyAlgId = key.privateKeyAlgorithm.algorithmId;
  const certAlgId = certPublicKeyInfo.algorithm.algorithmId;
  if (!keyAlgId || !certAlgId) return; // neither side declares one — nothing left to compare

  if (keyAlgId !== certAlgId) throw new Error("The private key does not match the certificate.");

  const keyCurve = ecCurveOid(asn1js, key.privateKeyAlgorithm);
  const certCurve = ecCurveOid(asn1js, certPublicKeyInfo.algorithm);
  if (keyCurve && certCurve && keyCurve !== certCurve) {
    throw new Error("The private key does not match the certificate.");
  }

  // Same algorithm (and, for EC, the same curve): as far as this function can
  // tell without importing the key, they could belong together. Octavia is
  // the final judge for whatever is left unverified here.
}

export async function parsePkcs12(bytes: Uint8Array): Promise<Pkcs12Contents> {
  const pkijs = await import("pkijs");

  let pfx: InstanceType<typeof pkijs.PFX>;
  try {
    pfx = pkijs.PFX.fromBER(derBuffer(bytes));
    // `password` is mandatory on the call even with `checkIntegrity: false` —
    // pkijs requires the field to be present, it just never reads it when
    // integrity checking is off. Octavia never sets a password, so an empty
    // one is the only value that is ever correct here.
    await pfx.parseInternalValues({ checkIntegrity: false, password: new ArrayBuffer(0) });
  } catch {
    throw new Error("This file is not a readable PKCS#12 bundle.");
  }

  const contents = pfx.parsedValue?.authenticatedSafe;
  if (!contents) throw new Error("This file is not a readable PKCS#12 bundle.");

  // `contents.safeContents` is still the raw, un-decoded `ContentInfo[]` here
  // -- each entry's `contentType` says whether it is encrypted, without
  // decoding anything. That only decides WHICH password to try, never
  // whether to give up: `openssl pkcs12 -export -passout pass:` -- the exact
  // command this product's own import dialog prints -- encrypts the
  // certificates' SafeContents with an EMPTY password by default, and
  // Octavia's `load_pkcs12(data, None)` opens exactly that. Rejecting every
  // encrypted entry outright, without trying the empty password Octavia
  // itself would use, would refuse the standard, default output of our own
  // documented command. An entry is "password-protected" in the sense that
  // matters only once an empty-password attempt on it has actually failed.
  const safeContentsParams = contents.safeContents.map((contentInfo) =>
    contentInfo.contentType === OID_CONTENT_DATA ? {} : { password: new ArrayBuffer(0) },
  );
  try {
    await contents.parseInternalValues({ safeContents: safeContentsParams });
  } catch {
    throw new Pkcs12PasswordProtectedError();
  }

  const leafFacts: CertificateFacts[] = [];
  const otherFacts: CertificateFacts[] = [];
  for (const sc of contents.parsedValue?.safeContents ?? []) {
    for (const bag of sc.value.safeBags) {
      if (bag.bagId === OID_SHROUDED_KEY_BAG) {
        // The standard `openssl pkcs12 -export` output shrouds the key bag
        // individually even when its SafeContents entry is unencrypted (the
        // certificates and the key are commonly split across two entries) --
        // so this needs its OWN empty-password attempt, independent of the
        // check above, or a key that genuinely needs a real password would
        // slip through as if the bundle were fully usable.
        try {
          await bag.bagValue.parseInternalValues({ password: new ArrayBuffer(0) });
        } catch {
          throw new Pkcs12PasswordProtectedError();
        }
        continue;
      }
      if (bag.bagId !== OID_CERT_BAG) continue;
      const der = new Uint8Array(
        (bag.bagValue as InstanceType<typeof pkijs.CertBag>).parsedValue!.toSchema().toBER(false),
      );
      const facts = await parseDerCertificate(der);
      const identity = (bag.bagAttributes ?? []).some(
        (a: InstanceType<typeof pkijs.Attribute>) => a.type === OID_LOCAL_KEY_ID,
      );
      (identity ? leafFacts : otherFacts).push(facts);
    }
  }

  const leaf = leafFacts[0] ?? otherFacts.shift();
  if (!leaf) throw new Error("This bundle holds no certificate.");
  return { leaf, intermediates: [...leafFacts.slice(1), ...otherFacts] };
}
