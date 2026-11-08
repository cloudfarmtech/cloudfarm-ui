/**
 * boot-image-seed-params.ts — pure parser for the Launch-from-image deep link.
 *
 * The Instance Snapshots surface's "Launch instance" action navigates to
 * /servers/new?image=<glance image id>. An instance snapshot IS a Glance image:
 * Nova reads the image's own `block_device_mapping` at boot, so a
 * boot-from-volume snapshot launches through the SAME image boot source as an
 * ordinary one — it needs no snapshot-specific create path, only the image
 * preselected.
 *
 * This module is the landing half: it reads the param back out so the create
 * flow can PRESELECT the matching image once the live image list has loaded.
 * It only extracts and trims the raw id — existence (the id actually matching a
 * present, bootable image) is enforced at the call site against the live list,
 * so a stale / unknown id is silently ignored there.
 *
 * Side-effect-free and Node-import-safe (no React, no browser globals). Mirrors
 * the `parseFlavorSeed` precedent in flavor-seed-params.ts exactly.
 */

/** A validated seed for the create form. `imageId` is present only when a
 *  non-empty `image` param was supplied. */
export interface BootImageSeed {
  imageId?: string;
}

/** Accept either a URLSearchParams (the live `useSearchParams()` value) or a
 *  plain record (convenient for unit tests). */
export type BootImageSeedInput =
  | URLSearchParams
  | { get(key: string): string | null }
  | Record<string, string | null | undefined>;

function read(input: BootImageSeedInput, key: string): string | null {
  if (typeof (input as { get?: unknown }).get === "function") {
    return (input as { get(key: string): string | null }).get(key);
  }
  const value = (input as Record<string, string | null | undefined>)[key];
  return value == null ? null : value;
}

/**
 * Parse the deep-link query into a boot-image seed. An absent / blank `image`
 * param degrades to an empty seed; this never throws. The returned id is NOT
 * validated against any image list here.
 */
export function parseBootImageSeed(input: BootImageSeedInput): BootImageSeed {
  const id = read(input, "image")?.trim();
  return id ? { imageId: id } : {};
}
