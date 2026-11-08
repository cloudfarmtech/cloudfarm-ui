import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as React from "react";

import * as cinder from "@/lib/openstack/cinder";
import { useVolumeMetadataActions } from "./use-volume-metadata-actions";

vi.mock("@/lib/openstack/cinder", async (orig) => ({
  ...(await orig<typeof cinder>()),
  addMetadataItem: vi.fn(),
  updateMetadataItem: vi.fn(),
  removeMetadataItem: vi.fn(),
  formatCinderError: (e: unknown) => String((e as Error)?.message ?? e),
}));

function wrapper({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } });
  return React.createElement(QueryClientProvider, { client: qc }, children);
}

beforeEach(() => vi.clearAllMocks());

describe("useVolumeMetadataActions — promise contract", () => {
  it("addMetadata RESOLVES when Cinder accepts", async () => {
    vi.mocked(cinder.addMetadataItem).mockResolvedValue({} as never);
    const { result } = renderHook(() => useVolumeMetadataActions("vol-1", "data-01"), { wrapper });
    await expect(result.current.addMetadata("env", "prod")).resolves.toBeDefined();
  });

  it("addMetadata REJECTS when Cinder refuses — this is what keeps the editor open", async () => {
    vi.mocked(cinder.addMetadataItem).mockRejectedValue(new Error("Quota exceeded"));
    const { result } = renderHook(() => useVolumeMetadataActions("vol-1", "data-01"), { wrapper });
    await expect(result.current.addMetadata("env", "prod")).rejects.toThrow("Quota exceeded");
  });

  it("editMetadata REJECTS when Cinder refuses", async () => {
    vi.mocked(cinder.updateMetadataItem).mockRejectedValue(new Error("Conflict"));
    const { result } = renderHook(() => useVolumeMetadataActions("vol-1", "data-01"), { wrapper });
    await expect(result.current.editMetadata("env", "prod")).rejects.toThrow("Conflict");
  });
});
