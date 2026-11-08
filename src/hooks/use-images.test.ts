/**
 * @vitest-environment node
 */
/**
 * use-images.test.ts — unit tests for the Images list data layer's PURE
 * helpers (no network, no React):
 *
 *  - `toImageRow`             raw glance.GlanceImage → ImageRow projection
 *  - `anyImageTransitioning`  the TRANSITION-poll predicate (≥1 transient row)
 *  - `IMAGE_POLL_INTERVAL_MS` the documented poll cadence
 *
 * Mapping expectations are transcribed from the documented contract on
 * `toImageRow` (failReason from os_glance_failed_import else message; size raw
 * byte count or null; visibility narrowed; name fallback to id when blank;
 * min_disk/min_ram default to 0), NOT derived from the implementation.
 *
 * NOTE on `deleted` filtering: the live query (useImageList.queryFn) filters
 * `status === "deleted"` BEFORE mapping — that is a query-boundary concern
 * not exercised here (it calls glance). `toImageRow` itself is status-agnostic;
 * a `deleted` row passed directly still maps (belt-and-braces is upstream).
 */

import { describe, it, expect } from "vitest";

import type * as glance from "@/lib/openstack/glance";
import {
  IMAGE_POLL_INTERVAL_MS,
  anyImageTransitioning,
  toImageRow,
  partitionImages,
} from "./use-images";

function mkImage(over: Partial<glance.GlanceImage> = {}): glance.GlanceImage {
  return {
    id: "c1f4a8e2-9b30-4a1c-8d2e-0f1a2b3c4d50",
    name: "ubuntu-22.04-server",
    status: "active",
    visibility: "public",
    disk_format: "qcow2",
    container_format: "bare",
    size: 2576980378,
    min_disk: 8,
    min_ram: 1024,
    owner: "cloud-images",
    os_distro: "ubuntu",
    os_version: "22.04",
    created_at: "2026-05-12T08:00:00Z",
    updated_at: "2026-05-12T08:05:00Z",
    protected: true,
    ...over,
  } as glance.GlanceImage;
}

/* ===========================================================================
 * 1. toImageRow — mapping fidelity.
 * ========================================================================= */

describe("toImageRow — mapping fidelity", () => {
  it("projects every field of a fully-populated image", () => {
    const row = toImageRow(mkImage());
    expect(row).toEqual({
      id: "c1f4a8e2-9b30-4a1c-8d2e-0f1a2b3c4d50",
      name: "ubuntu-22.04-server",
      status: "active",
      visibility: "public",
      disk_format: "qcow2",
      container_format: "bare",
      size: 2576980378,
      protected: true,
      os_distro: "ubuntu",
      os_version: "22.04",
      min_disk: 8,
      min_ram: 1024,
      owner: "cloud-images",
      created_at: "2026-05-12T08:00:00Z",
      failReason: undefined,
    });
  });

  it("keeps the raw byte size and passes null through (queued/importing)", () => {
    expect(toImageRow(mkImage({ size: 0 })).size).toBe(0);
    expect(toImageRow(mkImage({ size: null })).size).toBeNull();
    expect(toImageRow(mkImage({ size: undefined as unknown as null })).size).toBeNull();
  });

  it("narrows visibility verbatim across all four values", () => {
    expect(toImageRow(mkImage({ visibility: "private" })).visibility).toBe("private");
    expect(toImageRow(mkImage({ visibility: "shared" })).visibility).toBe("shared");
    expect(toImageRow(mkImage({ visibility: "public" })).visibility).toBe("public");
    expect(toImageRow(mkImage({ visibility: "community" })).visibility).toBe("community");
  });

  describe("name fallback", () => {
    it("uses the image name when present", () => {
      expect(toImageRow(mkImage({ name: "my-image" })).name).toBe("my-image");
    });

    it("trims a padded name", () => {
      expect(toImageRow(mkImage({ name: "  padded  " })).name).toBe("padded");
    });

    it("falls back to the id when the name is blank / whitespace / missing", () => {
      const id = "abc-123";
      expect(toImageRow(mkImage({ id, name: "" })).name).toBe(id);
      expect(toImageRow(mkImage({ id, name: "   " })).name).toBe(id);
      expect(toImageRow(mkImage({ id, name: undefined as unknown as string })).name).toBe(id);
    });
  });

  describe("failReason", () => {
    it("prefers os_glance_failed_import (trimmed)", () => {
      const row = toImageRow(
        mkImage({
          status: "killed",
          os_glance_failed_import: "  web-download failed: 404  ",
          message: "ignored",
        }),
      );
      expect(row.failReason).toBe("web-download failed: 404");
    });

    it("falls back to the human message when os_glance_failed_import is absent", () => {
      const row = toImageRow(mkImage({ status: "killed", message: "  boom  " }));
      expect(row.failReason).toBe("boom");
    });

    it("is undefined when neither field is present (never fabricated)", () => {
      expect(toImageRow(mkImage({ status: "killed" })).failReason).toBeUndefined();
    });

    it("is undefined when both fields are blank/whitespace", () => {
      const row = toImageRow(
        mkImage({ status: "killed", os_glance_failed_import: "   ", message: "" }),
      );
      expect(row.failReason).toBeUndefined();
    });
  });

  describe("min_disk / min_ram defaults", () => {
    it("defaults a missing min_disk / min_ram to 0", () => {
      const row = toImageRow(
        mkImage({
          min_disk: undefined as unknown as number,
          min_ram: undefined as unknown as number,
        }),
      );
      expect(row.min_disk).toBe(0);
      expect(row.min_ram).toBe(0);
    });

    it("preserves a real 0 (not coerced away)", () => {
      const row = toImageRow(mkImage({ min_disk: 0, min_ram: 0 }));
      expect(row.min_disk).toBe(0);
      expect(row.min_ram).toBe(0);
    });
  });

  it("carries owner through (admin all-projects column) and tolerates absence", () => {
    expect(toImageRow(mkImage({ owner: "data-eng" })).owner).toBe("data-eng");
    expect(toImageRow(mkImage({ owner: undefined as unknown as string })).owner).toBeUndefined();
  });

  it("maps the raw status verbatim (the cell layer buckets/colors it)", () => {
    expect(toImageRow(mkImage({ status: "importing" })).status).toBe("importing");
    expect(toImageRow(mkImage({ status: "pending_delete" })).status).toBe("pending_delete");
  });
});

