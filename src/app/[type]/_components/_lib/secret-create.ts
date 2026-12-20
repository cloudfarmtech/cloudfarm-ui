/**
 * secret-create.ts — the pure form logic behind `CreateSecretDialog`
 * (Barbican `POST /v1/secrets`).
 *
 * Validation, the local→UTC expiration conversion and the request body all
 * live here: side-effect-free and Node-import-safe, so vitest can pin every
 * branch without a browser or a backend. The dialog imports these and must not
 * repeat any of the logic inline.
 *
 * It carries more weight than a normal validator, for one reason: NOTHING
 * downstream re-checks most of what it decides. `algorithm`, `bit_length` and
 * `mode` are stored by Barbican exactly as sent, with no enum and no
 * cross-field rule — impossible descriptions such as `des` at `gcm` all store.
 * A triple that describes no cipher that exists is caught here or never.
 *
 * Three Barbican facts drive the rules below, all source-read:
 *
 *  - `payload_content_type` is REQUIRED whenever a payload is sent, and only
 *    two pairs are legal (`text/plain` with no encoding; `octet-stream` with
 *    `base64`). Exposing the MIME fields would only let an operator assemble
 *    an illegal pair, so this product derives them. Text is the one shape
 *    offered, which covers every realistic case here — PEM certificates,
 *    private keys, passphrases and tokens are all text.
 *  - Barbican NEVER checks the payload against `secret_type`. A certificate
 *    stored as `passphrase` is a 201. The type is a label, so the mismatch
 *    check in `payloadShapeWarning` is ours, it is advisory, and it never
 *    blocks submit — the service would accept what it warns about.
 *  - An omitted key and an empty string differ: `""` survives validation as
 *    `""` rather than becoming `null`. Every blank optional field must be
 *    OMITTED from the body, never blanked.
 */

import {
  astralCharError,
  maxLengthError,
  numberRangeError,
} from "@/lib/validation/field-rules";

import type { BarbicanSecretCreateBody } from "@/lib/openstack/barbican";

/* -------------------------------- constants ------------------------------- */

/**
 * Barbican's six `secret_type` values, in the order the picker offers them:
 * the two an operator reaches for most first (a listener's certificate and its
 * private key), then the rest, then Barbican's own default last. Labels are NOT duplicated
 * here — `SECRET_TYPE_LABEL` in `key-manager-cells.tsx` is their one home, and the list column
 * and this picker must read the same words.
 */
export const SECRET_TYPE_VALUES = [
  "certificate",
  "private",
  "public",
  "passphrase",
  "symmetric",
  "opaque",
] as const;

export type SecretTypeValue = (typeof SECRET_TYPE_VALUES)[number];

/** Barbican's own default, and this form's. */
export const DEFAULT_SECRET_TYPE: SecretTypeValue = "opaque";

/** `max_allowed_secret_in_bytes`. Measured on the payload AS RECEIVED, so for
 *  the text shape this is a plain UTF-8 byte count of what we send. It is a
 *  Barbican `[DEFAULT]` option (upstream default 20000; upstream source, not
 *  observed) that no API exposes, so this constant is the one place the Payload
 *  hint and the validator both read it from. */
export const PAYLOAD_MAX_BYTES = 20_000;

/** `maxLength` on `name`, `algorithm` and `mode` alike. */
export const SECRET_STRING_MAX = 255;

/** The one clause every secret and certificate Name field shows past `SECRET_STRING_MAX`. */
export function secretNameLengthError(name: string): string | undefined {
  return maxLengthError(name, SECRET_STRING_MAX, "Name");
}

/** `bit_length` is an integer bounded by MySQL's SMALLINT, not by cryptography
 *  — 0 and negatives are rejected by the schema, and so is anything above. */
export const BIT_LENGTH_MIN = 1;
export const BIT_LENGTH_MAX = 32_767;

