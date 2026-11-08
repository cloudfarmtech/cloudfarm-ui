/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import {
  validateFlavorFloor,
  isFlavorUndersized,
  pickDefaultFlavor,
  bootModeFor,
  type BootMode,
  type FloorFlavor,
  type FloorImage,
} from "./flavor-floor";

/**
 * Flavor-vs-image floor unit tests.
 *
 *  | boot mode        | RAM gate             | DISK gate                          |
 *  |------------------|----------------------|------------------------------------|
 *  | image-ephemeral  | flavor.ram >= min_ram| flavor.disk >= min_disk            |
 *  | image-new-volume | flavor.ram >= min_ram| volume_size >= min_disk (NOT flavor)|
 *  | snapshot         | flavor.ram >= min_ram| volume_size >= min_disk (NOT flavor)|
 *  | snapshot-image   | flavor.ram >= min_ram| (none — the image bdm sizes it)    |
 *  | existing-volume  | flavor.ram >= min_ram| (none)                             |
 *
 * 0 / null / undefined floors = unconstrained.
 */

const ALL_MODES: BootMode[] = [
  "image-ephemeral",
  "image-new-volume",
  "snapshot",
  "snapshot-image",
  "existing-volume",
];

describe("bootModeFor", () => {
  it("volume → existing-volume", () => {
    expect(bootModeFor("volume")).toBe("existing-volume");
  });
  it("snapshot-image → snapshot-image", () => {
    expect(bootModeFor("snapshot-image")).toBe("snapshot-image");
  });
  it("snapshot → snapshot", () => {
    expect(bootModeFor("snapshot")).toBe("snapshot");
  });
  it("image → image-new-volume by default (this screen always makes a boot volume)", () => {
    expect(bootModeFor("image")).toBe("image-new-volume");
  });
  it("image + ephemeralImage → image-ephemeral", () => {
    expect(bootModeFor("image", { ephemeralImage: true })).toBe("image-ephemeral");
  });
});

describe("validateFlavorFloor — RAM gate is unconditional", () => {
  // big disk + big volume so only RAM can fail
  const image: FloorImage = { min_ram: 2048, min_disk: 0 };
  const underRam: FloorFlavor = { ram: 1024, disk: 100 };

  it("rejects an under-RAM flavor in EVERY boot mode", () => {
    for (const mode of ALL_MODES) {
      const result = validateFlavorFloor(underRam, image, mode, 1000);
      expect(result.ok, `mode ${mode} should reject under-RAM`).toBe(false);
      expect(result.violations).toContainEqual({
        kind: "ram",
        required: 2048,
        actual: 1024,
      });
    }
  });

  it("passes the RAM gate at exactly the floor (>= is inclusive)", () => {
    const exact: FloorFlavor = { ram: 2048, disk: 100 };
    for (const mode of ALL_MODES) {
      const result = validateFlavorFloor(exact, image, mode, 1000);
      expect(result.violations.some((v) => v.kind === "ram")).toBe(false);
    }
  });
});

describe("validateFlavorFloor — DISK gate is conditional on boot source", () => {
  const image: FloorImage = { min_ram: 0, min_disk: 20 };

  it("image-ephemeral compares flavor.disk >= min_disk", () => {
    const small: FloorFlavor = { ram: 4096, disk: 10 };
    const big: FloorFlavor = { ram: 4096, disk: 20 };
    expect(validateFlavorFloor(small, image, "image-ephemeral").ok).toBe(false);
    expect(validateFlavorFloor(small, image, "image-ephemeral").violations).toContainEqual({
      kind: "disk-flavor",
      required: 20,
      actual: 10,
    });
    expect(validateFlavorFloor(big, image, "image-ephemeral").ok).toBe(true);
  });

  it("image-new-volume does NOT reject a disk:0 flavor on the disk gate", () => {
    const diskZero: FloorFlavor = { ram: 4096, disk: 0 };
    // volume_size clears the floor
    const result = validateFlavorFloor(diskZero, image, "image-new-volume", 40);
    expect(result.ok).toBe(true);
    expect(result.violations.some((v) => v.kind === "disk-flavor")).toBe(false);
  });

  it("snapshot does NOT reject a disk:0 flavor on the disk gate", () => {
    const diskZero: FloorFlavor = { ram: 4096, disk: 0 };
    const result = validateFlavorFloor(diskZero, image, "snapshot", 40);
    expect(result.ok).toBe(true);
  });

  it("image-new-volume checks volume_size >= min_disk instead of flavor.disk", () => {
    const diskZero: FloorFlavor = { ram: 4096, disk: 0 };
    const result = validateFlavorFloor(diskZero, image, "image-new-volume", 10);
    expect(result.ok).toBe(false);
    expect(result.violations).toContainEqual({
      kind: "disk-volume",
      required: 20,
      actual: 10,
    });
  });

  it("snapshot checks volume_size >= min_disk", () => {
    const diskZero: FloorFlavor = { ram: 4096, disk: 0 };
    const result = validateFlavorFloor(diskZero, image, "snapshot", 5);
    expect(result.violations).toContainEqual({
      kind: "disk-volume",
      required: 20,
      actual: 5,
    });
  });

  it("volume-creating modes treat a missing volume_size as 0 (rejects)", () => {
    const flavor: FloorFlavor = { ram: 4096, disk: 0 };
    const result = validateFlavorFloor(flavor, image, "image-new-volume");
    expect(result.violations).toContainEqual({
      kind: "disk-volume",
      required: 20,
      actual: 0,
    });
  });

  it("existing-volume applies NO disk floor (disk:0 flavor passes regardless)", () => {
    const diskZero: FloorFlavor = { ram: 4096, disk: 0 };
    const result = validateFlavorFloor(diskZero, image, "existing-volume");
    expect(result.ok).toBe(true);
    expect(result.violations).toHaveLength(0);
  });
});

