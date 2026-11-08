/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// PARTIAL mock of @/lib/api: only apiFetch is a spy so the create-body can be
// read off the request; the REAL ApiError is kept for the pure-helper tests.
// serviceBase is stubbed to a fixed identity base for URL construction.
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(async () => ({})) };
});
vi.mock("@/lib/openstack/catalog", () => ({
  serviceBase: () => "/api/openstack/fra1/keystone/v3",
}));

// Session is read synchronously (no network) to resolve the current user's
// name; getSession is overridable per-test via `mockSession`.
let mockSession: unknown = null;
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return { ...actual, getSession: () => mockSession };
});

import { apiFetch, ApiError } from "@/lib/api";
import {
  buildUserNameMap,
  resolveActorName,
  resolveUserNames,
  classifyPasswordChangeError,
  createApplicationCredential,
} from "./keystone";

const mockApiFetch = vi.mocked(apiFetch);

const IDENTITY_BASE = "/api/openstack/fra1/keystone/v3";
const sessionWith = (id: string, name: string) => ({
  region: "fra1",
  user: { id, name, domain: { id: "d", name: "Default" } },
  project: { id: "proj-1", name: "Engineering", domain: { id: "d", name: "Default" } },
  roles: ["member", "reader"],
});

/** Read the application_credential body the client passed to apiFetch. */
const createBodyOf = () =>
  (
    JSON.parse(mockApiFetch.mock.calls[0][1]!.body as string) as {
      application_credential: Record<string, unknown>;
    }
  ).application_credential;

