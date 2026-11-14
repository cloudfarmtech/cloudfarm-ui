/**
 * @vitest-environment node
 */
/**
 * instance-snapshot.test.ts — Gate 2 unit tests for the BFV instance-snapshot
 * COMPOUND representation + safe compound delete.
 *
 * These exercise the pure, network-free logic:
 *  - parseBackingSnapshotIds  — JSON-string block_device_mapping → backing ids
 *  - parseBackingBdm          — the same parse, keeping the per-disk detail
 *  - backingDiskLabels        — boot_index → Root Disk / Data Disk N
 *  - isInstanceSnapshotImage  — selection predicate (image_type OR bdm present)
 *  - deriveCompoundStatus     — the derived compound chip
 *  - backingSizeGiB           — volume-backed size = SUM of backing GiB
 *
 * plus the async compound-delete helper (glance + cinder mocked): snapshots
 * FIRST then image, and ABORT the image delete when a backing snapshot reverts
 * to available / error_deleting or the DELETE returns a synchronous 4xx.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { ApiError } from "@/lib/api";
import * as cinder from "@/lib/openstack/cinder";
import * as glance from "@/lib/openstack/glance";
import {
  parseBackingSnapshotIds,
  parseBackingBdm,
  backingDiskLabels,
  isInstanceSnapshotImage,
  deriveCompoundStatus,
  backingSizeGiB,
  backingLabel,
  backingHasMissing,
  deleteInstanceSnapshotCompound,
  type BackingSnapshot,
} from "./instance-snapshot";

vi.mock("@/lib/openstack/cinder", async (orig) => {
  const actual = await orig<typeof import("@/lib/openstack/cinder")>();
  return {
    ...actual,
    deleteSnapshot: vi.fn(async () => undefined),
    getSnapshot: vi.fn(),
    listMessages: vi.fn(async () => ({ messages: [] })),
  };
});
vi.mock("@/lib/openstack/glance", async (orig) => {
  const actual = await orig<typeof import("@/lib/openstack/glance")>();
  return { ...actual, deleteImage: vi.fn(async () => undefined) };
});

const mockDeleteSnapshot = vi.mocked(cinder.deleteSnapshot);
const mockGetSnapshot = vi.mocked(cinder.getSnapshot);
const mockDeleteImage = vi.mocked(glance.deleteImage);

function snap(over: Partial<cinder.Snapshot> = {}): cinder.Snapshot {
  return {
    id: "snap-1",
    name: "backing",
    status: "deleting",
    size: 20,
    volume_id: "vol-1",
    description: null,
    created_at: "2026-07-20T00:00:00Z",
    updated_at: "2026-07-20T00:00:00Z",
    metadata: {},
    ...over,
  } as cinder.Snapshot;
}

const notFound = () => new ApiError("Request failed (404).", 404, "unknown");

beforeEach(() => {
  vi.clearAllMocks();
});

/* =========================================================================
 * parseBackingSnapshotIds — block_device_mapping is a JSON-encoded STRING.
 * ========================================================================= */

describe("parseBackingSnapshotIds", () => {
  it("collects each source_type=snapshot snapshot_id from the JSON string", () => {
    const bdm = JSON.stringify([
      { boot_index: 0, source_type: "snapshot", snapshot_id: "root-snap" },
      { boot_index: -1, source_type: "snapshot", snapshot_id: "data-snap" },
    ]);
    expect(parseBackingSnapshotIds(bdm)).toEqual(["root-snap", "data-snap"]);
  });

  it("ignores non-snapshot entries (blank/image sources)", () => {
    const bdm = JSON.stringify([
      { source_type: "snapshot", snapshot_id: "keep" },
      { source_type: "blank", guest_format: "swap" },
      { source_type: "image", image_id: "img-x" },
    ]);
    expect(parseBackingSnapshotIds(bdm)).toEqual(["keep"]);
  });

  it("returns [] for absent, empty, or malformed input", () => {
    expect(parseBackingSnapshotIds(undefined)).toEqual([]);
    expect(parseBackingSnapshotIds("")).toEqual([]);
    expect(parseBackingSnapshotIds("not json")).toEqual([]);
    expect(parseBackingSnapshotIds("{}")).toEqual([]);
  });
});

