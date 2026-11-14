/**
 * use-application-credentials.test.tsx — unit tests for the Application
 * Credentials section hooks:
 *   - `toAppCredRow`  pure Keystone-credential → row mapping (expiry / flag /
 *                     scope resolution, em-dash for never-expires)
 *   - `useApplicationCredentialList`  maps the GET envelope to rows
 *   - `useApplicationCredentialActions.create`  returns the one-time secret and
 *                     invalidates the list
 *   - `useApplicationCredentialActions.removeCredentials`  per-id DELETE fan-out
 *                     routed through the tracked operations store (single /
 *                     bulk-all / partial), verbatim Keystone error on failure
 *
 * PARTIAL mock of @/lib/openstack/keystone (importOriginal): only the three
 * client calls are replaced; the REAL `formatServiceError` stays so the
 * `failed[].error` strings are the genuine verbatim rendering. Session + scope
 * are stubbed so the query enables without a real login. The operations store
 * stays REAL — outcomes are read off its state (mirrors use-keypair-actions.test).
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";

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
vi.mock("@/hooks/use-overview", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-overview")>();
  return { ...actual, useScope: () => ({ projectId: "proj-1", region: "fra1" }) };
});
vi.mock("@/lib/openstack/keystone", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/keystone")>();
  return {
    ...actual,
    listApplicationCredentials: vi.fn(),
    createApplicationCredential: vi.fn(),
    deleteApplicationCredential: vi.fn(() => Promise.resolve()),
  };
});

import * as authModule from "@/lib/auth";
import * as keystone from "@/lib/openstack/keystone";
import { formatServiceError } from "@/lib/openstack/errors";
import { useOperationsStore } from "@/lib/notifications";
import {
  toAppCredRow,
  useApplicationCredentialList,
  useApplicationCredentialActions,
} from "./use-application-credentials";
import type { ApplicationCredential } from "@/lib/openstack/keystone";

const mockList = vi.mocked(keystone.listApplicationCredentials);
const mockCreate = vi.mocked(keystone.createApplicationCredential);
const mockDelete = vi.mocked(keystone.deleteApplicationCredential);

const cred = (over: Partial<ApplicationCredential> = {}): ApplicationCredential => ({
  id: "ac-1",
  name: "terraform-ci",
  expires_at: "2026-12-31T00:00:00.000Z",
  unrestricted: false,
  project_id: "proj-1",
  roles: [{ name: "member" }],
  ...over,
});

function wrapperWith(qc: QueryClient) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  };
}

const forbidden = new ApiError(
  "Request failed (403).",
  403,
  "unknown",
  JSON.stringify({ error: { message: "You are not authorized to perform the requested action.", code: 403 } }),
);

beforeEach(() => {
  vi.clearAllMocks();
  mockDelete.mockImplementation(() => Promise.resolve());
  useOperationsStore.getState().clear();
});

/* ------------------------------ toAppCredRow ------------------------------ */

describe("toAppCredRow", () => {
  const name = (pid: string) => (pid === "proj-1" ? "Engineering" : "");

  it("maps id/name/flag and formats the expiry", () => {
    const row = toAppCredRow(cred(), name);
    expect(row.id).toBe("ac-1");
    expect(row.name).toBe("terraform-ci");
    expect(row.unrestricted).toBe(false);
    expect(row.expiresIso).toBe("2026-12-31T00:00:00.000Z");
    expect(row.expires).not.toBe("Never"); // a real formatted date
  });

  it("shows 'Never' when the credential never expires", () => {
    const row = toAppCredRow(cred({ expires_at: null }), name);
    expect(row.expires).toBe("Never");
    expect(row.expiresIso).toBeNull();
  });

  it("resolves the scope to the project name, falling back to the id", () => {
    expect(toAppCredRow(cred({ project_id: "proj-1" }), name).scope).toBe("Engineering");
    expect(toAppCredRow(cred({ project_id: "proj-9" }), name).scope).toBe("proj-9");
  });
});

/* ------------------------- useApplicationCredentialList -------------------- */

describe("useApplicationCredentialList", () => {
  it("maps the GET envelope to rows for the current user", async () => {
    mockList.mockResolvedValue({
      application_credentials: [cred(), cred({ id: "ac-2", name: "backup-agent", expires_at: null })],
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useApplicationCredentialList(), { wrapper: wrapperWith(qc) });

    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    expect(mockList).toHaveBeenCalledWith("user-1");
    expect(result.current.rows[0].name).toBe("terraform-ci");
    expect(result.current.rows[1].expires).toBe("Never");
    expect(result.current.isError).toBe(false);
  });

  it("surfaces a load failure via isError", async () => {
    mockList.mockRejectedValue(forbidden);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useApplicationCredentialList(), { wrapper: wrapperWith(qc) });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.rows).toHaveLength(0);
  });

  // A self-service application-credential list is user-scoped, not scoped to
  // the currently active project — Keystone can return credentials created
  // under ANY project the user can reach, not only the one the token is
  // scoped to. `session.projects` carries every reachable project's name, so
  // a credential scoped to a reachable-but-inactive project resolves THAT
  // project's name, not its id.
  it("resolves a credential's scope via session.projects when its project is reachable but not active", async () => {
    const spy = vi.spyOn(authModule, "getSession").mockReturnValue({
      region: "fra1",
      exp: 0,
      user: { id: "user-1", name: "me", domain: { id: "d", name: "Default" } },
      project: { id: "proj-1", name: "Engineering", domain: { id: "d", name: "Default" } },
      projects: [
        { id: "proj-1", name: "Engineering", enabled: true, domain_id: "d", description: "" },
        { id: "proj-2", name: "Staging", enabled: true, domain_id: "d", description: "" },
      ],
      defaultProjectId: "proj-1",
      roles: ["member"],
    });

    try {
      mockList.mockResolvedValue({
        application_credentials: [cred({ project_id: "proj-2" })],
      });
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { result } = renderHook(() => useApplicationCredentialList(), { wrapper: wrapperWith(qc) });

      await waitFor(() => expect(result.current.rows).toHaveLength(1));
      expect(result.current.rows[0].scope).toBe("Staging");
    } finally {
      spy.mockRestore();
    }
  });
});

