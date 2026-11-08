import { describe, it, expect, vi, beforeEach, test } from "vitest";

import {
  projectList,
  needsProjectSelection,
  persistSession,
  getCatalog,
  clearSession,
  switchProject,
  renewSession,
  isAdminRoles,
  getIsAdmin,
  getSession,
  evictMigratedToken,
  type Profile,
} from "./auth";

// switchProject is wired through apiFetch; mock the transport so we can assert
// it targets the dedicated /switch_project/{id} endpoint rather than /login,
// without making a real request.
vi.mock("./api", () => ({
  apiFetch: vi.fn(async () => ({ ok: true })),
}));

import { apiFetch } from "./api";

const apiFetchMock = vi.mocked(apiFetch);

function makeProfile(
  projects: Profile["projects"],
  scopedId = "p-1",
): Profile {
  return {
    keystone_token_exp: "2026-01-01T00:00:00Z",
    region: "fra1",
    exp: 9999999999,
    uuid: "u-1",
    user: { id: "u-1", name: "john", domain: { id: "d", name: "Default" } },
    project: { id: scopedId, name: "scoped", domain: { id: "d", name: "Default" } },
    roles: [{ id: "r", name: "member" }],
    projects,
    default_project_id: scopedId,
    version: "1",
  };
}

describe("projectList", () => {
  it("flattens skyline's projects map into Project[]", () => {
    const profile = makeProfile({
      "id-a": {
        name: "Alpha",
        enabled: true,
        domain_id: "d1",
        description: "first",
      },
      "id-b": {
        name: "Beta",
        enabled: false,
        domain_id: "d2",
        description: null,
      },
    });

    const list = projectList(profile);

    expect(list).toHaveLength(2);
    expect(list).toContainEqual({
      id: "id-a",
      name: "Alpha",
      enabled: true,
      domain_id: "d1",
      description: "first",
    });
    expect(list).toContainEqual({
      id: "id-b",
      name: "Beta",
      enabled: false,
      domain_id: "d2",
      description: null,
    });
  });

  it("returns [] for an empty projects map", () => {
    expect(projectList({ projects: {} })).toEqual([]);
  });

  it("returns [] when projects is undefined", () => {
    expect(projectList({ projects: undefined })).toEqual([]);
  });
});

describe("needsProjectSelection", () => {
  it("is false when the user has zero projects in the map", () => {
    expect(needsProjectSelection(makeProfile({}))).toBe(false);
  });

  it("is false for a single-project user (the scoped project must not force the picker)", () => {
    const profile = makeProfile({
      "id-a": {
        name: "Alpha",
        enabled: true,
        domain_id: "d1",
        description: null,
      },
    });
    expect(needsProjectSelection(profile)).toBe(false);
  });

  it("is true when the user has more than one project", () => {
    const profile = makeProfile({
      "id-a": { name: "Alpha", enabled: true, domain_id: "d1", description: null },
      "id-b": { name: "Beta", enabled: true, domain_id: "d1", description: null },
    });
    expect(needsProjectSelection(profile)).toBe(true);
  });

  it("is false when projects is undefined (single scoped session only)", () => {
    expect(needsProjectSelection(makeProfile(undefined))).toBe(false);
  });
});

describe("switchProject", () => {
  beforeEach(() => {
    apiFetchMock.mockClear();
  });

  it("POSTs to the dedicated /api/auth/switch_project/{id} mount (not /api/auth/login)", async () => {
    await switchProject("proj-123");

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    const [path, options] = apiFetchMock.mock.calls[0];
    expect(path).toBe("/api/auth/switch_project/proj-123");
    expect(path).not.toContain("/login");
    expect(options).toMatchObject({ authenticated: true, method: "POST" });
  });

  it("URL-encodes the project id", async () => {
    await switchProject("a/b c");

    const [path] = apiFetchMock.mock.calls[0];
    expect(path).toBe("/api/auth/switch_project/a%2Fb%20c");
  });
});

/* ========================================================================== *
 * Role inference — admin is heuristically the presence of an "admin" role name.
 * ========================================================================== */

