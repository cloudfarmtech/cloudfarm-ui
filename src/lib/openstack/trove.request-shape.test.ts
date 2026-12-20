/**
 * @vitest-environment node
 */
/**
 * trove.request-shape.test.ts — the exact request each Trove call sends.
 *
 * Characterization tests: every request-issuing function not already pinned by
 * the other `trove.*.test.ts` files gets its full path (with encoding), HTTP
 * method, JSON body and headers asserted here, so a refactor of `trove.ts`
 * cannot change a wire request without a test noticing.
 *
 * Trove sends no version header, so every request here asserts that no
 * `headers` option is set.
 *
 * Mocks `apiFetch` and `troveBase`; no browser, no network.
 */

import { vi, expect, describe, it, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(async () => ({})) };
});
vi.mock("@/lib/openstack/catalog", () => ({
  troveBase: () => "/api/openstack/RegionOne/trove/v1.0/proj-a-0001",
  serviceBase: () => "/api/openstack/RegionOne/trove/v1.0",
}));

import { apiFetch } from "@/lib/api";
import {
  createDatabase,
  createUser,
  deleteBackup,
  deleteDatabase,
  deleteInstance,
  getConfiguration,
  getFlavor,
  getInstance,
  instanceAction,
  listAssociatedFlavors,
  listDatabases,
  listDatastores,
  listFlavors,
  listInstanceBackups,
  listUsers,
  updateInstance,
  upgradeDatastoreVersion,
} from "./trove";

const mockApiFetch = vi.mocked(apiFetch);
const BASE = "/api/openstack/RegionOne/trove/v1.0/proj-a-0001";

/** An id carrying a slash, a space and a `?` — each must be percent-encoded. */
const ODD_ID = "a/b c?d";
const ODD_ID_ENC = "a%2Fb%20c%3Fd";

beforeEach(() => {
  mockApiFetch.mockReset();
  mockApiFetch.mockResolvedValue({});
});

/** The n-th request as path, method, parsed body and headers. */
function request(n = 0) {
  const [path, options] = mockApiFetch.mock.calls[n];
  const body = options?.body;
  return {
    path,
    method: options?.method,
    body: typeof body === "string" ? (JSON.parse(body) as unknown) : body,
    headers: options?.headers,
  };
}

/** Asserts a single plain GET of `path`: no method, no body, no headers. */
function expectSingleGet(path: string) {
  expect(mockApiFetch).toHaveBeenCalledTimes(1);
  expect(request()).toEqual({ path, method: undefined, body: undefined, headers: undefined });
}

/* --------------------------------- instances -------------------------------- */

describe("getInstance", () => {
  it("GETs /instances/{id} with no body or headers", async () => {
    await getInstance("inst-1");
    expectSingleGet(`${BASE}/instances/inst-1`);
  });

  it("percent-encodes the instance id", async () => {
    await getInstance(ODD_ID);
    expectSingleGet(`${BASE}/instances/${ODD_ID_ENC}`);
  });
});

describe("updateInstance", () => {
  it("PUTs the attribute wrapped in an `instance` envelope", async () => {
    await updateInstance("inst-1", { name: "renamed" });
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(request()).toEqual({
      path: `${BASE}/instances/inst-1`,
      method: "PUT",
      body: { instance: { name: "renamed" } },
      headers: undefined,
    });
  });

  it("keeps an explicit null, which is how a replica is detached", async () => {
    await updateInstance("inst-1", { replica_of: null });
    expect(request().body).toEqual({ instance: { replica_of: null } });
  });

  it("sends an access update with both keys exactly as given", async () => {
    await updateInstance("inst-1", {
      access: { is_public: true, allowed_cidrs: ["10.0.0.0/8", "192.168.1.0/24"] },
    });
    expect(request().body).toEqual({
      instance: { access: { is_public: true, allowed_cidrs: ["10.0.0.0/8", "192.168.1.0/24"] } },
    });
  });

  it("sends a configuration attach as the group id", async () => {
    await updateInstance("inst-1", { configuration: "cfg-1" });
    expect(request().body).toEqual({ instance: { configuration: "cfg-1" } });
  });

  it("percent-encodes the instance id", async () => {
    await updateInstance(ODD_ID, { name: "x" });
    expect(request().path).toBe(`${BASE}/instances/${ODD_ID_ENC}`);
  });

  it("resolves to undefined whatever the response carries", async () => {
    mockApiFetch.mockResolvedValueOnce({ ignored: true });
    await expect(updateInstance("inst-1", { name: "x" })).resolves.toBeUndefined();
  });
});

