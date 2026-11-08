/**
 * flavor-groups.ts — PURE flavor → category grouping for the Instance create
 * flavor Combobox.
 *
 * skyline owns this taxonomy. `GET /api/v1/setting/flavor_families` returns a
 * list of architectures, each with named categories
 * (general_purpose / compute_optimized / memory_optimized / high_clock_speed,
 * plus heterogeneous_computing GPU types). A live Nova flavor carries no
 * inherent category field — membership is derived from its `extra_specs`.
 *
 * How skyline-console groups (upstream skyline-console: stores/nova/flavor.js
 * and Flavor/actions/StepCreate/index.jsx; upstream source; not observed):
 *  - When a flavor is created via skyline it stamps `extra_specs[':category']`
 *    and `extra_specs[':architecture']` (plus the category's configured
 *    `properties` as extra_specs). The console then groups purely on the
 *    `:category` / `:architecture` specs.
 *  - The config `properties` (a list of `{ key, value }`) are the matchers that
 *    were written into those extra_specs.
 *
 * So a category matches a flavor when EITHER signal holds:
 *  1. `:category` convention — `extra_specs[':category'] === category.name`
 *     (and, when both declare one, `:architecture` agrees). This is the signal
 *     the skyline console groups on.
 *  2. property matchers — the category has ≥1 `properties` entry and EVERY
 *     `{ key, value }` equals `extra_specs[key]`.
 *
 * An EMPTY `properties` list never matches on its own (signal 2 requires ≥1
 * matcher) — so on the default cluster config (`properties: []`) with flavors
 * that carry no `:category` spec, NOTHING matches and the honest flat fallback
 * kicks in. A flavor with no `extra_specs` at all matches nothing → Other/flat.
 *
 * Fallback rules (data-honest, no empty-bucket trap):
 *  - families empty/undefined → ONE flat group "Flavors" (all flavors).
 *  - no flavor matches any category → ONE flat group "Flavors" (all flavors).
 *  - some match, some don't → matched flavors in their category groups +
 *    unmatched flavors in a trailing "Other" group.
 *
 * Side-effect-free and import-safe from Node (vitest) so the buckets can be
 * asserted without a browser, QueryClient, or backend.
 */

/** A single extra-spec matcher inside a category's `properties` list. */
export interface FlavorCategoryProperty {
  key: string;
  value: string;
}

/** One category within a flavor-family architecture. */
export interface FlavorCategory {
  name: string;
  /** Empty (the default) on a cluster that hasn't populated the matchers. */
  properties?: FlavorCategoryProperty[];
}

/** One architecture entry from the `flavor_families` skyline setting value. */
export interface FlavorFamily {
  architecture: string;
  categories: FlavorCategory[];
}

/** Minimal flavor shape the grouping needs — extra_specs may be absent. */
export interface GroupableFlavor {
  extra_specs?: Record<string, string>;
}

/** A rendered option group: a category label + the flavors that fell into it. */
export interface FlavorGroup<F> {
  label: string;
  flavors: F[];
}

/** Flat-fallback group label (families absent or nothing matched). */
const FLAT_LABEL = "Flavors";
/** Trailing bucket for flavors that matched no configured category. */
const OTHER_LABEL = "Other";

/**
 * Humanize a snake_case category name: underscores → spaces, first letter
 * capitalized, the rest left as-is.
 *   general_purpose   → "General purpose"
 *   compute_optimized → "Compute optimized"
 *   high_clock_speed  → "High clock speed"
 */
