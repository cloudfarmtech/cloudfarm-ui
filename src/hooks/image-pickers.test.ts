/**
 * image-pickers.test.ts — the three image pickers read EVERY active image.
 *
 * A bare `GET /v2/images` answers with Glance's first page only, so a project
 * with more images would see a picker that silently stops short. Each picker reads through `listAllImages({ status: "active" })`,
 * which pages to exhaustion; this pins that wiring for the instance create
 * picker (`useImages`), the volume create picker (`useVolumeImagePicker`) and
 * the rescue/rebuild picker (`usePickerImages`).
 *
 * Glance is MOCKED — no real network. `useScope` is stubbed so the queries are
 * enabled offline.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/openstack/glance", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/glance")>();
  return { ...actual, listAllImages: vi.fn() };
});

vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: "p1", region: "fra1" }),
}));

import * as glance from "@/lib/openstack/glance";
import type { GlanceImage } from "@/lib/openstack/glance";
import { useImages } from "./use-create-pickers";
import { useVolumeImagePicker } from "./use-volume-pickers";
import { usePickerImages } from "./use-server-pickers";

const mockListAllImages = vi.mocked(glance.listAllImages);

/** More images than fit on one default Glance page. */
const IMAGES: GlanceImage[] = Array.from(
  { length: 30 },
  (_, i) =>
    ({
      id: `img-${i}`,
      name: `image-${String(i).padStart(2, "0")}`,
      status: "active",
      disk_format: "qcow2",
      min_disk: 1,
    }) as GlanceImage,
);

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client }, children);
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockListAllImages.mockResolvedValue(IMAGES);
});

describe("image pickers read every active image", () => {
  it("useImages (instance create) lists all 30 images", async () => {
    const { result } = renderHook(() => useImages(), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data?.images).toHaveLength(30);
    expect(mockListAllImages).toHaveBeenCalledWith({ status: "active" });
  });

  it("useVolumeImagePicker (volume create) offers all 30 images", async () => {
    const { result } = renderHook(() => useVolumeImagePicker(), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.state).toBe("ready"));

    expect(result.current.labels).toHaveLength(30);
    expect(mockListAllImages).toHaveBeenCalledWith({ status: "active" });
  });

  it("usePickerImages (rescue/rebuild) offers all 30 images", async () => {
    const { result } = renderHook(() => usePickerImages(true), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.options.map((o) => o.value)).toEqual(IMAGES.map((i) => i.id));
    expect(mockListAllImages).toHaveBeenCalledWith({ status: "active" });
  });

  it("surfaces a paging failure as the picker's error state, not a short list", async () => {
    mockListAllImages.mockRejectedValue(
      new Error("Couldn’t list every image: stopped after 50 pages."),
    );
    const { result } = renderHook(() => useVolumeImagePicker(), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.state).toBe("error"));
    expect(result.current.labels).toEqual([]);
  });
});