describe("upgradeDatastoreVersion", () => {
  it("PUTs {instance:{datastore_version:<uuid>}} to /instances/{id}", async () => {
    await upgradeDatastoreVersion("inst-1", "5b1c7e0a-2f64-4d3e-9a18-0c7d2e4f6a91");
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(request()).toEqual({
      path: `${BASE}/instances/inst-1`,
      method: "PUT",
      body: { instance: { datastore_version: "5b1c7e0a-2f64-4d3e-9a18-0c7d2e4f6a91" } },
      headers: undefined,
    });
  });
});

describe("deleteInstance", () => {
  it("DELETEs /instances/{id} with no body or headers", async () => {
    await deleteInstance("inst-1");
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(request()).toEqual({
      path: `${BASE}/instances/inst-1`,
      method: "DELETE",
      body: undefined,
      headers: undefined,
    });
  });

  it("percent-encodes the instance id", async () => {
    await deleteInstance(ODD_ID);
    expect(request().path).toBe(`${BASE}/instances/${ODD_ID_ENC}`);
  });
});

describe("instanceAction", () => {
  it("POSTs a restart body to /instances/{id}/action unwrapped", async () => {
    await instanceAction("inst-1", { restart: {} });
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(request()).toEqual({
      path: `${BASE}/instances/inst-1/action`,
      method: "POST",
      body: { restart: {} },
      headers: undefined,
    });
  });

  it("POSTs a flavor resize carrying the flavor str_id", async () => {
    await instanceAction("inst-1", { resize: { flavorRef: "m1.small" } });
    expect(request().body).toEqual({ resize: { flavorRef: "m1.small" } });
  });

  it("POSTs a volume resize carrying only the new size", async () => {
    await instanceAction("inst-1", { resize: { volume: { size: 20 } } });
    expect(request().body).toEqual({ resize: { volume: { size: 20 } } });
  });

  it("POSTs the replication and reset_status actions as given", async () => {
    await instanceAction("inst-1", { promote_to_replica_source: {} });
    await instanceAction("inst-1", { eject_replica_source: {} });
    await instanceAction("inst-1", { reset_status: {} });
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
    expect(request(0).body).toEqual({ promote_to_replica_source: {} });
    expect(request(1).body).toEqual({ eject_replica_source: {} });
    expect(request(2).body).toEqual({ reset_status: {} });
  });

  it("percent-encodes the instance id", async () => {
    await instanceAction(ODD_ID, { restart: {} });
    expect(request().path).toBe(`${BASE}/instances/${ODD_ID_ENC}/action`);
  });
});

/* ---------------------------------- flavors --------------------------------- */

describe("listFlavors", () => {
  it("GETs /flavors once, unpaged", async () => {
    await listFlavors();
    expectSingleGet(`${BASE}/flavors`);
  });
});

describe("getFlavor", () => {
  it("GETs /flavors/{id}", async () => {
    await getFlavor("m1.small");
    expectSingleGet(`${BASE}/flavors/m1.small`);
  });

  it("percent-encodes the flavor id", async () => {
    await getFlavor(ODD_ID);
    expectSingleGet(`${BASE}/flavors/${ODD_ID_ENC}`);
  });
});

describe("listAssociatedFlavors", () => {
  it("GETs /datastores/{datastore}/versions/{version}/flavors", async () => {
    await listAssociatedFlavors("mysql", "ver-1");
    expectSingleGet(`${BASE}/datastores/mysql/versions/ver-1/flavors`);
  });

  it("percent-encodes both the datastore and the version id", async () => {
    await listAssociatedFlavors("my sql", ODD_ID);
    expectSingleGet(`${BASE}/datastores/my%20sql/versions/${ODD_ID_ENC}/flavors`);
  });
});

/* -------------------------------- datastores -------------------------------- */

describe("listDatastores", () => {
  it("GETs /datastores once, unpaged", async () => {
    await listDatastores();
    expectSingleGet(`${BASE}/datastores`);
  });
});

/* --------------------------- configuration groups --------------------------- */

describe("getConfiguration", () => {
  it("GETs /configurations/{id}", async () => {
    await getConfiguration("cfg-1");
    expectSingleGet(`${BASE}/configurations/cfg-1`);
  });

  it("percent-encodes the configuration id", async () => {
    await getConfiguration(ODD_ID);
    expectSingleGet(`${BASE}/configurations/${ODD_ID_ENC}`);
  });
});

/* --------------------------------- databases -------------------------------- */

