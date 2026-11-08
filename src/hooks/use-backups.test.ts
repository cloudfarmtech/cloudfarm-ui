/**
 * use-backups.test.ts — unit tests for the Volume Backups list data layer.
 *
 * Scope:
 *  - the pure formatters (formatBackupDate, formatBackupDateTime);
 *  - the toBackupRow source-volume id→name join (raw-id / null fallback);
 *  - the transition-poll gate (anyBackupTransitioning);
 *  - the best-effort fetch composition (via the hook) — a failed/empty `listVolumes`
 *    must NOT block the backup rows; the `hasFull`/`fullBackupSize` derivation
 *    (the LATEST `available` backup per volume_id — ANY incrementalness — that
 *    Cinder chains a new incremental off of) that gates the
 *    incremental toggle; the available/in-use candidate set.
 *
 * Cinder is MOCKED — no real network. `useScope` is stubbed so the
 * query is enabled offline. Mirrors `use-snapshots.test.ts`.
 */

import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/openstack/cinder", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/cinder")>();
  return {
    ...actual,
    listBackups: vi.fn(),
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
  formatBackupDate,
  formatBackupDateTime,
  toBackupRow,
  anyBackupTransitioning,
  useBackupList,
} from "./use-backups";
import type { BackupRow } from "@/app/[type]/_components/backup-config";

const mockListBackups = vi.mocked(cinder.listBackups);
const mockListVolumes = vi.mocked(cinder.listVolumes);
const mockListServers = vi.mocked(novaListServers);