/* =========================================================================
 * parseBackingBdm — the same parse, keeping what Nova copied per disk.
 * ========================================================================= */

describe("parseBackingBdm", () => {
  it("keeps boot_index, delete_on_termination, volume_size and device_name", () => {
    const bdm = JSON.stringify([
      {
        boot_index: 0,
        source_type: "snapshot",
        destination_type: "volume",
        snapshot_id: "root-snap",
        delete_on_termination: true,
        volume_size: 20,
        device_name: "/dev/vda",
        volume_type: null,
      },
      {
        boot_index: -1,
        source_type: "snapshot",
        snapshot_id: "data-snap",
        delete_on_termination: false,
        volume_size: null,
      },
    ]);
    expect(parseBackingBdm(bdm)).toEqual([
      {
        snapshot_id: "root-snap",
        boot_index: 0,
        delete_on_termination: true,
        volume_size: 20,
        device_name: "/dev/vda",
      },
      {
        snapshot_id: "data-snap",
        boot_index: -1,
        delete_on_termination: false,
        volume_size: null,
        device_name: null,
      },
    ]);
  });

  // Nova fills every key it did not copy with null, so an absent boot_index is
  // a real reading — not a parse failure.
  it("normalises absent per-disk keys to null rather than dropping the entry", () => {
    const bdm = JSON.stringify([
      { source_type: "snapshot", snapshot_id: "bare-snap" },
    ]);
    expect(parseBackingBdm(bdm)).toEqual([
      {
        snapshot_id: "bare-snap",
        boot_index: null,
        delete_on_termination: undefined,
        volume_size: null,
        device_name: null,
      },
    ]);
  });

  it("returns [] for absent, empty, or malformed input", () => {
    expect(parseBackingBdm(undefined)).toEqual([]);
    expect(parseBackingBdm("not json")).toEqual([]);
    expect(parseBackingBdm("{}")).toEqual([]);
  });
});

/* =========================================================================
 * backingDiskLabels — boot_index is the ONLY thing that names the boot disk.
 * ========================================================================= */

describe("backingDiskLabels", () => {
  it("names boot_index 0 the root disk and numbers the rest as data disks", () => {
    expect(
      backingDiskLabels([
        { id: "a", bootIndex: 0 },
        { id: "b", bootIndex: -1 },
        { id: "c", bootIndex: -1 },
      ]),
    ).toEqual(["Root Disk", "Data Disk 1", "Data Disk 2"]);
  });

  // Array order does NOT say which disk boots — the root can come second.
  it("finds the root wherever boot_index 0 sits in the array", () => {
    expect(
      backingDiskLabels([
        { id: "a", bootIndex: -1 },
        { id: "b", bootIndex: 0 },
      ]),
    ).toEqual(["Data Disk 1", "Root Disk"]);
  });

  it("falls back to neutral wording when no entry claims boot_index 0", () => {
    expect(backingDiskLabels([{ id: "a" }])).toEqual([
      "Backing Volume Snapshot",
    ]);
    expect(
      backingDiskLabels([
        { id: "a", bootIndex: null },
        { id: "b", bootIndex: null },
      ]),
    ).toEqual(["Backing Volume Snapshot 1", "Backing Volume Snapshot 2"]);
  });
});

/* =========================================================================
 * isInstanceSnapshotImage — the ratified selection predicate.
 * ========================================================================= */

describe("isInstanceSnapshotImage", () => {
  it("selects an image_type=snapshot image (image-backed path)", () => {
    expect(
      isInstanceSnapshotImage({ image_type: "snapshot" } as glance.GlanceImage),
    ).toBe(true);
  });

  it("selects a BFV snapshot — no image_type, but block_device_mapping present", () => {
    expect(
      isInstanceSnapshotImage({
        block_device_mapping: JSON.stringify([
          { source_type: "snapshot", snapshot_id: "s1" },
        ]),
      } as glance.GlanceImage),
    ).toBe(true);
  });

  it("rejects a plain boot image (neither image_type nor bdm)", () => {
    expect(
      isInstanceSnapshotImage({
        disk_format: "qcow2",
        container_format: "bare",
      } as glance.GlanceImage),
    ).toBe(false);
  });
});

/* =========================================================================
 * deriveCompoundStatus — the derived compound chip.
 * ========================================================================= */

