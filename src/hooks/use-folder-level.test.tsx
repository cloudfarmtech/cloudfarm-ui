/**
 * use-folder-level.test.tsx — the destination picker must FETCH the level it is
 * standing in.
 *
 * The picker is fed the folders of the level it is showing, not of whatever level
 * the OBJECT BROWSER is on. Otherwise descending into `a/` would offer `a/` again,
 * and a destination could be built out of names that do not exist at that depth.
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const listObjects = vi.fn();

vi.mock("@/lib/openstack/s3/client", () => ({ listObjects: (...a: unknown[]) => listObjects(...a) }));
vi.mock("@/hooks/use-s3-context", () => ({
  useS3Context: () => ({
    readiness: "ready",
    context: {
      origin: "https://gw.example.net:8080",
      region: "fra1",
      credentials: { accessKey: "AK", secretKey: "SK" },
    },
  }),
}));

import { useFolderLevel } from "./use-folder-level";

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  listObjects.mockReset();
  listObjects.mockResolvedValue({ objects: [], folders: [], continuationToken: null });
});

describe("useFolderLevel", () => {
  it("asks for the folders AT the prefix it was given", async () => {
    renderHook(() => useFolderLevel("docs", "a/b/", true), { wrapper });

    await waitFor(() => expect(listObjects).toHaveBeenCalled());
    expect(listObjects.mock.calls[0][2]).toMatchObject({ prefix: "a/b/", delimiter: "/" });
  });

  it("sends a delimiter, so a level is ONE level", async () => {
    // Without it every key below the prefix is listed and the picker stops
    // being a browse.
    renderHook(() => useFolderLevel("docs", "", true), { wrapper });

    await waitFor(() => expect(listObjects).toHaveBeenCalled());
    expect(listObjects.mock.calls[0][2]).toMatchObject({ delimiter: "/" });
  });

  it("returns each folder as ONE segment, not its whole prefix", async () => {
    listObjects.mockResolvedValue({
      objects: [],
      folders: ["a/b/images/", "a/b/archive/"],
      continuationToken: null,
    });

    const { result } = renderHook(() => useFolderLevel("docs", "a/b/", true), { wrapper });

    await waitFor(() => expect(result.current.folders).toEqual(["images", "archive"]));
  });

  it("refetches when the level changes, rather than reusing the last one", async () => {
    // A fixed set would make every level look identical.
    const { rerender } = renderHook(({ p }) => useFolderLevel("docs", p, true), {
      wrapper,
      initialProps: { p: "" },
    });
    await waitFor(() => expect(listObjects).toHaveBeenCalledTimes(1));

    rerender({ p: "a/" });
    await waitFor(() => expect(listObjects).toHaveBeenCalledTimes(2));
    expect(listObjects.mock.calls[1][2]).toMatchObject({ prefix: "a/" });
  });

  it("asks nothing while the picker is closed", () => {
    renderHook(() => useFolderLevel("docs", "", false), { wrapper });

    expect(listObjects).not.toHaveBeenCalled();
  });

  it("reports the failure as a state the picker can offer a retry on", async () => {
    listObjects.mockRejectedValue(new Error("nope"));

    const { result } = renderHook(() => useFolderLevel("docs", "", true), { wrapper });

    await waitFor(() => expect(result.current.state).toBe("error"));
  });
});
