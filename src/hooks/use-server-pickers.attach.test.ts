/**
 * use-server-pickers.attach.test.ts — unit test for `usePickerAttachInstances`
 * (extracted verbatim from AttachPortDialog's inline `useAttachInstances`).
 *
 * Scope:
 *  - wires the exact query key `qk.serverPicker.sub("ports-attach", projectId, region)`
 *    against the mocked Nova `listServers` read;
 *  - maps servers to `{ id, label }` options (name, falling back to id);
 *  - `state` transitions loading → ready as the query resolves (no `open` gate —
 *    AttachPortDialog mounts this hook only while attaching, so it gates purely
 *    on `projectId != null`, mirrored by the wrapper pattern in
 *    `use-create-port.pickers.test.ts`).
 *
 * Nova is MOCKED — no real network. `useScope` is stubbed so the
 * query is enabled offline.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/openstack/nova", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/nova")>();
  return {
    ...actual,
    listServers: vi.fn(),
  };
});

let scope: { projectId: string | null; region: string | null } = {
  projectId: "p1",
  region: "fra1",
};
vi.mock("@/hooks/use-overview", () => ({
  useScope: () => scope,
}));

import * as nova from "@/lib/openstack/nova";
import { usePickerAttachInstances } from "./use-server-pickers";

const mockListServers = vi.mocked(nova.listServers);

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client }, children);
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  scope = { projectId: "p1", region: "fra1" };
});

describe("usePickerAttachInstances — resolves the Nova instance picker", () => {
  it("maps servers to {id,label}, falling back to id when name is blank", async () => {
    mockListServers.mockResolvedValue({
      servers: [
        { id: "s1", name: "web-01" },
        { id: "s2", name: "  " },
      ],
    });

    const { result } = renderHook(() => usePickerAttachInstances(), { wrapper: wrapper() });

    expect(result.current.state).toBe("loading");

    await waitFor(() => expect(result.current.state).toBe("ready"));

    expect(result.current.options).toEqual([
      { id: "s1", label: "web-01" },
      { id: "s2", label: "s2" },
    ]);
    expect(mockListServers).toHaveBeenCalledTimes(1);
  });

  it("resolves to an empty options list and 'empty' state when Nova returns no servers", async () => {
    mockListServers.mockResolvedValue({ servers: [] });

    const { result } = renderHook(() => usePickerAttachInstances(), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.state).toBe("empty"));
    expect(result.current.options).toEqual([]);
  });

  it("does not fetch when projectId is null (scope not yet resolved) — no `open` gate", () => {
    scope = { projectId: null, region: "fra1" };
    const { result } = renderHook(() => usePickerAttachInstances(), { wrapper: wrapper() });

    expect(result.current.options).toEqual([]);
    expect(mockListServers).not.toHaveBeenCalled();
  });
});
