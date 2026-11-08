/**
 * @vitest-environment node
 */
/**
 * database-configuration-validate.test.ts — the pure validation and coercion
 * behind the configuration-group create dialog and the detail-page parameter
 * editor.
 *
 * Each case pins a rule Trove enforces server-side, so the user is stopped by a
 * field error rather than by a 400/422 they cannot act on.
 */

import { test, expect, describe } from "vitest";

import type { TroveVersionParameter } from "@/lib/openstack/trove";
import {
  validateConfigurationName,
  validateDatabaseConfigurationCreate,
  validateParameterValue,
  coerceParameterValue,
  floatParameterNames,
  CONFIGURATION_NAME_MAX,
} from "./database-configuration-validate";

function spec(p: Partial<TroveVersionParameter> & { type: string }): TroveVersionParameter {
  return { name: "p", ...p };
}

describe("validateConfigurationName", () => {
  test("rejects a blank name", () => {
    expect(validateConfigurationName("   ").bad).toBe(true);
  });

  test("accepts an ordinary name", () => {
    expect(validateConfigurationName("read-replicas").bad).toBe(false);
  });

  test(`rejects a name longer than ${CONFIGURATION_NAME_MAX}`, () => {
    // The JSON schema allows 255, but `configurations.name` is String(64) — a
    // longer name passes validation and then fails in the database.
    expect(validateConfigurationName("a".repeat(CONFIGURATION_NAME_MAX)).bad).toBe(false);
    expect(validateConfigurationName("a".repeat(CONFIGURATION_NAME_MAX + 1)).bad).toBe(true);
  });

  test("rejects a name with no ASCII alphanumeric", () => {
    // Trove's own `^.*[0-9a-zA-Z]+.*$` pattern.
    expect(validateConfigurationName("___").bad).toBe(true);
    expect(validateConfigurationName("настройки").bad).toBe(true);
    expect(validateConfigurationName("настройки-1").bad).toBe(false);
  });
});

describe("validateDatabaseConfigurationCreate", () => {
  const valid = { name: "tuned", datastore: "MariaDB", versionId: "ver-1" };

  test("a complete form is valid", () => {
    expect(validateDatabaseConfigurationCreate(valid).formInvalid).toBe(false);
  });

  test("requires a datastore and a version", () => {
    expect(validateDatabaseConfigurationCreate({ ...valid, datastore: "" }).formInvalid).toBe(true);
    expect(validateDatabaseConfigurationCreate({ ...valid, versionId: "" }).formInvalid).toBe(true);
  });

  test("surfaces the name's own reason, not a generic one", () => {
    const v = validateDatabaseConfigurationCreate({ ...valid, name: "a".repeat(80) });
    expect(v.ctaReason).toMatch(/64 characters/);
  });
});