describe("listDatabases", () => {
  it("GETs /instances/{id}/databases once when there is no next link", async () => {
    mockApiFetch.mockResolvedValueOnce({ databases: [{ name: "appdb" }] });
    await expect(listDatabases("inst-1")).resolves.toEqual({ databases: [{ name: "appdb" }] });
    expectSingleGet(`${BASE}/instances/inst-1/databases`);
  });

  it("follows the server's marker, rebuilt against the proxy base, and concatenates pages", async () => {
    mockApiFetch
      .mockResolvedValueOnce({
        databases: [{ name: "appdb" }],
        links: [{ rel: "next", href: "https://h/v1.0/p/instances/inst-1/databases?marker=appdb" }],
      })
      .mockResolvedValueOnce({ databases: [{ name: "reports" }] });
    const { databases } = await listDatabases("inst-1");
    expect(databases).toEqual([{ name: "appdb" }, { name: "reports" }]);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    expect(request(1)).toEqual({
      path: `${BASE}/instances/inst-1/databases?marker=appdb`,
      method: undefined,
      body: undefined,
      headers: undefined,
    });
  });

  it("stops at a next link with no marker — there is no fallback marker", async () => {
    mockApiFetch.mockResolvedValueOnce({
      databases: [{ name: "appdb" }],
      links: [{ rel: "next", href: "https://h/v1.0/p/instances/inst-1/databases" }],
    });
    await listDatabases("inst-1");
    expectSingleGet(`${BASE}/instances/inst-1/databases`);
  });

  it("throws at the page cap instead of returning a short list", async () => {
    let n = 0;
    mockApiFetch.mockImplementation(async () => {
      n++;
      return {
        databases: [{ name: `db-${n}` }],
        links: [{ rel: "next", href: `https://h/v1.0/p/instances/inst-1/databases?marker=db-${n}` }],
      };
    });
    await expect(listDatabases("inst-1")).rejects.toThrow(
      "Couldn’t list every database: stopped after 1000 pages.",
    );
  });

  it("percent-encodes the instance id", async () => {
    await listDatabases(ODD_ID);
    expectSingleGet(`${BASE}/instances/${ODD_ID_ENC}/databases`);
  });
});

describe("createDatabase", () => {
  it("POSTs one named database in a `databases` array", async () => {
    await createDatabase("inst-1", "appdb");
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(request()).toEqual({
      path: `${BASE}/instances/inst-1/databases`,
      method: "POST",
      body: { databases: [{ name: "appdb" }] },
      headers: undefined,
    });
  });

  it("puts the name in the body verbatim and encodes only the instance id", async () => {
    await createDatabase(ODD_ID, "my db/1");
    expect(request().path).toBe(`${BASE}/instances/${ODD_ID_ENC}/databases`);
    expect(request().body).toEqual({ databases: [{ name: "my db/1" }] });
  });
});

describe("deleteDatabase", () => {
  it("DELETEs /instances/{id}/databases/{name} with no body", async () => {
    await deleteDatabase("inst-1", "appdb");
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(request()).toEqual({
      path: `${BASE}/instances/inst-1/databases/appdb`,
      method: "DELETE",
      body: undefined,
      headers: undefined,
    });
  });

  it("percent-encodes both the instance id and the database name", async () => {
    await deleteDatabase(ODD_ID, "my db/1%");
    expect(request().path).toBe(`${BASE}/instances/${ODD_ID_ENC}/databases/my%20db%2F1%25`);
  });
});

/* ----------------------------------- users ---------------------------------- */

describe("listUsers", () => {
  it("GETs /instances/{id}/users once when there is no next link", async () => {
    mockApiFetch.mockResolvedValueOnce({ users: [{ name: "app", host: "%", databases: [] }] });
    const { users } = await listUsers("inst-1");
    expect(users.map((u) => u.name)).toEqual(["app"]);
    expectSingleGet(`${BASE}/instances/inst-1/users`);
  });

  it("follows the server's marker across pages and concatenates every user", async () => {
    mockApiFetch
      .mockResolvedValueOnce({
        users: [{ name: "app", host: "%", databases: [] }],
        links: [{ rel: "next", href: "https://h/v1.0/p/instances/inst-1/users?marker=app%40%25" }],
      })
      .mockResolvedValueOnce({ users: [{ name: "ro", host: "%", databases: [] }] });
    const { users } = await listUsers("inst-1");
    expect(users.map((u) => u.name)).toEqual(["app", "ro"]);
    expect(request(1).path).toBe(`${BASE}/instances/inst-1/users?marker=app%40%25`);
  });

  it("stops at a next link with no marker — there is no fallback marker", async () => {
    mockApiFetch.mockResolvedValueOnce({
      users: [{ name: "app", host: "%", databases: [] }],
      links: [{ rel: "next", href: "https://h/v1.0/p/instances/inst-1/users" }],
    });
    await listUsers("inst-1");
    expectSingleGet(`${BASE}/instances/inst-1/users`);
  });

  it("percent-encodes the instance id", async () => {
    await listUsers(ODD_ID);
    expectSingleGet(`${BASE}/instances/${ODD_ID_ENC}/users`);
  });
});