/* ------------------------ actions.create (one-time secret) ----------------- */

describe("useApplicationCredentialActions.create", () => {
  it("posts the form, returns the one-time secret, and invalidates the list", async () => {
    mockCreate.mockResolvedValue({
      application_credential: { ...cred(), secret: "s3cr3t-once" },
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useApplicationCredentialActions(), { wrapper: wrapperWith(qc) });

    let created: Awaited<ReturnType<typeof result.current.create>> | undefined;
    await act(async () => {
      created = await result.current.create({
        name: "terraform-ci",
        roles: [{ name: "member" }],
      });
    });

    expect(mockCreate).toHaveBeenCalledWith("user-1", {
      name: "terraform-ci",
      roles: [{ name: "member" }],
    });
    expect(created?.secret).toBe("s3cr3t-once");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["application-credentials"] });
  });

  it("throws the ApiError so the dialog can surface it verbatim", async () => {
    mockCreate.mockRejectedValue(forbidden);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useApplicationCredentialActions(), { wrapper: wrapperWith(qc) });

    await expect(
      result.current.create({ name: "x", roles: [{ name: "admin" }] }),
    ).rejects.toBe(forbidden);
    // The REAL formatter renders the verbatim Keystone message + code.
    expect(formatServiceError(forbidden)).toBe(
      "You are not authorized to perform the requested action. (HTTP 403)",
    );
  });
});

/* ----------------------- actions.removeCredentials (fan-out) --------------- */

function liveOp() {
  const ops = useOperationsStore.getState().operations;
  return ops[ops.length - 1];
}

describe("useApplicationCredentialActions.removeCredentials", () => {
  function setup() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useApplicationCredentialActions(), { wrapper: wrapperWith(qc) });
    return { actions: result.current, invalidateSpy };
  }

  it("single success — deletes by id, invalidates, succeeds the operation", async () => {
    const { actions, invalidateSpy } = setup();
    await act(async () => {
      await actions.removeCredentials([{ id: "ac-1", name: "terraform-ci" }]);
    });
    expect(mockDelete).toHaveBeenCalledWith("user-1", "ac-1");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["application-credentials"] });
    const op = liveOp();
    expect(op.status).toBe("success");
    expect(op.description).toBe("terraform-ci was removed.");
  });

  it("single failure — surfaces the verbatim Keystone error, does not invalidate", async () => {
    const { actions, invalidateSpy } = setup();
    mockDelete.mockImplementation(() => Promise.reject(forbidden));
    await act(async () => {
      await actions.removeCredentials([{ id: "ac-1", name: "terraform-ci" }]);
    });
    expect(invalidateSpy).not.toHaveBeenCalled();
    const op = liveOp();
    expect(op.status).toBe("error");
    expect(op.error).toBe("You are not authorized to perform the requested action. (HTTP 403)");
  });

  it("bulk all succeed — one DELETE per id, invalidates, succeeds", async () => {
    const { actions, invalidateSpy } = setup();
    await act(async () => {
      await actions.removeCredentials([
        { id: "a", name: "a" },
        { id: "b", name: "b" },
        { id: "c", name: "c" },
      ]);
    });
    expect(mockDelete).toHaveBeenCalledTimes(3);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["application-credentials"] });
    expect(liveOp().status).toBe("success");
  });

  it("bulk partial — invalidates and reports the failure count", async () => {
    const { actions } = setup();
    mockDelete.mockImplementation((_userId: string, id: string) =>
      id === "b" ? Promise.reject(forbidden) : Promise.resolve(),
    );
    await act(async () => {
      await actions.removeCredentials([
        { id: "a", name: "a" },
        { id: "b", name: "b" },
        { id: "c", name: "c" },
      ]);
    });
    const op = liveOp();
    expect(op.status).toBe("success");
    expect(op.description).toContain("1 failed");
  });

  it("empty input — short-circuits: no DELETE, no store interaction", async () => {
    const { actions, invalidateSpy } = setup();
    await act(async () => {
      await actions.removeCredentials([]);
    });
    expect(mockDelete).not.toHaveBeenCalled();
    expect(useOperationsStore.getState().operations).toHaveLength(0);
    expect(invalidateSpy).not.toHaveBeenCalled();
  });
});
