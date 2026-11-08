/**
 * @vitest-environment node
 */
/**
 * network-config.test.ts — unit tests for the Networks list config logic.
 *
 * Pure surfaces only (no React render):
 *  - `networkStatusLabel`  Neutron lifecycle status → human label + safe fallback
 *  - `networkVisibility`   external/shared → single-axis Project/Shared/External
 *  - `networksConfig.filterFields`   the filter facet config (free-text vs option)
 *  - `networksConfig.columns`        sort accessors / column classes
 *
 * The list shape:
 *  - Default columns Name·Status·Admin state·Subnets·Visibility; optional
 *    Network type·Availability zones·ID. No mtu/portSecurity/tags columns.
 *  - BUILD → "Building"; header label "Admin state".
 *  - Shared + External are not separate facets/columns: a single DERIVED
 *    Visibility axis replaces them.
 *
 * The filter OR-within / AND-across behaviour is asserted with a local
 * `matchToken` predicate (FREE_FIELDS {name,id}, derived `visibility`,
 * multi-value `availabilityZones`) exercised against the REAL exported
 * placeholder rows. `matchToken`/`rowField` are local to this test, so the predicate here is a
 * SPEC transcription — but the Visibility leg is anchored on the REAL exported
 * `networkVisibility`, so the derivation is genuinely under test, not duplicated.
 */

import { describe, it, expect } from "vitest";

import type { FilterToken } from "@/components/ui/filter-bar";

import {
  type NetworkRow,
  networkStatusLabel,
  networkVisibility,
  networksConfig,
} from "./network-config";

/* ===========================================================================
 * 1. Status bucket → label mapping + safe fallback.
 *    NETWORK_STATUS / networkStatusLabel: ACTIVE→Active, BUILD→Building,
 *    DOWN→Down, ERROR→Error; unknown → raw label fallback.
 * ========================================================================= */

describe("networkStatusLabel", () => {
  it("maps the four Neutron lifecycle statuses to their human labels", () => {
    expect(networkStatusLabel("ACTIVE")).toBe("Active");
    expect(networkStatusLabel("BUILD")).toBe("Building"); // transient/poll-eligible
    expect(networkStatusLabel("DOWN")).toBe("Down");
    expect(networkStatusLabel("ERROR")).toBe("Error");
  });

  it("falls back to the raw value for an unknown/garbage status — never throws, never mis-maps", () => {
    expect(() => networkStatusLabel("FROBNICATING")).not.toThrow();
    expect(networkStatusLabel("FROBNICATING")).toBe("FROBNICATING");
    // the safe fallback must NOT collapse onto any real bucket label
    expect(["Active", "Building", "Down", "Error"]).not.toContain(
      networkStatusLabel("FROBNICATING"),
    );
  });

  it("tolerates an empty status string (returns it unchanged, no throw)", () => {
    expect(networkStatusLabel("")).toBe("");
  });
});

/* ===========================================================================
 * 3. Visibility derivation — the single-axis logic.
 *    external→'External' takes precedence over shared→'Shared' over default
 *    →'Project'.
 * ========================================================================= */

describe("networkVisibility — external > shared > project precedence", () => {
  it("external && shared → External (external wins over shared)", () => {
    expect(networkVisibility({ external: true, shared: true })).toBe("External");
  });
  it("!external && shared → Shared", () => {
    expect(networkVisibility({ external: false, shared: true })).toBe("Shared");
  });
  it("neither → Project (the private default)", () => {
    expect(networkVisibility({ external: false, shared: false })).toBe("Project");
  });
  it("external alone → External", () => {
    expect(networkVisibility({ external: true, shared: false })).toBe("External");
  });

  it("only ever returns one of the three derived axes", () => {
    const all = ([true, false] as const).flatMap((external) =>
      ([true, false] as const).map((shared) => networkVisibility({ external, shared })),
    );
    for (const v of all) expect(["Project", "Shared", "External"]).toContain(v);
  });
});

/* ===========================================================================
 * Filter facet config — name/id free-text; status/admin_state_up/visibility are
 * option facets; networkType/availabilityZones derive their options at render.
 * ========================================================================= */

