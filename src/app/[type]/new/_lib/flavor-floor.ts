/**
 * flavor-floor.ts — PURE flavor-vs-image floor validation for the Instance
 * create screen.
 *
 * The image's `min_ram` / `min_disk` define the smallest flavor that can run it.
 * The RAM floor is unconditional; the DISK floor depends on the boot mode,
 * because a volume-backed boot does not consume the flavor's ephemeral disk:
 *
 *  | boot mode          | RAM gate            | DISK gate                          |
 *  |--------------------|---------------------|------------------------------------|
 *  | image-ephemeral    | flavor.ram ≥ min_ram| flavor.disk ≥ min_disk             |
 *  | image-new-volume   | flavor.ram ≥ min_ram| volume_size ≥ min_disk (NOT flavor)|
 *  | snapshot           | flavor.ram ≥ min_ram| volume_size ≥ min_disk (NOT flavor)|
 *  | existing-volume    | flavor.ram ≥ min_ram| (none — volume already sized)      |
 *
 * `min_ram == 0`, `min_disk == 0`, `null` or `undefined` all mean "no floor".
 *
 * Side-effect-free and Node-import-safe so it can be asserted directly.
 */

export interface FloorImage {
  /** Minimum RAM in the same unit as `flavor.ram` (Glance min_ram and Nova
   *  flavor.ram are both MB). */
  min_ram?: number | null;
  /** Minimum root-disk size in GB (Glance min_disk). */
  min_disk?: number | null;
}

export interface FloorFlavor {
  ram: number;
  disk: number;
}

/**
 * Boot mode as it affects the disk floor. The create screen's three boot-source
 * tabs map onto these via {@link bootModeFor}:
 *  - image tab (this screen always makes a boot volume) → "image-new-volume"
 *  - image tab, when the chosen image is a boot-from-volume INSTANCE SNAPSHOT
 *    whose own block_device_mapping defines the disks → "snapshot-image"
 *  - snapshot tab → "snapshot"
 *  - volume tab → "existing-volume"
 * "image-ephemeral" is included for completeness (ephemeral image boot, no BDM).
 */
export type BootMode =
  | "image-ephemeral"
  | "image-new-volume"
  | "snapshot-image"
  | "snapshot"
  | "existing-volume";

export type FloorViolation =
  | { kind: "ram"; required: number; actual: number }
  | { kind: "disk-flavor"; required: number; actual: number }
  | { kind: "disk-volume"; required: number; actual: number };

export interface FloorResult {
  ok: boolean;
  violations: FloorViolation[];
}

/** A positive numeric floor, or null when there is no floor (0 / null / undef). */
function floor(v: number | null | undefined): number | null {
  return typeof v === "number" && v > 0 ? v : null;
}

/** Map the create screen's boot source to a {@link BootMode}. */
export function bootModeFor(
  source: "image" | "volume" | "snapshot" | "snapshot-image",
  opts?: { ephemeralImage?: boolean },
): BootMode {
  if (source === "volume") return "existing-volume";
  if (source === "snapshot") return "snapshot";
  if (source === "snapshot-image") return "snapshot-image";
  return opts?.ephemeralImage ? "image-ephemeral" : "image-new-volume";
}

/** Does this boot mode create a new volume sized by `volume_size`? */
function createsNewVolume(mode: BootMode): boolean {
  return mode === "image-new-volume" || mode === "snapshot";
}

/**
 * Validate one flavor against an image's floor for a given boot mode.
 *
 * @param flavor      Candidate flavor (ram in the same unit as image.min_ram).
 * @param image       Image floor (`min_ram` / `min_disk`); null-safe.
 * @param bootSource  Boot mode (see {@link BootMode}).
 * @param volumeSize  New boot-volume size in GB — required to evaluate the disk
 *                    floor for volume-creating boot modes; ignored otherwise.
 */
