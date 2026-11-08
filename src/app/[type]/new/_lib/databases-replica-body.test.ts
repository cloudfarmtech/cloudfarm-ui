/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  buildDatabaseReplicaBody,
  type DatabaseReplicaCreateInput,
} from "./databases-replica-body";

function input(over: Partial<DatabaseReplicaCreateInput> = {}): DatabaseReplicaCreateInput {
  return {
    name: "appdb-prod-replica",
    sourceId: "00000000-1111-4222-8333-444444444444",
    networkId: "00000000-1111-4222-8333-555555555555",
    ...over,
  };
}

describe("buildDatabaseReplicaBody — the three required inputs", () => {
  it("builds the minimal usable body", () => {
    expect(buildDatabaseReplicaBody(input())).toEqual({
      name: "appdb-prod-replica",
      replica_of: "00000000-1111-4222-8333-444444444444",
      nics: [{ network_id: "00000000-1111-4222-8333-555555555555" }],
    });
  });

  it("trims the name, as the create body does", () => {
    expect(buildDatabaseReplicaBody(input({ name: "  appdb-prod-replica  " })).name).toBe(
      "appdb-prod-replica",
    );
  });

  it("sends exactly one nic, never an ip_address", () => {
    const body = buildDatabaseReplicaBody(input());
    expect(body.nics).toHaveLength(1);
    expect(Object.keys(body.nics[0])).toEqual(["network_id"]);
  });
});

/**
 * Each of these keys makes Trove reject the whole request, so merging the two
 * body builders has to fail here rather than in production.
 */
describe("buildDatabaseReplicaBody — the keys Trove rejects for a replica", () => {
  it.each(["flavorRef", "datastore", "volume", "locality", "users", "databases"])(
    "never emits %s",
    (key) => {
      const body = buildDatabaseReplicaBody(
        input({ allowedCidrs: ["10.0.0.0/8"], configurationId: "cfg-1" }),
      );
      expect(body).not.toHaveProperty(key);
    },
  );

  it("never emits availability_zone or replica_count", () => {
    const body = buildDatabaseReplicaBody(input());
    expect(body).not.toHaveProperty("availability_zone");
    expect(body).not.toHaveProperty("replica_count");
  });
});

describe("buildDatabaseReplicaBody — access", () => {
  it("omits access entirely when no CIDR is given", () => {
    expect(buildDatabaseReplicaBody(input({ allowedCidrs: [] }))).not.toHaveProperty("access");
    expect(buildDatabaseReplicaBody(input())).not.toHaveProperty("access");
  });

  it("sends only allowed_cidrs — never is_public", () => {
    const body = buildDatabaseReplicaBody(input({ allowedCidrs: ["10.20.0.0/16"] }));
    expect(body.access).toEqual({ allowed_cidrs: ["10.20.0.0/16"] });
  });

  it("trims and drops blank ranges", () => {
    const body = buildDatabaseReplicaBody(
      input({ allowedCidrs: ["  10.20.0.0/16  ", "", "   ", "10.30.4.0/24"] }),
    );
    expect(body.access).toEqual({ allowed_cidrs: ["10.20.0.0/16", "10.30.4.0/24"] });
  });
});

describe("buildDatabaseReplicaBody — configuration", () => {
  it("sends `configuration`, never `configuration_id`", () => {
    const body = buildDatabaseReplicaBody(input({ configurationId: "cfg-1" }));
    expect(body.configuration).toBe("cfg-1");
    expect(body).not.toHaveProperty("configuration_id");
  });

  it("omits the key when no group is chosen", () => {
    expect(buildDatabaseReplicaBody(input({ configurationId: "" }))).not.toHaveProperty(
      "configuration",
    );
    expect(buildDatabaseReplicaBody(input())).not.toHaveProperty("configuration");
  });
});