describe("networksConfig.filterFields", () => {
  const byKey = Object.fromEntries(networksConfig.filterFields.map((f) => [f.key, f]));

  it("exposes exactly the facet set (no shared/external facets)", () => {
    expect(networksConfig.filterFields.map((f) => f.key)).toEqual([
      "name",
      "id",
      "status",
      "admin_state_up",
      "visibility",
      "networkType",
      "availabilityZones",
    ]);
    expect(byKey.shared).toBeUndefined();
    expect(byKey.external).toBeUndefined();
  });

  it("Name and ID are the free-text fields; the rest are option/derived facets", () => {
    expect(byKey.name.freeText).toBe(true);
    expect(byKey.id.freeText).toBe(true);
    expect(byKey.name.options).toBeUndefined();
    for (const key of ["status", "admin_state_up", "visibility"]) {
      expect(byKey[key].freeText).toBeFalsy();
      expect(byKey[key].options).toBeDefined();
    }
    // Network type / Availability zone derive options from the rows at render —
    // no static option list, not free-text.
    for (const key of ["networkType", "availabilityZones"]) {
      expect(byKey[key].freeText).toBeFalsy();
      expect(byKey[key].options).toBeUndefined();
    }
  });

  it("Status facet covers exactly ACTIVE/BUILD/DOWN/ERROR with the mapped labels", () => {
    expect(byKey.status.options).toEqual([
      { value: "ACTIVE", label: "Active" },
      { value: "BUILD", label: "Building" },
      { value: "DOWN", label: "Down" },
      { value: "ERROR", label: "Error" },
    ]);
  });

  it("Status facet labels stay in sync with networkStatusLabel()", () => {
    for (const opt of byKey.status.options ?? []) {
      expect(opt.label).toBe(networkStatusLabel(opt.value));
    }
  });

  it("Admin state facet derives Enabled/Disabled from admin_state_up — independent of lifecycle status", () => {
    expect(byKey.admin_state_up.label).toBe("Admin State");
    expect(byKey.admin_state_up.options).toEqual([
      { value: "true", label: "Enabled" },
      { value: "false", label: "Disabled" },
    ]);
  });

  it("Visibility facet offers exactly the three DERIVED values (Project/Shared/External)", () => {
    expect(byKey.visibility.label).toBe("Visibility");
    expect(byKey.visibility.options).toEqual([
      { value: "Project", label: "Project" },
      { value: "Shared", label: "Shared" },
      { value: "External", label: "External" },
    ]);
  });
});

/* ===========================================================================
 * Column config — the default/optional set + sort accessors.
 *    Default visible: Name·Status·Admin state·Subnets·Visibility.
 *    Optional: Network type·Availability zones·ID. No mtu column.
 * ========================================================================= */

describe("networksConfig.columns", () => {
  const col = (key: string) => networksConfig.columns.find((c) => c.key === key)!;

  it("has exactly the column set in order (no mtu column)", () => {
    expect(networksConfig.columns.map((c) => c.key)).toEqual([
      "name",
      "status",
      "admin_state_up",
      "subnetCount",
      "visibility",
      "networkType",
      "availabilityZones",
      "id",
    ]);
    expect(networksConfig.columns.find((c) => c.key === "mtu")).toBeUndefined();
  });

  it("Name + Status are locked; admin/subnets/visibility default; type/AZ/ID optional", () => {
    expect(col("name").colClass).toBe("locked");
    expect(col("status").colClass).toBe("locked");
    expect(col("admin_state_up").colClass).toBe("default");
    expect(col("subnetCount").colClass).toBe("default");
    expect(col("visibility").colClass).toBe("default");
    expect(col("networkType").colClass).toBe("optional");
    expect(col("availabilityZones").colClass).toBe("optional");
    expect(col("id").colClass).toBe("optional");
  });

  it("admin_state_up sort accessor maps true→'0' / false→'1' (Enabled sorts first)", () => {
    const row = (over: Partial<NetworkRow>): NetworkRow => ({
      id: "x",
      name: "x",
      status: "ACTIVE",
      admin_state_up: true,
      subnetCount: 0,
      shared: true,
      external: true,
      ...over,
    });
    expect(col("admin_state_up").sortAccessor!(row({ admin_state_up: true }))).toBe("0");
    expect(col("admin_state_up").sortAccessor!(row({ admin_state_up: false }))).toBe("1");
  });

  it("status sorts by human label; subnetCount sorts numerically; visibility sorts by derived axis", () => {
    const base: NetworkRow = {
      id: "x",
      name: "x",
      status: "BUILD",
      admin_state_up: true,
      subnetCount: 7,
      shared: true,
      external: false,
    };
    expect(col("status").sortAccessor!(base)).toBe("Building");
    expect(col("subnetCount").sortAccessor!(base)).toBe(7);
    expect(col("visibility").sortAccessor!(base)).toBe("Shared");
    expect(col("visibility").sortAccessor!({ ...base, external: true })).toBe("External");
  });

  it("networkType sort accessor is '' (blank) when the provider type is absent — never fabricated", () => {
    const base: NetworkRow = {
      id: "x",
      name: "x",
      status: "ACTIVE",
      admin_state_up: true,
      subnetCount: 0,
      shared: false,
      external: false,
    };
    expect(col("networkType").sortAccessor!(base)).toBe("");
  });
});