/* ------------------------- the descriptive vocabulary ---------------------- */
/*
 * Algorithm, bit length and mode are pickers rather than free text, following
 * skyline-console's Secret create form, which offers all three as selects.
 *
 * BARBICAN ENFORCES NONE OF IT. The secret schema types `algorithm` and `mode`
 * as plain strings with NO enum and `bit_length` as an integer in [1, 32767];
 * the values are assembled into a KeySpec that only picks a store plugin, and
 * the default plugin's `store_secret_supports()` returns True unconditionally.
 * Even the ORDER path — which this console does not surface — checks only that
 * `algorithm` is present and that `bit_length` is a multiple of 8. So these
 * lists are a product decision about consistency, not a contract: they keep
 * one project from accumulating "aes", "AES" and "aes-256" across three
 * secrets, which the list's Algorithm filter facet would then split three ways.
 *
 * The cost, accepted knowingly: a value outside the list cannot be entered
 * here. Barbican's own vocabulary dates from 2014 and names no EdDSA, so an
 * Ed25519 key can be labelled `ec` or left blank, but not spelled out. The
 * fields are descriptive only and every list column renders whatever the API
 * returns, so a secret created elsewhere with an exotic label still displays
 * correctly.
 *
 * VALUES COME FROM BARBICAN, LABELS FROM THE PRODUCT. skyline-console offers
 * `3des`, which is not a Barbican constant — the class spells triple-DES
 * `desede` (`barbican/plugin/interface/secret_store.py`, `class KeyAlgorithm`).
 * Since nothing validates it, their spelling is not an error that surfaces;
 * it is simply a different word for the same thing, and the official one wins.
 */

export interface SecretOption {
  value: string;
  label: string;
}

/** `KeyAlgorithm.SYMMETRIC_ALGORITHMS`, in the source's own order. */
export const SYMMETRIC_ALGORITHMS: SecretOption[] = [
  { value: "aes", label: "AES" },
  { value: "des", label: "DES" },
  { value: "desede", label: "3DES" },
  { value: "hmacsha1", label: "HMAC-SHA1" },
  { value: "hmacsha256", label: "HMAC-SHA256" },
  { value: "hmacsha384", label: "HMAC-SHA384" },
  { value: "hmacsha512", label: "HMAC-SHA512" },
];

/** `KeyAlgorithm.ASYMMETRIC_ALGORITHMS`, same order. */
export const ASYMMETRIC_ALGORITHMS: SecretOption[] = [
  { value: "rsa", label: "RSA" },
  { value: "dsa", label: "DSA" },
  { value: "ec", label: "EC" },
  { value: "diffie_hellman", label: "Diffie-Hellman" },
];

/**
 * Bit lengths worth offering per algorithm.
 *
 * Barbican has no list at all — this is the conventional set for each
 * algorithm, so the picker does not offer 128 next to RSA or 4096 next to AES.
 * `ec` includes 521 (P-521) deliberately: it is not a multiple of 8, so
 * Barbican's ORDER validator would reject it, but the secret route accepts any
 * integer in range and P-521 keys are real.
 *
 * THE HMAC ROWS SPAN A RANGE rather than offering only the digest length, which
 * would read as though it were the only legal key size. It is not: RFC 2104
 * admits an HMAC key of ANY length, and SP 800-107 recommends at least the
 * digest length L, while a key longer than the block size B buys nothing
 * because HMAC hashes it back down to L first. So each row runs from L to B, the
 * interval where the choice is real, and nothing outside it is worth offering.
 *
 * That matters because this field DESCRIBES the material the operator pasted,
 * which this console cannot inspect. A 512-bit HMAC-SHA256 key is ordinary and
 * recommended; a single-value list could only have labelled it 256 — a false
 * statement, permanently, on the one resource here with no edit of any kind.
 *
 * NO LIST MAY HOLD EXACTLY ONE VALUE. `FormDialog`'s field contract forbids a
 * one-option select (such a field is `locked` instead), and one entry here is
 * the only way to produce one. `secret-create.test.ts` asserts the invariant across every
 * reachable algorithm/mode pair, so a future single-value row fails there rather than shipping
 * as a select with nothing to select.
 */
const BIT_LENGTHS: Record<string, number[]> = {
  aes: [128, 192, 256],
  des: [56, 64],
  desede: [112, 168, 192],
  // L → B: SHA-1 and SHA-256 both block at 512, SHA-384 and SHA-512 at 1024.
  hmacsha1: [160, 256, 512],
  hmacsha256: [256, 384, 512],
  hmacsha384: [384, 512, 1024],
  hmacsha512: [512, 1024],
  rsa: [2048, 3072, 4096],
  dsa: [1024, 2048, 3072],
  ec: [256, 384, 521],
  diffie_hellman: [2048, 3072, 4096],
};

