/**
 * use-snapshots.test.ts — unit tests for the Snapshots list data layer.
 *
 * Scope:
 *  - the pure projectors / formatters (formatSnapshotDate, parseProgress,
 *    toSnapshotRow source-volume join);
 *  - the transition-poll gate (anySnapshotTransitioning);
 *  - the best-effort fetch composition (fetchSnapshotReads via the hook) — a
 *    failed/empty `listVolumes` must NOT block the snapshot rows (allSettled).
 *
 * Cinder is MOCKED — no real network. `useScope` is stubbed so the query is
 * enabled offline.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/openstack/cinder", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/cinder")>();
  return {
    ...actual,
    listSnapshots: vi.fn(),
    listVolumes: vi.fn(),
  };
});

let scope: { projectId: string | null; region: string | null } = {
  projectId: "p1",
  region: "fra1",
};
vi.mock("@/hooks/use-overview", () => ({
  useScope: () => scope,
}));

vi.mock("@/lib/openstack/nova", () => ({
  listServers: vi.fn(),
}));

import * as cinder from "@/lib/openstack/cinder";
import { listServers as novaListServers } from "@/lib/openstack/nova";
import {
  formatSnapshotDate,
  parseProgress,
  toSnapshotRow,
  anySnapshotTransitioning,
  useSnapshotList,
} from "./use-snapshots";
import type { SnapshotRow } from "@/app/[type]/_components/snapshot-config";

const mockListSnapshots = vi.mocked(cinder.listSnapshots);
const mockListVolumes = vi.mocked(cinder.listVolumes);
const mockListServers = vi.mocked(novaListServers);

function snap(over: Partial<cinder.Snapshot> = {}): cinder.Snapshot {
  return {
    id: "s1",
    name: "web-data-snap",
    status: "available",
    size: 200,
    volume_id: "v1",
    description: null,
    created_at: "2026-06-28T10:00:00Z",
    updated_at: "2026-06-28T10:05:00Z",
    metadata: {},
    ...over,
  };
}

function vol(over: Partial<cinder.Volume> = {}): cinder.Volume {
  return {
    id: "v1",
    name: "web-data",
    status: "available",
    size: 200,
    volume_type: "ssd",
    bootable: "false",
    encrypted: false,
    multiattach: false,
    attachments: [],
    availability_zone: "fra1-a",
    created_at: "2026-06-01T00:00:00Z",
    updated_at: "2026-06-01T00:00:00Z",
    snapshot_id: null,
    source_volid: null,
    description: null,
    metadata: {},
    ...over,
  } as cinder.Volume;
}

function mkRow(over: Partial<SnapshotRow> = {}): SnapshotRow {
  return {
    id: "s1",
    name: "snap",
    status: "available",
    size: 100,
    volume_id: "v1",
    created: "28 Jun 2026",
    createdAt: "2026-06-28T10:00:00Z",
    updated: "28 Jun 2026",
    updatedAt: "2026-06-28T10:05:00Z",
    progress: 100,
    desc: "",
    meta: {},
    sourceName: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  scope = { projectId: "p1", region: "fra1" };
  // Default: no servers resolve → the picker's `attached` falls back to the raw
  // server_id. Individual tests override to assert the resolved-name path.
  mockListServers.mockResolvedValue({ servers: [] });
});

/* ===========================================================================
 * formatSnapshotDate — ISO → "28 Jun 2026" (empty on bad input)
 * ========================================================================= */

describe("formatSnapshotDate", () => {
  it("formats an ISO timestamp as day-month-year", () => {
    // Date AND time — the local clock is the runner's zone, so the time is
    // matched by shape and the day literally.
    expect(formatSnapshotDate("2026-06-28T10:00:00Z")).toMatch(
      /^28 Jun 2026, \d{2}:\d{2}$/,
    );
  });
  it("returns '' for null / undefined / empty", () => {
    expect(formatSnapshotDate(null)).toBe("");
    expect(formatSnapshotDate(undefined)).toBe("");
    expect(formatSnapshotDate("")).toBe("");
  });
  it("returns '' for an unparseable date (never throws)", () => {
    expect(formatSnapshotDate("not-a-date")).toBe("");
  });
});

/* ===========================================================================
 * parseProgress — "47%" / "47" → int 0..100, clamped; null when unreported
 * ========================================================================= */

