/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import { toDatabaseConfigurationRow } from "./use-database-configurations";
import type { TroveConfiguration } from "@/lib/openstack/trove";

/**
 * Row mapping for the Trove configuration-group list. This is API mapping, so a
 * unit test covers it; the surface is read-only and has no mutation to exercise.
 *
 * The fixture below is a collection item as Trove returns it, without `values`
 * and `instance_count` — both are get-one only and MUST NOT appear.
 */

const collectionItem: TroveConfiguration = {
  id: "00000000-1111-4222-8333-444444444444",
  name: "test",
  description: "test",
  created: "2025-01-15T08:49:38",
  updated: "2025-01-15T08:59:01",
  datastore_version_id: "00000000-2222-4222-8333-444444444444",
  datastore_name: "MariaDB",
  datastore_version_name: "11.4",
};

describe("toDatabaseConfigurationRow", () => {
  it("maps a collection item", () => {
    expect(toDatabaseConfigurationRow(collectionItem)).toEqual({
      id: "00000000-1111-4222-8333-444444444444",
      name: "test",
      description: "test",
      datastoreLabel: "MariaDB 11.4",
      datastoreName: "MariaDB",
      datastoreVersion: "11.4",
      created: "2025-01-15T08:49:38",
      updated: "2025-01-15T08:59:01",
      // No counts passed: the join has not settled, so the count is UNKNOWN.
      appliedCount: null,
    });
  });

  describe("Applied To — the count that must never be invented", () => {
    it("counts the databases attached to this group", () => {
      const counts = new Map([[collectionItem.id, 3]]);
      expect(toDatabaseConfigurationRow(collectionItem, counts).appliedCount).toBe(3);
    });

    it("is 0 for a group the settled join did not mention — that is 'Not in use'", () => {
      // The join RESOLVED and this group appeared in no instance's
      // `configuration.id`, so zero is a fact here, not an absence.
      expect(toDatabaseConfigurationRow(collectionItem, new Map()).appliedCount).toBe(0);
    });

    it("is null — never 0 — while the join is unsettled or failed", () => {
      // Load-bearing: Trove 400s a delete while a group is attached, so a
      // fabricated 0 would say "safe to remove" about a group the API refuses
      // to delete.
      expect(toDatabaseConfigurationRow(collectionItem, null).appliedCount).toBeNull();
      expect(toDatabaseConfigurationRow(collectionItem).appliedCount).toBeNull();
    });
  });

  it("fuses datastore name and version into one label", () => {
    expect(
      toDatabaseConfigurationRow({
        ...collectionItem,
        datastore_name: "PostgreSQL",
        datastore_version_name: "17",
      }).datastoreLabel,
    ).toBe("PostgreSQL 17");
  });

  it("keeps the datastore parts split, because the two facets filter independently", () => {
    // "11.4" repeats across datastores, so a fused facet value could not
    // express "every PostgreSQL group".
    const row = toDatabaseConfigurationRow(collectionItem);
    expect(row.datastoreName).toBe("MariaDB");
    expect(row.datastoreVersion).toBe("11.4");
  });

  it("normalises a null description to the empty string, so the cell shows the shared dash", () => {
    expect(toDatabaseConfigurationRow({ ...collectionItem, description: null }).description).toBe("");
    expect(toDatabaseConfigurationRow({ ...collectionItem, description: undefined }).description).toBe("");
  });

  it("does not invent a label when the datastore fields are absent", () => {
    const row = toDatabaseConfigurationRow({
      id: "x",
      name: "bare",
      datastore_name: undefined,
      datastore_version_name: undefined,
    });
    // Empty, NOT "undefined undefined" — the column renders its own "—".
    expect(row.datastoreLabel).toBe("");
    expect(row.datastoreName).toBe("");
    expect(row.datastoreVersion).toBe("");
  });

  it("trims the fused label when only one datastore part is present", () => {
    expect(
      toDatabaseConfigurationRow({ ...collectionItem, datastore_version_name: undefined }).datastoreLabel,
    ).toBe("MariaDB");
    expect(
      toDatabaseConfigurationRow({ ...collectionItem, datastore_name: undefined }).datastoreLabel,
    ).toBe("11.4");
  });

  it("passes Trove's naive timestamps through UNPARSED", () => {
    // The raw string must survive the mapper so the cell can use `toUtcDate`.
    // Parsing here with `new Date` would read "no Z" as browser-local.
    const row = toDatabaseConfigurationRow(collectionItem);
    expect(row.created).toBe("2025-01-15T08:49:38");
    expect(row.updated).toBe("2025-01-15T08:59:01");
    expect(row.created).not.toContain("Z");
  });

  it("falls back to empty strings when timestamps are absent", () => {
    const row = toDatabaseConfigurationRow({ ...collectionItem, created: undefined, updated: undefined });
    expect(row.created).toBe("");
    expect(row.updated).toBe("");
  });

  it("never surfaces get-one-only fields on a collection row", () => {
    // `values` and `instance_count` exist only on GET /configurations/{id}.
    // Mapping them here would build a column that is permanently blank in
    // production.
    const row = toDatabaseConfigurationRow({
      ...collectionItem,
      values: { max_connections: 512 },
      instance_count: 1,
    });
    expect(row).not.toHaveProperty("values");
    expect(row).not.toHaveProperty("instanceCount");
    expect(row).not.toHaveProperty("instance_count");
  });
});
