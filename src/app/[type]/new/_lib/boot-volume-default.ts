/**
 * boot-volume-default.ts — PURE default for the Instance create screen's boot
 * volume size.
 *
 * Glance's `min_disk` is the smallest root disk an image can boot from, so it is
 * the only size the operator can be sure will work. `0`, `null` and `undefined`
 * all mean "no minimum" — the same predicate `flavor-floor.ts` uses — and fall
 * back to {@link DEFAULT_BOOT_VOLUME_GB}. Keeping the predicates identical means
 * the derived default never violates the disk floor it was derived from.
 */

/** Boot volume size in GB used when the image states no minimum. */
export const DEFAULT_BOOT_VOLUME_GB = 80;

/**
 * Default boot volume size in GB for an image's `min_disk`.
 *
 * @param minDisk Glance `min_disk` in GB, or null/undefined when unknown or when
 *                the boot source is not an image.
 */
export function defaultBootVolumeSizeGb(minDisk: number | null | undefined): number {
  return typeof minDisk === "number" && minDisk > 0 ? minDisk : DEFAULT_BOOT_VOLUME_GB;
}