describe("validateFlavorFloor — no-floor cases (unconstrained)", () => {
  const anyFlavor: FloorFlavor = { ram: 1, disk: 1 };

  it("min_disk == 0 imposes no disk floor", () => {
    const image: FloorImage = { min_ram: 0, min_disk: 0 };
    for (const mode of ALL_MODES) {
      expect(validateFlavorFloor(anyFlavor, image, mode, 0).ok).toBe(true);
    }
  });

  it("min_ram == 0 imposes no RAM floor", () => {
    const image: FloorImage = { min_ram: 0, min_disk: 0 };
    expect(validateFlavorFloor(anyFlavor, image, "existing-volume").ok).toBe(true);
  });

  it("null floors are unconstrained", () => {
    const image: FloorImage = { min_ram: null, min_disk: null };
    for (const mode of ALL_MODES) {
      expect(validateFlavorFloor(anyFlavor, image, mode, 0).ok).toBe(true);
    }
  });

  it("undefined floors are unconstrained", () => {
    const image: FloorImage = {};
    for (const mode of ALL_MODES) {
      expect(validateFlavorFloor(anyFlavor, image, mode, 0).ok).toBe(true);
    }
  });

  it("null/undefined image is unconstrained", () => {
    expect(validateFlavorFloor(anyFlavor, null, "image-ephemeral").ok).toBe(true);
    expect(validateFlavorFloor(anyFlavor, undefined, "image-ephemeral").ok).toBe(true);
  });
});

describe("validateFlavorFloor — combined RAM + disk violations", () => {
  it("reports both gates when both fail (image-ephemeral)", () => {
    const image: FloorImage = { min_ram: 2048, min_disk: 20 };
    const tiny: FloorFlavor = { ram: 512, disk: 5 };
    const result = validateFlavorFloor(tiny, image, "image-ephemeral");
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(2);
    expect(result.violations.map((v) => v.kind).sort()).toEqual(["disk-flavor", "ram"]);
  });
});

describe("isFlavorUndersized — consistent with validateFlavorFloor", () => {
  const image: FloorImage = { min_ram: 2048, min_disk: 20 };

  it("true when validateFlavorFloor is not ok", () => {
    const under: FloorFlavor = { ram: 1024, disk: 100 };
    expect(isFlavorUndersized(under, image, "existing-volume")).toBe(true);
  });

  it("false when validateFlavorFloor is ok", () => {
    const ok: FloorFlavor = { ram: 4096, disk: 100 };
    expect(isFlavorUndersized(ok, image, "image-ephemeral")).toBe(false);
  });

  it("mirrors validateFlavorFloor.ok across all modes", () => {
    const flavor: FloorFlavor = { ram: 2048, disk: 0 };
    for (const mode of ALL_MODES) {
      expect(isFlavorUndersized(flavor, image, mode, 40)).toBe(
        !validateFlavorFloor(flavor, image, mode, 40).ok,
      );
    }
  });
});

/* -------------------------------------------------------------------------- *
 * snapshot-image — the boot-from-volume instance-snapshot path.
 * -------------------------------------------------------------------------- */