describe("parseProgress", () => {
  it("parses a percent string", () => {
    expect(parseProgress("47%")).toBe(47);
    expect(parseProgress("47")).toBe(47);
    expect(parseProgress(" 100% ")).toBe(100);
  });
  // NULL, not 0. `os-extended-snapshot-attributes:progress` is an extension, and
  // a deployment that does not serve it would otherwise make every creating
  // snapshot read "0%" — a number the service never sent, on the one status where
  // a reader is watching that number move. The cell shows the em-dash instead.
  it("returns null for undefined / empty / non-numeric — never a fabricated 0", () => {
    expect(parseProgress(undefined)).toBeNull();
    expect(parseProgress("")).toBeNull();
    expect(parseProgress("abc")).toBeNull();
  });
  it("clamps below 0 and above 100", () => {
    expect(parseProgress("-5")).toBe(0);
    expect(parseProgress("150")).toBe(100);
  });
});

/* ===========================================================================
 * toSnapshotRow — source-volume id→name join (raw-id / null fallback)
 * ========================================================================= */

describe("toSnapshotRow — source-volume name join", () => {
  it("resolves a known volume_id to its name", () => {
    const names = new Map([["v1", "web-data"]]);
    const row = toSnapshotRow(snap({ volume_id: "v1" }), names);
    expect(row.sourceName).toBe("web-data");
    expect(row.volume_id).toBe("v1");
  });

  it("leaves sourceName null on a miss (deleted/orphaned source) — never fabricated", () => {
    const names = new Map([["v1", "web-data"]]);
    const row = toSnapshotRow(snap({ volume_id: "f9z9-orphan" }), names);
    expect(row.sourceName).toBeNull();
    // The raw id is preserved for the muted "—" + id fallback cell.
    expect(row.volume_id).toBe("f9z9-orphan");
  });

  it("leaves sourceName null when the name map is empty (volume read failed)", () => {
    const row = toSnapshotRow(snap({ volume_id: "v1" }), new Map());
    expect(row.sourceName).toBeNull();
  });

  it("nulls a blank/whitespace snapshot name (falls back to id in the cell)", () => {
    expect(toSnapshotRow(snap({ name: "   " }), new Map()).name).toBeNull();
    expect(toSnapshotRow(snap({ name: "" }), new Map()).name).toBeNull();
    expect(toSnapshotRow(snap({ name: "real" }), new Map()).name).toBe("real");
  });

  it("projects status / size / progress / dates through", () => {
    const names = new Map<string, string>();
    const row = toSnapshotRow(
      snap({
        status: "creating",
        size: 500,
        "os-extended-snapshot-attributes:progress": "47%",
        created_at: "2026-06-29T00:00:00Z",
      }),
      names,
    );
    expect(row.status).toBe("creating");
    expect(row.size).toBe(500);
    expect(row.progress).toBe(47);
    expect(row.created).toMatch(/^29 Jun 2026, \d{2}:\d{2}$/);
  });

  it("carries the raw ISO created_at/updated_at through, alongside the pre-formatted date-only strings", () => {
    const row = toSnapshotRow(
      snap({ created_at: "2026-06-28T10:00:00Z", updated_at: "2026-06-29T11:30:00Z" }),
      new Map(),
    );
    expect(row.createdAt).toBe("2026-06-28T10:00:00Z");
    expect(row.updatedAt).toBe("2026-06-29T11:30:00Z");
  });

  it("maps a null updated_at (never modified since creation) straight through, never fabricating a value", () => {
    const row = toSnapshotRow(snap({ updated_at: null }), new Map());
    expect(row.updatedAt).toBeNull();
  });
});

describe("toSnapshotRow — ownerProjectId (from os-extended-snapshot-attributes:project_id)", () => {
  it("reads the owning project id from the correct snapshot-specific key", () => {
    const row = toSnapshotRow(
      snap({ "os-extended-snapshot-attributes:project_id": "proj-a" }),
      new Map(),
    );
    expect(row.ownerProjectId).toBe("proj-a");
  });

  it("is undefined when the key is absent", () => {
    expect(toSnapshotRow(snap(), new Map()).ownerProjectId).toBeUndefined();
  });

  it("ignores the volume-ownership key (os-vol-tenant-attr:tenant_id does not apply to snapshots)", () => {
    const row = toSnapshotRow(
      snap({
        // @ts-expect-error — deliberately probing a key that does not exist
        // on the Snapshot type, to prove the mapper never reads it.
        "os-vol-tenant-attr:tenant_id": "proj-b",
      }),
      new Map(),
    );
    expect(row.ownerProjectId).toBeUndefined();
  });
});

/* ===========================================================================
 * anySnapshotTransitioning — transition-poll gate
 * ========================================================================= */