/* ===========================================================================
 * 2. anyImageTransitioning — the transition-poll predicate.
 * ========================================================================= */

describe("anyImageTransitioning", () => {
  it("is FALSE for undefined / empty input (nothing to poll)", () => {
    expect(anyImageTransitioning(undefined)).toBe(false);
    expect(anyImageTransitioning([])).toBe(false);
  });

  it("is FALSE when every image is in a steady state", () => {
    expect(
      anyImageTransitioning([
        mkImage({ status: "active" }),
        mkImage({ status: "deactivated" }),
        mkImage({ status: "killed" }),
      ]),
    ).toBe(false);
  });

  it("is TRUE when at least one image is mid-flight", () => {
    expect(
      anyImageTransitioning([
        mkImage({ status: "active" }),
        mkImage({ status: "importing" }),
      ]),
    ).toBe(true);
  });

  it("is TRUE for a pending_delete image (deleting is transient)", () => {
    expect(anyImageTransitioning([mkImage({ status: "pending_delete" })])).toBe(true);
  });

  it("is TRUE for each in-flight status individually", () => {
    for (const status of ["queued", "saving", "uploading", "importing", "pending_delete"]) {
      expect(anyImageTransitioning([mkImage({ status: status as glance.GlanceImageStatus })])).toBe(
        true,
      );
    }
  });

  it("ignores unknown statuses (treated as non-transient)", () => {
    expect(
      anyImageTransitioning([mkImage({ status: "weird" as glance.GlanceImageStatus })]),
    ).toBe(false);
  });
});

/* ===========================================================================
 * 3. Poll cadence constant.
 * ========================================================================= */

describe("IMAGE_POLL_INTERVAL_MS", () => {
  it("is the documented ~4 s transition-poll cadence", () => {
    expect(IMAGE_POLL_INTERVAL_MS).toBe(4_000);
  });
});

/* ===========================================================================
 * 4. partitionImages — Images vs Instance Snapshots split.
 *    A BFV snapshot (no image_type, has block_device_mapping) must land on
 *    Instance Snapshots AND be EXCLUDED from the Images list (no duplicate).
 * ========================================================================= */

describe("partitionImages", () => {
  const bdm = JSON.stringify([
    { boot_index: 0, source_type: "snapshot", snapshot_id: "root-snap" },
  ]);

  it("routes a BFV snapshot to snapshots and NOT to images", () => {
    const bfv = mkImage({
      id: "bfv-1",
      image_type: undefined,
      block_device_mapping: bdm,
    });
    const { images, snapshots } = partitionImages([bfv]);
    expect(snapshots.map((i) => i.id)).toEqual(["bfv-1"]);
    expect(images.map((i) => i.id)).toEqual([]);
  });

  it("routes an image_type=snapshot image to snapshots only", () => {
    const snap = mkImage({ id: "snap-1", image_type: "snapshot" });
    const { images, snapshots } = partitionImages([snap]);
    expect(snapshots.map((i) => i.id)).toEqual(["snap-1"]);
    expect(images.map((i) => i.id)).toEqual([]);
  });

  it("keeps a plain boot image on the images side only", () => {
    const plain = mkImage({ id: "boot-1", image_type: undefined });
    const { images, snapshots } = partitionImages([plain]);
    expect(images.map((i) => i.id)).toEqual(["boot-1"]);
    expect(snapshots.map((i) => i.id)).toEqual([]);
  });

  it("drops deleted images from both partitions", () => {
    const gone = mkImage({ id: "d", status: "deleted" as glance.GlanceImageStatus });
    const { images, snapshots } = partitionImages([gone]);
    expect(images).toEqual([]);
    expect(snapshots).toEqual([]);
  });
});
