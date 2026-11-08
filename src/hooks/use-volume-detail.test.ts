/**
 * use-volume-detail.test.ts — unit tests for the Volume detail assembly:
 * the source-label derivation, the bootable "Volume image" + Encryption spec-row
 * builders (sub-resource relationship display), and the attachment name-join in
 * the assembled view. Pure functions — no network.
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// The sectionStates derivation is exercised end-to-end via renderHook
// with the sub-reads mocked to reject selectively. PARTIAL mocks (importOriginal):
// keep every real export, override only the reads the hook's queryFn issues + the
// scope source so the query is enabled without a real session.
vi.mock("@/hooks/use-overview", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-overview")>();
  return { ...actual, useScope: () => ({ projectId: "proj-1", region: "fra1" }) };
});
vi.mock("@/lib/openstack/cinder", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/cinder")>();
  return {
    ...actual,
    getVolume: vi.fn(),
    listSnapshots: vi.fn(() => Promise.resolve({ snapshots: [] })),
    listBackups: vi.fn(() => Promise.resolve({ backups: [] })),
    getEncryption: vi.fn(() => Promise.resolve({})),
  };
});
vi.mock("@/lib/openstack/nova", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/nova")>();
  return { ...actual, listServers: vi.fn(() => Promise.resolve({ servers: [] })) };
});

import * as cinder from "@/lib/openstack/cinder";
import * as nova from "@/lib/openstack/nova";
import {
  assembleView,
  buildEncryptionRows,
  sourceLabel,
  useVolumeDetail,
} from "./use-volume-detail";

function mkVolume(over: Partial<cinder.Volume> = {}): cinder.Volume {
  return {
    id: "4b7d9f04-2c11-4e88-8c3d-1f6b2a4e7d80",
    name: "data-prod-01",
    status: "in-use",
    size: 100,
    volume_type: "SSD · high-IOPS",
    bootable: "false",
    encrypted: false,
    attachments: [],
    availability_zone: "fra1-a",
    created_at: "2026-06-12T14:24:00Z",
    updated_at: "2026-06-24T09:41:00Z",
    snapshot_id: null,
    source_volid: null,
    description: "primary prod data",
    metadata: {},
    ...over,
  } as cinder.Volume;
}

/* ===========================================================================
 * Source-label derivation (Empty / image / snapshot / clone).
 * ========================================================================= */

describe("sourceLabel", () => {
  it("snapshot_id wins → 'Restored from snapshot'", () => {
    expect(sourceLabel(mkVolume({ snapshot_id: "snap-1" }))).toBe("Restored from snapshot");
  });
  it("source_volid → 'Cloned from volume'", () => {
    expect(sourceLabel(mkVolume({ source_volid: "vol-1" }))).toBe("Cloned from volume");
  });
  it("image metadata → 'Created from image'", () => {
    expect(
      sourceLabel(mkVolume({ volume_image_metadata: { image_name: "Ubuntu 24.04 LTS" } })),
    ).toBe("Created from image");
  });
  it("nothing set → 'Empty (no source)'", () => {
    expect(sourceLabel(mkVolume())).toBe("Empty (no source)");
  });
  it("snapshot precedence over a present source_volid", () => {
    expect(sourceLabel(mkVolume({ snapshot_id: "s", source_volid: "v" }))).toBe(
      "Restored from snapshot",
    );
  });
});

/* ===========================================================================
 * Sub-resource spec-row builders (only non-empty values become rows).
 * ========================================================================= */

describe("buildEncryptionRows", () => {
  it("emits only populated rows, coercing the numeric key size to string", () => {
    const rows = buildEncryptionRows({
      provider: "luks",
      cipher: "aes-xts-plain64",
      key_size: 256,
      control_location: "front-end",
    });
    expect(rows).toEqual([
      { key: "Provider", value: "luks" },
      { key: "Cipher", value: "aes-xts-plain64" },
      { key: "Key size", value: "256" },
      { key: "Control location", value: "front-end" },
    ]);
  });
  it("returns [] for null / an empty Cinder object", () => {
    expect(buildEncryptionRows(null)).toEqual([]);
    expect(buildEncryptionRows({})).toEqual([]);
  });
});

