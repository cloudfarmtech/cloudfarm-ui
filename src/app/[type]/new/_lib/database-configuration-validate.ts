/**
 * database-configuration-validate.ts — pure client-side validation for the
 * Trove configuration-group create modal AND the detail page's parameter
 * editor. Side-effect-free and Node-import-safe, so the logic is unit-tested
 * without a browser or backend.
 *
 * `CreateDatabaseConfigurationDialog` and the detail-page parameter dialogs
 * import these helpers — they must NOT duplicate the logic inline.
 *
 * API facts: see `createConfiguration`, `replaceConfiguration` and
 * `TroveConfigurationValues` in src/lib/openstack/trove.ts.
 *
 * Group names are NOT unique — `Configuration.create` enforces no uniqueness —
 * so there is deliberately no client-side duplicate-name check. Inventing one
 * would block a create the API accepts.
 */

import type { TroveVersionParameter } from "@/lib/openstack/trove";

/* ------------------------------ create form -------------------------------- */

/** The validation-relevant slice of the create-configuration-group form. */
export interface DatabaseConfigurationCreateForm {
  name: string;
  /** Selected datastore name ("MariaDB") — what `datastore.type` takes. */
  datastore: string;
  /** Selected datastore VERSION ID (a uuid), never the display string: "11.4"
   *  repeats across datastores and cannot identify a version. */
  versionId: string;
}

export interface DatabaseConfigurationCreateValidation {
  nameBad: boolean;
  /** Why the name is bad — required / too long / no alphanumeric. */
  nameReason: string;
  datastoreBad: boolean;
  versionBad: boolean;
  /** Any blocking error — disables the Create CTA. */
  formInvalid: boolean;
  /** Human-readable reason for a disabled CTA ("" when valid). */
  ctaReason: string;
}

/**
 * The real name limit is 64, not the JSON schema's 255: `configurations.name`
 * is `String(64)`. A 65–255-char name passes validation and then fails in the
 * database, so the cap is applied client-side and is safe either way.
 */
export const CONFIGURATION_NAME_MAX = 64;

/** The stored parameter value is a `String(128)` column. Trove's schema does not
 *  check it, so 129 characters is a 500 rather than a 400 — see
 *  `validateParameterValue`. */
export const PARAMETER_VALUE_MAX = 128;

/** Trove's own `non_empty_string` pattern — the name must contain at least one
 *  ASCII alphanumeric, so "___" and a purely non-Latin name are both rejected
 *  with a 400 the user cannot otherwise interpret. */
const HAS_ALNUM = /[0-9a-zA-Z]/;

export function validateConfigurationName(name: string): { bad: boolean; reason: string } {
  const v = name.trim();
  if (!v) return { bad: true, reason: "Name is required" };
  if (v.length > CONFIGURATION_NAME_MAX) {
    // The message names the length limit, not a collision: Trove enforces no
    // uniqueness on group names at all.
    return { bad: true, reason: `A name can’t be longer than ${CONFIGURATION_NAME_MAX} characters` };
  }
  if (!HAS_ALNUM.test(v)) {
    return { bad: true, reason: "Name must contain a letter or a number" };
  }
  return { bad: false, reason: "" };
}

export function validateDatabaseConfigurationCreate(
  form: DatabaseConfigurationCreateForm,
): DatabaseConfigurationCreateValidation {
  const name = validateConfigurationName(form.name);
  const datastoreBad = !form.datastore;
  const versionBad = !form.versionId;

  const formInvalid = name.bad || datastoreBad || versionBad;
  const ctaReason = name.bad
    ? name.reason
    : datastoreBad
      ? "Select a datastore"
      : versionBad
        ? "Select a version"
        : "";

  return { nameBad: name.bad, nameReason: name.reason, datastoreBad, versionBad, formInvalid, ctaReason };
}

/* --------------------------- parameter editing ------------------------------ */

export interface ParameterValueValidation {
  invalid: boolean;
  /** Human-readable reason ("" when valid). */
  reason: string;
}

/**
 * An INTEGER parameter's catalogue bound, for comparison as a `bigint`.
 *
 * `spec.min`/`spec.max` reach us through `JSON.parse`, so a 64-bit bound has
 * already lost precision (MariaDB's `innodb_open_files` declares
 * 9223372036854775807 and parses to 9223372036854776000). That rounding is
 * always OUTWARD, so comparing against the parsed value errs only on the
 * permissive side: it never rejects a value the server accepts, and the server
 * stays the authority for the last few units. Dropping the bound instead would
 * let `1e23` through and turn an "above the maximum" mistake into an unreadable
 * "not of type integer" 422.
 *
 * Integer bounds only. `Math.trunc` is safe here because the catalogue declares
 * these as whole numbers; applying it to a FLOAT's bound would turn `min 0.5`
 * into `min 0` and admit a value the server refuses, so the float branch
 * compares against the raw number instead.
 */
function integerBound(bound: number | undefined): bigint | null {
  if (bound == null || !Number.isFinite(bound)) return null;
  return BigInt(Math.trunc(bound));
}

/**
 * The same bound for DISPLAY, where the rounding matters: printing
 * `9223372036854776000` states a limit that is off by 193 and is not the one
 * enforced. Each side is decided independently, so a parameter with one usable
 * bound still shows it rather than falling back to a bare type name.
 */
export function boundForDisplay(bound: number | undefined): number | null {
  if (bound == null || !Number.isFinite(bound)) return null;
  if (Math.abs(bound) > Number.MAX_SAFE_INTEGER) return null;
  return bound;
}

/** Naming a bound we cannot print truthfully is worse than not naming it, so
 *  the numberless form is used exactly when `boundForDisplay` declines. */
