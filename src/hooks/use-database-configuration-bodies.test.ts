/**
 * @vitest-environment node
 */
/**
 * use-database-configuration-bodies.test.ts — the two request-body builders for
 * configuration groups, tested apart from React.
 *
 * `buildFullValues` is the one that can lose data: it feeds a FULL-REPLACE PUT,
 * so anything it drops is deleted from the group.
 */

import { test, expect, describe } from "vitest";

import { buildConfigurationCreateBody } from "./use-create-database-configuration";
import { buildFullValues, hasMaskedValue, hasUnsafeInteger } from "./use-database-configuration-actions";
import {
  emptyDatabaseConfigurationDetailView,
  type ConfigurationParameterRow,
  type DatabaseConfigurationDetailView,
} from "@/app/[type]/[id]/_components/database-configuration-detail-view";

function row(over: Partial<ConfigurationParameterRow> & { name: string }): ConfigurationParameterRow {
  return { value: "", type: null, min: null, max: null, restartRequired: null, masked: false, ...over };
}

function viewWith(parameters: ConfigurationParameterRow[]): DatabaseConfigurationDetailView {
  return { ...emptyDatabaseConfigurationDetailView("cfg-1"), name: "tuned", parameters };
}

describe("buildConfigurationCreateBody", () => {
  test("binds by datastore name + version id, and creates the group empty", () => {
    const body = buildConfigurationCreateBody({
      name: "  tuned  ",
      description: "",
      datastore: "MariaDB",
      versionId: "ver-1",
    });

    expect(body).toEqual({
      name: "tuned",
      datastore: { type: "MariaDB", version: "ver-1" },
      values: {},
    });
  });

  test("omits a blank description rather than sending an empty string", () => {
    // `""` and `null` are both a 400 — the key must be absent.
    const body = buildConfigurationCreateBody({
      name: "tuned",
      description: "   ",
      datastore: "MariaDB",
      versionId: "ver-1",
    });

    expect(body).not.toHaveProperty("description");
  });

  test("trims and keeps a real description", () => {
    const body = buildConfigurationCreateBody({
      name: "tuned",
      description: "  read replicas  ",
      datastore: "MariaDB",
      versionId: "ver-1",
    });

    expect(body.description).toBe("read replicas");
  });
});

describe("buildFullValues", () => {
  test("re-sends every parameter, coerced to its declared type", () => {
    // A PUT that omits a parameter DELETES it, so the full set must round-trip.
    const values = buildFullValues(
      viewWith([
        row({ name: "max_connections", value: "200", type: "integer" }),
        row({ name: "slow_query_log", value: "1", type: "boolean" }),
        row({ name: "charset", value: "utf8mb4", type: "string" }),
      ]),
    );

    // An integer stays its digits — the transport emits it unquoted. Turning it
    // into a JS number here would round any wide value on a write that was not
    // even about it.
    expect(values).toEqual({
      max_connections: "200",
      slow_query_log: true,
      charset: "utf8mb4",
    });
  });

  test("drops exactly the omitted parameter and nothing else", () => {
    const values = buildFullValues(
      viewWith([
        row({ name: "a", value: "1", type: "integer" }),
        row({ name: "b", value: "2", type: "integer" }),
      ]),
      "a",
    );

    expect(values).toEqual({ b: "2" });
  });

  test("carries a wide integer through untouched while removing another parameter", () => {
    // Removing `doomed` rewrites EVERY value, and `Number("9007199254740993")` is
    // 9007199254740992 — passing the digits through keeps an unrelated parameter
    // from coming back one lower than it went in.
    const values = buildFullValues(
      viewWith([
        row({ name: "key_buffer_size", value: "9007199254740993", type: "integer" }),
        row({ name: "doomed", value: "1", type: "integer" }),
      ]),
      "doomed",
    );

    expect(values).toEqual({ key_buffer_size: "9007199254740993" });
  });

  test("re-sends an off-catalogue parameter name verbatim, never re-cased", () => {
    // Trove validates case-insensitively but stores what it was sent. A stored
    // key that stops matching a rule makes every later write on an attached
    // group 404.
    const values = buildFullValues(viewWith([row({ name: "MAX_CONNECTIONS", value: "200" })]));

    expect(Object.keys(values)).toEqual(["MAX_CONNECTIONS"]);
  });

  test("does NOT silently drop a masked parameter", () => {
    // Dropping it would delete a real parameter — worse than the write it would
    // be papering over. Callers gate on `hasMaskedValue` instead.
    const values = buildFullValues(
      viewWith([row({ name: "innodb_ft_min_token_size", value: "***", masked: true })]),
    );

    expect(values).toHaveProperty("innodb_ft_min_token_size");
  });
});

describe("hasUnsafeInteger", () => {
  test("is true for a stored integer wider than JS can read back", () => {
    // Corrupted on the way IN by JSON.parse, before any code here sees it — so
    // the displayed digits are not the stored ones and a full PUT built from
    // them would write the corruption back.
    expect(
      hasUnsafeInteger(
        viewWith([row({ name: "key_buffer_size", value: "9007199254740993", type: "integer" })]),
      ),
    ).toBe(true);
  });

  test("is false at the safe-integer boundary and below", () => {
    expect(
      hasUnsafeInteger(
        viewWith([row({ name: "key_buffer_size", value: "9007199254740991", type: "integer" })]),
      ),
    ).toBe(false);
    expect(hasUnsafeInteger(viewWith([row({ name: "a", value: "200", type: "integer" })]))).toBe(false);
  });

  test("ignores non-integer types and non-numeric text", () => {
    // A masked "***" on an integer row must not throw here — masking has its own
    // gate, and BigInt("***") would be a TypeError.
    expect(
      hasUnsafeInteger(
        viewWith([
          row({ name: "charset", value: "9007199254740993", type: "string" }),
          row({ name: "masked_one", value: "***", type: "integer", masked: true }),
        ]),
      ),
    ).toBe(false);
  });
});

describe("hasMaskedValue", () => {
  test("is true when any parameter is masked", () => {
    expect(hasMaskedValue(viewWith([row({ name: "a" }), row({ name: "b", masked: true })]))).toBe(true);
  });

  test("is false for an ordinary group", () => {
    expect(hasMaskedValue(viewWith([row({ name: "a", value: "1" })]))).toBe(false);
  });

  test("is false for an empty group", () => {
    expect(hasMaskedValue(viewWith([]))).toBe(false);
  });
});
