import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as React from "react";

import * as nova from "@/lib/openstack/nova";
import { useServerMetadataActions } from "./use-server-metadata-actions";

vi.mock("@/lib/openstack/nova", async (orig) => ({
  ...(await orig<typeof nova>()),
  addServerMetadataItem: vi.fn(),
  updateServerMetadataItem: vi.fn(),
  removeServerMetadataItem: vi.fn(),
  formatNovaError: (e: unknown) => String((e as Error)?.message ?? e),
}));

function wrapper({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } });
  return React.createElement(QueryClientProvider, { client: qc }, children);
}

beforeEach(() => vi.clearAllMocks());

describe("useServerMetadataActions — promise contract", () => {
  it("addMetadata RESOLVES when Nova accepts", async () => {
    vi.mocked(nova.addServerMetadataItem).mockResolvedValue({} as never);
    const { result } = renderHook(() => useServerMetadataActions("srv-1", "web-01"), { wrapper });
    await expect(result.current.addMetadata("env", "prod")).resolves.toBeDefined();
  });

  it("addMetadata REJECTS when Nova refuses — this is what keeps the editor open", async () => {
    vi.mocked(nova.addServerMetadataItem).mockRejectedValue(new Error("Quota exceeded"));
    const { result } = renderHook(() => useServerMetadataActions("srv-1", "web-01"), { wrapper });
    await expect(result.current.addMetadata("env", "prod")).rejects.toThrow("Quota exceeded");
  });

  it("editMetadata REJECTS when Nova refuses", async () => {
    vi.mocked(nova.updateServerMetadataItem).mockRejectedValue(new Error("Conflict"));
    const { result } = renderHook(() => useServerMetadataActions("srv-1", "web-01"), { wrapper });
    await expect(result.current.editMetadata("env", "prod")).rejects.toThrow("Conflict");
  });
});
