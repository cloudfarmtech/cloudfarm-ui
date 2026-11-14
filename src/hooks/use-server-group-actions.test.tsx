/**
 * use-server-group-actions.test.tsx — Unit tests for the Server Groups
 * mutation logic. Two pure surfaces:
 *
 *  1. toCreatePayload(input) — the conditional rules-omit transform. The SINGLE
 *     most load-bearing assertion in this screen: `rules` is emitted ONLY for
 *     `anti-affinity` + a non-blank positive-integer `max`. Nova 400s if `rules`
 *     (even `{}`) rides any other policy, so the safety contract is "no rules key
 *     at all" for every other case.
 *  2. removeServerGroups — the fan-out DELETE-by-ID aggregator. Nova has no batch
 *     delete; the fan-out runs per-id DELETEs and routes ALL outcomes (single,
 *     bulk-all-success, bulk-all-fail, bulk-partial) through ONE tracked Sonner
 *     operation. The delete keys on `id`; the toast title carries `name`.
 *
 * No render of the dialog, no live network — `deleteServerGroup` is MOCKED to
 * resolve/reject per id. PARTIAL mock of
 * @/lib/openstack/nova (importOriginal): only `deleteServerGroup` is replaced;
 * the REAL `formatServiceError` (+ ApiError from @/lib/api) stay so the failed
 * error strings are the genuine verbatim rendering.
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import type { ServerGroupPolicy } from "@/app/[type]/_components/server-group-cells";

// Hoist mock fns so the vi.mock factory (hoisted above imports) can reference
// them without a TDZ error.
const { mockStart, mockSetProcessing, mockSucceed, mockFail } = vi.hoisted(() => ({
  mockStart: vi.fn(() => "op-1"),
  mockSetProcessing: vi.fn(),
  mockSucceed: vi.fn(),
  mockFail: vi.fn(),
}));

// `removeServerGroups` drives its lifecycle through `trackBulkOperation`
// (src/lib/notifications/track-bulk-operation.ts), which imports
// `useOperationsStore` directly from `./operations-store` — mock THAT module
// (not the `@/lib/notifications` barrel) so the same mocked store instance is
// the one `trackBulkOperation` actually reads via `useOperationsStore.getState()`.
vi.mock("@/lib/notifications/operations-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/notifications/operations-store")>();
  return {
    ...actual,
    useOperationsStore: {
      getState: () => ({
        start: mockStart,
        setProcessing: mockSetProcessing,
        succeed: mockSucceed,
        fail: mockFail,
      }),
    },
  };
});

vi.mock("@/lib/openstack/nova", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/nova")>();
  return { ...actual, deleteServerGroup: vi.fn(() => Promise.resolve()) };
});

import * as nova from "@/lib/openstack/nova";
import {
  toCreatePayload,
  useServerGroupActions,
  type CreateGroupInput,
  type DeleteGroupTarget,
} from "./use-server-group-actions";

const mockDelete = vi.mocked(nova.deleteServerGroup);

/** itemNotFound envelope so the verbatim error is a genuine Nova string. */
const notFound = (id: string) =>
  new ApiError(
    `Request failed (404).`,
    404,
    "unknown",
    JSON.stringify({ itemNotFound: { message: `Server group '${id}' not found`, code: 404 } }),
  );

function input(over: Partial<CreateGroupInput> = {}): CreateGroupInput {
  return { name: "web-frontend", policy: "anti-affinity", max: null, ...over };
}

/* ========================================================================== */
/* 1. toCreatePayload — the rules-omit safety transform                       */
/* ========================================================================== */

describe("toCreatePayload — base shape", () => {
  it("always carries exactly { name, policy } (no rules) for the default case", () => {
    expect(toCreatePayload(input({ name: "g1", policy: "anti-affinity", max: null }))).toEqual({
      name: "g1",
      policy: "anti-affinity",
    });
  });

  it("passes the name through verbatim (no trimming here — the dialog already trimmed)", () => {
    expect(toCreatePayload(input({ name: "already-trimmed" })).name).toBe("already-trimmed");
  });
});