function belowMin(bound: number | undefined): string {
  const shown = boundForDisplay(bound);
  return shown == null ? "Below the minimum for this parameter" : `Minimum is ${shown}`;
}

function aboveMax(bound: number | undefined): string {
  const shown = boundForDisplay(bound);
  return shown == null ? "Above the maximum for this parameter" : `Maximum is ${shown}`;
}

/**
 * Validate one parameter value against its catalogue spec.
 *
 * This mirrors Trove's own `_validate_configuration` so the user sees the
 * problem before a write that re-applies to every attached database. It does
 * NOT replace the server check: an off-catalogue parameter (`spec == null`) is
 * accepted here and left for Trove to reject, because the catalogue can lag a
 * datastore upgrade and a client-side refusal would be wrong more often than
 * the server is.
 *
 * Trove's check is Python `isinstance`, and the range half runs ONLY for real
 * numeric types. A `string` parameter gets no FORMAT check — Trove applies none,
 * so `time_zone = "Not/A_Zone"` is stored with a 200 and fails later, at the
 * datastore (upstream source; not observed). It does get a LENGTH check: the
 * stored value is a `String(128)` column, and one character over is an
 * unhandled HTTP 500 with a request id instead of a 400 naming the limit
 * (upstream source; not observed). The cap is applied here so the user is told
 * the rule instead of being handed a fault report.
 */
export function validateParameterValue(
  value: string,
  spec: TroveVersionParameter | null,
): ParameterValueValidation {
  const v = value.trim();
  if (!v) return { invalid: true, reason: "Enter a value" };
  if (!spec) return { invalid: false, reason: "" };

  if (spec.type === "integer" || spec.type === "float") {
    const pattern = spec.type === "integer" ? /^-?\d+$/ : /^-?\d+(\.\d+)?$/;
    if (!pattern.test(v)) {
      return {
        invalid: true,
        reason: spec.type === "integer" ? "Enter a whole number" : "Enter a number",
      };
    }
    // An integer is compared as a `bigint` — the digits the user typed, never a
    // JS number. `Number("9007199254740993")` is 9007199254740992, so a numeric
    // comparison silently judges a different value than the one that will be
    // sent.
    if (spec.type === "integer") {
      const n = BigInt(v);
      const min = integerBound(spec.min);
      const max = integerBound(spec.max);
      if (min != null && n < min) return { invalid: true, reason: belowMin(spec.min) };
      if (max != null && n > max) return { invalid: true, reason: aboveMax(spec.max) };
      return { invalid: false, reason: "" };
    }

    // A float has no exact decimal form to preserve, and its bound is compared
    // as declared — never rounded to a whole number.
    const n = Number(v);
    if (spec.min != null && n < spec.min) return { invalid: true, reason: belowMin(spec.min) };
    if (spec.max != null && n > spec.max) return { invalid: true, reason: aboveMax(spec.max) };
    return { invalid: false, reason: "" };
  }

  if (spec.type === "string" && v.length > PARAMETER_VALUE_MAX) {
    return {
      invalid: true,
      reason: `A value can’t be longer than ${PARAMETER_VALUE_MAX} characters`,
    };
  }

  if (spec.type === "boolean") {
    // Trove requires a real JSON boolean here — `1` is REJECTED for a boolean
    // parameter (`isinstance(1, bool)` is True in Python, but the check is
    // ordered so an int literal fails the boolean branch). The form accepts the
    // word forms and the digits and normalises both in `coerceParameterValue`.
    if (!/^(0|1|true|false)$/i.test(v)) {
      return { invalid: true, reason: "Enter true or false" };
    }
    return { invalid: false, reason: "" };
  }

  return { invalid: false, reason: "" };
}

/**
 * Coerce an edited string to the JSON type Trove's `isinstance` check demands.
 *
 * The type must be exact. A `boolean` parameter takes real `true`/`false` —
 * sending `1` is rejected. A `float` parameter rejects an integer literal, which
 * `JSON.stringify` cannot express; that half is handled at serialization time
 * in `trove.ts` (`valuesJson`), because `1.0` is simply not representable as a
 * distinct JS number.
 *
 * An `integer` is deliberately NOT turned into a number. JS has no integer wide
 * enough: `Number("9007199254740993")` is 9007199254740992, so a numeric
 * conversion would send a different value than the one typed, and the declared
 * maximum of `innodb_open_files` would round UP and be rejected as "greater than
 * the maximum allowed". The digits are carried as a string and emitted unquoted
 * by `valuesJson`, so Trove still receives a JSON integer — the same technique
 * as the float case, for the same reason.
 */
export function coerceParameterValue(
  value: string,
  spec: TroveVersionParameter | null,
): string | number | boolean {
  const v = value.trim();
  if (!spec) return v;
  if (spec.type === "integer") return v;
  if (spec.type === "float") return Number(v);
  if (spec.type === "boolean") return /^(1|true)$/i.test(v);
  return v;
}

/** The catalogue's `integer`-typed parameter names — the set `trove.ts` needs to
 *  emit a carried-as-string integer as a bare JSON number. */
export function integerParameterNames(
  catalogue: readonly TroveVersionParameter[],
): Set<string> {
  return new Set(catalogue.filter((p) => p.type === "integer").map((p) => p.name));
}

/** The catalogue's `float`-typed parameter names — the set `trove.ts` needs to
 *  serialize an integral float with a decimal point. */
export function floatParameterNames(
  catalogue: readonly TroveVersionParameter[],
): Set<string> {
  return new Set(catalogue.filter((p) => p.type === "float").map((p) => p.name));
}