export function validateFlavorFloor(
  flavor: FloorFlavor,
  image: FloorImage | null | undefined,
  bootSource: BootMode,
  volumeSize?: number | null,
): FloorResult {
  const violations: FloorViolation[] = [];
  const minRam = floor(image?.min_ram);
  const minDisk = floor(image?.min_disk);

  // RAM gate — unconditional.
  if (minRam != null && flavor.ram < minRam) {
    violations.push({ kind: "ram", required: minRam, actual: flavor.ram });
  }

  // DISK gate — depends on boot mode.
  if (minDisk != null) {
    if (bootSource === "image-ephemeral") {
      // Ephemeral boot uses the flavor's root disk; a disk:0 flavor cannot hold
      // the image.
      if (flavor.disk < minDisk) {
        violations.push({ kind: "disk-flavor", required: minDisk, actual: flavor.disk });
      }
    } else if (createsNewVolume(bootSource)) {
      // Volume-backed: the flavor disk is irrelevant (disk:0 is fine); the new
      // boot volume must clear the floor instead.
      const size = volumeSize ?? 0;
      if (size < minDisk) {
        violations.push({ kind: "disk-volume", required: minDisk, actual: size });
      }
    }
    // "existing-volume": no disk floor — the chosen volume is already sized.
    //
    // "snapshot-image": no disk floor either, and for two reasons that both
    // matter. Nova's `_validate_flavor_image_nostatus` takes its volume branch
    // when the root device is a volume and SKIPS the flavor disk check outright
    // ("Target disk is a volume"), so a root_gb 0 flavor is legitimate here.
    // And the image's own `min_disk` is meaningless on this path: a
    // boot-from-volume snapshot inherits it from thin volume image metadata and
    // it is ~0, while the real floor is each backing snapshot's own size, which
    // Nova reads from the image-defined bdm. Applying either check would reject
    // valid launches on a number that says nothing. RAM is still gated above —
    // Nova enforces `min_ram` on both paths (`FlavorMemoryTooSmall`).
  }

  return { ok: violations.length === 0, violations };
}

/** Convenience boolean: is this flavor undersized for the image + boot mode? */
export function isFlavorUndersized(
  flavor: FloorFlavor,
  image: FloorImage | null | undefined,
  bootSource: BootMode,
  volumeSize?: number | null,
): boolean {
  return !validateFlavorFloor(flavor, image, bootSource, volumeSize).ok;
}

/**
 * The flavor a create screen should open on: the API's own first flavor when it
 * can run the image, otherwise the SMALLEST one that can. `undefined` when no
 * flavor can run it, and when the list is empty.
 *
 * Why it exists: defaulting to `flavors[0]` unconditionally can open the
 * Instance create screen on a flavor too small for the default image (say a
 * 256 MiB flavor against an image needing 512 MiB), so the screen OPENS in a
 * state the user must repair before anything can happen, over a pairing the
 * product chose for them. The pick is the smallest flavor that satisfies the
 * image floor instead.
 *
 * The first flavor is preferred when it qualifies, deliberately: with no image
 * floor at all, "smallest" would silently move every screen's default onto the
 * tiniest machine the cloud offers. This replaces the default only when it
 * cannot work.
 *
 * ONLY the flavor's own properties decide whether it qualifies.
 * `validateFlavorFloor`'s `disk-volume` violation compares the BOOT VOLUME SIZE
 * — a sibling field — to `min_disk`, and is filtered out here for two reasons:
 * no flavor can fix it (every candidate would fail together, the pick would
 * collapse back to the first flavor, and the fix would silently evaporate), and
 * it would make the selected flavor jump around while the user edits the size
 * field. That gate still blocks the submit through `validateCreate` — it just
 * does not get to choose a flavor.
 *
 * "Smallest" is RAM first, then disk — the two axes an image floor is expressed
 * in. Ties keep the caller's order (Nova's own list order), so a deployment
 * offering two identically-shaped flavors gets the first one the API returned.
 */
export function pickDefaultFlavor<T extends FloorFlavor>(
  flavors: readonly T[],
  image: FloorImage | null | undefined,
  bootSource: BootMode,
): T | undefined {
  const qualifies = (f: T) =>
    validateFlavorFloor(f, image, bootSource).violations.every((v) => v.kind === "disk-volume");
  const first = flavors[0];
  if (first && qualifies(first)) return first;
  return flavors.filter(qualifies).sort((a, b) => a.ram - b.ram || a.disk - b.disk)[0];
}