describe("toCreatePayload — anti-affinity WITH a valid max → rules included", () => {
  it("includes rules.max_server_per_host for a positive integer max", () => {
    expect(toCreatePayload(input({ policy: "anti-affinity", max: 2 }))).toEqual({
      name: "web-frontend",
      policy: "anti-affinity",
      rules: { max_server_per_host: 2 },
    });
  });

  it("includes rules for max === 1 (the lower boundary of valid)", () => {
    const body = toCreatePayload(input({ policy: "anti-affinity", max: 1 }));
    expect(body).toHaveProperty("rules", { max_server_per_host: 1 });
  });

  it("includes rules for a large integer max", () => {
    expect(toCreatePayload(input({ policy: "anti-affinity", max: 9999 })).rules).toEqual({
      max_server_per_host: 9999,
    });
  });
});

describe("toCreatePayload — anti-affinity with blank/invalid max → NO rules key", () => {
  it("omits rules entirely when max is null (Nova default), never rules:{}", () => {
    const body = toCreatePayload(input({ policy: "anti-affinity", max: null }));
    expect(body).not.toHaveProperty("rules");
    expect(body).toEqual({ name: "web-frontend", policy: "anti-affinity" });
  });

  it("omits rules when max is 0 (Nova would 400)", () => {
    expect(toCreatePayload(input({ policy: "anti-affinity", max: 0 }))).not.toHaveProperty("rules");
  });

  it("omits rules when max is negative", () => {
    expect(toCreatePayload(input({ policy: "anti-affinity", max: -3 }))).not.toHaveProperty(
      "rules",
    );
  });

  it("omits rules when max is a non-integer", () => {
    expect(toCreatePayload(input({ policy: "anti-affinity", max: 1.5 }))).not.toHaveProperty(
      "rules",
    );
  });

  it("omits rules when max is NaN", () => {
    expect(toCreatePayload(input({ policy: "anti-affinity", max: Number.NaN }))).not.toHaveProperty(
      "rules",
    );
  });
});

describe("toCreatePayload — NON-anti-affinity policies NEVER carry rules (the safety assertion)", () => {
  const others: ServerGroupPolicy[] = ["affinity", "soft-affinity", "soft-anti-affinity"];

  it.each(others)("omits rules for policy %s even when a valid max is present", (policy) => {
    const body = toCreatePayload(input({ policy, max: 4 }));
    expect(body).not.toHaveProperty("rules");
    expect(body).toEqual({ name: "web-frontend", policy });
  });

  it.each(others)("omits rules for policy %s when max is null", (policy) => {
    expect(toCreatePayload(input({ policy, max: null }))).not.toHaveProperty("rules");
  });
});

/* ========================================================================== */
/* 2. removeServerGroups — fan-out DELETE-by-ID outcome aggregation           */
/* ========================================================================== */

function setup() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
  function wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  }
  const { result } = renderHook(() => useServerGroupActions(), { wrapper });
  return { actions: result.current, invalidateSpy };
}

const target = (id: string, name = `name-${id}`): DeleteGroupTarget => ({ id, name });

beforeEach(() => {
  vi.clearAllMocks();
  mockDelete.mockImplementation(() => Promise.resolve());
  mockStart.mockReturnValue("op-1");
});

describe("removeServerGroups — single success", () => {
  it("deletes BY ID, carries the NAME in the toast, invalidates, and succeeds", async () => {
    const { actions, invalidateSpy } = setup();
    await act(async () => {
      await actions.removeServerGroups([target("sg-7f3a", "web-frontend")]);
    });
    // Delete identity is the id, NOT the display name.
    expect(mockDelete).toHaveBeenCalledWith("sg-7f3a");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["server-groups"] });
    // Pending toast carries the short description
    // ("Removing the server group…").
    expect(mockStart).toHaveBeenCalledWith(
      expect.objectContaining({ description: "Removing the server group…" }),
    );
    // Success body confirms the removal by name.
    expect(mockSucceed).toHaveBeenCalledWith(
      "op-1",
      expect.objectContaining({
        title: expect.stringContaining("web-frontend"),
        description: "web-frontend was removed.",
      }),
    );
    expect(mockFail).not.toHaveBeenCalled();
  });
});

