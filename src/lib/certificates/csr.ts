/**
 * csr.ts — generate a private key and its certificate signing request IN THE
 * BROWSER, and read the public facts back out of a stored CSR.
 *
 * The private key never leaves this module unwrapped — `generateCsr` returns it
 * once, as PEM, for its ONE caller (`use-certificate-csr.ts`) to store
 * immediately and never render. Nothing here reads a key back out of storage;
 * there is no such function, on purpose.
 *
 * `@peculiar/x509` does the ASN.1 work, reached through `await import()` so it
 * stays out of the main bundle — the same `loadX509` shape `pem.ts` already
 * uses, including the `reflect-metadata` polyfill `tsyringe` needs at import
 * time (see that file's header for why). `crypto.subtle` (WebCrypto) generates
 * the key pair directly; `@peculiar/x509` only assembles and signs the CSR
 * structure around it.
 *
 * KEY EXPORT: PKCS8 is the only private-key PEM shape this product ever
 * writes (`private-key.ts` converts PKCS1/SEC1 INTO it on the read side; this
 * is the one place that produces it natively), so there is nothing to convert
 * here — `crypto.subtle.exportKey("pkcs8", ...)` is wrapped straight into PEM.
 *
 * `parseCsrFacts` is the read side: reconstructing a pending row's common name
 * and SANs from the CSR secret alone, after a page reload, when the values
 * that were on the form are long gone. It reads the SAME two facts a CSR ever
 * carries — the subject's CN and the `subjectAltName` extension request — and
 * nothing else; a CSR carries no issuer, no validity window and no key
 * material a certificate does.
 *
 * `generateSelfSigned` is `generateCsr`'s sibling for the other exit of the
 * same dialog: a key pair generated the same way, wrapped in a certificate that
 * signs itself instead of a request for someone else to sign. Its private key
 * carries the same guarantee `generateCsr`'s does — returned once, to its one
 * caller, never rendered, logged, copied or downloaded by anything in this
 * module. Validity is fixed at one year (nothing here renews anything, so a
 * public-CA-style short lifetime would just mean manual rotations); there is
 * deliberately no parameter for it.
 */

export type CsrKeyType = "rsa2048" | "rsa4096" | "ec256";

export interface GeneratedCsr {
  /** PKCS8 PEM. Returned once; the caller stores it and never displays it. */
  privateKeyPem: string;
  /** PKCS10 PEM — public material, safe to display and copy. */
  csrPem: string;
}

export interface CsrFacts {
  commonName: string;
  subjectAltNames: string[];
}

export interface GeneratedSelfSigned {
  /** PKCS8 PEM. Returned once; the caller stores it and never displays it. */
  privateKeyPem: string;
  /** PEM certificate — public material, safe to display and copy. */
  certificatePem: string;
}

/** One year, exactly. `notAfter` is computed from `notBefore` rather than
 *  "now" a second time, so the two can never drift apart by the few
 *  milliseconds `createSelfSigned` takes to run. */
const VALIDITY_YEARS = 1;

type X509Module = typeof import("@peculiar/x509");

/** Same two-step dynamic load `pem.ts` uses — the `tsyringe` decorator
 *  metadata polyfill first, then the library itself. */
async function loadX509(): Promise<X509Module> {
  await import("reflect-metadata");
  return import("@peculiar/x509");
}

/** `Pkcs10CertificateRequestGenerator.create`'s `keys` param wants a
 *  `CryptoKeyPair` generated with a matching `signingAlgorithm` — this is the
 *  one table that keeps `KEY_TYPES` (the dialog's own option list) and the
 *  bytes actually produced from disagreeing. */
function keyGenAlgorithm(keyType: CsrKeyType): RsaHashedKeyGenParams | EcKeyGenParams {
  switch (keyType) {
    case "rsa4096":
      return {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 4096,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      };
    case "ec256":
      return { name: "ECDSA", namedCurve: "P-256" };
    case "rsa2048":
    default:
      return {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      };
  }
}

function signingAlgorithm(keyType: CsrKeyType): EcdsaParams | RsaHashedImportParams {
  return keyType === "ec256"
    ? { name: "ECDSA", hash: "SHA-256" }
    : { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
}

/** Base64, wrapped at 64 columns, inside the given PEM tag — the one encode
 *  direction `pem.ts` does not need (it only ever decodes). */
function derToPem(der: ArrayBuffer, tag: string): string {
  const bytes = new Uint8Array(der);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g) ?? [b64];
  return `-----BEGIN ${tag}-----\n${lines.join("\n")}\n-----END ${tag}-----`;
}

/**
 * Generate a private key and its CSR together, so the two can never disagree
 * about the algorithm. `commonName` is trusted trimmed and non-empty (the
 * dialog's own submit gate); `sans` is a list of already-split, already-
 * trimmed hostnames — an empty list omits the `subjectAltName` extension
 * request entirely rather than sending an empty one.
 */
