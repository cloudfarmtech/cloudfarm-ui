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
  resolveActorName,
  resolveUserName,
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
// resolveUserName — session-seeded, no admin-only GET /v3/users LIST
// ---------------------------------------------------------------------------
describe("resolveUserName", () => {
  const LIST_URL = `${IDENTITY_BASE}/users`;

  beforeEach(() => {
    mockApiFetch.mockReset();
    mockSession = null;
  });

  /** The (bare) list URL any apiFetch call was made against, for assertions. */
  const urlsCalled = () => mockApiFetch.mock.calls.map((c) => c[0] as string);

  it("resolves the current session user with NO network call — never lists users", async () => {
    mockSession = sessionWith("self-id", "user.one");

    expect(await resolveUserName("self-id")).toBe("user.one");
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it("reads any other id via GET /v3/users/{id}, never the admin-only LIST", async () => {
    mockSession = sessionWith("self-id", "user.one");
    mockApiFetch.mockResolvedValue({ user: { id: "other-id", name: "  user.two  " } });

    expect(await resolveUserName("other-id")).toBe("user.two");
    expect(urlsCalled()).toEqual([`${IDENTITY_BASE}/users/other-id`]);
    expect(urlsCalled()).not.toContain(LIST_URL);
  });

  it("reads per id when there is no session (getSession null)", async () => {
    mockApiFetch.mockResolvedValue({ user: { id: "a", name: "ada" } });

    expect(await resolveUserName("a")).toBe("ada");
    expect(urlsCalled()).toEqual([`${IDENTITY_BASE}/users/a`]);
  });

  it.each([
    [403, "auth"],
    [404, "unknown"],
  ] as const)("settles a %i as unavailable (null) instead of rejecting", async (status, kind) => {
    mockApiFetch.mockRejectedValue(new ApiError(`Request failed (${status}).`, status, kind));
    expect(await resolveUserName("other-id")).toBeNull();
  });

  it("settles a user without a usable name as unavailable", async () => {
    mockApiFetch.mockResolvedValue({ user: { id: "u3", name: "   " } });
    expect(await resolveUserName("u3")).toBeNull();
  });

  it("rejects any other failure so the caller can retry it", async () => {
    mockApiFetch.mockRejectedValue(
      new ApiError("The service is temporarily unavailable.", 503, "unavailable"),
    );
    await expect(resolveUserName("other-id")).rejects.toBeInstanceOf(ApiError);
  });
});
