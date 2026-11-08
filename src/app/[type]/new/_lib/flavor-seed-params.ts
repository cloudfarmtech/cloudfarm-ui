/**
 * flavor-seed-params.ts — pure parser for the Launch deep-link query.
 *
 * The Flavors list "Launch instance with this flavor" row action navigates to
 * /servers/new?flavor=<id>. This module is the landing half: it reads that param
 * back out so the create flow can PRESELECT the matching flavor once the live
 * flavor list has loaded. It only extracts and trims the raw id — existence (the
 * id actually matching a present, launchable flavor) is enforced at the call
 * site against the live list, so a stale / unknown id is silently ignored there.
 *
 * Side-effect-free and Node-import-safe (no React, no browser globals) so unit
 * tests can assert present / absent / malformed inputs without a DOM. Mirrors
 * `parseImageSeedParams` in image-seed-params.ts.
 */

/** A validated, presentation-ready seed for the create form. `flavorId` is
 *  present only when a non-empty `flavor` param was supplied. */
export interface FlavorSeed {
  flavorId?: string;
}

/** Accept either a URLSearchParams (the live `useSearchParams()` value) or a
 *  plain record (convenient for unit tests). */
export type FlavorSeedInput =
  | URLSearchParams
  | { get(key: string): string | null }
  | Record<string, string | null | undefined>;

function read(input: FlavorSeedInput, key: string): string | null {
  if (typeof (input as { get?: unknown }).get === "function") {
    return (input as { get(key: string): string | null }).get(key);
  }
  const value = (input as Record<string, string | null | undefined>)[key];
  return value == null ? null : value;
}

/**
 * Parse the deep-link query into a flavor seed. An absent / blank `flavor` param
 * degrades to an empty seed; this never throws. The returned id is NOT validated
 * against any flavor list here — the create client only applies it when it
 * matches a present flavor.
 */
export function parseFlavorSeed(input: FlavorSeedInput): FlavorSeed {
  const id = read(input, "flavor")?.trim();
  return id ? { flavorId: id } : {};
}