describe("deriveCompoundStatus", () => {
  const B = (over: Partial<BackingSnapshot> = {}): BackingSnapshot => ({
    id: "b",
    status: "available",
    size: 20,
    ...over,
  });

  it("is available only when image active AND all backing available", () => {
    expect(
      deriveCompoundStatus({ imageStatus: "active", backing: [B()] }),
    ).toBe("available");
  });

  it("is backing-missing when any referenced backing 404s", () => {
    expect(
      deriveCompoundStatus({
        imageStatus: "active",
        backing: [B(), B({ id: "gone", missing: true })],
      }),
    ).toBe("backing-missing");
  });

  it("is error when the image is killed", () => {
    expect(deriveCompoundStatus({ imageStatus: "killed", backing: [] })).toBe(
      "error",
    );
  });

  it("is error when a backing snapshot is error_deleting", () => {
    expect(
      deriveCompoundStatus({
        imageStatus: "active",
        backing: [B({ status: "error_deleting" })],
      }),
    ).toBe("error");
  });

  it("is creating when the image is saving or a backing snapshot is creating", () => {
    expect(deriveCompoundStatus({ imageStatus: "saving", backing: [] })).toBe(
      "creating",
    );
    expect(
      deriveCompoundStatus({
        imageStatus: "active",
        backing: [B({ status: "creating" })],
      }),
    ).toBe("creating");
  });

  it("is deactivated when the image is deactivated", () => {
    expect(
      deriveCompoundStatus({ imageStatus: "deactivated", backing: [B()] }),
    ).toBe("deactivated");
  });
});

/* =========================================================================
 * backingSizeGiB — volume-backed size = SUM of backing GiB (never Glance 0).
 * ========================================================================= */

describe("backingSizeGiB", () => {
  it("sums every backing snapshot's GiB", () => {
    expect(
      backingSizeGiB([
        { id: "a", size: 50 },
        { id: "b", size: 500 },
      ]),
    ).toBe(550);
  });

  it("treats a missing/absent size as 0", () => {
    expect(backingSizeGiB([{ id: "a" }, { id: "b", size: 20 }])).toBe(20);
  });
});

/* =========================================================================
 * backingLabel / backingHasMissing — the Backing column's shared vocabulary,
 * rendered identically by the Instance-Snapshots LIST and the Instance-detail
 * Snapshots section (so the two screens can never word it differently).
 * ========================================================================= */

describe("backingLabel", () => {
  it("calls a non-BFV snapshot what it is — a plain Glance image", () => {
    expect(backingLabel([])).toBe("Image");
  });

  it("names a single backing volume snapshot in the singular", () => {
    expect(backingLabel([{ id: "a", size: 40 }])).toBe("Volume snapshot");
  });

  it("counts multiple backing volume snapshots", () => {
    expect(backingLabel([{ id: "a" }, { id: "b" }, { id: "c" }])).toBe(
      "3 volume snapshots",
    );
  });
});

describe("backingHasMissing", () => {
  it("is true when any referenced snapshot no longer exists", () => {
    expect(backingHasMissing([{ id: "a", size: 40 }, { id: "b", missing: true }])).toBe(true);
  });

  it("is false when every reference resolves, and for a non-BFV snapshot", () => {
    expect(backingHasMissing([{ id: "a", size: 40 }])).toBe(false);
    expect(backingHasMissing([])).toBe(false);
  });
});

/* =========================================================================
 * deleteInstanceSnapshotCompound — the poll-gated compound delete.
 * ========================================================================= */

