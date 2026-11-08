import { renderHook, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
const getSession = vi.fn();
vi.mock("@/lib/auth", () => ({ getSession: () => getSession() }));

import { useAuthenticatedSession } from "./use-authenticated-session";
import type { StoredSession } from "@/lib/auth";

describe("useAuthenticatedSession", () => {
  beforeEach(() => {
    replace.mockClear();
    getSession.mockReset();
  });

  it("redirects to /login and stays unresolved when no session", async () => {
    getSession.mockReturnValue(null);
    const { result } = renderHook(() => useAuthenticatedSession());
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login"));
    expect(result.current.session).toBeNull();
    expect(result.current.resolved).toBe(false);
  });

  it("resolves with the session and does not redirect when present", async () => {
    const s: StoredSession = {
      region: "fra1",
      exp: 9999999999,
      user: { id: "u1", name: "alice", domain: { id: "default", name: "Default" } },
      project: { id: "p1", name: "demo", domain: { id: "default", name: "Default" } },
      projects: [{ id: "p1", name: "demo" }],
      defaultProjectId: "p1",
      roles: ["member"],
    };
    getSession.mockReturnValue(s);
    const { result } = renderHook(() => useAuthenticatedSession());
    await waitFor(() => expect(result.current.resolved).toBe(true));
    expect(result.current.session).toEqual(s);
    expect(replace).not.toHaveBeenCalled();
  });
});
