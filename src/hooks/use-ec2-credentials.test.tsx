/**
 * use-ec2-credentials.test.tsx — unit tests for the EC2 Credentials hook
 * (`/settings/ec2`): the list query, the no-form create, and the fan-out delete.
 *
 * No render, no network. The three keystone client functions
 * (`listEc2Credentials` / `createEc2Credential` / `deleteEc2Credential`) are
 * MOCKED to resolve/reject; the REAL error parser (`parseOpenStackError` /
 * `formatServiceError`) stays so the surfaced delete error is the genuine verbatim
 * Keystone string. The operations store stays REAL — create/delete run through
 * `trackOperation` / `trackBulkOperation`, which reach the store via a relative
 * import (bypassing any notifications mock) — so outcomes are read off store
 * state, mirroring use-keypair-actions.test.tsx.
 *
 * `getSession` is mocked so the hook has a stable user id (list scope + delete
 * path) and project id (create `tenant_id`).
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";

const USER_ID = "u-123";
const PROJECT_ID = "p-abc";

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    getSession: vi.fn(() => ({
      region: "fra1",
      exp: 0,
      user: { id: USER_ID, name: "demo-user", domain: { id: "d", name: "Default" } },
      project: { id: PROJECT_ID, name: "eng", domain: { id: "d", name: "Default" } },
      projects: [],
      defaultProjectId: null,
    })),
  };
});

vi.mock("@/lib/openstack/keystone", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/keystone")>();
  return {
    ...actual,
    listEc2Credentials: vi.fn(),
    createEc2Credential: vi.fn(),
    deleteEc2Credential: vi.fn(),
  };
});

import * as keystone from "@/lib/openstack/keystone";
import { useOperationsStore } from "@/lib/notifications";
import { useEc2Credentials, sortEc2Credentials } from "./use-ec2-credentials";

const mockList = vi.mocked(keystone.listEc2Credentials);
const mockCreate = vi.mocked(keystone.createEc2Credential);
const mockDelete = vi.mocked(keystone.deleteEc2Credential);

/** Build a flat OS-EC2 credential fixture. */
function cred(access: string, secret = `secret-${access}`): keystone.Ec2Credential {
  return { access, secret, user_id: USER_ID, tenant_id: PROJECT_ID, trust_id: null };
}

/** Keystone `{ error: { code, message, title } }` envelope → verbatim fault. */
const keystoneFault = (message: string, code = 404) =>
  new ApiError(
    `Request failed (${code}).`,
    code,
    "unknown",
    JSON.stringify({ error: { code, message, title: "Not Found" } }),
  );

function setup() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
  function wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  }
  const view = renderHook(() => useEc2Credentials(), { wrapper });
  return { view, invalidateSpy };
}

/** Read the single live operation off the (real) store. */
function liveOp() {
  const ops = useOperationsStore.getState().operations;
  return ops[ops.length - 1];
}

beforeEach(() => {
  vi.clearAllMocks();
  mockList.mockResolvedValue({ credentials: [] });
  mockCreate.mockResolvedValue({ credential: cred("AKIANEW") });
  mockDelete.mockResolvedValue(undefined);
  useOperationsStore.getState().clear();
});

/* ---------------------------------- sort ---------------------------------- */

describe("sortEc2Credentials", () => {
  it("orders by access key and does not mutate the input", () => {
    const input = [cred("BKEY"), cred("AKEY"), cred("CKEY")];
    const sorted = sortEc2Credentials(input);
    expect(sorted.map((c) => c.access)).toEqual(["AKEY", "BKEY", "CKEY"]);
    expect(input.map((c) => c.access)).toEqual(["BKEY", "AKEY", "CKEY"]);
  });
});

/* ---------------------------------- list ---------------------------------- */

describe("useEc2Credentials — list", () => {
  it("lists the current user's credentials sorted by access key", async () => {
    mockList.mockResolvedValue({ credentials: [cred("ZKEY"), cred("AKEY")] });
    const { view } = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    expect(mockList).toHaveBeenCalledWith(USER_ID);
    expect(view.result.current.credentials.map((c) => c.access)).toEqual(["AKEY", "ZKEY"]);
    // Secret is present at rest (re-fetchable) — feeds SecretField.
    expect(view.result.current.credentials[0].secret).toBe("secret-AKEY");
    expect(view.result.current.ready).toBe(true);
  });

  it("surfaces a load failure via isError", async () => {
    mockList.mockRejectedValue(keystoneFault("boom", 503));
    const { view } = setup();
    await waitFor(() => expect(view.result.current.isError).toBe(true));
    expect(view.result.current.credentials).toEqual([]);
  });
});

