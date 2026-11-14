/**
 * use-server-detail.actor-names.test.ts — `useActorNames` caches one entry per
 * user id.
 *
 *  - each id costs one `GET /v3/users/{id}`; an id already named is not read
 *    again when the actor list grows;
 *  - the current session user costs no request;
 *  - a 403 settles as "unavailable": cached, not retried, absent from the map;
 *  - the return value stays `Record<string, string>`.
 *
 * `apiFetch`, the session and the identity base are MOCKED.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn() };
});
vi.mock("@/lib/openstack/catalog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/catalog")>();
  return { ...actual, serviceBase: () => "/id" };
});
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    getSession: () => ({
      region: "fra1",
      user: { id: "self", name: "me.myself", domain: { id: "d", name: "Default" } },
      project: { id: "p1", name: "Eng", domain: { id: "d", name: "Default" } },
      roles: [],
    }),
  };
});
vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: "p1", region: "fra1" }),
}));

import { apiFetch, ApiError } from "@/lib/api";
import { useActorNames } from "./use-server-detail";

const mockApiFetch = vi.mocked(apiFetch);
const urls = () => mockApiFetch.mock.calls.map((c) => c[0] as string);

function setup() {
  // `retry: 3` so a retried 403 would show up as extra calls.
  const client = new QueryClient({ defaultOptions: { queries: { retry: 3, retryDelay: 0 } } });
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
  return { client, wrapper };
}

beforeEach(() => {
  mockApiFetch.mockReset();
  mockApiFetch.mockImplementation(async (url: string) => {
    if (url.endsWith("/users/forbidden")) {
      throw new ApiError("Request failed (403).", 403, "auth");
    }
    const id = url.split("/").pop()!;
    return { user: { id, name: `name-${id}` } };
  });
});

describe("useActorNames — per-id cache", () => {
  it("resolves each id once, self without a request, and omits a forbidden id", async () => {
    const { wrapper } = setup();
    const { result } = renderHook(() => useActorNames(["self", "a", "forbidden", "a"]), {
      wrapper,
    });
    await waitFor(() => expect(result.current).toEqual({ self: "me.myself", a: "name-a" }));
    await waitFor(() =>
      expect(urls()).toEqual(expect.arrayContaining(["/id/users/a", "/id/users/forbidden"])),
    );

    // One read each — the 403 was not retried, self was never requested.
    expect(urls().filter((u) => u === "/id/users/forbidden")).toHaveLength(1);
    expect(urls().filter((u) => u === "/id/users/a")).toHaveLength(1);
    expect(urls()).not.toContain("/id/users/self");
  });

  it("reads only the new id when the actor list grows", async () => {
    const { wrapper } = setup();
    const { result, rerender } = renderHook(({ ids }: { ids: string[] }) => useActorNames(ids), {
      wrapper,
      initialProps: { ids: ["a", "forbidden"] },
    });
    await waitFor(() => expect(result.current).toEqual({ a: "name-a" }));
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalledTimes(2));

    rerender({ ids: ["a", "forbidden", "b"] });
    await waitFor(() => expect(result.current).toEqual({ a: "name-a", b: "name-b" }));
    expect(urls()).toEqual(["/id/users/a", "/id/users/forbidden", "/id/users/b"]);
  });

  it("shares entries across surfaces naming the same actor", async () => {
    const { wrapper } = setup();
    const first = renderHook(() => useActorNames(["a"]), { wrapper });
    await waitFor(() => expect(first.result.current).toEqual({ a: "name-a" }));
    const second = renderHook(() => useActorNames(["a"]), { wrapper });
    expect(second.result.current).toEqual({ a: "name-a" });
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });

  it("returns an empty map with no ids, and issues nothing", () => {
    const { wrapper } = setup();
    const { result } = renderHook(() => useActorNames([]), { wrapper });
    expect(result.current).toEqual({});
    expect(mockApiFetch).not.toHaveBeenCalled();
  });
});