function bk(over: Partial<cinder.Backup> = {}): cinder.Backup {
  return {
    id: "bk1",
    name: "web-data-full",
    status: "available",
    size: 200,
    volume_id: "v1",
    description: null,
    is_incremental: false,
    has_dependent_backups: false,
    created_at: "2026-06-28T10:00:00Z",
    updated_at: "2026-06-28T10:05:00Z",
    availability_zone: "az-1",
    container: "cf-backups",
    data_timestamp: "2026-06-28T02:00:00Z",
    fail_reason: null,
    snapshot_id: null,
    object_count: 412,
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

function mkRow(over: Partial<BackupRow> = {}): BackupRow {
  return {
    id: "bk1",
    name: "bk",
    status: "available",
    size: 100,
    volume_id: "v1",
    incremental: false,
    created: "28 Jun 2026",
    createdAt: "2026-06-28T02:00:00Z",
    data_ts: "28 Jun 2026 02:00",
    dataTsAt: "2026-06-28T02:00:00Z",
    updated: "28 Jun 2026",
    updatedAt: "2026-06-28T02:00:00Z",
    container: "cf-backups",
    has_dependent: false,
    object_count: 0,
    snapshot_id: null,
    fail_reason: "",
    az: "az-1",
    desc: "",
    meta: {},
    sourceName: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  scope = { projectId: "p1", region: "fra1" };
  mockListServers.mockResolvedValue({ servers: [] });
});

/* ===========================================================================
 * formatBackupDate — ISO → "28 Jun 2026, 19:00" (empty on bad input)
 * ========================================================================= */

describe("formatBackupDate", () => {
  // Date AND time: a list of backups taken on one night is indistinguishable
  // row to row without it. The local zone is the runner's, so the clock is
  // matched by shape, the day literally.
  it("formats an ISO timestamp as day-month-year plus the time", () => {
    expect(formatBackupDate("2026-06-28T10:00:00Z")).toMatch(
      /^28 Jun 2026, \d{2}:\d{2}$/,
    );
  });
  it("returns '' for null / undefined / empty", () => {
    expect(formatBackupDate(null)).toBe("");
    expect(formatBackupDate(undefined)).toBe("");
    expect(formatBackupDate("")).toBe("");
  });
  it("returns '' for an unparseable date (never throws)", () => {
    expect(formatBackupDate("not-a-date")).toBe("");
  });
});

describe("formatBackupDateTime — ISO → '28 Jun 2026, 02:00' (data-timestamp)", () => {
  // The comma is the shared `formatDateTime` shape, so the one dialog showing
  // `data_timestamp` beside Created shows both timestamps the same way.
  it("formats an ISO timestamp as date + HH:MM", () => {
    expect(formatBackupDateTime("2026-06-28T02:00:00Z")).toMatch(/^28 Jun 2026, \d{2}:\d{2}$/);
  });
  it("returns '' for null / unparseable (never throws)", () => {
    expect(formatBackupDateTime(null)).toBe("");
    expect(formatBackupDateTime("not-a-date")).toBe("");
  });

  // Cinder's `data_timestamp` is the SAME naive (no-`Z`) shape as
  // `created_at`/`updated_at`. This formatter must go through the shared
  // `toUtcDate` normalization too, so "Data Timestamp" never drifts from the
  // "Created"/"Updated" fields in the same dialog. Pinned to a fixed non-UTC
  // zone so it's deterministic regardless of the host machine.
  describe("naive (no-Z) data_timestamp is normalized as UTC", () => {
    const ORIGINAL_TZ = process.env.TZ;

    beforeAll(() => {
      process.env.TZ = "Asia/Tokyo"; // UTC+9, fixed, no DST — deterministic
    });

    afterAll(() => {
      process.env.TZ = ORIGINAL_TZ;
    });

    it("formats a naive timestamp identically to its Z-suffixed equivalent", () => {
      const naive = "2026-06-28T02:00:00";
      const withZ = "2026-06-28T02:00:00Z";
      expect(formatBackupDateTime(naive)).toBe(formatBackupDateTime(withZ));
    });
  });
});

/* ===========================================================================
 * toBackupRow — source-volume id→name join (raw-id / null fallback)
 * ========================================================================= */

describe("toBackupRow — source-volume name join", () => {
  it("resolves a known volume_id to its name", () => {
    const names = new Map([["v1", "web-data"]]);
    const row = toBackupRow(bk({ volume_id: "v1" }), names);
    expect(row.sourceName).toBe("web-data");
    expect(row.volume_id).toBe("v1");
  });

  it("leaves sourceName null on a miss (deleted/orphaned source) — never fabricated", () => {
    const names = new Map([["v1", "web-data"]]);
    const row = toBackupRow(bk({ volume_id: "f9z9-orphan" }), names);
    expect(row.sourceName).toBeNull();
    // The raw id is preserved for the muted "—" + id fallback cell.
    expect(row.volume_id).toBe("f9z9-orphan");
  });

  it("leaves sourceName null when the name map is empty (volume read failed)", () => {
    const row = toBackupRow(bk({ volume_id: "v1" }), new Map());
    expect(row.sourceName).toBeNull();
  });

  it("nulls a blank/whitespace backup name (falls back to id in the cell)", () => {
    expect(toBackupRow(bk({ name: "   " }), new Map()).name).toBeNull();
    expect(toBackupRow(bk({ name: "" }), new Map()).name).toBeNull();
    expect(toBackupRow(bk({ name: "real" }), new Map()).name).toBe("real");
  });

  it("carries the raw ISO timestamps through, alongside the pre-formatted display strings", () => {
    const row = toBackupRow(
      bk({
        created_at: "2026-06-28T02:00:00Z",
        data_timestamp: "2026-06-27T23:45:00Z",
        updated_at: "2026-06-29T11:30:00Z",
      }),
      new Map(),
    );
    expect(row.createdAt).toBe("2026-06-28T02:00:00Z");
    expect(row.dataTsAt).toBe("2026-06-27T23:45:00Z");
    expect(row.updatedAt).toBe("2026-06-29T11:30:00Z");
  });

  it("projects status / size / incremental / dependents / dates through", () => {
    const row = toBackupRow(
      bk({
        status: "creating",
        size: 500,
        is_incremental: true,
        has_dependent_backups: true,
        created_at: "2026-06-29T00:00:00Z",
      }),
      new Map(),
    );
    expect(row.status).toBe("creating");
    expect(row.size).toBe(500);
    expect(row.incremental).toBe(true);
    expect(row.has_dependent).toBe(true);
    expect(row.created).toMatch(/^29 Jun 2026, \d{2}:\d{2}$/);
  });

  it("reads ownerProjectId from os-backup-project-attr:project_id when present", () => {
    const row = toBackupRow(
      bk({ "os-backup-project-attr:project_id": "proj-a" }),
      new Map(),
    );
    expect(row.ownerProjectId).toBe("proj-a");
  });

  it("is undefined when the key is absent (stock Cinder policy never sends it to a non-admin token)", () => {
    expect(toBackupRow(bk(), new Map()).ownerProjectId).toBeUndefined();
  });

  it("coerces missing optional fields to safe defaults (never undefined)", () => {
    const row = toBackupRow(
      {
        id: "bk9",
        name: null,
        status: "available",
        size: 10,
        volume_id: "v9",
        description: null,
        is_incremental: false,
        created_at: "2026-06-01T00:00:00Z",
        updated_at: null,
      } as cinder.Backup,
      new Map(),
    );
    expect(row.has_dependent).toBe(false);
    expect(row.object_count).toBe(0);
    expect(row.fail_reason).toBe("");
    expect(row.az).toBe("");
    expect(row.meta).toEqual({});
    expect(row.snapshot_id).toBeNull();
  });
});

/* ===========================================================================
 * anyBackupTransitioning — transition-poll gate
 * ========================================================================= */

describe("anyBackupTransitioning — drives the 5s transition poll", () => {
  it("is false for undefined / empty rows (nothing to poll)", () => {
    expect(anyBackupTransitioning(undefined)).toBe(false);
    expect(anyBackupTransitioning([])).toBe(false);
  });

  it("is false when every row is terminal (available / error*) — poll stops", () => {
    expect(
      anyBackupTransitioning([
        mkRow({ status: "available" }),
        mkRow({ status: "error" }),
        mkRow({ status: "error_deleting" }),
      ]),
    ).toBe(false);
  });

  it("is true when ≥1 row is in a progress status", () => {
    for (const status of ["creating", "restoring", "deleting"]) {
      expect(
        anyBackupTransitioning([mkRow({ status: "available" }), mkRow({ status })]),
      ).toBe(true);
    }
  });

  it("is true when ≥1 row is an UNKNOWN status (treated as progress)", () => {
    expect(
      anyBackupTransitioning([mkRow({ status: "available" }), mkRow({ status: "frobnicating" })]),
    ).toBe(true);
  });
});

/* ===========================================================================
 * useBackupList — composition: name join + candidate set + hasFull derivation
 * ========================================================================= */

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client }, children);
  };
}

