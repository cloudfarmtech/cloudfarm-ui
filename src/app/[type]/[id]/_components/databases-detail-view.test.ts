/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import { assembleDatabaseDetailView, configurationFitsInstance, defaultBackupName, emptyDatabaseDetailView, type DetailReads } from "./databases-detail-view";
import type * as trove from "@/lib/openstack/trove";

function baseInstance(overrides: Partial<trove.TroveInstance> = {}): trove.TroveInstance {
  return {
    id: "7c2e19a4-6b03-4d18-91af-0e5c7b3d2a61",
    name: "db-primary-eu",
    status: "ACTIVE",
    operating_status: "HEALTHY",
    datastore: { type: "MariaDB", version: "11.4", version_number: "11.4.10" },
    flavor: { id: "flavor-str-id" },
    volume: { size: 100, used: 42 },
    addresses: [{ address: "10.20.4.31", type: "private" }],
    access: { is_public: false, allowed_cidrs: ["10.20.0.0/16"] },
    created: "2025-01-15T09:30:00Z",
    updated: "2025-01-20T16:45:00Z",
    ...overrides,
  };
}

function reads(overrides: Partial<DetailReads> = {}): DetailReads {
  return {
    instance: baseInstance(),
    flavor: { id: null, str_id: "flavor-str-id", name: "db.medium", ram: 8192, vcpus: 2 },
    databases: [],
    users: [],
    backups: [],
    replicaInstances: [],
    replicaOfInstance: null,
    ...overrides,
  };
}

describe("assembleDatabaseDetailView", () => {
  // The NAME alone reaches the slot; the specs are the flavor dialog's business
  // and ride the link's title.
  it("resolves the flavor by the join it was fetched with, never a raw id", () => {
    const view = assembleDatabaseDetailView(reads());
    expect(view.flavorName).toBe("db.medium");
    expect(view.flavorSpecs).toBe("2 vCPU · 8 GB");
    expect(view.flavorStrId).toBe("flavor-str-id");
  });

  it("falls back to the raw flavor id when the flavor read failed, and claims no specs", () => {
    const view = assembleDatabaseDetailView(reads({ flavor: null }));
    expect(view.flavorName).toBe("flavor-str-id");
    expect(view.flavorSpecs).toBe("");
  });

  it("omits the second status chip's value when operating_status is blank", () => {
    const view = assembleDatabaseDetailView(
      reads({ instance: baseInstance({ status: "RESIZE", operating_status: "" }) }),
    );
    expect(view.operatingStatus).toBe("");
  });

  it("defaults operatingStatus to empty when the field is entirely absent", () => {
    const instance = baseInstance();
    delete instance.operating_status;
    const view = assembleDatabaseDetailView(reads({ instance }));
    expect(view.operatingStatus).toBe("");
  });

  it("derives role standalone/primary/replica from replica_of and replicas[]", () => {
    expect(assembleDatabaseDetailView(reads()).role).toBe("standalone");

    const primary = assembleDatabaseDetailView(
      reads({ instance: baseInstance({ replicas: [{ id: "r1" }, { id: "r2" }] }) }),
    );
    expect(primary.role).toBe("primary");

    const replica = assembleDatabaseDetailView(
      reads({
        instance: baseInstance({ replica_of: { id: "primary-id" } }),
        replicaOfInstance: baseInstance({ id: "primary-id", name: "db-primary-eu" }),
      }),
    );
    expect(replica.role).toBe("replica");
    expect(replica.replicaOfName).toBe("db-primary-eu");
  });

  it("never surfaces an address slot that Trove didn't return", () => {
    const instance = baseInstance();
    delete instance.addresses;
    const view = assembleDatabaseDetailView(reads({ instance }));
    expect(view.publicAddress).toBeNull();
    expect(view.privateAddresses).toEqual([]);
    expect(view.networkId).toBeNull();
  });

  // Trove appends every private fixed IP of a port FIRST and only then that
  // port's floating IP (trove/instance/models.py:165-178), so `addresses[0]` is
  // ALWAYS private — including on a public instance. Reading the connection
  // address off index 0 showed the one address an outside client cannot reach.
  it("takes the connection address from the PUBLIC entry, not the first one", () => {
    const instance = baseInstance({
      addresses: [
        { address: "10.20.4.31", type: "private", network: "net-a" },
        { address: "203.0.113.40", type: "public" },
      ],
    });
    const view = assembleDatabaseDetailView(reads({ instance }));
    expect(view.publicAddress).toBe("203.0.113.40");
    expect(view.privateAddresses).toEqual(["10.20.4.31"]);
  });

  it("keeps every private address, not just the first — an instance can hold several ports", () => {
    const instance = baseInstance({
      addresses: [
        { address: "10.20.4.31", type: "private", network: "net-a" },
        { address: "10.30.9.7", type: "private", network: "net-b" },
      ],
    });
    const view = assembleDatabaseDetailView(reads({ instance }));
    expect(view.privateAddresses).toEqual(["10.20.4.31", "10.30.9.7"]);
    // The network id still comes off the FIRST private entry that carries one.
    expect(view.networkId).toBe("net-a");
  });

  it("has no public address on a private instance", () => {
    const instance = baseInstance({
      addresses: [{ address: "10.20.4.31", type: "private", network: "net-a" }],
    });
    expect(assembleDatabaseDetailView(reads({ instance })).publicAddress).toBeNull();
  });

  // `addresses[].network` is the Neutron NETWORK ID, and it is the only read
  // that tells us which network a database lives on — the Create Replica
  // dialog defaults its network picker from it.
  it("reads the network id off the private address entry", () => {
    const instance = baseInstance({
      addresses: [{ address: "10.20.4.31", type: "private", network: "net-a" }],
    });
    expect(assembleDatabaseDetailView(reads({ instance })).networkId).toBe("net-a");
  });

  it("ignores a public address entry, which carries no network", () => {
    const instance = baseInstance({
      addresses: [
        { address: "203.0.113.9", type: "public" },
        { address: "10.20.4.31", type: "private", network: "net-a" },
      ],
    });
    expect(assembleDatabaseDetailView(reads({ instance })).networkId).toBe("net-a");
  });

  it("has no network id while the instance is still building", () => {
    const instance = baseInstance({ status: "BUILD", addresses: [] });
    expect(assembleDatabaseDetailView(reads({ instance })).networkId).toBeNull();
  });

  it("surfaces the fault block only in the ERROR state", () => {
    const withFault = assembleDatabaseDetailView(
      reads({ instance: baseInstance({ status: "ERROR", fault: { message: "guest agent timed out", details: "…" } }) }),
    );
    expect(withFault.fault).toEqual({ message: "guest agent timed out", details: "…" });

    const noFault = assembleDatabaseDetailView(reads());
    expect(noFault.fault).toBeNull();
  });

  it("maps sub-resource reads through verbatim", () => {
    const view = assembleDatabaseDetailView(
      reads({
        databases: [{ name: "app_prod" }],
        users: [{ name: "app_rw", host: "%", databases: [{ name: "app_prod" }] }],
        backups: [{ id: "b1", name: "nightly", status: "COMPLETED", size: 3.1, created: "2026-08-04T02:00:00Z", instance_id: "x" }],
        replicaInstances: [baseInstance({ id: "rep-1", name: "db-replica-eu-1", status: "ACTIVE" })],
      }),
    );
    expect(view.databases).toEqual([{ name: "app_prod" }]);
    expect(view.users).toEqual([{ name: "app_rw", host: "%", databases: ["app_prod"] }]);
    expect(view.backups[0]).toMatchObject({ id: "b1", name: "nightly", status: "COMPLETED" });
    expect(view.replicas[0]).toEqual({ id: "rep-1", name: "db-replica-eu-1", status: "ACTIVE" });
  });
});

