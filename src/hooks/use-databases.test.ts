/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import { flavorMap, toDatabaseRow } from "./use-databases";
import type { TroveFlavor, TroveInstance } from "@/lib/openstack/trove";

/**
 * `toDatabaseRow` is the `/databases` list's API mapping. The cases below are
 * wire shapes Trove really returns, not hypotheticals.
 */

function instance(over: Partial<TroveInstance> = {}): TroveInstance {
  return {
    id: "i-1",
    name: "appdb",
    status: "ACTIVE",
    datastore: { type: "MariaDB", version: "11.4" },
    flavor: { id: "6b4c2e18-0a4d-4a9c-9b1e-3f0d5c7a1b22" },
    volume: { size: 40 },
    addresses: [{ address: "10.0.0.24", type: "private" }],
    created: "2026-05-12T09:20:00Z",
    ...over,
  };
}

const FLAVORS: TroveFlavor[] = [
  // The shape that breaks a naive join: a UUID-based flavor whose integer
  // `id` is null and whose real identifier is `str_id`.
  {
    id: null,
    str_id: "6b4c2e18-0a4d-4a9c-9b1e-3f0d5c7a1b22",
    name: "db.medium",
    ram: 4096,
    vcpus: 2,
  },
  // The legacy shape that a naive join happens to get right.
  { id: 7, str_id: "7", name: "legacy.small", ram: 2048, vcpus: 1 },
];

describe("toDatabaseRow — flavor join", () => {
  it("resolves a UUID flavor by str_id even though its integer id is null", () => {
    const row = toDatabaseRow(instance(), flavorMap(FLAVORS));
    expect(row.flavorName).toBe("db.medium");
  });

  it("resolves a legacy integer-id flavor by its str_id string", () => {
    const row = toDatabaseRow(instance({ flavor: { id: "7" } }), flavorMap(FLAVORS));
    expect(row.flavorName).toBe("legacy.small");
  });

  it("falls back to the raw id when the flavor catalogue read failed", () => {
    const row = toDatabaseRow(instance(), flavorMap([]));
    expect(row.flavorName).toBe("6b4c2e18-0a4d-4a9c-9b1e-3f0d5c7a1b22");
  });

  it("renders an em dash when the instance carries no flavor id at all", () => {
    const row = toDatabaseRow(
      instance({ flavor: undefined as unknown as TroveInstance["flavor"] }),
      flavorMap(FLAVORS),
    );
    expect(row.flavorName).toBe("—");
  });

  // The row carries the NAME and nothing else: a flavor reads the same on every
  // list, and its specs reach the reader through the flavor dialog the cell opens.
  it("carries only the name — no composed label, no specs half", () => {
    const row = toDatabaseRow(instance(), flavorMap(FLAVORS)) as unknown as Record<string, unknown>;
    expect(row.flavorLabel).toBeUndefined();
    expect(row.flavorSpecs).toBeUndefined();
  });
});

describe("toDatabaseRow — status pair", () => {
  it("carries a blank operating status through as an empty string", () => {
    // Trove blanks `operating_status` for the WHOLE duration of every
    // transition; the row must not invent a placeholder for it.
    const row = toDatabaseRow(instance({ status: "BUILD" }), flavorMap(FLAVORS));
    expect(row.status).toBe("BUILD");
    expect(row.operatingStatus).toBe("");
  });

  it("preserves a populated operating status verbatim", () => {
    const row = toDatabaseRow(instance({ operating_status: "HEALTHY" }), flavorMap(FLAVORS));
    expect(row.operatingStatus).toBe("HEALTHY");
  });
});

describe("toDatabaseRow — remaining fields", () => {
  it("renders datastore type and version as one value", () => {
    expect(toDatabaseRow(instance(), flavorMap(FLAVORS)).datastoreLabel).toBe("MariaDB 11.4");
  });

  it("prefers hostname over addresses when DNS support is on", () => {
    const row = toDatabaseRow(instance({ hostname: "appdb.db.example" }), flavorMap(FLAVORS));
    expect(row.address).toBe("appdb.db.example");
  });

  it("falls back to the first address when there is no hostname", () => {
    expect(toDatabaseRow(instance(), flavorMap(FLAVORS)).address).toBe("10.0.0.24");
  });

  it("yields an empty address when the instance has neither", () => {
    const row = toDatabaseRow(instance({ addresses: undefined }), flavorMap(FLAVORS));
    expect(row.address).toBe("");
  });

  it("treats a missing access object as not public", () => {
    expect(toDatabaseRow(instance(), flavorMap(FLAVORS)).isPublic).toBe(false);
  });

  it("reports public access when access.is_public is set", () => {
    const row = toDatabaseRow(instance({ access: { is_public: true } }), flavorMap(FLAVORS));
    expect(row.isPublic).toBe(true);
  });

  it("derives role standalone / primary / replica from the replication fields", () => {
    expect(toDatabaseRow(instance(), flavorMap(FLAVORS)).role).toBe("standalone");
    expect(
      toDatabaseRow(instance({ replicas: [{ id: "i-2" }] }), flavorMap(FLAVORS)).role,
    ).toBe("primary");
    expect(
      toDatabaseRow(instance({ replica_of: { id: "i-1" } }), flavorMap(FLAVORS)).role,
    ).toBe("replica");
  });

  it("keeps volume size null when the instance has no volume", () => {
    const row = toDatabaseRow(instance({ volume: undefined }), flavorMap(FLAVORS));
    expect(row.volumeSize).toBeNull();
  });
});

describe("toDatabaseRow — configuration group", () => {
  it("carries the attached group's id as well as its name — both ship inline on the collection read", () => {
    const row = toDatabaseRow(
      instance({ configuration: { id: "cfg-1", name: "mariadb-prod-tuning" } }),
      flavorMap(FLAVORS),
    );
    expect(row.configurationName).toBe("mariadb-prod-tuning");
    expect(row.configurationId).toBe("cfg-1");
  });

  it("leaves both null when no group is attached", () => {
    const row = toDatabaseRow(instance(), flavorMap(FLAVORS));
    expect(row.configurationName).toBeNull();
    expect(row.configurationId).toBeNull();
  });
});
