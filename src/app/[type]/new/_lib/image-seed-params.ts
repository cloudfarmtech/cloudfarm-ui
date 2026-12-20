/**
 * image-seed-params.ts — pure parser for the Create-image deep-link query.
 *
 * The killed-state recovery on the image detail screen ("Create replacement image")
 * navigates to /images/new?seed_name=…&disk_format=…&container_format=…&
 * source_url=… with the failed image's recoverable fields. This module is the
 * landing half: it reads those params back out, validating each against the same
 * enums / URL rule the create form enforces, and dropping anything malformed.
 *
 * Side-effect-free and Node-import-safe (no React, no browser globals) so unit
 * tests can assert present / absent / partial / malformed inputs without a DOM.
 * The enums live here as the single source of truth and are imported by
 * ImagesCreateClient, so the form and the parser never drift.
 */

import { isValidSourceUrl } from "./image-create-validate";

/** Glance disk formats (immutable post-data; offered only at create). The
 *  Disk format picker and the upload dropzone hint both list exactly these. */
export const DISK_FORMATS: readonly string[] = [
  "qcow2", "raw", "vmdk", "vdi", "vhd", "vhdx", "iso", "ploop", "ami", "ari", "aki",
];
/** Glance container formats; `bare` is the default for a plain disk image. */
export const CONTAINER_FORMATS: readonly string[] = [
  "bare", "ovf", "ova", "aki", "ari", "ami", "docker",
];

/** A validated, presentation-ready seed for the create form. Every field is
 *  optional: a field is present only when its query param parsed cleanly. */
export interface ImageSeed {
  name?: string;
  diskFormat?: string;
  containerFormat?: string;
  sourceUrl?: string;
}

/** Accept either a URLSearchParams (the live `useSearchParams()` value) or a
 *  plain record (convenient for unit tests). */
export type SeedInput =
  | URLSearchParams
  | { get(key: string): string | null }
  | Record<string, string | null | undefined>;

function read(input: SeedInput, key: string): string | null {
  if (typeof (input as { get?: unknown }).get === "function") {
    return (input as { get(key: string): string | null }).get(key);
  }
  const value = (input as Record<string, string | null | undefined>)[key];
  return value == null ? null : value;
}

/**
 * Parse the deep-link query into a validated seed. Malformed or absent params
 * degrade gracefully — the field is simply omitted; this never throws.
 */
export function parseImageSeedParams(input: SeedInput): ImageSeed {
  const seed: ImageSeed = {};

  const name = read(input, "seed_name")?.trim();
  if (name) seed.name = name;

  const diskFormat = read(input, "disk_format")?.trim();
  if (diskFormat && DISK_FORMATS.includes(diskFormat)) seed.diskFormat = diskFormat;

  const containerFormat = read(input, "container_format")?.trim();
  if (containerFormat && CONTAINER_FORMATS.includes(containerFormat)) {
    seed.containerFormat = containerFormat;
  }

  const sourceUrl = read(input, "source_url")?.trim();
  if (sourceUrl && isValidSourceUrl(sourceUrl)) seed.sourceUrl = sourceUrl;

  return seed;
}