/** Every length any algorithm offers, ascending — what the picker shows before
 *  an algorithm narrows it. */
const ALL_BIT_LENGTHS = Array.from(new Set(Object.values(BIT_LENGTHS).flat())).sort(
  (a, b) => a - b,
);

/**
 * The lengths to offer for `algorithm` under `mode`, or the union when no
 * algorithm is chosen.
 *
 * The mode narrows INDEPENDENTLY of the algorithm, and that is the point. XTS
 * is defined only over AES, so `xts` cuts the list to the AES key sizes XTS
 * allows even while the algorithm is still blank — which is what stops
 * `bit_length: 56` (a DES length) from pairing with `mode: xts` in a form that
 * names no algorithm at all. Every other narrowing needs an algorithm to answer
 * against; this one does not. See `XTS_BIT_LENGTHS`.
 */
export function bitLengthOptionsFor(algorithm: string, mode = ""): number[] {
  const lengths = BIT_LENGTHS[algorithm] ?? ALL_BIT_LENGTHS;
  return mode === "xts" ? lengths.filter((bits) => XTS_BIT_LENGTHS.includes(bits)) : lengths;
}

/** Every algorithm option, for looking a value back up to its label — the
 *  Bit-length-cleared hint needs to name the algorithm that did it. */
const ALL_ALGORITHMS: SecretOption[] = [...SYMMETRIC_ALGORITHMS, ...ASYMMETRIC_ALGORITHMS];

function algorithmLabel(algorithm: string): string | undefined {
  return ALL_ALGORITHMS.find((o) => o.value === algorithm)?.label;
}

function modeLabel(mode: string): string | undefined {
  return MODE_OPTIONS.find((o) => o.value === mode)?.label;
}

/**
 * Block-cipher modes.
 *
 * Barbican names none — its own `KeySpec` carries the comment "is 'mode'
 * required?" beside this field, and no plugin reads it — so this list is the
 * product's. ECB is deliberately absent: it is a label field, and listing a
 * mode that leaks plaintext structure would read as an endorsement in a
 * console whose whole subject is key material.
 */
export const MODE_OPTIONS: SecretOption[] = [
  { value: "cbc", label: "CBC" },
  { value: "ctr", label: "CTR" },
  { value: "gcm", label: "GCM" },
  { value: "cfb", label: "CFB" },
  { value: "ofb", label: "OFB" },
  { value: "xts", label: "XTS" },
];

/**
 * Does a mode mean anything for this algorithm?
 *
 * A mode belongs to a symmetric BLOCK cipher. RSA, DSA, EC and Diffie-Hellman
 * have none, and neither does an HMAC. The field is hidden rather than
 * disabled for those — the same call every inapplicable field in a
 * `FormDialog` makes. With no algorithm chosen the question is unanswerable,
 * so the field stays.
 */
export function modeApplies(algorithm: string): boolean {
  if (algorithm === "") return true;
  return algorithm === "aes" || algorithm === "des" || algorithm === "desede";
}

/* ------------------------- what cannot go together ------------------------ */
/*
 * BARBICAN ENFORCES NONE OF THIS EITHER: a `POST /v1/secrets` carrying an
 * impossible description — `des` at `gcm`, `aes`/192/`xts`, or `banana` at bit
 * length 3 with mode `pineapple` — answers 201. The only rejections are the
 * integer bounds already in `BIT_LENGTH_MIN`/`BIT_LENGTH_MAX`. So a triple that
 * describes no cipher that exists is OURS to prevent; nothing downstream will.
 *
 * These fields are descriptive, so the cost of a wrong triple is not a failed
 * write — it is a secret labelled as something that cannot exist, permanently,
 * in a console with no edit for secrets of any kind.
 *
 * The rules are narrowings: an incompatible pair is made UNREACHABLE in the
 * pickers, the way an algorithm already narrows `BIT_LENGTHS`, rather than
 * warned about the way `payloadShapeWarning` does.
 */

/** Modes that assume a 128-bit block: GCM (NIST SP 800-38D) and XTS (SP
 *  800-38E) are both defined for 128-bit block ciphers only. */
const NEEDS_128_BIT_BLOCK = new Set(["gcm", "xts"]);

/** The 64-bit block ciphers in `SYMMETRIC_ALGORITHMS`. DES and triple-DES both
 *  operate on 64-bit blocks, so neither can carry a mode above. */
