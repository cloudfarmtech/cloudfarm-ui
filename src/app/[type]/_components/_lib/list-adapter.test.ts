/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { deriveEditGateSession } from "./list-adapter";
import type { StoredSession } from "@/lib/auth";

const baseSession: StoredSession = {
  region: "RegionOne",
  exp: 9_999_999_999,
  user: { id: "u1", name: "alice", domain: { id: "default", name: "Default" } },
  project: { id: "proj-a", name: "Project A", domain: { id: "default", name: "Default" } },
  projects: [],
  defaultProjectId: "proj-a",
};

describe("deriveEditGateSession", () => {
  it("maps a member session to a non-admin EditGateSession", () => {
    expect(deriveEditGateSession({ ...baseSession, roles: ["member"] })).toEqual({
      projectId: "proj-a",
      isAdmin: false,
    });
  });

  it("maps a session with an admin role to isAdmin: true", () => {
    expect(deriveEditGateSession({ ...baseSession, roles: ["member", "admin"] })).toEqual({
      projectId: "proj-a",
      isAdmin: true,
    });
  });

  it("maps a null session (not yet resolved) to no project and not admin", () => {
    expect(deriveEditGateSession(null)).toEqual({
      projectId: undefined,
      isAdmin: false,
    });
  });
});
