/**
 * @vitest-environment node
 */
/**
 * trove.users.test.ts — how a Trove user is ADDRESSED in a URL.
 *
 * A Trove user's identity is the pair (name, host), and the REST path segment
 * that names one is `name@host`. Sending the bare name works only for a user
 * whose host happens to be unique, and 404s otherwise:
 *
 *   DELETE …/users/app_user              → 404 "User app_user cannot be found
 *                                          on the instance."
 *   DELETE …/users/app_user%4010.9.9.%25 → 202
 *
 * `name@%` is accepted for the default host too — so there is one rule, not a
 * special case: when the host is known, it goes in the path.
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
import { deleteUser, updateUser, listUserAccess, grantUserAccess, revokeUserAccess } from "./trove";

const mockApiFetch = vi.mocked(apiFetch);
const BASE = "/api/openstack/RegionOne/trove/v1.0/proj-a-0001";
const url = () => mockApiFetch.mock.calls[0][0];

beforeEach(() => {
  mockApiFetch.mockReset();
});

describe("deleteUser", () => {
  it("addresses the user as name@host", async () => {
    await deleteUser("db-1", "app_rw", "%");
    expect(url()).toBe(`${BASE}/instances/db-1/users/app_rw%40%25`);
    expect(mockApiFetch.mock.calls[0][1]).toMatchObject({ method: "DELETE" });
  });

  it("percent-encodes a host pattern so its wildcard survives the URL", async () => {
    // `10.9.9.%` unencoded would read as a truncated percent escape.
    await deleteUser("db-1", "reporting", "10.9.9.%");
    expect(url()).toBe(`${BASE}/instances/db-1/users/reporting%4010.9.9.%25`);
  });

  it("distinguishes two users that share a name", async () => {
    await deleteUser("db-1", "healthcheck", "127.0.0.1");
    const first = url();
    mockApiFetch.mockReset();
    await deleteUser("db-1", "healthcheck", "::1");
    expect(first).not.toBe(url());
    expect(url()).toBe(`${BASE}/instances/db-1/users/healthcheck%40%3A%3A1`);
  });

  it("falls back to the bare name when no host is known", async () => {
    await deleteUser("db-1", "app_rw");
    expect(url()).toBe(`${BASE}/instances/db-1/users/app_rw`);
  });
});

describe("updateUser", () => {
  it("PUTs {user: changes} to the name@host segment", async () => {
    await updateUser("db-1", { name: "app_rw", host: "%" }, { password: "hunter2000" });
    expect(url()).toBe(`${BASE}/instances/db-1/users/app_rw%40%25`);
    const init = mockApiFetch.mock.calls[0][1];
    expect(init).toMatchObject({ method: "PUT" });
    expect(JSON.parse(String(init?.body))).toEqual({ user: { password: "hunter2000" } });
  });

  it("percent-encodes reporting_ro@10.20.% as reporting_ro%4010.20.%25", async () => {
    await updateUser("db-1", { name: "reporting_ro", host: "10.20.%" }, { name: "reporting_rw" });
    expect(url()).toBe(`${BASE}/instances/db-1/users/reporting_ro%4010.20.%25`);
  });
});

describe("user access", () => {
  it("listUserAccess GETs …/users/{name@host}/databases", async () => {
    mockApiFetch.mockResolvedValueOnce({ databases: [{ name: "app_prod" }] });
    const res = await listUserAccess("db-1", "reporting_ro", "10.20.%");
    expect(url()).toBe(`${BASE}/instances/db-1/users/reporting_ro%4010.20.%25/databases`);
    expect(mockApiFetch.mock.calls[0][1]?.method ?? "GET").toBe("GET");
    expect(res).toEqual({ databases: [{ name: "app_prod" }] });
  });

  it("listUserAccess reads an empty body as no grants", async () => {
    mockApiFetch.mockResolvedValueOnce({});
    expect(await listUserAccess("db-1", "app_rw", "%")).toEqual({ databases: [] });
  });

  it("grantUserAccess PUTs every database in one {databases:[{name}]} body", async () => {
    await grantUserAccess("db-1", "reporting_ro", "10.20.%", ["app_prod", "sessions"]);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(url()).toBe(`${BASE}/instances/db-1/users/reporting_ro%4010.20.%25/databases`);
    const init = mockApiFetch.mock.calls[0][1];
    expect(init).toMatchObject({ method: "PUT" });
    expect(JSON.parse(String(init?.body))).toEqual({ databases: [{ name: "app_prod" }, { name: "sessions" }] });
  });

  it("revokeUserAccess DELETEs …/databases/{db} with the database name encoded", async () => {
    await revokeUserAccess("db-1", "reporting_ro", "10.20.%", "my db/1");
    expect(url()).toBe(`${BASE}/instances/db-1/users/reporting_ro%4010.20.%25/databases/my%20db%2F1`);
    expect(mockApiFetch.mock.calls[0][1]).toMatchObject({ method: "DELETE" });
  });
});