const BLOCK_64_ALGORITHMS = new Set(["des", "desede"]);

/**
 * The AES key sizes XTS is standardised for.
 *
 * XTS-AES exists as XTS-AES-128 and XTS-AES-256 and nothing else — AES-192 is
 * not among them. `bit_length` is read here as the AES KEY SIZE rather than as
 * the combined key material XTS derives from it: that is how the field reads
 * under every other mode, so one reading serves the whole form and the AES
 * length list needs no mode-dependent extra value.
 */
const XTS_BIT_LENGTHS = [128, 256];

/**
 * The modes worth offering for `algorithm`.
 *
 * Only the block size narrows the list, so AES keeps all six and the 64-bit
 * ciphers lose GCM and XTS. With no algorithm chosen the question is
 * unanswerable — same call `modeApplies` already makes — so the full list
 * stands and the narrowing falls to `bitLengthOptionsFor`, which can still
 * answer it from the mode alone.
 */
export function modeOptionsFor(algorithm: string): SecretOption[] {
  if (!BLOCK_64_ALGORITHMS.has(algorithm)) return MODE_OPTIONS;
  return MODE_OPTIONS.filter((o) => !NEEDS_128_BIT_BLOCK.has(o.value));
}

/**
 * How far ahead an expiration must be set.
 *
 * Barbican requires `expiration > utcnow` at the moment IT parses the request,
 * not at the moment the operator picked it. A time chosen inside the current
 * minute would be legal on screen and a 400 by the time it lands, and the
 * fault ("'expiration' is before current time") would read as nonsense next to
 * the value still visible in the field. One minute of headroom removes the
 * race, and the field error says exactly that.
 */
const EXPIRATION_MIN_LEAD_MS = 60_000;

/** The one content type this form produces. See the file header. */
const TEXT_CONTENT_TYPE = "text/plain";

/* --------------------------------- form ---------------------------------- */

export interface SecretCreateForm {
  name: string;
  /** The secret material, as typed or pasted. Text only. */
  payload: string;
  secretType: string;
  /** A `datetime-local` value ("2026-12-31T23:59") — LOCAL wall clock, or ""
   *  for a secret that never expires. */
  expiration: string;
  algorithm: string;
  /** Kept as the raw input string: "" (absent) and "abc" (not a number) are
   *  distinct states the number input can hold, and both must be nameable. */
  bitLength: string;
  mode: string;
  /**
   * The label of whatever just discarded a Bit length the operator had already
   * set — an algorithm (`"RSA"`) or a mode (`"XTS"`) — or `null`. Bit length
   * cannot be hidden the way Mode can, it is always relevant, so a change that
   * invalidates it has nowhere to put the loss but clear it, and that loss gets
   * a plain hint on the field: "Cleared: not valid for RSA." Merely narrowing
   * the option list is silent; only discarding a value the operator set is
   * worth a line.
   *
   * Set by `applyAlgorithmChange` and `applyModeChange`, cleared the moment the
   * operator picks a bit length or the dialog resets on open. Never read by
   * `buildSecretCreateBody` — it exists only to drive one field's hint.
   */
  bitLengthClearedBy: string | null;
  /**
   * The same fact for Mode: switching AES→DES with GCM chosen clears the mode,
   * and that loss is announced just as the bit length's is, so the two losses
   * of one kind in one field group behave alike.
   *
   * Only ever set when Mode is still ON SCREEN afterwards. Switching to RSA
   * drops the field entirely (`modeApplies`), and a hint on a field nobody can
   * see is not a hint — that case stays `null` deliberately.
   */
  modeClearedBy: string | null;
}

export function emptySecretCreateForm(): SecretCreateForm {
  return {
    name: "",
    payload: "",
    secretType: DEFAULT_SECRET_TYPE,
    expiration: "",
    algorithm: "",
    bitLength: "",
    mode: "",
    bitLengthClearedBy: null,
    modeClearedBy: null,
  };
}

