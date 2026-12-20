/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import { buildDatabaseCreateBody, type DatabaseCreateInput } from "./databases-create-body";

function input(over: Partial<DatabaseCreateInput> = {}): DatabaseCreateInput {
  return {
    name: "appdb-prod",
    datastoreType: "MariaDB",
    datastoreVersion: "11.4",
    flavorStrId: "00000000-1111-4222-8333-444444444444",
    volumeSizeGb: 20,
    networkId: "00000000-1111-4222-8333-555555555555",
    user: "appdb_app",
    password: "s3cr3t-value",
    host: "%",
    schema: "appdb",
    availabilityZone: "fra1-a",
    ...over,
  };
}

describe("buildDatabaseCreateBody — the six required inputs", () => {
  it("builds the minimal usable body", () => {
    expect(buildDatabaseCreateBody(input())).toEqual({
      name: "appdb-prod",
      datastore: { type: "MariaDB", version: "11.4" },
      flavorRef: "00000000-1111-4222-8333-444444444444",
      volume: { size: 20 },
      nics: [{ network_id: "00000000-1111-4222-8333-555555555555" }],
      users: [
        {
          name: "appdb_app",
          password: "s3cr3t-value",
          host: "%",
          databases: [{ name: "appdb" }],
        },
      ],
      databases: [{ name: "appdb" }],
      availability_zone: "fra1-a",
    });
  });

  it("sends nics — omitting it yields an instance nothing can connect to", () => {
    const body = buildDatabaseCreateBody(input());
    expect(body.nics).toHaveLength(1);
    expect(body.nics[0].network_id).toBe("00000000-1111-4222-8333-555555555555");
  });

  it("sends the flavor's str_id as flavorRef", () => {
    // A flavor's integer `id` can be `null`, so only the `str_id` is usable.
    const body = buildDatabaseCreateBody(input({ flavorStrId: "abc-str-id" }));
    expect(body.flavorRef).toBe("abc-str-id");
  });

  it("trims name and schema", () => {
    const body = buildDatabaseCreateBody(input({ name: "  appdb-prod  ", schema: " appdb " }));
    expect(body.name).toBe("appdb-prod");
    expect(body.databases).toEqual([{ name: "appdb" }]);
  });
});

describe("buildDatabaseCreateBody — the initial credential path", () => {
  it("grants the initial user on the schema created in the SAME request", () => {
    // Trove 400s when users[].databases[] references an undeclared schema.
    const body = buildDatabaseCreateBody(input({ schema: "analytics" }));
    expect(body.users[0].databases).toEqual([{ name: "analytics" }]);
    expect(body.databases).toEqual([{ name: "analytics" }]);
  });

  it("omits host entirely when there is none — PostgreSQL users reject it", () => {
    const body = buildDatabaseCreateBody(input({ host: undefined }));
    expect(body.users[0]).not.toHaveProperty("host");
  });

  it("omits host when it is blank rather than sending an empty string", () => {
    const body = buildDatabaseCreateBody(input({ host: "   " }));
    expect(body.users[0]).not.toHaveProperty("host");
  });
});

describe("buildDatabaseCreateBody — the configuration key", () => {
  it("sends `configuration`, NEVER the advertised-but-dead `configuration_id`", () => {
    // The schema advertises configuration_id; the controller only reads
    // `configuration`. Sending the advertised key attaches nothing and still
    // returns 200 — a silent no-op that looks like success.
    const body = buildDatabaseCreateBody(input({ configurationId: "cfg-1" }));
    expect(body.configuration).toBe("cfg-1");
    expect(body).not.toHaveProperty("configuration_id");
  });

  it("omits the key entirely when no group was chosen", () => {
    expect(buildDatabaseCreateBody(input())).not.toHaveProperty("configuration");
  });
});

describe("buildDatabaseCreateBody — access ranges", () => {
  it("sends allowed_cidrs when ranges were added", () => {
    const body = buildDatabaseCreateBody(input({ allowedCidrs: ["10.20.0.0/24", "10.99.0.0/16"] }));
    expect(body.access).toEqual({ allowed_cidrs: ["10.20.0.0/24", "10.99.0.0/16"] });
  });

  it("omits access entirely when no range was added", () => {
    // An empty array would be an explicit "no ranges", which is NOT what an
    // untouched Advanced section means.
    expect(buildDatabaseCreateBody(input({ allowedCidrs: [] }))).not.toHaveProperty("access");
    expect(buildDatabaseCreateBody(input())).not.toHaveProperty("access");
  });

  it("drops blank entries and trims the rest", () => {
    const body = buildDatabaseCreateBody(input({ allowedCidrs: [" 10.20.0.0/24 ", "", "  "] }));
    expect(body.access).toEqual({ allowed_cidrs: ["10.20.0.0/24"] });
  });
});

describe("buildDatabaseCreateBody — availability zone", () => {
  it("always sends the explicitly chosen AZ", () => {
    // AZ is a required explicit choice: there is no "let the scheduler pick"
    // option to represent as an omission.
    expect(buildDatabaseCreateBody(input({ availabilityZone: "fra1-c" })).availability_zone).toBe(
      "fra1-c",
    );
  });
});

describe("buildDatabaseCreateBody — restore", () => {
  const BACKUP = "7f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f";

  it("adds restorePoint with the raw backup uuid and leaves every other key as it was", () => {
    const plain = buildDatabaseCreateBody(input());
    const restored = buildDatabaseCreateBody(input({ restoreBackupId: BACKUP }));
    expect(restored.restorePoint).toEqual({ backupRef: BACKUP });
    const { restorePoint, ...rest } = restored;
    expect(restorePoint).toBeDefined();
    expect(rest).toEqual(plain);
  });

  it("sends no restorePoint on a plain create", () => {
    expect(buildDatabaseCreateBody(input())).not.toHaveProperty("restorePoint");
    expect(buildDatabaseCreateBody(input({ restoreBackupId: "" }))).not.toHaveProperty("restorePoint");
  });
});
