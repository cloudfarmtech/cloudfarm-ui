import { renderHook, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";

const getSession = vi.fn();
vi.mock("@/lib/auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth")>("@/lib/auth");
  return {
    ...actual,
    getSession: () => getSession(),
  };
});

import { useSessionSnapshot } from "./use-session-snapshot";
import type { StoredSession } from "@/lib/auth";

function makeSession(roles?: string[]): StoredSession {
  return {
    region: "fra1",
    exp: 9999999999,
    user: { id: "u1", name: "alice", domain: { id: "default", name: "Default" } },
    project: { id: "p1", name: "demo", domain: { id: "default", name: "Default" } },
    projects: [{ id: "p1", name: "demo" }],
    defaultProjectId: "p1",
    roles,
  };
}

describe("useSessionSnapshot", () => {
  beforeEach(() => {
    getSession.mockReset();
  });

  it("returns { session: null, admin: false } when there is no session", async () => {
    getSession.mockReturnValue(null);
    const { result } = renderHook(() => useSessionSnapshot());
    await waitFor(() => expect(getSession).toHaveBeenCalled());
    expect(result.current.session).toBeNull();
    expect(result.current.admin).toBe(false);
  });

  it("resolves admin: true when the session carries an admin role", async () => {
    const s = makeSession(["member", "admin"]);
    getSession.mockReturnValue(s);
    const { result } = renderHook(() => useSessionSnapshot());
    await waitFor(() => expect(result.current.session).toEqual(s));
    expect(result.current.admin).toBe(true);
  });

  it("resolves admin: false when the session has only non-admin roles", async () => {
    const s = makeSession(["member"]);
    getSession.mockReturnValue(s);
    const { result } = renderHook(() => useSessionSnapshot());
    await waitFor(() => expect(result.current.session).toEqual(s));
    expect(result.current.admin).toBe(false);
  });
});