// ---------------------------------------------------------------------------
// buildUserNameMap — id→name from a Keystone user list
// ---------------------------------------------------------------------------
describe("buildUserNameMap", () => {
  it("maps each user id to its name", () => {
    const map = buildUserNameMap([
      { id: "u1", name: "user.one" },
      { id: "u2", name: "user.two" },
    ]);
    expect(map).toEqual({ u1: "user.one", u2: "user.two" });
  });

  it("trims whitespace around names", () => {
    expect(buildUserNameMap([{ id: "u1", name: "  user.one  " }])).toEqual({
      u1: "user.one",
    });
  });

  it("skips users with a missing or blank name (so the id is used instead)", () => {
    const map = buildUserNameMap([
      { id: "u1", name: "user.one" },
      { id: "u2", name: null },
      { id: "u3", name: "   " },
      { id: "u4" },
    ]);
    expect(map).toEqual({ u1: "user.one" });
  });

  it("returns an empty map for an empty list", () => {
    expect(buildUserNameMap([])).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// resolveActorName — known id → name, unknown/failed → raw id fallback
// ---------------------------------------------------------------------------
describe("resolveActorName", () => {
  const map = { "11112222333344445555666677778888": "user.one" };

  it("resolves a known id to its username", () => {
    expect(resolveActorName("11112222333344445555666677778888", map)).toBe(
      "user.one",
    );
  });

  it("falls back to the raw id for an unknown id (lookup miss/forbidden)", () => {
    expect(resolveActorName("unknown-uuid", map)).toBe("unknown-uuid");
  });

  it("falls back to the raw id when the map is empty (lookup failed entirely)", () => {
    expect(resolveActorName("11112222333344445555666677778888", {})).toBe(
      "11112222333344445555666677778888",
    );
  });

  it("returns the fallback for a nullish id", () => {
    expect(resolveActorName(null, map)).toBe("—");
    expect(resolveActorName(undefined, map)).toBe("—");
    expect(resolveActorName("", map, "system")).toBe("system");
  });
});

// ---------------------------------------------------------------------------
// classifyPasswordChangeError — change-password fault → which field is at fault
// ---------------------------------------------------------------------------
describe("classifyPasswordChangeError", () => {
  it("classifies a 401 (wrong current password) as the current-password field", () => {
    const err = new ApiError(
      "Request failed (401).",
      401,
      "auth",
      JSON.stringify({
        error: { code: 401, message: "The request you have made requires authentication.", title: "Unauthorized" },
      }),
    );
    expect(classifyPasswordChangeError(err)).toBe("current-password");
  });

  it("classifies a 400 security_compliance rejection as the policy (new-password) field", () => {
    const raw =
      "The password does not meet the requirements: Passwords must not be one of the previous 3 passwords.";
    const err = new ApiError(
      "Request failed (400).",
      400,
      "validation",
      JSON.stringify({ error: { code: 400, message: raw, title: "Bad Request" } }),
    );
    expect(classifyPasswordChangeError(err)).toBe("policy");
  });

  it("defaults anything that isn't a 401 ApiError to policy", () => {
    expect(classifyPasswordChangeError(new Error("network down"))).toBe("policy");
  });
});

// ---------------------------------------------------------------------------
// createApplicationCredential — request-body construction (incl. unrestricted)
// ---------------------------------------------------------------------------
describe("createApplicationCredential — request body", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    mockApiFetch.mockResolvedValue({});
  });

  it("defaults unrestricted to false when the caller omits it", async () => {
    await createApplicationCredential("user-1", { name: "terraform-ci" });
    expect(createBodyOf()).toEqual({ name: "terraform-ci", unrestricted: false });
  });

  it("sends unrestricted: true when the caller opts in", async () => {
    await createApplicationCredential("user-1", {
      name: "terraform-ci",
      unrestricted: true,
    });
    expect(createBodyOf().unrestricted).toBe(true);
  });

  it("still sends unrestricted: false when the caller passes it explicitly", async () => {
    await createApplicationCredential("user-1", {
      name: "terraform-ci",
      unrestricted: false,
    });
    expect(createBodyOf().unrestricted).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// resolveUserNames — session-seeded, no admin-only GET /v3/users LIST
// ---------------------------------------------------------------------------
describe("resolveUserNames", () => {
  const LIST_URL = `${IDENTITY_BASE}/users`;

  beforeEach(() => {
    mockApiFetch.mockReset();
    mockSession = null;
  });

  /** The (bare) list URL any apiFetch call was made against, for assertions. */
  const urlsCalled = () => mockApiFetch.mock.calls.map((c) => c[0] as string);

  it("resolves the current session user with NO network call — never lists users", async () => {
    mockSession = sessionWith("self-id", "user.one");

    const map = await resolveUserNames(["self-id"]);

    expect(map).toEqual({ "self-id": "user.one" });
    // The required outcome: no GET /v3/users LIST, and no request at all here.
    expect(urlsCalled()).not.toContain(LIST_URL);
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it("never issues the admin-only GET /v3/users LIST, even for a non-self actor", async () => {
    mockSession = sessionWith("self-id", "user.one");
    mockApiFetch.mockResolvedValue({ user: { id: "other-id", name: "user.two" } });

    const map = await resolveUserNames(["self-id", "other-id"]);

    // Self came from the session; the other id via a per-id GET /v3/users/{id}.
    expect(map).toEqual({ "self-id": "user.one", "other-id": "user.two" });
    expect(urlsCalled()).not.toContain(LIST_URL);
    expect(urlsCalled()).toContain(`${IDENTITY_BASE}/users/other-id`);
  });

  it("does not re-fetch the session user via a per-id read", async () => {
    mockSession = sessionWith("self-id", "user.one");
    await resolveUserNames(["self-id"]);
    // Only ids the session did not resolve are fetched — self is not one of them.
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it("tolerates per-id failures and still resolves the rest — never rejects", async () => {
    mockSession = sessionWith("self-id", "user.one");
    mockApiFetch.mockImplementation(async (url: string) =>
      url.endsWith("/good-id")
        ? { user: { id: "good-id", name: "user.two" } }
        : Promise.reject(new ApiError("Request failed (403).", 403, "auth")),
    );

    const map = await resolveUserNames(["self-id", "good-id", "forbidden-id"]);

    expect(map).toEqual({ "self-id": "user.one", "good-id": "user.two" });
    expect(urlsCalled()).not.toContain(LIST_URL);
  });

  it("falls back to per-id reads for all ids when there is no session (getSession null)", async () => {
    mockSession = null;
    mockApiFetch.mockResolvedValue({ user: { id: "a", name: "ada" } });

    const map = await resolveUserNames(["a"]);

    expect(map).toEqual({ a: "ada" });
    expect(urlsCalled()).not.toContain(LIST_URL);
    expect(urlsCalled()).toContain(`${IDENTITY_BASE}/users/a`);
  });

  it("returns an empty map for an empty id list without any call", async () => {
    mockSession = sessionWith("self-id", "user.one");
    expect(await resolveUserNames([])).toEqual({});
    expect(mockApiFetch).not.toHaveBeenCalled();
  });
});
