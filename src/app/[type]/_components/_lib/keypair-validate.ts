/**
 * keypair-validate.ts — pure validation / derivation behind the Create + Import
 * Key Pair dialogs. No React, no I/O — same inputs, same outputs — so tests
 * assert the real implementation the dialogs use.
 *
 * Consumed by CreateKeyPairDialog.tsx and ImportKeyPairDialog.tsx.
 */

import { maxLengthError, privateKeyPastedError } from "@/lib/validation/field-rules";

/**
 * Allowed key-pair name charset: letters, digits, space, `_` and `-`.
 *
 * KEPT as an allow-list, unlike every other name field in the product, because
 * this one is NOVA'S OWN rule rather than a stand-in for "no emoji". The
 * compute client pins microversion 2.79 (`NOVA_MV` in `src/lib/openstack/nova.ts`),
 * where nova's key-pair name pattern is `^[_\- a-zA-Z0-9]+$`; `.` and `@` are
 * only accepted from microversion 2.92 (upstream source `nova/api/openstack/
 * compute/schemas/keypairs.py` and `nova/api/validation/parameter_types.py`;
 * not observed). A name with either is refused here instead of failing on
 * submit. The allow-list already refuses astral characters, so `astralCharError`
 * would be redundant; where the rule is really "no emoji", that shared rule is
 * used instead so Cyrillic and CJK names keep working.
 */
export const NAME_RE = /^[A-Za-z0-9 _-]+$/;

/** The one clause both dialogs show for a name outside `NAME_RE`. */
export const KEYPAIR_NAME_CHARSET_ERROR = "Use letters, digits, spaces, hyphens and underscores";

/** A key-pair name is a 255-character column in Nova, on BOTH create and import. */
export const KEYPAIR_NAME_MAX = 255;

/** The Name field's hint on both dialogs: the same rule `keypairNameError` enforces. */
export const KEYPAIR_NAME_HINT = `Letters, digits, spaces, hyphens and underscores. ${KEYPAIR_NAME_MAX} characters or fewer.`;

/**
 * Courtesy OpenSSH public-key shape (advisory only — Nova is the authority).
 * For type `ssh` Nova accepts an OpenSSH public-key line (`type base64 [comment]`);
 * for type `x509` it accepts a PEM certificate (upstream source: nova
 * `crypto.py`; not observed). The Public key hint names those two forms.
 */
export const KEY_RE = /^(ssh-rsa|ssh-ed25519|ssh-dss|ecdsa-sha2-\S+)\s+[A-Za-z0-9+/=]+/;
/** Courtesy PEM/X509 block shape (advisory only). */
export const PEM_RE = /-----BEGIN [A-Z0-9 ]*-----/;

export interface NameValidity {
  /** `name` trimmed of surrounding whitespace — what gets submitted. */
  trimmed: string;
  /** Non-empty name with a disallowed character. */
  badChar: boolean;
  /** Trimmed name longer than 255 characters. */
  tooLong: boolean;
  /** The one message to render — charset first, then length. Undefined when fine. */
  nameError: string | undefined;
  /** Name is submittable (non-empty after trim, allowed charset, within length). */
  canSubmit: boolean;
}

/**
 * The ONE name rule both key-pair dialogs apply.
 *
 * Create and Import share it so the SAME field of the SAME resource is judged
 * identically: both refuse a name over 255 characters before sending, rather
 * than one of them sending it and reporting Nova's 400.
 */
export function keypairNameError(name: string): string | undefined {
  if (!!name && !NAME_RE.test(name)) return KEYPAIR_NAME_CHARSET_ERROR;
  return maxLengthError(name, KEYPAIR_NAME_MAX, "Name");
}

/** Validate a key-pair name (Create dialog name gate; Import reuses the name part). */
export function nameValidity(name: string): NameValidity {
  const trimmed = name.trim();
  const badChar = !!name && !NAME_RE.test(name);
  const tooLong = !!maxLengthError(name, KEYPAIR_NAME_MAX, "Name");
  const nameError = keypairNameError(name);
  const canSubmit = !!trimmed && !nameError;
  return { trimmed, badChar, tooLong, nameError, canSubmit };
}

/** Downloaded private-key filename (Create reveal): `${name.trim() || "key"}.pem`. */
export function pemFileName(name: string): string {
  return `${name.trim() || "key"}.pem`;
}

export interface ImportValidity {
  /** `name` trimmed. */
  trimmed: string;
  /** Non-empty name with a disallowed character. */
  badChar: boolean;
  /** The one Name message — the SAME rule Create applies. Undefined when fine. */
  nameError: string | undefined;
  /** Public key present but neither OpenSSH- nor PEM-shaped — advisory warning, NOT a gate. */
  courtesy: boolean;
  /**
   * The pasted material carries a `-----BEGIN … PRIVATE KEY-----` header — a
   * BLOCKING error, not a courtesy. The dialog's own note promises the private
   * key is never uploaded; letting one through would put it in the body of
   * `POST /os-keypairs`, so by the time Nova answered `Keypair data is
   * invalid` the secret would already have left the browser.
   */
  privateKeyPasted: string | undefined;
  /** Submittable: name present + valid charset/length + a public key that is not private. */
  canSubmit: boolean;
}

/** Validate the Import dialog: name rules + a non-blocking public-key courtesy check. */
export function importValidity(name: string, pub: string): ImportValidity {
  const trimmed = name.trim();
  const badChar = !!name && !NAME_RE.test(name);
  const nameError = keypairNameError(name);
  const looksValid = KEY_RE.test(pub.trim()) || PEM_RE.test(pub.trim());
  // "This field", not the label "Public key" — the shared rule's sentence names
  // the field first, and "Public key must be the public key" reads as a bug.
  const privateKeyPasted = privateKeyPastedError(pub, "This field");
  const courtesy = !!pub.trim() && !looksValid && !privateKeyPasted;
  const canSubmit = !!trimmed && !nameError && !!pub.trim() && !privateKeyPasted;
  return { trimmed, badChar, nameError, courtesy, privateKeyPasted, canSubmit };
}

/**
 * Route a Nova rejection to the field that owns it: 409 (name collision) → the
 * Name field, 400 (unparseable key material) → the Public key field. Anything
 * else — a 403 quota refusal, a 503 from an unreachable Nova — is owned by NO field and returns
 * `null`, which is what the dialog-level error region is for (the two never appear for the same
 * error), so an infrastructure fault is never rendered on the textarea.
 */
export function importErrorField(code: number | undefined): "name" | "pub" | null {
  if (code === 409) return "name";
  if (code === 400) return "pub";
  return null;
}
