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
import { deleteUser, grantUserDatabase, revokeUserDatabase } from "./trove";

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

describe("grants", () => {
  it("addresses the user the same way when granting", async () => {
    await grantUserDatabase("db-1", "app_rw", "appdb", "10.9.9.%");
    expect(url()).toBe(`${BASE}/instances/db-1/users/app_rw%4010.9.9.%25/databases`);
  });

  it("addresses the user the same way when revoking", async () => {
    await revokeUserDatabase("db-1", "app_rw", "appdb", "%");
    expect(url()).toBe(`${BASE}/instances/db-1/users/app_rw%40%25/databases/appdb`);
  });
});
