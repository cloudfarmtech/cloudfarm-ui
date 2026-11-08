/**
 * use-database-detail.test.ts — the sub-read gate around a transitional
 * instance.
 *
 * Trove refuses `GET /instances/{id}/databases|users` while the instance is
 * transitional (422 "is not ready, status: reset" during a restart, 400
 * "An error occurred communicating with the guest" during a resize). Those
 * calls can only fail, so the sub-reads must refetch when the operation
 * settles; otherwise a backup row would sit at "Building…" after the backup
 * had completed.
 *
 * The gate here is therefore two behaviours in one: a sub-read that already
 * has data does not fire while the instance is transitional, and it fires
 * again on the settle edge. A sub-read with NO data still fires — a section
 * that has never loaded owes the operator a real loading/error state, not a
 * silently empty table.
 *
 * Trove is MOCKED; TanStack Query is REAL, because the behaviour under test
 * is the query cache's own enable/refetch edge.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as React from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/hooks/use-overview", () => ({
  useScope: () => ({ projectId: "p1", region: "staging" }),
}));

vi.mock("@/lib/openstack/trove", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/trove")>();
  return {
    ...actual,
    getInstance: vi.fn(),
    getFlavor: vi.fn(async () => ({ flavor: { id: null, str_id: "f1", name: "m1.small", ram: 4096, vcpus: 2, disk: 0, ephemeral: 0, links: [] } })),
    listDatabases: vi.fn(async () => ({ databases: [{ name: "appdb" }] })),
    listUsers: vi.fn(async () => ({ users: [] })),
    listInstanceBackups: vi.fn(async () => ({ backups: [] })),
  };
});

import * as trove from "@/lib/openstack/trove";
import { qk } from "@/lib/query-keys";
import { useDatabaseDetail } from "./use-database-detail";

const ID = "db-1";

function instance(status: string): trove.TroveInstance {
  return {
    id: ID,
    name: "appdb",
    status,
    operating_status: status === "ACTIVE" ? "HEALTHY" : "",
    flavor: { id: "f1", links: [] },
    datastore: { type: "MariaDB", version: "11.4", version_number: "11.4.2" },
    volume: { size: 10, used: 0.56 },
    access: { is_public: false },
    addresses: [],
    links: [],
  } as unknown as trove.TroveInstance;
}

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
  return { client, Wrapper };
}

/** The instance key this hook polls — invalidating only this one reproduces
 *  what the 5s transitional poll does, without refetching the sub-reads the
 *  way the hook's own `refetch()` deliberately does. */
const instanceKey = qk.databaseDetail.detail("p1", "staging", ID);

describe("useDatabaseDetail — sub-reads around a transitional instance", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loads the sub-reads once when the instance is settled", async () => {
    vi.mocked(trove.getInstance).mockResolvedValue({ instance: instance("ACTIVE") });

    const { result } = renderHook(() => useDatabaseDetail(ID), { wrapper: wrapper().Wrapper });

    await waitFor(() => expect(result.current.view?.databases).toHaveLength(1));
    expect(vi.mocked(trove.listDatabases)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(trove.listUsers)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(trove.listInstanceBackups)).toHaveBeenCalledTimes(1);
  });

  it("reports `pending` instead of firing a doomed read on a section that has never loaded", async () => {
    // A replica spends its whole BUILD here. Trove refuses these
    // reads with 422 for the duration, so the request is not made at all and
    // the section says what is being waited on — it does NOT render
    // "Couldn't load databases" with a Retry that cannot help.
    vi.mocked(trove.getInstance).mockResolvedValue({ instance: instance("BUILD") });

    const { result } = renderHook(() => useDatabaseDetail(ID), { wrapper: wrapper().Wrapper });

    await waitFor(() => expect(result.current.view?.status).toBe("BUILD"));
    expect(result.current.sectionStates.databases).toBe("pending");
    expect(result.current.sectionStates.users).toBe("pending");
    expect(result.current.sectionStates.backups).toBe("pending");
    expect(vi.mocked(trove.listDatabases)).not.toHaveBeenCalled();
    expect(vi.mocked(trove.listUsers)).not.toHaveBeenCalled();
  });

  it("keeps a loaded section `ready` when the instance goes transitional, rather than blanking it", async () => {
    vi.mocked(trove.getInstance).mockResolvedValue({ instance: instance("ACTIVE") });
    const { client, Wrapper } = wrapper();
    const { result } = renderHook(() => useDatabaseDetail(ID), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.view?.databases).toHaveLength(1));

    vi.mocked(trove.getInstance).mockResolvedValue({ instance: instance("REBOOT") });
    await client.invalidateQueries({ queryKey: instanceKey });
    await waitFor(() => expect(result.current.view?.status).toBe("REBOOT"));

    // The operator is watching a restart, not losing the schema list.
    expect(result.current.sectionStates.databases).toBe("ready");
    expect(result.current.view?.databases).toHaveLength(1);
  });

  it("does not refetch a loaded sub-read while the instance is transitional, and refetches when it settles", async () => {
    vi.mocked(trove.getInstance).mockResolvedValue({ instance: instance("ACTIVE") });

    const { client, Wrapper } = wrapper();
    const { result } = renderHook(() => useDatabaseDetail(ID), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.view?.databases).toHaveLength(1));
    expect(vi.mocked(trove.listDatabases)).toHaveBeenCalledTimes(1);

    // The instance enters a transition. Only the instance key is invalidated
    // — that is what the 5s poll does; the sub-reads must go quiet on their
    // own rather than fire calls Trove will refuse with 422/400.
    vi.mocked(trove.getInstance).mockResolvedValue({ instance: instance("BACKUP") });
    await client.invalidateQueries({ queryKey: instanceKey });
    await waitFor(() => expect(result.current.view?.status).toBe("BACKUP"));

    // A mutation invalidates the whole detail prefix, sub-reads included:
    // while transitional that must NOT turn into a doomed request.
    await client.invalidateQueries({ queryKey: qk.databaseDetail.all });
    expect(vi.mocked(trove.listDatabases)).toHaveBeenCalledTimes(1);

    // Settling is the edge that refreshes them — the edge whose absence
    // leaves a finished backup showing "Building…".
    vi.mocked(trove.getInstance).mockResolvedValue({ instance: instance("ACTIVE") });
    await client.invalidateQueries({ queryKey: instanceKey });
    await waitFor(() => expect(result.current.view?.status).toBe("ACTIVE"));
    await waitFor(() => expect(vi.mocked(trove.listDatabases).mock.calls.length).toBeGreaterThan(1));
  });
});