describe("validateParameterValue", () => {
  test("an off-catalogue parameter is left for the server to judge", () => {
    // The catalogue can lag a datastore upgrade; refusing here would be wrong
    // more often than the server is.
    expect(validateParameterValue("anything", null).invalid).toBe(false);
  });

  test("a blank value is always invalid", () => {
    expect(validateParameterValue("", spec({ type: "string" })).invalid).toBe(true);
  });

  test("integer rejects a non-integer", () => {
    expect(validateParameterValue("1.5", spec({ type: "integer" })).invalid).toBe(true);
    expect(validateParameterValue("abc", spec({ type: "integer" })).invalid).toBe(true);
    expect(validateParameterValue("-20", spec({ type: "integer" })).invalid).toBe(false);
  });

  test("enforces min and max, treating min 0 as a real bound", () => {
    // `min` is omitted when NULL but `0` IS returned, so the test must be
    // `!= null` and never truthiness.
    const s = spec({ type: "integer", min: 0, max: 10 });
    expect(validateParameterValue("-1", s).invalid).toBe(true);
    expect(validateParameterValue("0", s).invalid).toBe(false);
    expect(validateParameterValue("11", s).invalid).toBe(true);
  });

  test("enforces a max beyond the safe-integer range instead of dropping it", () => {
    // MariaDB's innodb_open_files declares 9223372036854775807, which JSON.parse
    // rounds to 9223372036854776000. The comparison runs in BigInt against the
    // parsed bound, which errs only on the permissive side (the server stays the
    // authority) — dropping the bound entirely would let 1e23 through as a
    // number, to come back as an unreadable "not of type integer" 422.
    const s = spec({ type: "integer", min: 0, max: 9223372036854775807 });
    expect(validateParameterValue("100000", s).invalid).toBe(false);
    // The DECLARED maximum must be enterable: `Number()` would round it up to
    // ...776000 and Trove would answer "greater than the maximum allowed".
    expect(validateParameterValue("9223372036854775807", s).invalid).toBe(false);
    // The bound itself cannot be NAMED: JSON.parse already rounded it to
    // ...776000, and printing that states a limit nobody enforces. So the
    // message drops the number rather than lying about it.
    expect(validateParameterValue("99999999999999999999999", s)).toEqual({
      invalid: true,
      reason: "Above the maximum for this parameter",
    });
    expect(validateParameterValue("-1", s)).toEqual({ invalid: true, reason: "Minimum is 0" });
  });

  test("compares large values exactly, without going through a JS number", () => {
    // 2^53 + 1 and 2^53 + 2 are the same JS number; only an exact comparison can
    // tell one from a bound between them.
    const s = spec({ type: "integer", min: 0, max: 9007199254740992 });
    expect(validateParameterValue("9007199254740992", s).invalid).toBe(false);
    expect(validateParameterValue("9007199254740993", s).invalid).toBe(true);
  });

  test("a float's fractional bound is compared as declared, not rounded", () => {
    // Truncating the bound to a whole number would turn `min 0.5` into `min 0`
    // and admit a value Trove refuses.
    const s = spec({ type: "float", min: 0.5, max: 70 });
    expect(validateParameterValue("0.3", s)).toEqual({ invalid: true, reason: "Minimum is 0.5" });
    expect(validateParameterValue("0.5", s).invalid).toBe(false);
    expect(validateParameterValue("70", s).invalid).toBe(false);
    expect(validateParameterValue("70.1", s)).toEqual({ invalid: true, reason: "Maximum is 70" });
  });

  test("string parameters get no FORMAT check, but do get the column's length", () => {
    // Trove validates no string FORMAT — `time_zone = "Not/A_Zone"` stores with
    // a 200 — so none is invented here. The length is different: the column is
    // String(128) and 129 characters is an unhandled 500, not a 400 (upstream
    // source; not observed).
    expect(validateParameterValue("not_a_real_mode", spec({ type: "string" })).invalid).toBe(false);
    expect(validateParameterValue("a".repeat(128), spec({ type: "string" })).invalid).toBe(false);
    expect(validateParameterValue("a".repeat(129), spec({ type: "string" }))).toEqual({
      invalid: true,
      reason: "A value can’t be longer than 128 characters",
    });
  });

  test("boolean accepts the word and digit forms", () => {
    for (const v of ["true", "FALSE", "0", "1"]) {
      expect(validateParameterValue(v, spec({ type: "boolean" })).invalid).toBe(false);
    }
    expect(validateParameterValue("yes", spec({ type: "boolean" })).invalid).toBe(true);
  });
});

describe("coerceParameterValue", () => {
  test("boolean becomes a real boolean, never 1/0", () => {
    // Trove REJECTS `1` for a boolean parameter.
    expect(coerceParameterValue("1", spec({ type: "boolean" }))).toBe(true);
    expect(coerceParameterValue("true", spec({ type: "boolean" }))).toBe(true);
    expect(coerceParameterValue("0", spec({ type: "boolean" }))).toBe(false);
    expect(coerceParameterValue("false", spec({ type: "boolean" }))).toBe(false);
  });

  test("an integer stays the exact digits it was typed as", () => {
    // Not a number: `Number("9007199254740993")` is 9007199254740992, which would
    // send a different value than the one typed, with no error. The transport
    // emits these digits unquoted, so Trove still receives a JSON integer.
    expect(coerceParameterValue("200", spec({ type: "integer" }))).toBe("200");
    expect(coerceParameterValue("  9007199254740993  ", spec({ type: "integer" }))).toBe(
      "9007199254740993",
    );
    expect(coerceParameterValue("9223372036854775807", spec({ type: "integer" }))).toBe(
      "9223372036854775807",
    );
  });

  test("a float still becomes a number", () => {
    // Floats have no exact decimal representation to preserve, and the
    // integral-float case is handled at serialization time.
    expect(coerceParameterValue("0.25", spec({ type: "float" }))).toBe(0.25);
    expect(coerceParameterValue("2", spec({ type: "float" }))).toBe(2);
  });

  test("an off-catalogue value stays a trimmed string", () => {
    expect(coerceParameterValue("  BACKUP,FORCE  ", null)).toBe("BACKUP,FORCE");
  });
});

describe("floatParameterNames", () => {
  test("collects only the float-typed names", () => {
    // This set is what lets the transport emit an integral float with a decimal
    // point; a wrong set means a silent 422.
    const names = floatParameterNames([
      spec({ name: "ratio", type: "float" }),
      spec({ name: "max_connections", type: "integer" }),
      spec({ name: "charset", type: "string" }),
    ]);
    expect([...names]).toEqual(["ratio"]);
  });
});
