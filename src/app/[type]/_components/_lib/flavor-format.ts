/**
 * flavor-format.ts — pure, Node-import-safe formatting / filter / sort helpers
 * for the read-only Flavors list. `flavor-cells.tsx` (ramGiB / fmtInt),
 * `ViewFlavorDialog.tsx` (specSort) and `FlavorListView.tsx` (defaultFlavorSort /
 * canLaunchFlavor) import them, and unit tests assert them without React, a
 * CSS-module loader or a browser.
 *
 * No React / no CSS / no I/O. `FlavorRow` is a type-only import (erased at
 * runtime) so this module stays free of the client cell's React/CSS deps.
 */

import type { FlavorRow } from "../flavor-config";

/* ------------------------------- value helpers ---------------------------- */

/**
 * Render RAM MiB as GiB: `mib / 1024`, an integer when whole (e.g. 2048 → "2
 * GiB") else ONE decimal (e.g. 512 → "0.5 GiB"). Suffix " GiB" always appended.
 */
export function ramGiB(mib: number): string {
  const g = mib / 1024;
  return (Number.isInteger(g) ? String(g) : g.toFixed(1)) + " GiB";
}

/** Thousands-separated integer (Swap MiB): 2048 → "2,048". */
export function fmtInt(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/* ------------------------------- spec ordering ---------------------------- */

/**
 * Order extra_specs keys: by namespace prefix (substring before the first ':')
 * A-Z, then full key A-Z. A bare key with no colon uses the whole key as its
 * namespace. Deterministic and stable.
 */
export function specSort(a: string, b: string): number {
  const an = a.indexOf(":") >= 0 ? a.slice(0, a.indexOf(":")) : a;
  const bn = b.indexOf(":") >= 0 ? b.slice(0, b.indexOf(":")) : b;
  if (an !== bn) return an.localeCompare(bn);
  return a.localeCompare(b);
}

/* -------------------------------- spec labels ----------------------------- */

/**
 * An extra_specs key read as a field label: the namespace is dropped and the
 * underscores become spaces, so `hw:cpu_policy` reads `cpu policy` and
 * `:architecture` reads `architecture` (the dialog's own row-label treatment
 * supplies the casing). A key with no tail after its namespace keeps the whole
 * key, so nothing can reduce to an empty label.
 *
 * Only the FIRST colon separates the namespace — the same definition `specSort`
 * orders by. A `capabilities:` key addresses a nested host-state field and can
 * be arbitrarily deep (`capabilities:cpu_info:maxphysaddr:bits`); every segment
 * after the namespace is load-bearing and is kept.
 */
export function specKeyLabel(key: string): string {
  const i = key.indexOf(":");
  const tail = (i >= 0 ? key.slice(i + 1) : key).trim();
  return (tail || key).replace(/_/g, " ").trim();
}

/**
 * Labels for one flavor's whole spec dict, keyed by the original key.
 *
 * Dropping the namespace can make two keys read alike — `hw:numa_nodes` and
 * `quota:numa_nodes` both reduce to `numa nodes`. When that happens the
 * namespace comes back, for the colliding keys only, so a reader is never shown
 * two rows with one name. The full key still rides along as each row's title.
 */
export function specKeyLabels(keys: string[]): Record<string, string> {
  const counts = new Map<string, number>();
  for (const k of keys) {
    const short = specKeyLabel(k);
    counts.set(short, (counts.get(short) ?? 0) + 1);
  }
  const out: Record<string, string> = {};
  for (const k of keys) {
    const short = specKeyLabel(k);
    out[k] = (counts.get(short) ?? 0) > 1 ? k.replace(/[:_]+/g, " ").trim() : short;
  }
  return out;
}

/* --------------------------------- filtering ------------------------------ */

/**
 * Per-facet match for the FilterBar: Name is free-text (case-insensitive
 * substring); Category is exact id equality; Access maps isPublic →
 * "public"/"private" and compares exactly. Unknown field → no match.
 */
export function matchFlavorField(
  r: Pick<FlavorRow, "name" | "category" | "isPublic">,
  field: string,
  value: string,
): boolean {
  if (field === "name") return r.name.toLowerCase().includes(value.toLowerCase());
  if (field === "category") return r.category === value;
  if (field === "access") return (r.isPublic ? "public" : "private") === value;
  return false;
}

/* --------------------------------- sorting -------------------------------- */

/**
 * Default list comparator when no user sort is active: primary vCPUs asc,
 * tiebreak RAM asc. Array#sort is stable, so equal (vcpus, ram) pairs keep their
 * incoming order.
 */
export function defaultFlavorSort(
  a: Pick<FlavorRow, "vcpus" | "ram">,
  b: Pick<FlavorRow, "vcpus" | "ram">,
): number {
  return a.vcpus - b.vcpus || a.ram - b.ram;
}

/* ----------------------------- launch predicate --------------------------- */

/**
 * Whether a flavor can launch a new instance: disabled flavors
 * (`OS-FLV-DISABLED:disabled === true`, surfaced as `disabled`) suppress Launch
 * (kebab item disabled, View-footer Launch hidden). Non-disabled → launchable.
 */
export function canLaunchFlavor(flavor: Pick<FlavorRow, "disabled">): boolean {
  return !flavor.disabled;
}
