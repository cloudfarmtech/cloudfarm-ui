/**
 * server-group-validate.ts — pure validation / derivation behind the Create
 * Server Group dialog. No React, no I/O — same inputs, same outputs — so tests
 * assert the real implementation the dialog uses.
 *
 * Consumed by CreateServerGroupDialog.tsx.
 */

import {
  astralCharError,
  maxLengthError,
  numberRangeError,
  requiredError,
} from "@/lib/validation/field-rules";

import type { ServerGroupPolicy } from "../server-group-cells";

/** Nova's `instance_groups.name` column. */
export const SERVER_GROUP_NAME_MAX = 255;

export interface SgValidity {
  /** `name` trimmed — what gets submitted. */
  trimmed: string;
  /** policy === "anti-affinity" (the only policy that accepts a `rules` field). */
  isAnti: boolean;
  /** Trimmed name longer than 255 characters. */
  tooLong: boolean;
  /** The one Name message — length, then character class. Undefined when fine. */
  nameError: string | undefined;
  /** The one Max-instances-per-host message. Undefined when fine. */
  maxError: string | undefined;
  /** Why submit is held, for the CTA's `disabledReason`. Undefined when submittable. */
  blockedReason: string | undefined;
  /** Name matches an existing group — a non-blocking WARN (Nova allows dup names). */
  dup: boolean;
  /** Parsed max-per-host (`null` when blank). */
  maxNum: number | null;
  /** Anti-affinity max field present but not a positive integer → blocks submit. */
  maxBad: boolean;
  /** Submittable: non-empty trimmed name, within length, max not invalid. */
  canSubmit: boolean;
}

/**
 * Validate the Create Server Group form: name (required/trim/≤255), the
 * duplicate-name WARN (never a gate), and the anti-affinity-only
 * max-servers-per-host rule (blank = Nova default; non-positive/non-integer = invalid).
 */
export function sgValidity(
  name: string,
  policy: ServerGroupPolicy,
  max: string,
  existingNames: string[],
): SgValidity {
  const trimmed = name.trim();
  const isAnti = policy === "anti-affinity";
  // Composed from the shared rules. `astralCharError`, NOT a charset allow-list:
  // Nova accepts Cyrillic and CJK server-group names and only 4-byte characters
  // are refused (they cannot reach the utf8mb3 column), so they are caught here
  // rather than sent and answered with a 400 naming the rule.
  const nameError =
    maxLengthError(name, SERVER_GROUP_NAME_MAX, "Name") ?? astralCharError(name, "Name");
  const tooLong = !!maxLengthError(name, SERVER_GROUP_NAME_MAX, "Name");
  const dup = !!trimmed && existingNames.includes(trimmed);
  const maxNum = max === "" ? null : Number(max);
  // Blank stays valid — it means "Nova's default" — which is exactly
  // `numberRangeError`'s blank policy, so `0`, `-1` and `1.5` keep being refused
  // before submit with the shared grammar.
  const maxError = isAnti
    ? numberRangeError(max, { min: 1, integer: true }, "Max instances per host")
    : undefined;
  const maxBad = !!maxError;
  const canSubmit = !!trimmed && !nameError && !maxBad;
  const blockedReason = canSubmit
    ? undefined
    : (requiredError(name, "Name") ?? nameError ?? maxError);
  return { trimmed, isAnti, tooLong, nameError, maxError, blockedReason, dup, maxNum, maxBad, canSubmit };
}