/**
 * The form after an algorithm change, with anything the new algorithm cannot
 * carry cleared.
 *
 * Both dependants are real bugs if left alone. A bit length the new algorithm
 * does not offer leaves a native select rendering BLANK while the state still
 * holds the old number — the form would then post a value the operator can no
 * longer see. A mode kept across a switch to RSA would label an asymmetric key
 * with a block-cipher mode, in a field whose whole purpose is to describe the
 * material accurately.
 *
 * The mode falls to TWO tests. It goes when the new algorithm has no modes at
 * all (RSA, EC, an HMAC) and also when the new algorithm simply does not offer
 * THIS mode — the AES→DES switch must not carry GCM or XTS onto a 64-bit block
 * cipher.
 *
 * ORDER MATTERS BELOW: the mode is settled first because it narrows the bit
 * lengths in turn (`xts`), so resolving the length against the OLD mode would
 * clear a value the settled form goes on to allow.
 *
 * The two cleared-by labels are set ONLY on the transition that actually
 * discards a value — a bit length that was already blank, or one the new
 * algorithm still offers, leaves it `null`. A further switch that discards
 * nothing new also resets it to `null`, even if bit length is still blank
 * from an earlier switch: the hint is a plain fact about the last transition,
 * not a sticky flag, so a second switch that changes nothing must not go on
 * naming the first algorithm.
 */
export function applyAlgorithmChange(
  form: SecretCreateForm,
  algorithm: string,
): SecretCreateForm {
  const keepsMode =
    form.mode === "" ||
    (modeApplies(algorithm) && modeOptionsFor(algorithm).some((o) => o.value === form.mode));
  const mode = keepsMode ? form.mode : "";

  const lengths = bitLengthOptionsFor(algorithm, mode);
  const hadBitLength = form.bitLength !== "";
  const keepsBitLength = !hadBitLength || lengths.includes(Number(form.bitLength));

  return {
    ...form,
    algorithm,
    bitLength: keepsBitLength ? form.bitLength : "",
    bitLengthClearedBy:
      hadBitLength && !keepsBitLength ? (algorithmLabel(algorithm) ?? null) : null,
    mode,
    // Announced only while Mode survives on screen — see `modeClearedBy`.
    modeClearedBy:
      !keepsMode && modeApplies(algorithm) ? (algorithmLabel(algorithm) ?? null) : null,
  };
}

/**
 * The form after a mode change, with a bit length the new mode cannot carry
 * cleared.
 *
 * The mirror of `applyAlgorithmChange`. Compatibility is a property of the
 * TRIPLE, so it can be broken from either end: with AES fixed, picking XTS and
 * then 192 must be refused too, so the mode fans out to its dependants as well
 * as the algorithm.
 *
 * `modeClearedBy` resets here unconditionally: the operator has just set the
 * mode themselves, so a note that something previously cleared it describes
 * nothing on screen any more.
 */
export function applyModeChange(form: SecretCreateForm, mode: string): SecretCreateForm {
  const lengths = bitLengthOptionsFor(form.algorithm, mode);
  const hadBitLength = form.bitLength !== "";
  const keepsBitLength = !hadBitLength || lengths.includes(Number(form.bitLength));
  return {
    ...form,
    mode,
    bitLength: keepsBitLength ? form.bitLength : "",
    bitLengthClearedBy: hadBitLength && !keepsBitLength ? (modeLabel(mode) ?? null) : null,
    modeClearedBy: null,
  };
}

/* ------------------------------- validation ------------------------------- */

export interface SecretCreateValidation {
  nameBad: boolean;
  nameReason: string;
  payloadBad: boolean;
  payloadReason: string;
  expirationBad: boolean;
  expirationReason: string;
  bitLengthBad: boolean;
  bitLengthReason: string;
  algorithmBad: boolean;
  modeBad: boolean;
  modeReason: string;
  formInvalid: boolean;
  /** Hover copy for the disabled submit. "" when nothing blocks it. */
  ctaReason: string;
}

/**
 * The mode's contradiction with the algorithm, or "".
 *
 * UNREACHABLE THROUGH THE PICKERS, and that is the intent: `modeOptionsFor`
 * removes these before they can be chosen. It lives here because the validator
 * is the contract and the pickers are only the control — a seeded form, a
 * restored draft or a future free-text field must be stopped by a message
 * rather than reach Barbican, which stores every one of them (see
 * `NEEDS_128_BIT_BLOCK`). Same reasoning as the length caps just below.
 */