/* ===========================================================================
 * assembleView — attachment name-join + section mapping.
 * ========================================================================= */

describe("assembleView", () => {
  function reads(over: Partial<Parameters<typeof assembleView>[0]> = {}) {
    return {
      volume: mkVolume(),
      serverNames: new Map<string, string>(),
      snapshots: [] as cinder.Snapshot[],
      backups: [] as cinder.Backup[],
      encryption: null,
      ...over,
    };
  }

  it("joins attachment server_id → name, raw id on a miss", () => {
    const view = assembleView(
      reads({
        volume: mkVolume({
          attachments: [
            { id: "a1", server_id: "srv-1", volume_id: "v", device: "/dev/vdb", attachment_id: "x" },
            { id: "a2", server_id: "srv-x", volume_id: "v", device: "/dev/vdc", attachment_id: "y" },
          ],
        }),
        serverNames: new Map([["srv-1", "web-prod-01"]]),
      }),
    );
    expect(view.attachments[0].serverName).toBe("web-prod-01");
    expect(view.attachments[1].serverName).toBe("srv-x");
  });

  it("maps backups to the Full/Incremental kind", () => {
    const view = assembleView(
      reads({
        backups: [
          { id: "b1", name: "wk", status: "available", size: 100, volume_id: "v", description: null, is_incremental: false, created_at: "2026-06-21T03:30:00Z", updated_at: null },
          { id: "b2", name: "daily", status: "available", size: 12, volume_id: "v", description: null, is_incremental: true, created_at: "2026-06-24T03:30:00Z", updated_at: null },
        ] as cinder.Backup[],
      }),
    );
    expect(view.backups.map((b) => b.kind)).toEqual(["Full", "Incremental"]);
  });

  // The row trash deletes the snapshot/backup, not the volume — the view must
  // carry the real Cinder id, not just the display name.
  it("carries the Cinder snapshot/backup id (for the row delete-confirm target)", () => {
    const view = assembleView(
      reads({
        snapshots: [
          { id: "snap-1", name: "snap-a", status: "available", size: 100, volume_id: "v", description: null, created_at: "2026-06-22T02:00:00Z", updated_at: "2026-06-22T02:00:00Z", metadata: {} },
        ] as cinder.Snapshot[],
        backups: [
          { id: "backup-1", name: "wk", status: "available", size: 100, volume_id: "v", description: null, is_incremental: false, created_at: "2026-06-21T03:30:00Z", updated_at: null },
        ] as cinder.Backup[],
      }),
    );
    expect(view.snapshots[0].id).toBe("snap-1");
    expect(view.backups[0].id).toBe("backup-1");
  });

  // The volumes-detail Snapshots/Backups sub-tables render their chips through
  // snapMeta/backupMeta (the same renderers /volume-snapshots and /backups use),
  // not the volume status map.
  // SnapshotStatusCell/BackupStatusCell need `progress`/`failReason` on the row
  // — this pins that the view model actually carries them, so the detail
  // screen has the data to route through those cells.
  it("carries the snapshot's build progress (creating tooltip)", () => {
    const view = assembleView(
      reads({
        snapshots: [
          {
            id: "snap-1",
            name: "snap-a",
            status: "creating",
            size: 100,
            volume_id: "v",
            description: null,
            created_at: "2026-06-22T02:00:00Z",
            updated_at: "2026-06-22T02:00:00Z",
            metadata: {},
            "os-extended-snapshot-attributes:progress": "47%",
          } as cinder.Snapshot,
        ],
      }),
    );
    expect(view.snapshots[0].progress).toBe(47);
  });

  it("carries the backup's verbatim fail_reason (error tooltip)", () => {
    const view = assembleView(
      reads({
        backups: [
          {
            id: "backup-1",
            name: "wk",
            status: "error",
            size: 100,
            volume_id: "v",
            description: null,
            is_incremental: false,
            created_at: "2026-06-21T03:30:00Z",
            updated_at: null,
            fail_reason: "Ceph reported no space on the backup pool.",
          } as cinder.Backup,
        ],
      }),
    );
    expect(view.backups[0].failReason).toBe("Ceph reported no space on the backup pool.");
  });

  // The incremental-backup base for the volume-scoped Create backup gate: the
  // LATEST `available` backup's size (max created_at, ANY
  // incrementalness), computed off the RAW backups.
  describe("backupBase", () => {
    it("hasBase:false when there are no backups (blocks Incremental — safe default)", () => {
      expect(assembleView(reads()).backupBase).toEqual({ hasBase: false, baseSize: undefined });
    });

    it("takes the newest `available` backup's size by created_at, ignoring non-available ones", () => {
      const view = assembleView(
        reads({
          backups: [
            { id: "b-old", name: "full", status: "available", size: 100, volume_id: "v", description: null, is_incremental: false, created_at: "2026-06-01T00:00:00Z", updated_at: null },
            { id: "b-new", name: "incr", status: "available", size: 200, volume_id: "v", description: null, is_incremental: true, created_at: "2026-06-28T00:00:00Z", updated_at: null },
            { id: "b-err", name: "bad", status: "error", size: 999, volume_id: "v", description: null, is_incremental: true, created_at: "2026-06-30T00:00:00Z", updated_at: null },
          ] as cinder.Backup[],
        }),
      );
      expect(view.backupBase).toEqual({ hasBase: true, baseSize: 200 });
    });
  });

  it("only attaches encryption rows when the volume is encrypted", () => {
    const plain = assembleView(reads());
    expect(plain.encryption).toBeUndefined();

    const rich = assembleView(
      reads({
        volume: mkVolume({ encrypted: true }),
        encryption: { provider: "luks" },
      }),
    );
    expect(rich.encryption).toEqual([{ key: "Provider", value: "luks" }]);
  });

  it("falls back name/type/desc to safe values", () => {
    const view = assembleView(
      reads({ volume: mkVolume({ name: "  ", volume_type: "", description: "  " }) }),
    );
    expect(view.name).toBe(view.id);
    // No sentinel: the Overview cells render <MissDash /> for an empty value.
    expect(view.voltype).toBe("");
    expect(view.description).toBe("");
  });

  // Revert preflight: the LATEST `available` snapshot's size
  // (max created_at), computed off the RAW snapshots (ISO-sortable), not the
  // display-formatted `created` strings.
  describe("latestSnapshotSize", () => {
    it("undefined when there are no snapshots", () => {
      expect(assembleView(reads()).latestSnapshotSize).toBeUndefined();
    });

    it("takes the size of the newest `available` snapshot by created_at, ignoring older/non-available ones", () => {
      const view = assembleView(
        reads({
          snapshots: [
            { id: "snap-old", name: "old", status: "available", size: 50, volume_id: "v", description: null, created_at: "2026-06-01T00:00:00Z", updated_at: "2026-06-01T00:00:00Z", metadata: {} },
            { id: "snap-newest", name: "newest", status: "available", size: 80, volume_id: "v", description: null, created_at: "2026-07-01T00:00:00Z", updated_at: "2026-07-01T00:00:00Z", metadata: {} },
            { id: "snap-creating", name: "wip", status: "creating", size: 999, volume_id: "v", description: null, created_at: "2026-07-15T00:00:00Z", updated_at: "2026-07-15T00:00:00Z", metadata: {} },
          ] as cinder.Snapshot[],
        }),
      );
      expect(view.latestSnapshotSize).toBe(80);
    });

    it("undefined when snapshots exist but none is `available` yet", () => {
      const view = assembleView(
        reads({
          snapshots: [
            { id: "snap-creating", name: "wip", status: "creating", size: 50, volume_id: "v", description: null, created_at: "2026-07-01T00:00:00Z", updated_at: "2026-07-01T00:00:00Z", metadata: {} },
          ] as cinder.Snapshot[],
        }),
      );
      expect(view.latestSnapshotSize).toBeUndefined();
    });
  });
});