describe("anySnapshotTransitioning — drives the 5s transition poll", () => {
  it("is false for undefined / empty rows (nothing to poll)", () => {
    expect(anySnapshotTransitioning(undefined)).toBe(false);
    expect(anySnapshotTransitioning([])).toBe(false);
  });

  it("is false when every row is terminal (available / error*) — poll stops", () => {
    expect(
      anySnapshotTransitioning([
        mkRow({ status: "available" }),
        mkRow({ status: "error" }),
        mkRow({ status: "error_deleting" }),
      ]),
    ).toBe(false);
  });

  it("is true when ≥1 row is in a progress status", () => {
    for (const status of ["creating", "deleting", "restoring", "backing-up", "unmanaging"]) {
      expect(
        anySnapshotTransitioning([mkRow({ status: "available" }), mkRow({ status })]),
      ).toBe(true);
    }
  });

  it("is true when ≥1 row is an UNKNOWN status (treated as progress)", () => {
    expect(
      anySnapshotTransitioning([mkRow({ status: "available" }), mkRow({ status: "frobnicating" })]),
    ).toBe(true);
  });
});

/* ===========================================================================
 * useSnapshotList — best-effort fetch composition (allSettled)
 * ========================================================================= */

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client }, children);
  };
}

describe("useSnapshotList — best-effort name join + candidate set", () => {
  it("joins source names and filters candidates to available/in-use when both reads succeed", async () => {
    mockListSnapshots.mockResolvedValue({
      snapshots: [snap({ id: "s1", volume_id: "v1" }), snap({ id: "s2", volume_id: "v2" })],
    });
    mockListVolumes.mockResolvedValue({
      volumes: [
        vol({ id: "v1", name: "web-data", status: "available" }),
        vol({
          id: "v2",
          name: "db-primary",
          status: "in-use",
          attachments: [
            { id: "a", server_id: "srv-1", volume_id: "v2", device: "/dev/vdb", attachment_id: "a" },
          ],
        }),
        vol({ id: "v3", name: "creating-one", status: "creating" }),
      ],
    });
    // The attached server_id (srv-1) resolves to its NAME via the Nova join.
    mockListServers.mockResolvedValue({ servers: [{ id: "srv-1", name: "web-prod-01" }] });

    const { result } = renderHook(() => useSnapshotList(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.rows.map((r) => r.sourceName)).toEqual(["web-data", "db-primary"]);
    // Only available + in-use volumes are picker candidates (creating excluded).
    expect(result.current.volumes.map((v) => v.id).sort()).toEqual(["v1", "v2"]);
    const inUse = result.current.volumes.find((v) => v.id === "v2");
    expect(inUse?.status).toBe("in-use");
    // Resolved server NAME (not the raw server_id).
    expect(inUse?.attached).toBe("web-prod-01");
  });

  it("falls back to the raw server_id when the attached server name is unresolved", async () => {
    mockListSnapshots.mockResolvedValue({ snapshots: [snap({ id: "s2", volume_id: "v2" })] });
    mockListVolumes.mockResolvedValue({
      volumes: [
        vol({
          id: "v2",
          name: "db-primary",
          status: "in-use",
          attachments: [
            { id: "a", server_id: "srv-gone", volume_id: "v2", device: "/dev/vdb", attachment_id: "a" },
          ],
        }),
      ],
    });
    // server map empty (default) → no match → raw id fallback, never fabricated.
    const { result } = renderHook(() => useSnapshotList(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.volumes.find((v) => v.id === "v2")?.attached).toBe("srv-gone");
  });

  it("still renders snapshots (sourceName null, empty picker) when listVolumes REJECTS", async () => {
    mockListSnapshots.mockResolvedValue({ snapshots: [snap({ id: "s1", volume_id: "v1" })] });
    mockListVolumes.mockRejectedValue(new Error("cinder volumes 503"));

    const { result } = renderHook(() => useSnapshotList(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.isError).toBe(false);
    expect(result.current.rows).toHaveLength(1);
    expect(result.current.rows[0].sourceName).toBeNull();
    expect(result.current.volumes).toEqual([]);
  });

  it("errors the whole query when listSnapshots REJECTS (snapshots are authoritative)", async () => {
    mockListSnapshots.mockRejectedValue(new Error("cinder snapshots 503"));
    mockListVolumes.mockResolvedValue({ volumes: [vol()] });

    const { result } = renderHook(() => useSnapshotList(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.rows).toEqual([]);
  });
});
