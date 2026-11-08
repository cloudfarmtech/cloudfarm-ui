/**
 * @vitest-environment node
 */
/**
 * database-configuration-detail-view.test.ts — the pure assembler behind
 * `/database-configurations/[id]`.
 *
 * The load-bearing cases are the ones where a plausible-looking default would
 * mislead: an absent attachment count rendered as `0` (making a delete look
 * safe when it will 400), and a masked value treated as data (which a full PUT
 * would then persist over the real one).
 */

import { test, expect, describe } from "vitest";

import type { TroveConfiguration, TroveVersionParameter } from "@/lib/openstack/trove";
import {
  assembleDatabaseConfigurationDetailView,
  emptyDatabaseConfigurationDetailView,
  isMaskedValue,
  type ConfigurationDetailReads,
} from "./database-configuration-detail-view";

function group(over: Partial<TroveConfiguration> = {}): TroveConfiguration {
  return {
    id: "cfg-1",
    name: "tuned",
    description: "read replicas",
    datastore_name: "MariaDB",
    datastore_version_name: "11.4",
    datastore_version_id: "ver-1",
    datastore_version_number: "11.4.10",
    created: "2025-01-15T09:30:00",
    updated: "2025-01-15T09:45:00",
    instance_count: 2,
    values: { max_connections: 200 },
    ...over,
  };
}

function reads(over: Partial<ConfigurationDetailReads> = {}): ConfigurationDetailReads {
  return {
    configuration: group(),
    instances: [],
    catalogue: new Map(),
    ...over,
  };
}

function param(p: Partial<TroveVersionParameter> & { name: string }): TroveVersionParameter {
  return { type: "integer", ...p };
}

describe("assembleDatabaseConfigurationDetailView", () => {
  test("fuses the datastore label and keeps both facets", () => {
    const v = assembleDatabaseConfigurationDetailView(reads());
    expect(v.datastoreLabel).toBe("MariaDB 11.4");
    expect(v.datastoreName).toBe("MariaDB");
    expect(v.datastoreVersion).toBe("11.4");
    expect(v.datastoreVersionNumber).toBe("11.4.10");
  });

  test("leaves timestamps unparsed for toUtcDate", () => {
    // Trove emits NAIVE datetimes; `new Date` would read them as browser-local.
    const v = assembleDatabaseConfigurationDetailView(reads());
    expect(v.createdAt).toBe("2025-01-15T09:30:00");
    expect(v.updatedAt).toBe("2025-01-15T09:45:00");
  });

  test("an absent instance_count is null, NEVER 0", () => {
    // A fabricated 0 would imply the group is safe to delete when Trove will
    // 400 — the one number on this screen that must not be invented.
    const v = assembleDatabaseConfigurationDetailView(
      reads({ configuration: group({ instance_count: undefined }) }),
    );
    expect(v.instanceCount).toBeNull();
  });

  test("a real zero count is preserved", () => {
    const v = assembleDatabaseConfigurationDetailView(
      reads({ configuration: group({ instance_count: 0 }) }),
    );
    expect(v.instanceCount).toBe(0);
  });

  test("sorts parameters by name, so the order is stable across refetches", () => {
    // Trove serializes `values` from a dict whose order follows the underlying
    // query, which is not guaranteed stable between reads.
    const v = assembleDatabaseConfigurationDetailView(
      reads({ configuration: group({ values: { zzz: 1, aaa: 2, mmm: 3 } }) }),
    );
    expect(v.parameters.map((p) => p.name)).toEqual(["aaa", "mmm", "zzz"]);
  });

  test("enriches a parameter from the catalogue", () => {
    const v = assembleDatabaseConfigurationDetailView(
      reads({
        catalogue: new Map([
          ["max_connections", param({ name: "max_connections", min: 1, max: 100, restart_required: true })],
        ]),
      }),
    );
    expect(v.parameters[0]).toMatchObject({
      name: "max_connections",
      value: "200",
      type: "integer",
      min: 1,
      max: 100,
      restartRequired: true,
    });
  });

  test("keeps an off-catalogue parameter, with unknown type and restart flag", () => {
    // Hiding it would make the group look smaller than it is — and it is
    // exactly the row a user needs to remove. `restartRequired` is null
    // (unknown), which is NOT the same as false.
    const v = assembleDatabaseConfigurationDetailView(
      reads({ configuration: group({ values: { legacy_param: "x" } }) }),
    );
    expect(v.parameters[0]).toMatchObject({
      name: "legacy_param",
      type: null,
      restartRequired: null,
    });
  });

  test("flags a masked value", () => {
    const v = assembleDatabaseConfigurationDetailView(
      reads({ configuration: group({ values: { innodb_ft_min_token_size: "***" } }) }),
    );
    expect(v.parameters[0].masked).toBe(true);
  });

  test("does not flag a value that merely contains asterisks", () => {
    // A "contains ***" heuristic would refuse to write back a value the user
    // genuinely set.
    const v = assembleDatabaseConfigurationDetailView(
      reads({ configuration: group({ values: { charset: "a***b" } }) }),
    );
    expect(v.parameters[0].masked).toBe(false);
  });

  test("a group with no values has no parameters and does not throw", () => {
    const v = assembleDatabaseConfigurationDetailView(
      reads({ configuration: group({ values: undefined }) }),
    );
    expect(v.parameters).toEqual([]);
  });

  test("maps the attached-instance rows", () => {
    const v = assembleDatabaseConfigurationDetailView(
      reads({ instances: [{ id: "db-1", name: "buzz" }] }),
    );
    expect(v.instances).toEqual([{ id: "db-1", name: "buzz" }]);
  });

  test("a null description becomes the empty string, for the shared miss dash", () => {
    const v = assembleDatabaseConfigurationDetailView(
      reads({ configuration: group({ description: null }) }),
    );
    expect(v.description).toBe("");
  });
});

describe("isMaskedValue", () => {
  test("matches only the exact sentinel", () => {
    expect(isMaskedValue("***")).toBe(true);
    expect(isMaskedValue("****")).toBe(false);
    expect(isMaskedValue("a***")).toBe(false);
    expect(isMaskedValue("")).toBe(false);
  });
});

describe("emptyDatabaseConfigurationDetailView", () => {
  test("carries the id and no fabricated count", () => {
    const v = emptyDatabaseConfigurationDetailView("cfg-9");
    expect(v.id).toBe("cfg-9");
    expect(v.instanceCount).toBeNull();
    expect(v.parameters).toEqual([]);
  });
});