/* ===========================================================================
 * useVolumeDetail — per-section state derivation.
 *
 * The primary getVolume read backs overview / attachments / metadata, so
 * those are "ready" whenever the page is. snapshots / backups / encryption
 * come from their own settled sub-read and flip to "error" only when that
 * read rejected. The Nova name-join (listServers) is best-effort: a miss
 * falls back to the raw server_id and must NOT flip attachments to "error".
 * Encryption is only meaningful (and only read) for an encrypted volume.
 * ========================================================================= */

describe("useVolumeDetail — sectionStates derivation", () => {
  function makeWrapper() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return function Wrapper({ children }: { children: React.ReactNode }) {
      return React.createElement(QueryClientProvider, { client: qc }, children);
    };
  }

  async function renderDetail(volume: cinder.Volume) {
    vi.mocked(cinder.getVolume).mockResolvedValue({ volume });
    const r = renderHook(() => useVolumeDetail(volume.id), { wrapper: makeWrapper() });
    await waitFor(() => expect(r.result.current.pageState).toBe("ready"));
    return r;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(cinder.listSnapshots).mockResolvedValue({ snapshots: [] });
    vi.mocked(cinder.listBackups).mockResolvedValue({ backups: [] });
    vi.mocked(cinder.getEncryption).mockResolvedValue({});
    vi.mocked(nova.listServers).mockResolvedValue({ servers: [] });
  });

  it("all sub-reads OK on an unencrypted volume → every section 'ready'", async () => {
    const { result } = await renderDetail(mkVolume({ encrypted: false }));
    expect(result.current.sectionStates).toEqual({
      overview: "ready",
      attachments: "ready",
      snapshots: "ready",
      backups: "ready",
      encryption: "ready",
      metadata: "ready",
    });
  });

  it("a rejected snapshots read → snapshots 'error' (others stay 'ready')", async () => {
    vi.mocked(cinder.listSnapshots).mockRejectedValue(new Error("snapshots down"));
    const { result } = await renderDetail(mkVolume());
    expect(result.current.sectionStates.snapshots).toBe("error");
    expect(result.current.sectionStates.backups).toBe("ready");
    expect(result.current.sectionStates.metadata).toBe("ready");
    expect(result.current.sectionStates.overview).toBe("ready");
    // a sub-read failure never takes down the whole page.
    expect(result.current.pageState).toBe("ready");
  });

  it("a rejected backups read → backups 'error' (snapshots stay 'ready')", async () => {
    vi.mocked(cinder.listBackups).mockRejectedValue(new Error("backups down"));
    const { result } = await renderDetail(mkVolume());
    expect(result.current.sectionStates.backups).toBe("error");
    expect(result.current.sectionStates.snapshots).toBe("ready");
  });

  it("encryption 'error' only when the volume is encrypted AND its read rejects", async () => {
    vi.mocked(cinder.getEncryption).mockRejectedValue(new Error("enc down"));
    const { result } = await renderDetail(mkVolume({ encrypted: true }));
    expect(result.current.sectionStates.encryption).toBe("error");
  });

  it("an UNencrypted volume never flips encryption to 'error' (read not even issued)", async () => {
    vi.mocked(cinder.getEncryption).mockRejectedValue(new Error("should not be called"));
    const { result } = await renderDetail(mkVolume({ encrypted: false }));
    expect(result.current.sectionStates.encryption).toBe("ready");
    expect(cinder.getEncryption).not.toHaveBeenCalled();
  });

  it("a Nova name-join (listServers) failure does NOT flip attachments to 'error'", async () => {
    vi.mocked(nova.listServers).mockRejectedValue(new Error("nova down"));
    const { result } = await renderDetail(
      mkVolume({
        status: "in-use",
        attachments: [
          { id: "a1", server_id: "srv-1", volume_id: "v", device: "/dev/vdb", attachment_id: "x" },
        ],
      }),
    );
    expect(result.current.sectionStates.attachments).toBe("ready");
    expect(result.current.pageState).toBe("ready");
    // name-join miss → the row falls back to the raw server_id, never errors.
    expect(result.current.view?.attachments[0].serverName).toBe("srv-1");
  });

  it("sub-reads fail independently (snapshots + encryption error, backups ready)", async () => {
    vi.mocked(cinder.listSnapshots).mockRejectedValue(new Error("s"));
    vi.mocked(cinder.getEncryption).mockRejectedValue(new Error("e"));
    const { result } = await renderDetail(mkVolume({ encrypted: true }));
    expect(result.current.sectionStates.snapshots).toBe("error");
    expect(result.current.sectionStates.encryption).toBe("error");
    expect(result.current.sectionStates.backups).toBe("ready");
  });
});