describe("isAdminRoles", () => {
  it("is true when the role set includes 'admin'", () => {
    expect(isAdminRoles(["member", "admin"])).toBe(true);
    expect(isAdminRoles(["admin"])).toBe(true);
  });

  it("is case-insensitive and tolerant of surrounding whitespace", () => {
    expect(isAdminRoles(["Admin"])).toBe(true);
    expect(isAdminRoles(["ADMIN"])).toBe(true);
    expect(isAdminRoles(["  admin  "])).toBe(true);
  });

  it("is false for project-only role sets", () => {
    expect(isAdminRoles([])).toBe(false);
    expect(isAdminRoles(["member"])).toBe(false);
    expect(isAdminRoles(["reader"])).toBe(false);
    expect(isAdminRoles(["member", "reader"])).toBe(false);
  });

  it("does NOT match a role that merely contains 'admin' as a substring", () => {
    expect(isAdminRoles(["administrator"])).toBe(false);
    expect(isAdminRoles(["project_admin"])).toBe(false);
  });

  it("tolerates an undefined / missing roles list", () => {
    expect(isAdminRoles(undefined)).toBe(false);
  });
});

describe("getIsAdmin", () => {
  beforeEach(() => clearSession());

  function persistRoles(roleNames: string[]): void {
    persistSession(makeProfile({}) as Profile);
    // overwrite with the desired role names via a fresh profile
    persistSession({
      ...(makeProfile({}) as Profile),
      roles: roleNames.map((name) => ({ id: name, name })),
    });
  }

  it("reads the persisted session roles and infers admin", () => {
    persistRoles(["member", "admin"]);
    expect(getIsAdmin()).toBe(true);
  });

  it("is false for a project-only persisted scope", () => {
    persistRoles(["member"]);
    expect(getIsAdmin()).toBe(false);
  });

  it("is false when there is no persisted session", () => {
    clearSession();
    expect(getSession()).toBeNull();
    expect(getIsAdmin()).toBe(false);
  });
});

test("persistSession stores the catalog; the keystone token is never in the Profile it receives", () => {
  // The `/api/auth/*` mounts strip `keystone_token` from the body and set it
  // as an HttpOnly cookie instead — `Profile` has no such field to write.
  persistSession({
    region: "staging",
    endpoints: { nova: "/api/openstack/staging/nova" },
  } as never);
  expect(getCatalog()?.nova).toBe("/api/openstack/staging/nova");
  clearSession();
  expect(getCatalog()).toBeNull();
});

test("persistSession writes no token key to localStorage under any name", () => {
  window.localStorage.clear();
  persistSession({
    region: "staging",
    endpoints: { nova: "/api/openstack/staging/nova" },
  } as never);
  for (let i = 0; i < window.localStorage.length; i++) {
    const key = window.localStorage.key(i)!;
    expect(key.toLowerCase()).not.toContain("token");
  }
});

test("clearSession evicts a raw token left in localStorage under the legacy key", () => {
  // MIGRATION EVICTION (see auth.ts) — a raw token left under the legacy key by a
  // previous build format is evicted. Nothing else writes that key, so
  // clearSession() must still remove it.
  window.localStorage.setItem("cloudfarm.keystone_token", "stale-token-value");
  clearSession();
  expect(window.localStorage.getItem("cloudfarm.keystone_token")).toBeNull();
});

test("evictMigratedToken removes the legacy token key once at app start", () => {
  window.localStorage.setItem("cloudfarm.keystone_token", "stale-token-value");
  evictMigratedToken();
  expect(window.localStorage.getItem("cloudfarm.keystone_token")).toBeNull();
});

test("a Profile fixture without keystone_token type-checks", () => {
  const profile: Profile = {
    keystone_token_exp: "2026-01-01T00:00:00Z",
    region: "staging",
    exp: 9999999999,
    uuid: "u-1",
    user: { id: "u-1", name: "john", domain: { id: "d", name: "Default" } },
    project: { id: "p-1", name: "scoped", domain: { id: "d", name: "Default" } },
    roles: [{ id: "r", name: "member" }],
    version: "1",
  };
  expect(profile.region).toBe("staging");
});

describe("renewSession", () => {
  beforeEach(() => {
    apiFetchMock.mockClear();
    window.sessionStorage.clear();
  });

  it("GETs /profile authenticated — the call that re-issues the 60-minute cookie", async () => {
    apiFetchMock.mockResolvedValueOnce(makeProfile({}));

    await renewSession();

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    const [path, options] = apiFetchMock.mock.calls[0];
    expect(path).toBe("/api/auth/profile");
    expect(options).toMatchObject({ authenticated: true });
  });

  it("re-persists the returned profile, so the next renewal reads the NEW exp", async () => {
    const fresh = makeProfile({});
    fresh.exp = 1_234_567_890;
    apiFetchMock.mockResolvedValueOnce(fresh);

    await renewSession();

    expect(getSession()?.exp).toBe(1_234_567_890);
  });

  it("propagates a failure rather than swallowing it — the caller decides to retry", async () => {
    apiFetchMock.mockRejectedValueOnce(new Error("network"));

    await expect(renewSession()).rejects.toThrow("network");
  });
});