function modeFault(algorithm: string, mode: string): string {
  if (mode === "" || algorithm === "") return "";
  // JUDGE ONLY OUR OWN VOCABULARY. Neither field is enum-checked by Barbican,
  // and this validator has a standing rule against inventing an enum it does
  // not have: a value from outside these lists stores as a 201 there, so
  // `banana` is not "not a block cipher" — it is a word we know nothing about,
  // and refusing it would be a client rule stricter than the service.
  const label = modeLabel(mode);
  if (label === undefined || algorithmLabel(algorithm) === undefined) return "";
  if (!modeApplies(algorithm)) return `${label} applies only to a block cipher`;
  if (BLOCK_64_ALGORITHMS.has(algorithm) && NEEDS_128_BIT_BLOCK.has(mode))
    return `${label} needs a 128-bit block cipher`;
  return "";
}

/** The bit length's contradiction with the mode, or "". Unreachable through the
 *  pickers for the same reason, via `bitLengthOptionsFor`. */
function bitLengthModeFault(bitLength: string, mode: string): string {
  if (bitLength.trim() === "" || mode !== "xts") return "";
  return XTS_BIT_LENGTHS.includes(Number(bitLength))
    ? ""
    : `XTS needs a ${XTS_BIT_LENGTHS.join("- or ")}-bit key`;
}

/** UTF-8 length, which is what Barbican measures — `String.length` counts
 *  UTF-16 code units and would under-count every non-ASCII payload. */
export function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * Every rule Barbican enforces server-side, checked before submit so the
 * operator is stopped by a field error rather than by a 400 they cannot act
 * on. `now` is injectable so the expiration branches are deterministic.
 */
export function validateSecretCreate(
  form: SecretCreateForm,
  now: Date = new Date(),
): SecretCreateValidation {
  // Length AND character class, both from the shared rules. The astral guard is not theoretical
  // here: an emoji-carrying write can answer 500 where the name column is utf8mb3 (see
  // `astralCharError` in `src/lib/validation/field-rules.ts`). Cyrillic and CJK names are
  // accepted — this is not a charset allow-list.
  const nameReason =
    secretNameLengthError(form.name) ??
    astralCharError(form.name, "Name") ??
    "";
  const nameBad = !!nameReason;

  // The payload is optional to BARBICAN and required by this product: a
  // payload-less secret reads ACTIVE, is indistinguishable in the list, and
  // this console has no way to complete it later. See `barbican.ts`.
  const payload = form.payload.trim();
  const bytes = utf8Bytes(payload);
  const payloadEmpty = payload === "";
  const payloadTooBig = bytes > PAYLOAD_MAX_BYTES;
  const payloadBad = payloadEmpty || payloadTooBig;
  const payloadReason = payloadTooBig
    ? `This is ${bytes.toLocaleString()} bytes — the limit is ${PAYLOAD_MAX_BYTES.toLocaleString()}`
    : "";

  const expirationRaw = form.expiration.trim();
  let expirationBad = false;
  let expirationReason = "";
  if (expirationRaw !== "") {
    const at = new Date(expirationRaw);
    if (Number.isNaN(at.getTime())) {
      expirationBad = true;
      expirationReason = "Enter a valid date and time";
    } else if (at.getTime() - now.getTime() < EXPIRATION_MIN_LEAD_MS) {
      expirationBad = true;
      expirationReason = "Choose a time at least a minute from now";
    }
  }

  // The shared whole-number + range rule, so a fraction and an out-of-range
  // value are refused with the product's one grammar rather than this file's.
  const bitLengthReason =
    numberRangeError(
      form.bitLength,
      { min: BIT_LENGTH_MIN, max: BIT_LENGTH_MAX, integer: true },
      "Bit length",
    ) ?? bitLengthModeFault(form.bitLength, form.mode);
  const bitLengthBad = !!bitLengthReason;

  // Both are pickers, so neither can exceed the cap through the UI. The checks
  // stay because the validator is the contract, not the control: a future
  // free-text or seeded value must still be stopped here rather than by a 400.
  const algorithmBad = form.algorithm.trim().length > SECRET_STRING_MAX;
  const modeReason =
    maxLengthError(form.mode, SECRET_STRING_MAX, "Mode") ?? modeFault(form.algorithm, form.mode);
  const modeBad = !!modeReason;

  const formInvalid =
    nameBad ||
    payloadBad ||
    expirationBad ||
    bitLengthBad ||
    algorithmBad ||
    modeBad;

  const ctaReason = payloadEmpty
    ? "Enter the secret to store"
    : formInvalid
      ? "Fix the highlighted fields"
      : "";

  return {
    nameBad,
    nameReason,
    payloadBad,
    payloadReason,
    expirationBad,
    expirationReason,
    bitLengthBad,
    bitLengthReason,
    algorithmBad,
    modeBad,
    modeReason,
    formInvalid,
    ctaReason,
  };
}