describe("createUser", () => {
  it("POSTs a user with only name and password when nothing else is given", async () => {
    await createUser("inst-1", { name: "app", password: "s3cret" });
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(request()).toEqual({
      path: `${BASE}/instances/inst-1/users`,
      method: "POST",
      body: { users: [{ name: "app", password: "s3cret" }] },
      headers: undefined,
    });
  });

  it("carries host and database grants inside the one user entry", async () => {
    await createUser("inst-1", {
      name: "app",
      password: "s3cret",
      host: "10.9.9.%",
      databases: [{ name: "appdb" }, { name: "reports" }],
    });
    expect(request().body).toEqual({
      users: [
        {
          name: "app",
          password: "s3cret",
          host: "10.9.9.%",
          databases: [{ name: "appdb" }, { name: "reports" }],
        },
      ],
    });
  });

  it("drops a host key whose value is undefined", async () => {
    await createUser("inst-1", { name: "app", password: "s3cret", host: undefined });
    expect(request().body).toEqual({ users: [{ name: "app", password: "s3cret" }] });
  });

  it("percent-encodes the instance id", async () => {
    await createUser(ODD_ID, { name: "app", password: "p" });
    expect(request().path).toBe(`${BASE}/instances/${ODD_ID_ENC}/users`);
  });
});

/* ---------------------------------- backups --------------------------------- */

describe("listInstanceBackups", () => {
  const backup = (id: string, created: string) => ({
    id,
    name: `b-${id}`,
    status: "COMPLETED",
    created,
    instance_id: "inst-1",
  });

  it("GETs /instances/{id}/backups once when there is no next link", async () => {
    mockApiFetch.mockResolvedValueOnce({ backups: [] });
    await expect(listInstanceBackups("inst-1")).resolves.toEqual({ backups: [] });
    expectSingleGet(`${BASE}/instances/inst-1/backups`);
  });

  it("follows the server's offset marker, de-duplicates by id and sorts newest first", async () => {
    mockApiFetch
      .mockResolvedValueOnce({
        backups: [backup("a", "2026-09-01T10:00:00"), backup("b", "2026-09-03T10:00:00")],
        links: [{ rel: "next", href: "https://h/v1.0/p/instances/inst-1/backups?marker=2" }],
      })
      // `b` shifted across the page boundary and comes back a second time.
      .mockResolvedValueOnce({
        backups: [backup("b", "2026-09-03T10:00:00"), backup("c", "2026-09-02T10:00:00")],
      });
    const { backups } = await listInstanceBackups("inst-1");
    expect(request(1).path).toBe(`${BASE}/instances/inst-1/backups?marker=2`);
    expect(backups.map((b) => b.id)).toEqual(["b", "c", "a"]);
  });

  it("never falls back to an id marker when the next link carries none", async () => {
    mockApiFetch.mockResolvedValueOnce({
      backups: [backup("a", "2026-09-01T10:00:00")],
      links: [{ rel: "next", href: "https://h/v1.0/p/instances/inst-1/backups" }],
    });
    await listInstanceBackups("inst-1");
    expectSingleGet(`${BASE}/instances/inst-1/backups`);
  });

  it("percent-encodes the instance id", async () => {
    await listInstanceBackups(ODD_ID);
    expectSingleGet(`${BASE}/instances/${ODD_ID_ENC}/backups`);
  });
});

describe("deleteBackup", () => {
  it("DELETEs /backups/{id} with no body or headers", async () => {
    await deleteBackup("bk-1");
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(request()).toEqual({
      path: `${BASE}/backups/bk-1`,
      method: "DELETE",
      body: undefined,
      headers: undefined,
    });
  });

  it("percent-encodes the backup id", async () => {
    await deleteBackup(ODD_ID);
    expect(request().path).toBe(`${BASE}/backups/${ODD_ID_ENC}`);
  });
});