export function humanizeCategory(name: string): string {
  const s = name.replace(/_/g, " ").trim();
  if (!s) return name;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * True when the flavor belongs to `category` under `architecture`.
 *
 * Exported so the per-flavor list resolver (`flavorCategory`, below) reuses the
 * SAME matching logic the create-flow grouping (`groupFlavors`) runs on — the
 * list chip and the create combobox can never disagree about a flavor's family.
 */
export function matchesCategory(
  flavor: GroupableFlavor,
  category: FlavorCategory,
  architecture: string,
): boolean {
  const specs = flavor.extra_specs;
  // Missing extra_specs → matches nothing (drops to Other / flat fallback).
  if (!specs) return false;

  // Signal 1 — the `:category` convention skyline-console groups on.
  const archSpec = specs[":architecture"];
  const categorySignal =
    specs[":category"] === category.name &&
    (!architecture || archSpec == null || archSpec === architecture);

  // Signal 2 — config-driven property matchers (only when ≥1 is present).
  const props = category.properties ?? [];
  const propSignal =
    props.length > 0 && props.every((p) => specs[p.key] === p.value);

  return categorySignal || propSignal;
}

/**
 * Group live flavors into skyline flavor-family categories, with an honest flat
 * fallback. Pure: same inputs → same output, no I/O. Generic over the flavor
 * type so callers keep their full flavor objects (id/name/vcpus/...) in each
 * group and render option descriptions themselves.
 */
export function groupFlavors<F extends GroupableFlavor>(
  flavors: F[],
  families: FlavorFamily[] | undefined,
): FlavorGroup<F>[] {
  // No taxonomy → single flat group of everything.
  if (!families || families.length === 0) {
    return [{ label: FLAT_LABEL, flavors }];
  }

  // Category names in first-seen order; flavors merge by name across
  // architectures (x86 + arm "general_purpose" land in one "General purpose").
  const order: string[] = [];
  const buckets = new Map<string, F[]>();
  for (const fam of families) {
    for (const cat of fam.categories) {
      if (!buckets.has(cat.name)) {
        buckets.set(cat.name, []);
        order.push(cat.name);
      }
    }
  }

  const other: F[] = [];
  for (const flavor of flavors) {
    let placed = false;
    for (const fam of families) {
      for (const cat of fam.categories) {
        if (matchesCategory(flavor, cat, fam.architecture)) {
          // Seeded above for every category name, so the bucket is always there;
          // read it defensively rather than asserting, so a future seeding change
          // drops the flavor into `other` instead of throwing.
          const bucket = buckets.get(cat.name);
          if (bucket) {
            bucket.push(flavor);
            placed = true;
            break;
          }
        }
      }
      if (placed) break;
    }
    if (!placed) other.push(flavor);
  }

  // Nothing matched any configured category → honest flat fallback (one group,
  // all flavors) rather than dumping everything into a lone "Other" bucket.
  const anyMatched = order.some((name) => (buckets.get(name)?.length ?? 0) > 0);
  if (!anyMatched) {
    return [{ label: FLAT_LABEL, flavors }];
  }

  const result: FlavorGroup<F>[] = [];
  for (const name of order) {
    const arr = buckets.get(name);
    if (arr?.length) result.push({ label: humanizeCategory(name), flavors: arr });
  }
  if (other.length) result.push({ label: OTHER_LABEL, flavors: other });
  return result;
}

/* ------------------------- per-flavor category resolver ------------------- */
// The Flavors LIST renders a single Category chip per row (no grouping). The
// chip is keyed by one of FIVE fixed category ids — the same union the list cell's
// `CAT` map (flavor-cells.tsx) is keyed by. This resolver runs the SAME
// `matchesCategory` logic `groupFlavors` uses, then normalizes the matched
// skyline taxonomy name to one of those five ids. Kept here (a pure, Node-import-
// safe module) so it can be asserted without React or a browser.

/** The five category ids the list Category chip is keyed by. Mirrors the
 *  `FlavorCategory` union in flavor-cells.tsx (kept as plain strings here so this
 *  module stays free of the client cell's React/CSS imports). */
export type FlavorCategoryId =
  | "general"
  | "compute"
  | "memory"
  | "highclock"
  | "gpu";

/**
 * Normalize a skyline taxonomy category NAME to one of the five category ids.
 * The standard skyline taxonomy maps cleanly; any GPU / heterogeneous-computing
 * type collapses to `gpu`. A name outside the known set → null (the cell renders
 * "—" / Other). Never throws.
 */
function normalizeCategoryId(name: string): FlavorCategoryId | null {
  const n = name.trim().toLowerCase();
  switch (n) {
    case "general_purpose":
      return "general";
    case "compute_optimized":
      return "compute";
    case "memory_optimized":
      return "memory";
    case "high_clock_speed":
      return "highclock";
  }
  // GPU / heterogeneous compute taxonomy collapses to the single `gpu` chip.
  if (n === "heterogeneous_computing" || n.includes("gpu")) return "gpu";
  return null;
}

/**
 * Resolve ONE category id for a single flavor (the value the list cell
 * consumes), or null when no configured category matches or the matched name
 * falls outside the five category ids. Returns the FIRST matching category, in the
 * families' declared order — same precedence `groupFlavors` uses when placing a
 * flavor into a bucket. Pure: same inputs → same output, no I/O.
 */
export function flavorCategory(
  flavor: GroupableFlavor,
  families: FlavorFamily[] | undefined,
): FlavorCategoryId | null {
  if (!families || families.length === 0) return null;
  for (const fam of families) {
    for (const cat of fam.categories) {
      if (matchesCategory(flavor, cat, fam.architecture)) {
        return normalizeCategoryId(cat.name);
      }
    }
  }
  return null;
}