describe("removeServerGroups — single failure", () => {
  it("fails with the verbatim Nova error and does NOT invalidate", async () => {
    const { actions, invalidateSpy } = setup();
    mockDelete.mockImplementation((id: string) => Promise.reject(notFound(id)));
    await act(async () => {
      await actions.removeServerGroups([target("sg-2c91", "db-pair")]);
    });
    expect(mockDelete).toHaveBeenCalledWith("sg-2c91");
    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(mockFail).toHaveBeenCalledWith(
      "op-1",
      "Server group 'sg-2c91' not found (HTTP 404)",
      expect.objectContaining({ title: expect.stringContaining("db-pair") }),
    );
    expect(mockSucceed).not.toHaveBeenCalled();
  });
});

describe("removeServerGroups — bulk all succeed", () => {
  it("issues one DELETE per id, invalidates, and succeeds", async () => {
    const { actions, invalidateSpy } = setup();
    await act(async () => {
      await actions.removeServerGroups([target("a"), target("b"), target("c")]);
    });
    expect(mockDelete).toHaveBeenCalledTimes(3);
    expect(mockDelete).toHaveBeenCalledWith("a");
    expect(mockDelete).toHaveBeenCalledWith("b");
    expect(mockDelete).toHaveBeenCalledWith("c");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["server-groups"] });
    // Bulk pending toast carries the count-aware description.
    expect(mockStart).toHaveBeenCalledWith(
      expect.objectContaining({ description: "Removing 3 server groups…" }),
    );
    expect(mockSucceed).toHaveBeenCalledWith("op-1", expect.any(Object));
    expect(mockFail).not.toHaveBeenCalled();
  });
});

describe("removeServerGroups — bulk all fail", () => {
  it("does NOT invalidate and fails the operation for an all-failure batch", async () => {
    const { actions, invalidateSpy } = setup();
    mockDelete.mockImplementation((id: string) => Promise.reject(notFound(id)));
    await act(async () => {
      await actions.removeServerGroups([target("a"), target("b")]);
    });
    expect(mockDelete).toHaveBeenCalledTimes(2);
    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(mockFail).toHaveBeenCalledWith("op-1", expect.any(String), expect.any(Object));
    expect(mockSucceed).not.toHaveBeenCalled();
  });
});

describe("removeServerGroups — bulk partial (deleted[] vs failed[] split)", () => {
  it("invalidates (some deleted) and succeeds with a failure-count description", async () => {
    const { actions, invalidateSpy } = setup();
    mockDelete.mockImplementation((id: string) =>
      id === "b" ? Promise.reject(notFound(id)) : Promise.resolve(),
    );
    await act(async () => {
      await actions.removeServerGroups([target("a"), target("b"), target("c")]);
    });
    expect(mockDelete).toHaveBeenCalledTimes(3);
    // One delete succeeded → the query tree must refetch.
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["server-groups"] });
    expect(mockSucceed).toHaveBeenCalledWith(
      "op-1",
      expect.objectContaining({ description: expect.stringContaining("1 failed") }),
    );
    expect(mockFail).not.toHaveBeenCalled();
  });

  it("classifies a >CONCURRENCY mixed batch correctly (5 deleted / 5 failed)", async () => {
    const { actions } = setup();
    // 10 ids > CONCURRENCY (6): the index-keyed outcomes array must still split
    // deleted/failed correctly regardless of completion order.
    const ids = Array.from({ length: 10 }, (_, i) => `g-${i}`);
    mockDelete.mockImplementation((id: string) => {
      const i = Number(id.split("-")[1]);
      return i % 2 === 0 ? Promise.resolve() : Promise.reject(notFound(id));
    });
    await act(async () => {
      await actions.removeServerGroups(ids.map((id) => target(id)));
    });
    expect(mockDelete).toHaveBeenCalledTimes(10);
    // nDone=5, nFail=5 → partial branch → succeed with "5 failed" description.
    expect(mockSucceed).toHaveBeenCalledWith(
      "op-1",
      expect.objectContaining({ description: expect.stringContaining("5 failed") }),
    );
    expect(mockFail).not.toHaveBeenCalled();
  });
});

describe("removeServerGroups — empty input", () => {
  it("short-circuits: no DELETE, no store interaction, no invalidation", async () => {
    const { actions, invalidateSpy } = setup();
    await act(async () => {
      await actions.removeServerGroups([]);
    });
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockStart).not.toHaveBeenCalled();
    expect(invalidateSpy).not.toHaveBeenCalled();
  });
});