describe("useBackupList — best-effort name join + candidate set + hasFull", () => {
  it("joins source names and filters candidates to available/in-use when both reads succeed", async () => {
    mockListBackups.mockResolvedValue({
      backups: [bk({ id: "bk1", volume_id: "v1" }), bk({ id: "bk2", volume_id: "v2" })],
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
    mockListServers.mockResolvedValue({ servers: [{ id: "srv-1", name: "web-prod-01" }] });

    const { result } = renderHook(() => useBackupList(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.rows.map((r) => r.sourceName)).toEqual(["web-data", "db-primary"]);
    // Only available + in-use volumes are picker candidates (creating excluded).
    expect(result.current.volumes.map((v) => v.id).sort()).toEqual(["v1", "v2"]);
    const inUse = result.current.volumes.find((v) => v.id === "v2");
    expect(inUse?.status).toBe("in-use");
    // Resolved server NAME (not the raw server_id).
    expect(inUse?.attached).toBe("web-prod-01");
  });

  it("derives hasFull[volume_id] from ANY available backup — Cinder chains off the latest available, which may itself be incremental", async () => {
    // The gate is "has a usable base to chain from", i.e. ANY `available`
    // backup — NOT only a non-incremental full. Cinder auto-bases a new incremental on
    // the newest `available` backup of the volume, and that newest one can be an
    // incremental itself.
    mockListBackups.mockResolvedValue({
      backups: [
        // v1: a full + available → has a base.
        bk({ id: "f1", volume_id: "v1", is_incremental: false, status: "available" }),
        // v2: a full but still CREATING → not `available`, so not yet a usable base.
        bk({ id: "f2", volume_id: "v2", is_incremental: false, status: "creating" }),
        // v3: an INCREMENTAL that is available → a valid base to chain the next
        // incremental off.
        bk({ id: "i3", volume_id: "v3", is_incremental: true, status: "available" }),
      ],
    });
    mockListVolumes.mockResolvedValue({ volumes: [] });

    const { result } = renderHook(() => useBackupList(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    // v1 (full available) and v3 (incremental available) both qualify; v2's only
    // backup is still creating → not available → no base yet.
    expect(result.current.hasFull).toEqual({ v1: true, v3: true });
    expect(result.current.hasFull.v2).toBeUndefined();
  });

  it("derives fullBackupSize[volume_id] from the LATEST available backup by created_at — ANY incrementalness, not the last array element", async () => {
    mockListBackups.mockResolvedValue({
      backups: [
        // The most recent available backup for v1 is an INCREMENTAL (28 Jun,
        // size 200), placed FIRST — a last-element-wins impl would wrongly pick
        // the older 100, and an only-fulls impl would wrongly pick the full's 100.
        bk({
          id: "i-newer",
          volume_id: "v1",
          is_incremental: true,
          status: "available",
          size: 200,
          created_at: "2026-06-28T10:00:00Z",
        }),
        // The base full (01 Jun, size 100) sits LAST in the array.
        bk({
          id: "f-older",
          volume_id: "v1",
          is_incremental: false,
          status: "available",
          size: 100,
          created_at: "2026-06-01T00:00:00Z",
        }),
        // A newer-timestamped but NON-available (error) row must be ignored — it
        // cannot be a chain base.
        bk({
          id: "e-newest",
          volume_id: "v1",
          is_incremental: true,
          status: "error",
          size: 999,
          created_at: "2026-06-30T00:00:00Z",
        }),
      ],
    });
    mockListVolumes.mockResolvedValue({ volumes: [] });

    const { result } = renderHook(() => useBackupList(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    // Latest AVAILABLE backup by created_at is the 28 Jun incremental → size 200.
    expect(result.current.fullBackupSize).toEqual({ v1: 200 });
  });

  it("falls back to the raw server_id when the attached server name is unresolved", async () => {
    mockListBackups.mockResolvedValue({ backups: [bk({ id: "bk2", volume_id: "v2" })] });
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
    const { result } = renderHook(() => useBackupList(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.volumes.find((v) => v.id === "v2")?.attached).toBe("srv-gone");
  });

  it("still renders backups (sourceName null, empty picker) when listVolumes REJECTS", async () => {
    mockListBackups.mockResolvedValue({ backups: [bk({ id: "bk1", volume_id: "v1" })] });
    mockListVolumes.mockRejectedValue(new Error("cinder volumes 503"));

    const { result } = renderHook(() => useBackupList(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.isError).toBe(false);
    expect(result.current.rows).toHaveLength(1);
    expect(result.current.rows[0].sourceName).toBeNull();
    expect(result.current.volumes).toEqual([]);
  });

  it("errors the whole query when listBackups REJECTS (backups are authoritative)", async () => {
    mockListBackups.mockRejectedValue(new Error("cinder backups 503"));
    mockListVolumes.mockResolvedValue({ volumes: [vol()] });

    const { result } = renderHook(() => useBackupList(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.rows).toEqual([]);
  });
});
