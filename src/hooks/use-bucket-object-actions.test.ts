import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import * as swift from "@/lib/openstack/swift";
import { ApiError } from "@/lib/api";
import { useOperationsStore } from "@/lib/notifications/operations-store";
import { qk } from "@/lib/query-keys";
import type { BrowserEntry } from "@/hooks/use-bucket-objects";
import { expandDeleteSelection, useBucketObjectActions } from "./use-bucket-object-actions";

vi.mock("@/lib/openstack/swift", async (orig) => {
  const actual = await orig<typeof import("@/lib/openstack/swift")>();
  return { ...actual, listAllObjectNames: vi.fn(), bulkDeleteObjects: vi.fn() };
});

const entry = (over: Partial<BrowserEntry>): BrowserEntry =>
  ({ id: "x", label: "x", kind: "object", name: "x", bytes: null, ...over }) as BrowserEntry;

describe("expandDeleteSelection", () => {
  it("expands a folder of ~200k objects without overflowing the call stack", async () => {
    const under = Array.from({ length: 200_000 }, (_, i) => `big/obj-${i}`);
    vi.mocked(swift.listAllObjectNames).mockResolvedValueOnce(under);

    const expansion = await expandDeleteSelection(
      "docs",
      [entry({ id: "top.txt", name: "top.txt" })],
      [entry({ id: "big/", kind: "folder", name: "", prefix: "big/" })],
    );

    expect(swift.listAllObjectNames).toHaveBeenCalledWith("docs", "big/");
    expect(expansion.names).toHaveLength(200_001);
    expect(expansion.names[0]).toBe("top.txt");
    expect(expansion.names.at(-1)).toBe("big/obj-199999");
    expect(expansion).toMatchObject({ folderCount: 1, objectCount: 1 });
  });

  it("counts a path reached twice once", async () => {
    vi.mocked(swift.listAllObjectNames).mockResolvedValueOnce(["report", "report/a"]);

    const expansion = await expandDeleteSelection(
      "docs",
      [entry({ id: "report", name: "report" })],
      [entry({ id: "report/", kind: "folder", name: "", prefix: "report/" })],
    );

    expect(expansion.names).toEqual(["report", "report/a"]);
  });
});

describe("removeEntries when a chunk throws", () => {
  const N = swift.BULK_DELETE_LIMIT;
  const names = Array.from({ length: 2 * N }, (_, i) => `obj-${i}`);
  const expansion = { names, folderCount: 0, objectCount: names.length };
  const selection = [entry({ id: "a", label: "a", name: "a" }), entry({ id: "b", label: "b", name: "b" })];

  function setup() {
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const onDone = vi.fn();
    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: qc }, children);
    const { result } = renderHook(() => useBucketObjectActions("docs", onDone), { wrapper });
    return { removeEntries: result.current.removeEntries, invalidateSpy, onDone };
  }

  const failedMessage = () => {
    const [op] = useOperationsStore.getState().operations;
    expect(op.status).toBe("error");
    return op.error ?? "";
  };

  beforeEach(() => {
    vi.mocked(swift.bulkDeleteObjects).mockReset();
    useOperationsStore.setState({ operations: [] });
  });

  it("refreshes the list and counts the objects deleted before a later chunk throws", async () => {
    vi.mocked(swift.bulkDeleteObjects)
      .mockResolvedValueOnce({ deleted: N, errors: [] })
      .mockRejectedValueOnce(new Error("Swift is unavailable"));
    const { removeEntries, invalidateSpy, onDone } = setup();

    await act(async () => {
      await removeEntries(selection, expansion);
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: qk.buckets.all });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(failedMessage()).toBe(`${N} of ${2 * N} objects were deleted before the failure: Swift is unavailable`);
  });

  it("uses the parsed service fault, not the raw body, after a partial delete", async () => {
    vi.mocked(swift.bulkDeleteObjects)
      .mockResolvedValueOnce({ deleted: N, errors: [] })
      .mockRejectedValueOnce(new ApiError("Request failed (503).", 503, "unavailable", '{"error":{"message":"Object store is unavailable","code":503}}'));
    const { removeEntries } = setup();

    await act(async () => {
      await removeEntries(selection, expansion);
    });

    expect(failedMessage()).toBe(`${N} of ${2 * N} objects were deleted before the failure: Object store is unavailable`);
  });

  it("still refreshes, with the original fault, when the first chunk throws", async () => {
    vi.mocked(swift.bulkDeleteObjects).mockRejectedValueOnce(new Error("Swift is unavailable"));
    const { removeEntries, invalidateSpy, onDone } = setup();

    await act(async () => {
      await removeEntries(selection, expansion);
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: qk.buckets.all });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(failedMessage()).toBe("Swift is unavailable");
    expect(failedMessage()).not.toContain("were deleted before");
  });
});