/* ===========================================================================
 * 4. Subnet-count data.
 *
 * SubnetCountCell renders every count, zero included, through the same neutral
 * Badge (network-cells.test.tsx). The contract is pinned on the data: the
 * placeholder set carries a 0-subnet row, and every count is a non-negative
 * integer.
 * ========================================================================= */

describe("subnet count — the zero case is present in the data", () => {
  it("at least one placeholder row has subnetCount 0", () => {
    expect(networksConfig.placeholderRows.some((r) => r.subnetCount === 0)).toBe(true);
  });
  it("every subnetCount is a non-negative integer (length of subnets[])", () => {
    for (const r of networksConfig.placeholderRows) {
      expect(Number.isInteger(r.subnetCount)).toBe(true);
      expect(r.subnetCount).toBeGreaterThanOrEqual(0);
    }
  });
});

/* ===========================================================================
 * 5. Filter predicate — OR within a field, AND across fields.
 *
 * Mirrors the generic list's token matching (`applyFilterTokens`, `_lib/list-logic.ts`; free
 * fields {name, id} → case-insensitive substring; `visibility` → exact match on the DERIVED
 * networkVisibility; `availabilityZones` → multi-value membership; all other facets → exact
 * match). Exercised against the real exported placeholder rows; every expectation is computed
 * from that same data via an INDEPENDENT predicate so the assertion is not self-referential.
 * The Visibility leg uses the REAL exported `networkVisibility`.
 * ========================================================================= */

const FREE_FIELDS = new Set(["name", "id"]);

function rowField(r: NetworkRow, key: string): string {
  switch (key) {
    case "name":
      return r.name;
    case "id":
      return r.id;
    case "status":
      return r.status;
    case "admin_state_up":
      return String(r.admin_state_up);
    case "visibility":
      return networkVisibility(r);
    case "networkType":
      return r.networkType ?? "";
    default:
      return "";
  }
}

function matchToken(r: NetworkRow, field: string, value: string): boolean {
  if (FREE_FIELDS.has(field)) {
    return rowField(r, field).toLowerCase().includes(value.toLowerCase());
  }
  if (field === "availabilityZones") {
    return (r.availabilityZones ?? []).includes(value);
  }
  return rowField(r, field) === value;
}

function applyFilters(rows: NetworkRow[], tokens: FilterToken[]): NetworkRow[] {
  const byField: Record<string, FilterToken[]> = {};
  for (const t of tokens) (byField[t.field] = byField[t.field] || []).push(t);
  const keys = Object.keys(byField);
  if (keys.length === 0) return rows;
  return rows.filter((r) =>
    keys.every((f) => byField[f].some((t) => matchToken(r, f, String(t.value)))),
  );
}

function tok(field: string, value: string): FilterToken {
  return { field, value, fieldLabel: field };
}

const ids = (rows: NetworkRow[]) => rows.map((r) => r.id).sort();