/* --------------------------------- create --------------------------------- */

describe("useEc2Credentials — create", () => {
  it("POSTs with (userId, projectId), invalidates, and succeeds the operation", async () => {
    const { view, invalidateSpy } = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    act(() => {
      view.result.current.create();
    });
    await waitFor(() => expect(liveOp()?.status).toBe("success"));
    expect(mockCreate).toHaveBeenCalledWith(USER_ID, PROJECT_ID);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["ec2-credentials"] });
    expect(liveOp().description).toBe("AKIANEW is ready.");
  });

  it("pending title omits the server-assigned access and trails an ellipsis; success fills the resolved value", async () => {
    let resolveCreate!: (v: { credential: keystone.Ec2Credential }) => void;
    mockCreate.mockImplementation(
      () => new Promise((res) => { resolveCreate = res; }),
    );
    const { view } = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    act(() => {
      view.result.current.create();
    });
    await waitFor(() => expect(liveOp()?.status).toBe("pending"));
    expect(liveOp().title).toBe("Creating Access Key…");

    act(() => {
      resolveCreate({ credential: cred("AKIANEW2") });
    });
    await waitFor(() => expect(liveOp()?.status).toBe("success"));
    expect(liveOp().title).toBe("Created Access Key AKIANEW2");
  });

  it("fails the operation with the verbatim Keystone error on a create fault", async () => {
    mockCreate.mockRejectedValue(keystoneFault("You are not authorized", 403));
    const { view } = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    act(() => {
      view.result.current.create();
    });
    await waitFor(() => expect(liveOp()?.status).toBe("error"));
    // trackOperation surfaces the verbatim fault MESSAGE in the toast body (the
    // "Failed to create…" title already encodes failure); the HTTP code is not
    // appended for the single-op toast — matching the app's operation convention.
    expect(liveOp().error).toBe("You are not authorized");
  });
});

/* --------------------------------- delete --------------------------------- */

describe("useEc2Credentials — delete", () => {
  it("single: DELETEs by access key, invalidates, succeeds the operation", async () => {
    const { view, invalidateSpy } = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    await act(async () => {
      await view.result.current.remove([{ access: "AKIA1" }]);
    });
    expect(mockDelete).toHaveBeenCalledWith(USER_ID, "AKIA1");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["ec2-credentials"] });
    const op = liveOp();
    expect(op.status).toBe("success");
    expect(op.description).toBe("AKIA1 was removed.");
  });

  it("single failure: surfaces the verbatim Keystone error, does not invalidate", async () => {
    mockDelete.mockRejectedValue(keystoneFault("Could not find credential", 404));
    const { view, invalidateSpy } = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    invalidateSpy.mockClear();
    await act(async () => {
      await view.result.current.remove([{ access: "AKIA1" }]);
    });
    const op = liveOp();
    expect(op.status).toBe("error");
    expect(op.error).toBe("Could not find credential (HTTP 404)");
    // Only the list-mount invalidation (cleared above) — no post-delete invalidate.
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ["ec2-credentials"] });
  });

  it("bulk partial: one DELETE per access, invalidates, success with failure count", async () => {
    mockDelete.mockImplementation((_u: string, access: string) =>
      access === "B" ? Promise.reject(keystoneFault("nope")) : Promise.resolve(),
    );
    const { view } = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    await act(async () => {
      await view.result.current.remove([{ access: "A" }, { access: "B" }, { access: "C" }]);
    });
    expect(mockDelete).toHaveBeenCalledTimes(3);
    const op = liveOp();
    expect(op.status).toBe("success");
    expect(op.description).toContain("1 failed");
  });

  it("empty input short-circuits — no DELETE, no store op", async () => {
    const { view } = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    useOperationsStore.getState().clear();
    await act(async () => {
      await view.result.current.remove([]);
    });
    expect(mockDelete).not.toHaveBeenCalled();
    expect(useOperationsStore.getState().operations).toHaveLength(0);
  });
});
