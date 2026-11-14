/**
 * @vitest-environment node
 */
/**
 * keystone.request-shape.test.ts — characterization of the exact request each
 * remaining Keystone client function sends: path, method, body and options.
 *
 * `apiFetch` and `serviceBase` are mocked; responses are minimal because only
 * the outgoing request is under test.
 */

import { vi, it, expect, describe, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(async () => ({})) };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: vi.fn(() => "/api/openstack/fra1/keystone/v3"),
}));

import { apiFetch } from "@/lib/api";
import { serviceBase } from "@/lib/openstack/catalog";
import {
  changePassword,
  createEc2Credential,
  deleteApplicationCredential,
  deleteEc2Credential,
  getEc2Credential,
  getUser,
  listApplicationCredentials,
  listEc2Credentials,
} from "./keystone";

const mockApiFetch = vi.mocked(apiFetch);
const BASE = "/api/openstack/fra1/keystone/v3";

beforeEach(() => {
  mockApiFetch.mockReset();
  mockApiFetch.mockResolvedValue({});
  vi.mocked(serviceBase).mockClear();
});

describe("listApplicationCredentials", () => {
  it("GETs /users/{user}/application_credentials with no options argument", async () => {
    await listApplicationCredentials("user-1");

    expect(serviceBase).toHaveBeenCalledWith("keystone");
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch.mock.calls[0]).toEqual([`${BASE}/users/user-1/application_credentials`]);
  });

  it("percent-encodes the user id", async () => {
    await listApplicationCredentials("a/b c");

    expect(mockApiFetch.mock.calls[0]).toEqual([`${BASE}/users/a%2Fb%20c/application_credentials`]);
  });
});

describe("deleteApplicationCredential", () => {
  it("DELETEs /users/{user}/application_credentials/{id} with no body or headers", async () => {
    mockApiFetch.mockResolvedValueOnce(undefined);
    await deleteApplicationCredential("user-1", "cred-1");

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch.mock.calls[0]).toEqual([
      `${BASE}/users/user-1/application_credentials/cred-1`,
      { method: "DELETE" },
    ]);
  });

  it("percent-encodes both the user id and the credential id", async () => {
    await deleteApplicationCredential("u 1", "c/1");

    expect(mockApiFetch.mock.calls[0][0]).toBe(`${BASE}/users/u%201/application_credentials/c%2F1`);
  });
});

describe("getUser", () => {
  it("GETs /users/{id} with no options argument", async () => {
    await getUser("user-1");

    expect(serviceBase).toHaveBeenCalledWith("keystone");
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch.mock.calls[0]).toEqual([`${BASE}/users/user-1`]);
  });

  it("percent-encodes the user id", async () => {
    await getUser("a/b");

    expect(mockApiFetch.mock.calls[0]).toEqual([`${BASE}/users/a%2Fb`]);
  });
});

describe("changePassword", () => {
  it("POSTs { user: { original_password, password } } to /users/{id}/password without the 401 sign-out", async () => {
    mockApiFetch.mockResolvedValueOnce(undefined);
    await changePassword("user-1", { original_password: "old", password: "new" });

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockApiFetch.mock.calls[0] as [string, Record<string, unknown>];
    expect(url).toBe(`${BASE}/users/user-1/password`);
    const { body, ...rest } = init;
    expect(rest).toEqual({ method: "POST", suppressAuthRedirect: true });
    expect(Object.keys(init)).toEqual(["method", "body", "suppressAuthRedirect"]);
    expect(JSON.parse(body as string)).toEqual({
      user: { original_password: "old", password: "new" },
    });
  });

  it("forwards the input object as-is, including any extra keys", async () => {
    await changePassword("user-1", {
      original_password: "old",
      password: "new",
      extra: "x",
    } as unknown as { original_password: string; password: string });

    expect(JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string)).toEqual({
      user: { original_password: "old", password: "new", extra: "x" },
    });
  });

  it("percent-encodes the user id", async () => {
    await changePassword("a b", { original_password: "o", password: "n" });

    expect(mockApiFetch.mock.calls[0][0]).toBe(`${BASE}/users/a%20b/password`);
  });
});

describe("listEc2Credentials", () => {
  it("GETs /users/{user}/credentials/OS-EC2 with no options argument", async () => {
    await listEc2Credentials("user-1");

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch.mock.calls[0]).toEqual([`${BASE}/users/user-1/credentials/OS-EC2`]);
  });

  it("percent-encodes the user id", async () => {
    await listEc2Credentials("a/b");

    expect(mockApiFetch.mock.calls[0]).toEqual([`${BASE}/users/a%2Fb/credentials/OS-EC2`]);
  });
});

describe("getEc2Credential", () => {
  it("GETs /users/{user}/credentials/OS-EC2/{access} with no options argument", async () => {
    await getEc2Credential("user-1", "AKID1");

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch.mock.calls[0]).toEqual([`${BASE}/users/user-1/credentials/OS-EC2/AKID1`]);
  });

  it("percent-encodes both the user id and the access key", async () => {
    await getEc2Credential("u 1", "a/b+c");

    expect(mockApiFetch.mock.calls[0]).toEqual([
      `${BASE}/users/u%201/credentials/OS-EC2/a%2Fb%2Bc`,
    ]);
  });
});

describe("createEc2Credential", () => {
  it("POSTs { tenant_id } to /users/{user}/credentials/OS-EC2 with no headers", async () => {
    await createEc2Credential("user-1", "proj-1");

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockApiFetch.mock.calls[0] as [string, Record<string, unknown>];
    expect(url).toBe(`${BASE}/users/user-1/credentials/OS-EC2`);
    const { body, ...rest } = init;
    expect(rest).toEqual({ method: "POST" });
    expect(JSON.parse(body as string)).toEqual({ tenant_id: "proj-1" });
  });

  it("percent-encodes the user id", async () => {
    await createEc2Credential("a/b", "proj-1");

    expect(mockApiFetch.mock.calls[0][0]).toBe(`${BASE}/users/a%2Fb/credentials/OS-EC2`);
  });
});

describe("deleteEc2Credential", () => {
  it("DELETEs /users/{user}/credentials/OS-EC2/{access} with no body or headers", async () => {
    mockApiFetch.mockResolvedValueOnce(undefined);
    await deleteEc2Credential("user-1", "AKID1");

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch.mock.calls[0]).toEqual([
      `${BASE}/users/user-1/credentials/OS-EC2/AKID1`,
      { method: "DELETE" },
    ]);
  });

  it("percent-encodes both the user id and the access key", async () => {
    await deleteEc2Credential("u/1", "a b");

    expect(mockApiFetch.mock.calls[0][0]).toBe(`${BASE}/users/u%2F1/credentials/OS-EC2/a%20b`);
  });
});