describe("network filter predicate (OR within field, AND across fields)", () => {
  const rows = networksConfig.placeholderRows;

  it("no tokens → returns every row unchanged", () => {
    expect(applyFilters(rows, [])).toBe(rows);
  });

  it("Name free-text is a case-insensitive substring match", () => {
    const got = applyFilters(rows, [tok("name", "PROD")]);
    const expected = rows.filter((r) => r.name.toLowerCase().includes("prod"));
    expect(ids(got)).toEqual(ids(expected));
    expect(got.length).toBeGreaterThan(0);
  });

  it("ID free-text is a case-insensitive substring match", () => {
    // take a real id fragment from the data, upper-cased, to prove case-insensitivity
    const frag = rows[0].id.slice(0, 8).toUpperCase();
    const got = applyFilters(rows, [tok("id", frag)]);
    const expected = rows.filter((r) => r.id.toLowerCase().includes(frag.toLowerCase()));
    expect(ids(got)).toEqual(ids(expected));
    expect(got.length).toBeGreaterThan(0);
  });

  it("OR within a field: status ACTIVE OR DOWN matches the union", () => {
    const got = applyFilters(rows, [tok("status", "ACTIVE"), tok("status", "DOWN")]);
    const expected = rows.filter((r) => r.status === "ACTIVE" || r.status === "DOWN");
    expect(ids(got)).toEqual(ids(expected));
    expect(got.length).toBeGreaterThan(0);
  });

  it("Status facet is an EXACT match, not a substring", () => {
    expect(applyFilters(rows, [tok("status", "ACTIV")])).toHaveLength(0);
  });

  it("Admin state facet partitions rows by admin_state_up (Enabled vs Disabled)", () => {
    expect(ids(applyFilters(rows, [tok("admin_state_up", "true")]))).toEqual(
      ids(rows.filter((r) => r.admin_state_up === true)),
    );
    expect(ids(applyFilters(rows, [tok("admin_state_up", "false")]))).toEqual(
      ids(rows.filter((r) => r.admin_state_up === false)),
    );
  });

  it("Visibility facet matches on the DERIVED value (Project/Shared/External), not raw shared/external", () => {
    for (const v of ["Project", "Shared", "External"] as const) {
      const got = applyFilters(rows, [tok("visibility", v)]);
      const expected = rows.filter((r) => networkVisibility(r) === v);
      expect(ids(got)).toEqual(ids(expected));
    }
    // an external+shared row falls under External, never Shared (external wins)
    const externalSet = applyFilters(rows, [tok("visibility", "External")]);
    expect(externalSet.every((r) => r.external)).toBe(true);
    // a Shared match must be shared AND not external
    const sharedSet = applyFilters(rows, [tok("visibility", "Shared")]);
    expect(sharedSet.every((r) => r.shared && !r.external)).toBe(true);
  });

  it("Network type facet is an exact match on the provider type", () => {
    const got = applyFilters(rows, [tok("networkType", "vxlan")]);
    const expected = rows.filter((r) => r.networkType === "vxlan");
    expect(ids(got)).toEqual(ids(expected));
    expect(got.length).toBeGreaterThan(0);
  });

  it("Availability zone facet matches membership in the row's AZ list", () => {
    const got = applyFilters(rows, [tok("availabilityZones", "fra1-a")]);
    const expected = rows.filter((r) => (r.availabilityZones ?? []).includes("fra1-a"));
    expect(ids(got)).toEqual(ids(expected));
    expect(got.length).toBeGreaterThan(0);
  });

  it("AND across fields: status ACTIVE AND visibility External narrows the intersection", () => {
    const got = applyFilters(rows, [tok("status", "ACTIVE"), tok("visibility", "External")]);
    const expected = rows.filter(
      (r) => r.status === "ACTIVE" && networkVisibility(r) === "External",
    );
    expect(ids(got)).toEqual(ids(expected));
    // strictly fewer than the status-only set (AND actually narrows)
    expect(got.length).toBeLessThan(
      applyFilters(rows, [tok("status", "ACTIVE")]).length,
    );
  });

  it("combines a free-text name AND an option facet (AND across the two)", () => {
    const got = applyFilters(rows, [tok("name", "net"), tok("status", "ACTIVE")]);
    const expected = rows.filter(
      (r) => r.name.toLowerCase().includes("net") && r.status === "ACTIVE",
    );
    expect(ids(got)).toEqual(ids(expected));
  });
});