describe("emptyDatabaseDetailView", () => {
  it("carries the requested id with every other field at a safe empty default", () => {
    const view = emptyDatabaseDetailView("some-id");
    expect(view.id).toBe("some-id");
    expect(view.databases).toEqual([]);
    expect(view.fault).toBeNull();
  });
});

describe("defaultBackupName", () => {
  it("stamps the instance name with the local date and minute", () => {
    // 08:27:41 local: the seconds are dropped, so the name stays at minute
    // resolution.
    const at = new Date(2026, 8, 3, 8, 27, 41);
    expect(defaultBackupName("appdb", at)).toBe("appdb-20260903-0827");
  });

  it("zero-pads every component so names sort chronologically as text", () => {
    expect(defaultBackupName("db", new Date(2026, 0, 7, 4, 5))).toBe("db-20260107-0405");
  });

  it("gives two backups of the same instance different names a minute apart", () => {
    const first = defaultBackupName("appdb", new Date(2026, 8, 3, 8, 27));
    const second = defaultBackupName("appdb", new Date(2026, 8, 3, 8, 28));
    expect(first).not.toBe(second);
  });
});

describe("configurationFitsInstance", () => {
  const instance = { datastoreType: "MariaDB", datastoreVersion: "11.8" };

  it("accepts a group registered for the instance's own datastore version", () => {
    expect(
      configurationFitsInstance({ datastore_name: "MariaDB", datastore_version_name: "11.8" }, instance),
    ).toEqual({ fits: true });
  });

  it("refuses the version drift Trove refuses, and says which version the group is for", () => {
    // A group registered for MariaDB 11.4 can sit on an 11.8 instance, and
    // detaching it could not be undone.
    const verdict = configurationFitsInstance(
      { datastore_name: "MariaDB", datastore_version_name: "11.4" },
      instance,
    );
    expect(verdict.fits).toBe(false);
    expect(verdict.reason).toBe("For MariaDB 11.4 — this database runs MariaDB 11.8");
  });

  it("refuses a matching version name under a different datastore", () => {
    expect(
      configurationFitsInstance({ datastore_name: "MySQL", datastore_version_name: "11.8" }, instance).fits,
    ).toBe(false);
  });

  it("offers a group that declares no datastore at all — Trove is the authority, not the picker", () => {
    expect(configurationFitsInstance({}, instance)).toEqual({ fits: true });
  });
});
