/**
 * use-server-pickers.flavors.test.ts — the Resize picker reads the same
 * `GET /flavors/detail` entry (`qk.flavors.list`) the instance detail page
 * already holds through `useFlavorList`.
 *
 *  - the page's flavor read and the picker cost ONE request;
 *  - opening the picker after the page has loaded issues no new request;
 *  - the picker's options are unchanged (current flavor excluded, sorted).
 *
 * Nova and the flavor-families taxonomy are MOCKED.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: "p1", region: "fra1" }),
}));
vi.mock("@/hooks/use-create-pickers", () => ({
  useFlavorFamilies: () => ({ data: [], isPending: false }),
}));
vi.mock("@/lib/openstack/nova", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/nova")>();
  return { ...actual, listFlavors: vi.fn() };
});

import { listFlavors, type Flavor } from "@/lib/openstack/nova";
import { qk } from "@/lib/query-keys";
import { useFlavorList } from "./use-flavors";
import { usePickerFlavors } from "./use-server-pickers";

const flavor = (id: string, vcpus: number): Flavor =>
  ({ id, name: id, vcpus, ram: 2048, disk: 20 }) as Flavor;

const FLAVORS = [flavor("m1.large", 4), flavor("m1.small", 1), flavor("m1.medium", 2)];
const CURRENT = { id: "m1.small", name: "m1.small", disk: 20 };

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
  return { client, wrapper };
}

beforeEach(() => {
  vi.mocked(listFlavors).mockReset();
  vi.mocked(listFlavors).mockResolvedValue({ flavors: FLAVORS });
});

describe("usePickerFlavors — shares the flavor list read", () => {
  it("costs one request with the page's flavor read mounted alongside", async () => {
    const { client, wrapper } = setup();
    const { result } = renderHook(
      () => ({ list: useFlavorList(), picker: usePickerFlavors(true, CURRENT) }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.picker.isLoading).toBe(false));
    await waitFor(() => expect(result.current.list.isLoading).toBe(false));

    expect(listFlavors).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(qk.flavors.list("p1", "fra1"))).toEqual(FLAVORS);
    expect(result.current.picker.options.map((o) => o.value)).toEqual(["m1.medium", "m1.large"]);
  });

  it("does not re-read when the dialog opens after the page has loaded", async () => {
    const { wrapper } = setup();
    const { result, rerender } = renderHook(
      ({ open }: { open: boolean }) => ({
        list: useFlavorList(),
        picker: usePickerFlavors(open, CURRENT),
      }),
      { wrapper, initialProps: { open: false } },
    );
    await waitFor(() => expect(result.current.list.isLoading).toBe(false));
    expect(listFlavors).toHaveBeenCalledTimes(1);

    rerender({ open: true });
    await waitFor(() => expect(result.current.picker.options).toHaveLength(2));
    expect(listFlavors).toHaveBeenCalledTimes(1);
  });

  it("still lists every flavor, sorted, without a current flavor", async () => {
    const { wrapper } = setup();
    const { result } = renderHook(() => usePickerFlavors(true), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.options.map((o) => o.value)).toEqual([
      "m1.small",
      "m1.medium",
      "m1.large",
    ]);
  });

  it("reports the read's error state", async () => {
    vi.mocked(listFlavors).mockRejectedValue(new Error("nova down"));
    const { wrapper } = setup();
    const { result } = renderHook(() => usePickerFlavors(true), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
  });
});