describe("deleteInstanceSnapshotCompound", () => {
  // The poll runs on the shared `pollUntilReady` cadence; fake timers drive it.
  beforeEach(() => {
    vi.useFakeTimers();
    mockGetSnapshot.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Run the delete to completion under fake timers and report how it settled. */
  async function drive(
    args: Parameters<typeof deleteInstanceSnapshotCompound>[0],
  ): Promise<{ ok: true } | { ok: false; error: Error }> {
    const settled = deleteInstanceSnapshotCompound(args).then(
      () => ({ ok: true as const }),
      (error: Error) => ({ ok: false as const, error }),
    );
    await vi.runAllTimersAsync();
    return settled;
  }

  it("image-backed (no backing) deletes just the Glance image", async () => {
    expect(await drive({ imageId: "img-1", backingSnapshotIds: [] })).toEqual({ ok: true });
    expect(mockDeleteSnapshot).not.toHaveBeenCalled();
    expect(mockDeleteImage).toHaveBeenCalledWith("img-1");
  });

  it("volume-backed deletes the backing snapshot FIRST, then the image", async () => {
    // deleting → then 404 (gone)
    mockGetSnapshot
      .mockResolvedValueOnce({ snapshot: snap({ status: "deleting" }) })
      .mockRejectedValueOnce(notFound());

    expect(await drive({ imageId: "img-1", backingSnapshotIds: ["snap-1"] })).toEqual({
      ok: true,
    });

    expect(mockDeleteSnapshot).toHaveBeenCalledWith("snap-1");
    expect(mockDeleteImage).toHaveBeenCalledWith("img-1");
    // ordering: snapshot delete issued before the image delete
    const snapOrder = mockDeleteSnapshot.mock.invocationCallOrder[0];
    const imgOrder = mockDeleteImage.mock.invocationCallOrder[0];
    expect(snapOrder).toBeLessThan(imgOrder);
  });

  it("does NOT abort on the initial `available` read before the async delete starts (poll race)", async () => {
    // DELETE is 202/async — the first poll frequently still reads `available`,
    // THEN the manager flips it to `deleting`, then 404. Must proceed to the
    // image, NOT false-abort on that first `available`.
    mockGetSnapshot
      .mockResolvedValueOnce({ snapshot: snap({ status: "available" }) })
      .mockResolvedValueOnce({ snapshot: snap({ status: "deleting" }) })
      .mockRejectedValueOnce(notFound());

    expect(await drive({ imageId: "img-1", backingSnapshotIds: ["snap-1"] })).toEqual({
      ok: true,
    });
    expect(mockDeleteImage).toHaveBeenCalledWith("img-1");
  });

  it("waits out an RBD flatten that runs past a minute, then deletes the image", async () => {
    const start = Date.now();
    mockGetSnapshot.mockImplementation(async () => {
      if (Date.now() - start > 3 * 60_000) throw notFound();
      return { snapshot: snap({ status: "deleting" }) };
    });

    expect(await drive({ imageId: "img-1", backingSnapshotIds: ["snap-1"] })).toEqual({
      ok: true,
    });
    expect(Date.now() - start).toBeGreaterThan(3 * 60_000);
    expect(mockDeleteImage).toHaveBeenCalledWith("img-1");
  });

  it("does not abort on one transient 5xx while polling", async () => {
    mockGetSnapshot
      .mockResolvedValueOnce({ snapshot: snap({ status: "deleting" }) })
      .mockRejectedValueOnce(new ApiError("Service unavailable.", 503, "unknown"))
      .mockResolvedValueOnce({ snapshot: snap({ status: "deleting" }) })
      .mockRejectedValueOnce(notFound());

    expect(await drive({ imageId: "img-1", backingSnapshotIds: ["snap-1"] })).toEqual({
      ok: true,
    });
    expect(mockDeleteImage).toHaveBeenCalledWith("img-1");
  });

  it("ABORTS the image delete with the busy message when a backing snapshot reverts to available AFTER deleting", async () => {
    // available (initial) → deleting (RBD flatten started) → available (reverted:
    // SnapshotIsBusy). The revert only counts once `deleting` was observed.
    mockGetSnapshot
      .mockResolvedValueOnce({ snapshot: snap({ status: "available" }) })
      .mockResolvedValueOnce({ snapshot: snap({ status: "deleting" }) })
      .mockResolvedValue({ snapshot: snap({ status: "available" }) });

    const result = await drive({ imageId: "img-1", backingSnapshotIds: ["snap-1"] });
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.error.message).toBe(
      "Backing volume snapshot backing has volumes created from it; delete those volumes first. The instance snapshot was kept.",
    );
    expect(mockDeleteImage).not.toHaveBeenCalled();
  });

  it("quotes Cinder's user message only when it names THIS snapshot", async () => {
    mockGetSnapshot.mockResolvedValue({ snapshot: snap({ status: "error_deleting" }) });
    vi.mocked(cinder.listMessages).mockResolvedValueOnce({
      messages: [
        { resource_uuid: "vol-other", user_message: "Some other volume failed." },
      ] as cinder.CinderMessage[],
    });

    const other = await drive({ imageId: "img-1", backingSnapshotIds: ["snap-1"] });
    expect(!other.ok && other.error.message).toBe(
      "Backing volume snapshot backing could not be deleted (error_deleting). The instance snapshot was kept.",
    );

    vi.mocked(cinder.listMessages).mockResolvedValueOnce({
      messages: [
        { resource_uuid: "vol-other", user_message: "Some other volume failed." },
        { resource_uuid: "snap-1", user_message: "Snapshot is busy." },
      ] as cinder.CinderMessage[],
    });
    const own = await drive({ imageId: "img-1", backingSnapshotIds: ["snap-1"] });
    expect(!own.ok && own.error.message).toBe("Snapshot is busy. The instance snapshot was kept.");
    expect(mockDeleteImage).not.toHaveBeenCalled();
  });

  it("times out (image untouched) if a backing snapshot never transitions", async () => {
    // Never leaves `available` and never 404s → the shared poll's timeout
    // aborts safely.
    mockGetSnapshot.mockResolvedValue({
      snapshot: snap({ status: "available" }),
    });

    const result = await drive({ imageId: "img-1", backingSnapshotIds: ["snap-1"] });
    expect(!result.ok && result.error.message).toBe(
      "Timed out waiting for the backing volume snapshot snap-1 to delete. The instance snapshot was kept.",
    );
    expect(mockDeleteImage).not.toHaveBeenCalled();
  });

  it("rejects after 5 consecutive failed reads, and keeps the image", async () => {
    mockGetSnapshot.mockRejectedValue(new ApiError("Service unavailable.", 503, "unavailable"));

    const result = await drive({ imageId: "img-1", backingSnapshotIds: ["snap-1"] });
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.error).toBeInstanceOf(ApiError);
    expect(mockGetSnapshot).toHaveBeenCalledTimes(5);
    expect(mockDeleteImage).not.toHaveBeenCalled();
  });

  it("says how many earlier backing snapshots are already gone when a later one aborts", async () => {
    // Disk 1 and 2 delete cleanly (404 on the first poll); disk 3 is busy.
    mockGetSnapshot.mockImplementation(async (id: string) => {
      if (id !== "snap-3") throw notFound();
      return { snapshot: snap({ id, status: "error_deleting" }) };
    });

    const result = await drive({
      imageId: "img-1",
      backingSnapshotIds: ["snap-1", "snap-2", "snap-3"],
    });
    expect(!result.ok && result.error.message).toBe(
      "Backing volume snapshot backing could not be deleted (error_deleting). The instance snapshot image was kept; 2 of its other backing volume snapshots were already deleted.",
    );
    expect(mockDeleteImage).not.toHaveBeenCalled();
  });

  it("ABORTS the image delete when a backing snapshot goes error_deleting", async () => {
    mockGetSnapshot.mockResolvedValue({
      snapshot: snap({ status: "error_deleting" }),
    });

    expect(await drive({ imageId: "img-1", backingSnapshotIds: ["snap-1"] })).toMatchObject({
      ok: false,
    });
    expect(mockDeleteImage).not.toHaveBeenCalled();
  });

  it("treats a 404 on the snapshot DELETE as already-gone and proceeds to the image", async () => {
    mockDeleteSnapshot.mockRejectedValueOnce(notFound());

    expect(await drive({ imageId: "img-1", backingSnapshotIds: ["snap-gone"] })).toEqual({
      ok: true,
    });
    // already gone → no polling, image still deleted
    expect(mockGetSnapshot).not.toHaveBeenCalled();
    expect(mockDeleteImage).toHaveBeenCalledWith("img-1");
  });

  it("ABORTS before the image on a synchronous 4xx from the snapshot DELETE", async () => {
    mockDeleteSnapshot.mockRejectedValueOnce(
      new ApiError("Invalid snapshot: not available.", 400, "unknown"),
    );

    expect(await drive({ imageId: "img-1", backingSnapshotIds: ["snap-1"] })).toMatchObject({
      ok: false,
    });
    expect(mockGetSnapshot).not.toHaveBeenCalled();
    expect(mockDeleteImage).not.toHaveBeenCalled();
  });
});