/* ----------------------------- shape courtesy ----------------------------- */

const PEM_CERTIFICATE = /-----BEGIN CERTIFICATE-----/;
const PEM_PRIVATE_KEY = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/;
const PEM_PUBLIC_KEY = /-----BEGIN (?:[A-Z0-9 ]+ )?PUBLIC KEY-----/;

/**
 * An ADVISORY mismatch between the pasted material and the declared type.
 *
 * Barbican never compares the two — a certificate stored as `passphrase` is a
 * 201 — so this can only ever be a hint. It returns the noun the material
 * looks like, and only when that contradicts the picked type; the caller
 * renders it as guidance, never as an error, and it never gates submit.
 * Returns null when the material carries no recognisable marker, which is the
 * normal case for a passphrase or a token.
 */
export function payloadShapeWarning(payload: string, secretType: string): string | null {
  const text = payload.trim();
  if (text === "") return null;
  if (PEM_CERTIFICATE.test(text)) return secretType === "certificate" ? null : "certificate";
  if (PEM_PRIVATE_KEY.test(text)) return secretType === "private" ? null : "private key";
  if (PEM_PUBLIC_KEY.test(text)) return secretType === "public" ? null : "public key";
  return null;
}

/* ------------------------------- generation -------------------------------- */
/*
 * The cheap path, chosen over `POST /v1/orders`: generate the material in the browser with
 * `crypto.getRandomValues` — never `Math.random`, which is not cryptographically secure —
 * reveal it once through `SecretReveal`, and store it with the SAME `POST /v1/secrets` this
 * file already builds. No new
 * resource, no worker dependency, no async state.
 *
 * ONLY `symmetric` and `passphrase` can be generated here. `certificate`,
 * `private` and `public` need real cryptographic material (a CSR-issued
 * certificate, an RSA/EC keypair) this form has no way to produce, and
 * `opaque` names no fixed shape to generate against — there is nothing
 * sensible to mint for "arbitrary bytes with no declared meaning".
 *
 * The two functions below are the ONE impure corner of this otherwise
 * side-effect-free file: they read `crypto.getRandomValues`, which jsdom
 * (and every real browser) provides. Everything else here stays pure so
 * `secret-create.test.ts` can seed the byte source and pin the output shape.
 */

/** The two `secret_type` values this console can safely fill with generated
 *  random material. See the section header for why the other four cannot. */
export function canGenerateSecret(secretType: string): boolean {
  return secretType === "symmetric" || secretType === "passphrase";
}

/** A sensible default symmetric key size when the operator has not already
 *  picked a byte-aligned bit length — 256 bits, AES-256's own size. */
const SYMMETRIC_DEFAULT_BYTES = 32;

/** Byte count behind a generated passphrase before the readability strip
 *  below removes some of it — comfortably past the ~128-bit floor commonly
 *  recommended for a passphrase. */
const PASSPHRASE_BYTES = 24;

function randomBytes(length: number, source: Crypto = crypto): Uint8Array {
  const bytes = new Uint8Array(length);
  source.getRandomValues(bytes);
  return bytes;
}

/** Standard base64, WITH padding, untouched — this string has to decode back
 *  to exactly the byte count it was generated from. */
function bytesToBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

/**
 * The material for a generated `secret_type: "symmetric"` secret: random
 * bytes, base64-encoded, sent as `text/plain` like every other payload this
 * form produces (see the file header) — plain base64 carries no astral
 * character, so it cannot hit the emoji-triggered 500 (see the name check in
 * `validateSecretCreate`).
 *
 * `bit_length`, `algorithm` and `mode` are NEVER checked against the payload
 * by Barbican and this resource can never be edited afterward (see
 * `BarbicanSecretCreateBody` in src/lib/openstack/barbican.ts), so a generated
 * key that silently disagreed with an already-picked bit length would be wrong
 * forever. When `bitLength` is
 * set and divides evenly into bytes, the generated key matches it exactly;
 * otherwise this generates the default 32 bytes and leaves `bitLength`
 * whatever it already was — never forced to a value the field didn't choose.
 */
