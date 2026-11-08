/**
 * @vitest-environment node
 */
import { describe, test, expect } from "vitest";

import { selectBootableImages } from "./use-create-pickers";

/**
 * Pure helper unit tests for selectBootableImages.
 *
 * The function is a pure filter: it drops any image whose status is not
 * "active" AND any image whose disk_format is "iso" (ISO disks cannot be used
 * as a BDM boot source without special hypervisor config).
 * No React / QueryClient needed — the helper is intentionally side-effect-free
 * so it can be tested in isolation.
 */

describe("selectBootableImages", () => {
  test("drops iso + non-active", () => {
    expect(
      selectBootableImages([
        { id: "a", status: "active", disk_format: "qcow2" },
        { id: "b", status: "active", disk_format: "iso" },
        { id: "c", status: "queued", disk_format: "qcow2" },
      ]).map((i) => i.id),
    ).toEqual(["a"]);
  });

  test("keeps active qcow2 images", () => {
    const images = [
      { id: "x", status: "active" as const, disk_format: "qcow2" },
      { id: "y", status: "active" as const, disk_format: "raw" },
      { id: "z", status: "active" as const, disk_format: "vmdk" },
    ];
    expect(selectBootableImages(images).map((i) => i.id)).toEqual(["x", "y", "z"]);
  });

  test("drops all non-active statuses", () => {
    const images = [
      { id: "a", status: "queued" as const, disk_format: "qcow2" },
      { id: "b", status: "saving" as const, disk_format: "qcow2" },
      { id: "c", status: "deactivated" as const, disk_format: "qcow2" },
      { id: "d", status: "deleted" as const, disk_format: "qcow2" },
      { id: "e", status: "killed" as const, disk_format: "qcow2" },
      { id: "f", status: "active" as const, disk_format: "qcow2" },
    ];
    expect(selectBootableImages(images).map((i) => i.id)).toEqual(["f"]);
  });

  test("returns empty array when all images are iso", () => {
    const images = [
      { id: "a", status: "active" as const, disk_format: "iso" },
      { id: "b", status: "active" as const, disk_format: "iso" },
    ];
    expect(selectBootableImages(images)).toHaveLength(0);
  });

  test("returns empty array for empty input", () => {
    expect(selectBootableImages([])).toEqual([]);
  });

  test("preserves all fields on passing images (generic passthrough)", () => {
    const images = [
      { id: "a", status: "active" as const, disk_format: "qcow2", name: "Ubuntu 24.04 LTS", size: 2048 },
    ];
    const result = selectBootableImages(images);
    expect(result[0]).toMatchObject({ id: "a", name: "Ubuntu 24.04 LTS", size: 2048 });
  });
});
