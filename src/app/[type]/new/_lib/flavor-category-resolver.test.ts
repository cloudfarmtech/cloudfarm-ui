/**
 * @vitest-environment node
 */
/**
 * flavor-category-resolver.test.ts — unit tests for the PER-FLAVOR category
 * resolver the Flavors LIST chip consumes:
 *
 *  - matchesCategory  shared matcher (`:category` signal OR property matchers)
 *  - flavorCategory   resolves ONE category id (general/compute/memory/highclock/
 *                     gpu) or null, normalizing the skyline taxonomy name
 *
 * The skyline-name → category-id normalization and the null fallbacks are
 * transcribed from the documented contract in flavor-groups.ts, NOT derived from
 * the implementation. groupFlavors itself is covered in flavor-groups.test.ts.
 */

import { describe, it, expect } from "vitest";

import {
  flavorCategory,
  matchesCategory,
  type FlavorCategory,
  type FlavorCategoryId,
  type FlavorFamily,
  type GroupableFlavor,
} from "./flavor-groups";

const f = (extra_specs?: Record<string, string>): GroupableFlavor => ({ extra_specs });

/* ------------------------------- matchesCategory -------------------------- */

describe("matchesCategory — shared matcher", () => {
  const cat: FlavorCategory = {
    name: "general_purpose",
    properties: [{ key: "hw:cpu_policy", value: "shared" }],
  };

  it(":category signal matches (architecture absent on spec → agrees)", () => {
    expect(matchesCategory(f({ ":category": "general_purpose" }), cat, "x86")).toBe(true);
  });

  it("property-matcher signal matches when EVERY {key,value} equals", () => {
    expect(matchesCategory(f({ "hw:cpu_policy": "shared" }), cat, "x86")).toBe(true);
  });

  it("missing extra_specs → no match", () => {
    expect(matchesCategory(f(undefined), cat, "x86")).toBe(false);
  });

  it("empty properties never match on their own", () => {
    const bare: FlavorCategory = { name: "compute_optimized", properties: [] };
    expect(matchesCategory(f({ "hw:cpu_policy": "shared" }), bare, "x86")).toBe(false);
  });

  it(":architecture disagreement on the spec blocks the :category signal", () => {
    const wrongArch = f({ ":category": "general_purpose", ":architecture": "arm" });
    expect(matchesCategory(wrongArch, cat, "x86")).toBe(false);
  });
});

/* ------------------------- flavorCategory — normalization ----------------- */

// One family carrying every standard category + a GPU/heterogeneous type, each
// keyed by the `:category` convention so a flavor maps deterministically.
const families: FlavorFamily[] = [
  {
    architecture: "x86_architecture",
    categories: [
      { name: "general_purpose", properties: [] },
      { name: "compute_optimized", properties: [] },
      { name: "memory_optimized", properties: [] },
      { name: "high_clock_speed", properties: [] },
      { name: "heterogeneous_computing", properties: [] },
    ],
  },
];

const byCategory = (name: string) => f({ ":category": name });

describe("flavorCategory — skyline name → category id", () => {
  it.each<[string, FlavorCategoryId | null]>([
    ["general_purpose", "general"],
    ["compute_optimized", "compute"],
    ["memory_optimized", "memory"],
    ["high_clock_speed", "highclock"],
    ["heterogeneous_computing", "gpu"],
  ])("normalizes %s → %s", (name, expected) => {
    expect(flavorCategory(byCategory(name), families)).toBe(expected);
  });

  it("collapses any GPU-named taxonomy to `gpu`", () => {
    const gpuFamilies: FlavorFamily[] = [
      {
        architecture: "x86_architecture",
        categories: [{ name: "gpu_compute", properties: [] }],
      },
    ];
    expect(flavorCategory(f({ ":category": "gpu_compute" }), gpuFamilies)).toBe("gpu");
  });
});

describe("flavorCategory — null fallbacks", () => {
  it("no matching family → null (cell renders Other / em-dash)", () => {
    expect(flavorCategory(f({ "hw:cpu_policy": "dedicated" }), families)).toBeNull();
  });

  it("flavor with no extra_specs → null", () => {
    expect(flavorCategory(f(undefined), families)).toBeNull();
  });

  it("a matched category name OUTSIDE the five category ids → null", () => {
    const exotic: FlavorFamily[] = [
      {
        architecture: "x86_architecture",
        categories: [{ name: "storage_optimized", properties: [] }],
      },
    ];
    // It MATCHES (so it is not the no-match path) but the name normalizes to null.
    expect(matchesCategory(f({ ":category": "storage_optimized" }), exotic[0].categories[0], "x86_architecture")).toBe(true);
    expect(flavorCategory(f({ ":category": "storage_optimized" }), exotic)).toBeNull();
  });

  it("families undefined → null for every flavor (taxonomy absent)", () => {
    expect(flavorCategory(byCategory("general_purpose"), undefined)).toBeNull();
  });

  it("families empty → null for every flavor (taxonomy absent)", () => {
    expect(flavorCategory(byCategory("general_purpose"), [])).toBeNull();
  });
});