export async function generateCsr(input: {
  keyType: CsrKeyType;
  commonName: string;
  sans: string[];
}): Promise<GeneratedCsr> {
  const x509 = await loadX509();
  const keys = (await crypto.subtle.generateKey(keyGenAlgorithm(input.keyType), true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;

  const extensions = input.sans.length
    ? [new x509.SubjectAlternativeNameExtension(input.sans.map((d) => ({ type: "dns", value: d })), false)]
    : [];

  const csr = await x509.Pkcs10CertificateRequestGenerator.create({
    name: `CN=${input.commonName}`,
    keys,
    extensions,
    signingAlgorithm: signingAlgorithm(input.keyType),
  });

  const pkcs8 = await crypto.subtle.exportKey("pkcs8", keys.privateKey);
  return {
    privateKeyPem: derToPem(pkcs8, "PRIVATE KEY"),
    csrPem: csr.toString(),
  };
}

const OID_SUBJECT_ALT_NAME = "2.5.29.17";

/**
 * The two public facts a stored CSR still carries after everything else
 * (the form's own state) is gone: its subject common name and its requested
 * SANs. Thrown errors are not mapped to operator copy here — nothing in this
 * product re-parses a CSR it did not just render successfully as a `pending`
 * row's `csrPem`, so a throw here would be a data-integrity bug, not an
 * operator mistake.
 */
export async function parseCsrFacts(csrPem: string): Promise<CsrFacts> {
  const x509 = await loadX509();
  const csr = new x509.Pkcs10CertificateRequest(csrPem);
  const commonName = csr.subjectName.getField("CN")[0] ?? "";
  const ext = csr.getExtension(OID_SUBJECT_ALT_NAME);
  const subjectAltNames = ext
    ? new x509.SubjectAlternativeNameExtension(ext.rawData).names.items.map((n) => n.value)
    : [];
  return { commonName, subjectAltNames };
}

/**
 * Generate a private key and a certificate that signs itself around it — the
 * self-signed exit of the same dialog `generateCsr` serves. `commonName` is
 * trusted trimmed and non-empty (the dialog's own submit gate, shared with
 * `generateCsr`); `sans` is already-split, already-trimmed hostnames.
 *
 * The common name is ALWAYS folded into the SAN list (deduplicated, common
 * name first) even when the caller passed no SANs at all: a certificate
 * whose only identity is its subject CN, with no `subjectAltName` extension,
 * is rejected outright by every current browser (Chrome dropped CN-only
 * matching in 2017). Skipping this would produce a file that builds and
 * imports cleanly here and only fails once a browser opens a TLS connection
 * to it — exactly the failure shape this product cannot afford, because
 * nothing along the way would have complained.
 *
 * `serialNumber` is left unset on purpose: `createSelfSigned`'s own default
 * (see the library source) draws 16 random bytes when none is given, which
 * is a better serial than anything worth hand-rolling here.
 */
export async function generateSelfSigned(input: {
  keyType: CsrKeyType;
  commonName: string;
  sans: string[];
}): Promise<GeneratedSelfSigned> {
  const x509 = await loadX509();
  const keys = (await crypto.subtle.generateKey(keyGenAlgorithm(input.keyType), true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;

  const sanNames = [input.commonName, ...input.sans.filter((san) => san !== input.commonName)];

  const notBefore = new Date();
  const notAfter = new Date(notBefore);
  notAfter.setFullYear(notAfter.getFullYear() + VALIDITY_YEARS);

  const certificate = await x509.X509CertificateGenerator.createSelfSigned({
    name: `CN=${input.commonName}`,
    keys,
    notBefore,
    notAfter,
    extensions: [
      // Not a CA, no intermediates below it — the reason this feature is not
      // offered to the `ca` role at all.
      new x509.BasicConstraintsExtension(false, undefined, true),
      // `keyEncipherment` is what an RSA server key does in the older TLS
      // handshakes that encrypt a premaster secret TO it. An ECDSA key cannot
      // encipher anything — it signs, and the session key comes from a separate
      // ECDHE exchange — so asserting it there states a capability the key does
      // not have. Harmless in every browser, but this console is the issuer of
      // these certificates, and an issuer that writes untrue extensions is
      // the sort of thing that is discovered years later by a strict validator.
      new x509.KeyUsagesExtension(
        input.keyType === "ec256"
          ? x509.KeyUsageFlags.digitalSignature
          : x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.keyEncipherment,
        true,
      ),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth], false),
      new x509.SubjectAlternativeNameExtension(
        sanNames.map((d) => ({ type: "dns", value: d })),
        false,
      ),
    ],
  });

  const pkcs8 = await crypto.subtle.exportKey("pkcs8", keys.privateKey);
  return {
    privateKeyPem: derToPem(pkcs8, "PRIVATE KEY"),
    certificatePem: certificate.toString(),
  };
}
