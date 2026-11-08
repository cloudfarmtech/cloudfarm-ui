/**
 * @vitest-environment node
 */
/**
 * boot-volume-default.test.ts — unit tests for the image-derived boot volume
 * size default. PURE, no DOM.
 *
 * The last block pins the contract that matters most: the derived default must
 * satisfy the very disk floor it came from, so an auto-defaulted field is never
 * born invalid.
 */

import { describe, it, expect } from "vitest";

import { DEFAULT_BOOT_VOLUME_GB, defaultBootVolumeSizeGb } from "./boot-volume-default";
import { validateFlavorFloor } from "./flavor-floor";

describe("defaultBootVolumeSizeGb", () => {
  it("uses the image's min_disk when it is a positive size", () => {
    expect(defaultBootVolumeSizeGb(120)).toBe(120);
  });

  it("uses min_disk even when it is smaller than the fallback default", () => {
    expect(defaultBootVolumeSizeGb(10)).toBe(10);
  });

  it("min_disk 0 means 'no minimum' → the fallback default", () => {
    expect(defaultBootVolumeSizeGb(0)).toBe(DEFAULT_BOOT_VOLUME_GB);
  });

  it("null min_disk → the fallback default", () => {
    expect(defaultBootVolumeSizeGb(null)).toBe(DEFAULT_BOOT_VOLUME_GB);
  });

  it("absent min_disk → the fallback default", () => {
    expect(defaultBootVolumeSizeGb(undefined)).toBe(DEFAULT_BOOT_VOLUME_GB);
  });

  it("a negative min_disk is not a floor → the fallback default", () => {
    expect(defaultBootVolumeSizeGb(-5)).toBe(DEFAULT_BOOT_VOLUME_GB);
  });

  it("the fallback default is 80 GB", () => {
    expect(DEFAULT_BOOT_VOLUME_GB).toBe(80);
  });
});

describe("defaultBootVolumeSizeGb — agrees with the flavor disk floor", () => {
  const flavor = { ram: 8192, disk: 0 };

  for (const minDisk of [10, 80, 120]) {
    it(`min_disk ${minDisk}: the derived default clears the disk-volume floor`, () => {
      const size = defaultBootVolumeSizeGb(minDisk);
      const result = validateFlavorFloor(flavor, { min_disk: minDisk }, "image-new-volume", size);
      expect(result.violations).toEqual([]);
    });
  }

  it("min_disk 0: no floor, and the fallback default still passes", () => {
    const size = defaultBootVolumeSizeGb(0);
    const result = validateFlavorFloor(flavor, { min_disk: 0 }, "image-new-volume", size);
    expect(result.ok).toBe(true);
  });
});
