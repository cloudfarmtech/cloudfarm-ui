/**
 * use-password-change.test.ts — the success-toast grammar for the /settings →
 * Password mutation. Keystone + session are stubbed; the operations store stays
 * REAL so the emitted toast title/body are read off its state (mirrors
 * use-application-credentials.test). The success title is VERB-FIRST —
 * "Changed password" (matches VERBS.change.past = "Changed"), not the
 * noun-first "Password changed".
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    getSession: () => ({
      region: "fra1",
      user: { id: "user-1", name: "me", domain: { id: "d", name: "Default" } },
      project: { id: "proj-1", name: "Engineering", domain: { id: "d", name: "Default" } },
      roles: ["member", "reader"],
    }),
  };
});
vi.mock("@/lib/openstack/keystone", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/keystone")>();
  return {
    ...actual,
    changePassword: vi.fn(() => Promise.resolve()),
  };
});

import * as keystone from "@/lib/openstack/keystone";
import { useOperationsStore } from "@/lib/notifications";
import { ApiError } from "@/lib/api";
import { usePasswordChange } from "./use-password-change";

const mockChange = vi.mocked(keystone.changePassword);

function wrapperWith(qc: QueryClient) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client: qc }, children);
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useOperationsStore.getState().clear();
});

describe("usePasswordChange — success toast grammar", () => {
  it("emits a VERB-FIRST 'Changed password' success toast", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => usePasswordChange(), {
      wrapper: wrapperWith(qc),
    });

    await act(async () => {
      await result.current.mutateAsync({
        currentPassword: "old-pass",
        newPassword: "new-pass",
      });
    });

    expect(mockChange).toHaveBeenCalledWith("user-1", {
      original_password: "old-pass",
      password: "new-pass",
    });

    await waitFor(() => {
      const ops = useOperationsStore.getState().operations;
      expect(ops.length).toBeGreaterThan(0);
    });

    const ops = useOperationsStore.getState().operations;
    const last = ops[ops.length - 1];
    expect(last.title).toBe("Changed password");
    // The noun-first form is retired.
    expect(last.title).not.toBe("Password changed");
    // This ONE toast is account-scoped: no owning resource to fill the
    // `on <Type> <Name>` slots, so the property noun stays SENTENCE case. Every
    // resource-scoped toast keeps verb-first Title Case (see copy.test.ts
    // "Changed Password on Instance web-1") — this is a carve-out for this
    // toast, not a change to the grammar.
    expect(last.title).not.toBe("Changed Password");
    expect(last.title).not.toMatch(/ on /);
    expect(last.description).toBe("Your password was changed.");
    // One toast for the whole change, updated in place from its loading state.
    expect(ops).toHaveLength(1);
  });
});

describe("usePasswordChange — verbatim error toast", () => {
  it("emits a tracked toast carrying Keystone's fault VERBATIM (not the field's friendlier copy) on rejection", async () => {
    mockChange.mockRejectedValueOnce(
      new ApiError(
        "Request failed (401).",
        401,
        "auth",
        JSON.stringify({
          error: { code: 401, message: "The request you have made requires authentication.", title: "Unauthorized" },
        }),
      ),
    );
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const { result } = renderHook(() => usePasswordChange(), {
      wrapper: wrapperWith(qc),
    });

    await act(async () => {
      await expect(
        result.current.mutateAsync({ currentPassword: "wrong", newPassword: "new-pass" }),
      ).rejects.toThrow();
    });

    const ops = useOperationsStore.getState().operations;
    const last = ops[ops.length - 1];
    expect(last.status).toBe("error");
    // Verbatim — not "That is not your current password." (the field's copy).
    expect(last.error).toBe("The request you have made requires authentication.");
    expect(last.errorCode).toBe(401);
    expect(last.title).toBe("Failed to change password");
    expect(ops).toHaveLength(1);
  });
});
