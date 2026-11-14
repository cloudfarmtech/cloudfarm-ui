/**
 * use-create-server.invalidation.test.ts — an accepted instance create
 * invalidates the instance-name directory together with the Servers list, so
 * the next name join sees the new instance.
 *
 * Nova, Glance and the browser QueryClient are MOCKED.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";

const client = new QueryClient();
vi.mock("@/lib/query-client", () => ({ getQueryClient: () => client }));
vi.mock("@/lib/openstack/nova", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/nova")>();
  return {
    ...actual,
    createServer: vi.fn(async () => ({
      server: { id: "srv-1", name: "test-vm", status: "BUILD" },
    })),
  };
});
vi.mock("@/lib/openstack/glance", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/glance")>();
  return { ...actual, getImage: vi.fn(async () => ({ id: "img-1", status: "active" })) };
});

import * as nova from "@/lib/openstack/nova";
import { useOperationsStore } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";
import { startSingleServerCreate } from "./use-create-server";

beforeEach(() => {
  vi.restoreAllMocks();
  useOperationsStore.getState().clear();
});

describe("startSingleServerCreate — invalidation", () => {
  it("invalidates the server directory and the Servers list once Nova accepts", async () => {
    const spy = vi.spyOn(client, "invalidateQueries");
    startSingleServerCreate(
      {
        name: "test-vm",
        flavorRef: "flavor-1",
        bootSource: "image",
        imageRef: "img-1",
        networks: "auto",
        keyName: "my-key",
      },
      {},
    );

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith({ queryKey: qk.serverDirectory.all }),
    );
    expect(nova.createServer).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ queryKey: qk.vms.all });
  });
});