describe("validateFlavorFloor — snapshot-image", () => {
  // Nova's own `_validate_flavor_image_nostatus` takes its volume branch when
  // the root device is a volume and skips the flavor disk check outright, so a
  // root_gb 0 flavor is legitimate. And the image's min_disk is inherited from
  // thin volume image metadata on this path — it says nothing about the real
  // disks, which come from the backing snapshots.
  it("applies no disk floor at all, whatever min_disk claims", () => {
    const flavor: FloorFlavor = { ram: 4096, disk: 0 };
    const image: FloorImage = { min_ram: 1024, min_disk: 80 };
    expect(validateFlavorFloor(flavor, image, "snapshot-image").ok).toBe(true);
    expect(validateFlavorFloor(flavor, image, "snapshot-image", 1).ok).toBe(true);
  });

  // RAM is still gated — Nova raises FlavorMemoryTooSmall on both paths.
  it("still gates RAM", () => {
    const result = validateFlavorFloor(
      { ram: 512, disk: 40 },
      { min_ram: 2048, min_disk: 0 },
      "snapshot-image",
    );
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([
      { kind: "ram", required: 2048, actual: 512 },
    ]);
  });

  it("isFlavorUndersized agrees", () => {
    expect(
      isFlavorUndersized({ ram: 4096, disk: 0 }, { min_disk: 80 }, "snapshot-image"),
    ).toBe(false);
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
 * pickDefaultFlavor — the create screen's opening default
 * ═══════════════════════════════════════════════════════════════════════════ */

describe("pickDefaultFlavor", () => {
  // The FIRST flavor is the one that cannot boot the default image, which is why
  // defaulting to it would open the screen in a state the user must repair before
  // anything can happen.
  const tiny = { id: "m1.tiny", ram: 256, disk: 0 };
  const small = { id: "m1.small", ram: 1024, disk: 20 };
  const medium = { id: "m1.medium", ram: 4096, disk: 40 };
  const list = [tiny, medium, small];

  it("skips the undersized first flavor and returns the smallest that clears min_ram", () => {
    expect(pickDefaultFlavor(list, { min_ram: 512 }, "image-new-volume")?.id).toBe(
      "m1.small",
    );
  });

  // Conservative on purpose: with no floor to fail, the API's own first flavor
  // stays the default. Returning "smallest" here would move every deployment's
  // opening default onto the tiniest machine offered.
  it("keeps the API's first flavor when it qualifies, even if it is not the smallest", () => {
    const bigFirst = [medium, small, tiny];
    expect(pickDefaultFlavor(bigFirst, { min_ram: 0, min_disk: 0 }, "image-new-volume")?.id).toBe(
      "m1.medium",
    );
  });

  it("returns the first flavor when every one qualifies and it is also the smallest", () => {
    expect(pickDefaultFlavor(list, { min_ram: 0, min_disk: 0 }, "image-new-volume")?.id).toBe(
      "m1.tiny",
    );
  });

  it("returns undefined when no flavor can run the image", () => {
    expect(pickDefaultFlavor(list, { min_ram: 999999 }, "image-new-volume")).toBeUndefined();
  });

  it("returns undefined for an empty list", () => {
    expect(pickDefaultFlavor([], { min_ram: 512 }, "image-new-volume")).toBeUndefined();
  });

  // The case this function must avoid: the `disk-volume` violation
  // compares the BOOT VOLUME SIZE — a sibling field — against min_disk, so it
  // fails for every flavor at once. Letting it in would collapse the pick back
  // to the first flavor and silently undo the fix, and would make the selection
  // jump around while the user edits the size field.
  it("ignores the boot-volume disk floor, which no flavor can satisfy or violate", () => {
    expect(
      pickDefaultFlavor(list, { min_ram: 512, min_disk: 500 }, "image-new-volume")?.id,
    ).toBe("m1.small");
  });

  it("DOES apply the flavor's own disk floor on the ephemeral boot path", () => {
    expect(
      pickDefaultFlavor(list, { min_ram: 512, min_disk: 30 }, "image-ephemeral")?.id,
    ).toBe("m1.medium");
  });

  it("breaks a RAM tie on disk, then on the caller's order", () => {
    // `a` is first but cannot clear the floor, so the tie-break decides.
    const a = { id: "a", ram: 256, disk: 40 };
    const b = { id: "b", ram: 1024, disk: 40 };
    const c = { id: "c", ram: 1024, disk: 10 };
    const d = { id: "d", ram: 1024, disk: 10 };
    expect(pickDefaultFlavor([a, b, c, d], { min_ram: 512 }, "image-new-volume")?.id).toBe("c");
  });

  it("does not mutate the caller's array", () => {
    const input = [tiny, medium, small];
    pickDefaultFlavor(input, { min_ram: 512 }, "image-new-volume");
    expect(input.map((f) => f.id)).toEqual(["m1.tiny", "m1.medium", "m1.small"]);
  });
});