export function generateSymmetricKey(bitLength: string, source?: Crypto): string {
  const bits = Number(bitLength);
  const bytes =
    bitLength.trim() !== "" && Number.isInteger(bits) && bits > 0 && bits % 8 === 0
      ? bits / 8
      : SYMMETRIC_DEFAULT_BYTES;
  return bytesToBase64(randomBytes(bytes, source));
}

/**
 * A random passphrase for a generated `secret_type: "passphrase"` secret.
 *
 * Stripped of `+`, `/` and `=` — the same readability trim
 * `use-database-detail-actions.ts`'s `generatePassword` applies — because a
 * passphrase is typed or read aloud, not decoded back to a byte count, so
 * there is no size contract here to preserve the way `generateSymmetricKey`
 * has to.
 */
export function generatePassphrase(source?: Crypto): string {
  return bytesToBase64(randomBytes(PASSPHRASE_BYTES, source)).replace(/[+/=]/g, "");
}

/* ---------------------------- server-fault routing ------------------------ */

/** The form fields an operator controls, as a rejection can name them. */
export type SecretCreateField =
  | "name"
  | "payload"
  | "expiration"
  | "algorithm"
  | "bitLength"
  | "mode";

/** Barbican's schema faults carry the offending key verbatim, e.g.
 *  `… Invalid property: 'expiration'`. */
const INVALID_PROPERTY = /Invalid property: '([a-z_]+)'/;

const PROPERTY_FIELD: Record<string, SecretCreateField> = {
  name: "name",
  payload: "payload",
  expiration: "expiration",
  algorithm: "algorithm",
  bit_length: "bitLength",
  mode: "mode",
};

/**
 * Which field owns a rejection, or null for the dialog-level region.
 *
 * Most of what Barbican can reject is already caught before submit, so this
 * mainly catches the races — an expiration that was future when it was picked
 * and past when it landed. It maps ONLY the fields the operator can see: a
 * fault naming `payload_content_type` or `secret_type` is a defect in our own
 * derivation, and pinning it under the payload textarea would blame the
 * operator's paste for something they did not write.
 */
export function secretCreateErrorField(
  fault: string,
  status?: number,
): SecretCreateField | null {
  // 413 names no property — the payload is the only thing that can be too big.
  if (status === 413) return "payload";
  const match = INVALID_PROPERTY.exec(fault);
  if (!match) return null;
  return PROPERTY_FIELD[match[1]] ?? null;
}

/* -------------------------------- the body -------------------------------- */

/**
 * A `datetime-local` value → an ISO-8601 instant with an explicit `Z`.
 *
 * The conversion is the whole point. Barbican parses a zone-less datetime as
 * UTC, so posting the picker's wall clock verbatim would silently move the
 * expiry by the operator's offset — up to fourteen hours, in the direction
 * nobody checks. Returns undefined for a blank or unparseable value, so the
 * key is omitted and the secret simply never expires.
 */
export function toUtcExpiration(local: string): string | undefined {
  const raw = local.trim();
  if (raw === "") return undefined;
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

/**
 * The `POST /v1/secrets` body.
 *
 * Blank optional fields are OMITTED rather than sent empty (`""` is stored as
 * `""`, not as null). `secret_type` is always sent even when it matches
 * Barbican's own default: the operator chose it, and a body that states the
 * choice does not depend on a server default staying what it is.
 *
 * The payload is trimmed here because Barbican strips it anyway — doing it
 * ourselves means the bytes we counted in validation are the bytes we send.
 */
export function buildSecretCreateBody(form: SecretCreateForm): BarbicanSecretCreateBody {
  const body: BarbicanSecretCreateBody = {
    secret_type: form.secretType,
    payload: form.payload.trim(),
    payload_content_type: TEXT_CONTENT_TYPE,
  };

  const name = form.name.trim();
  if (name !== "") body.name = name;

  const expiration = toUtcExpiration(form.expiration);
  if (expiration) body.expiration = expiration;

  const algorithm = form.algorithm.trim();
  if (algorithm !== "") body.algorithm = algorithm;

  const mode = form.mode.trim();
  if (mode !== "") body.mode = mode;

  const bitLength = form.bitLength.trim();
  if (bitLength !== "") {
    const n = Number(bitLength);
    if (Number.isInteger(n)) body.bit_length = n;
  }

  return body;
}
