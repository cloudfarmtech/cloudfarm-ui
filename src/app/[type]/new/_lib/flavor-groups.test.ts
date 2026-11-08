/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import {
  groupFlavors,
  humanizeCategory,
  type FlavorFamily,
  type GroupableFlavor,
} from "./flavor-groups";

/**
 * Flavor → category grouping.
 *
 * Matching contract (from flavor-groups.ts):
 *  - families undefined/empty → single flat "Flavors" group.
 *  - A category matches a flavor when EITHER:
 *      1. `:category` extra_spec === category.name (and `:architecture` agrees
 *         when both declare one), OR
 *      2. the category has ≥1 `properties` matcher and EVERY {key,value}
 *         equals extra_specs[key].
 *  - empty `properties` never matches on its own.
 *  - missing extra_specs matches nothing.
 *  - nothing matched → honest flat "Flavors" fallback (no empty buckets).
 *  - partial match → category groups + trailing "Other".
 */

// A flavor carries id/name/etc.; grouping only reads extra_specs but keeps the
// whole object — model that with an `id` to assert identity in the buckets.
interface TestFlavor extends GroupableFlavor {
  id: string;
}

const f = (id: string, extra_specs?: Record<string, string>): TestFlavor => ({
  id,
  extra_specs,
});

// A representative families config: one architecture, three named categories.
// general_purpose carries a property matcher; the others rely on `:category`.
const families: FlavorFamily[] = [
  {
    architecture: "x86_architecture",
    categories: [
      {
        name: "general_purpose",
        properties: [{ key: "hw:cpu_policy", value: "shared" }],
      },
      { name: "compute_optimized", properties: [] },
      { name: "memory_optimized", properties: [] },
    ],
  },
];

describe("humanizeCategory", () => {
  it("humanizes the known skyline category names", () => {
    expect(humanizeCategory("general_purpose")).toBe("General purpose");
    expect(humanizeCategory("compute_optimized")).toBe("Compute optimized");
    expect(humanizeCategory("memory_optimized")).toBe("Memory optimized");
    expect(humanizeCategory("high_clock_speed")).toBe("High clock speed");
    expect(humanizeCategory("heterogeneous_computing")).toBe(
      "Heterogeneous computing",
    );
  });

  it("returns the original when there is nothing to humanize", () => {
    expect(humanizeCategory("")).toBe("");
  });
});

describe("groupFlavors — flat fallbacks", () => {
  it("families undefined → single flat 'Flavors' group with all flavors", () => {
    const flavors = [f("a"), f("b")];
    const groups = groupFlavors(flavors, undefined);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("Flavors");
    expect(groups[0].flavors).toEqual(flavors);
  });

  it("families empty → single flat 'Flavors' group with all flavors", () => {
    const flavors = [f("a"), f("b")];
    const groups = groupFlavors(flavors, []);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("Flavors");
    expect(groups[0].flavors).toEqual(flavors);
  });

  it("families present but NO flavor matches → honest flat 'Flavors' group", () => {
    // No `:category` spec, and the only category with matchers wants
    // hw:cpu_policy=shared which none of these carry.
    const flavors = [
      f("a", { "hw:cpu_policy": "dedicated" }),
      f("b", {}),
      f("c"),
    ];
    const groups = groupFlavors(flavors, families);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("Flavors");
    expect(groups[0].flavors).toEqual(flavors);
  });

  it("default cluster config (properties: []) + no :category spec → flat fallback", () => {
    const bareFamilies: FlavorFamily[] = [
      {
        architecture: "x86_architecture",
        categories: [
          { name: "general_purpose", properties: [] },
          { name: "compute_optimized", properties: [] },
        ],
      },
    ];
    const flavors = [f("a", { "hw:foo": "bar" }), f("b")];
    const groups = groupFlavors(flavors, bareFamilies);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("Flavors");
  });
});

describe("groupFlavors — property-matcher signal", () => {
  it("places a flavor whose extra_specs satisfy EVERY property matcher", () => {
    const matching = f("gp", { "hw:cpu_policy": "shared" });
    const groups = groupFlavors([matching], families);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("General purpose");
    expect(groups[0].flavors).toEqual([matching]);
  });

  it("requires ALL matchers to equal — a partial spec does not match", () => {
    const twoMatchers: FlavorFamily[] = [
      {
        architecture: "x86_architecture",
        categories: [
          {
            name: "general_purpose",
            properties: [
              { key: "hw:cpu_policy", value: "shared" },
              { key: "hw:numa_nodes", value: "1" },
            ],
          },
        ],
      },
    ];
    const partial = f("p", { "hw:cpu_policy": "shared" }); // missing numa
    const groups = groupFlavors([partial], twoMatchers);
    // Nothing fully matched → honest flat fallback.
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("Flavors");
  });
});

describe("groupFlavors — :category convention signal", () => {
  it("groups by the `:category` extra_spec the skyline console stamps", () => {
    const co = f("co", { ":category": "compute_optimized" });
    const groups = groupFlavors([co], families);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("Compute optimized");
    expect(groups[0].flavors).toEqual([co]);
  });

  it("honours `:architecture` agreement when both declare one", () => {
    const wrongArch = f("w", {
      ":category": "compute_optimized",
      ":architecture": "arm_architecture",
    });
    // category is under x86_architecture; arm flavor's :category still matches
    // because architecture only excludes when it disagrees AND is present on the
    // spec — here it disagrees, so it should NOT match.
    const groups = groupFlavors([wrongArch], families);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("Flavors"); // fell through → flat fallback
  });

  it("matches when :architecture agrees", () => {
    const rightArch = f("r", {
      ":category": "memory_optimized",
      ":architecture": "x86_architecture",
    });
    const groups = groupFlavors([rightArch], families);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("Memory optimized");
  });
});

describe("groupFlavors — partial match yields category groups + Other", () => {
  it("matched flavors land in categories, unmatched in a trailing 'Other'", () => {
    const gp = f("gp", { "hw:cpu_policy": "shared" }); // general_purpose
    const co = f("co", { ":category": "compute_optimized" }); // compute_optimized
    const orphan = f("orphan", { "hw:cpu_policy": "dedicated" }); // nothing
    const bare = f("bare"); // no extra_specs → Other

    const groups = groupFlavors([gp, co, orphan, bare], families);

    const labels = groups.map((g) => g.label);
    expect(labels).toEqual(["General purpose", "Compute optimized", "Other"]);

    expect(groups[0].flavors).toEqual([gp]);
    expect(groups[1].flavors).toEqual([co]);
    expect(groups[2].flavors).toEqual([orphan, bare]);
  });

  it("a flavor with absent extra_specs never matches → Other", () => {
    const gp = f("gp", { "hw:cpu_policy": "shared" });
    const bare = f("bare"); // undefined extra_specs
    const groups = groupFlavors([gp, bare], families);
    const other = groups.find((g) => g.label === "Other");
    expect(other).toBeDefined();
    expect(other!.flavors).toEqual([bare]);
  });

  it("a flavor with empty extra_specs never matches → Other", () => {
    const gp = f("gp", { "hw:cpu_policy": "shared" });
    const empty = f("empty", {});
    const groups = groupFlavors([gp, empty], families);
    const other = groups.find((g) => g.label === "Other");
    expect(other!.flavors).toEqual([empty]);
  });
});

describe("groupFlavors — ordering is stable/deterministic", () => {
  it("preserves first-seen category order regardless of flavor order", () => {
    const mem = f("mem", { ":category": "memory_optimized" });
    const gp = f("gp", { "hw:cpu_policy": "shared" });
    const co = f("co", { ":category": "compute_optimized" });
    // Feed in reverse category order; output still follows families order.
    const groups = groupFlavors([mem, co, gp], families);
    expect(groups.map((g) => g.label)).toEqual([
      "General purpose",
      "Compute optimized",
      "Memory optimized",
    ]);
  });

  it("merges same-named categories across architectures into one group", () => {
    const multiArch: FlavorFamily[] = [
      {
        architecture: "x86_architecture",
        categories: [{ name: "general_purpose", properties: [] }],
      },
      {
        architecture: "arm_architecture",
        categories: [{ name: "general_purpose", properties: [] }],
      },
    ];
    const x86 = f("x86", {
      ":category": "general_purpose",
      ":architecture": "x86_architecture",
    });
    const arm = f("arm", {
      ":category": "general_purpose",
      ":architecture": "arm_architecture",
    });
    const groups = groupFlavors([x86, arm], multiArch);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("General purpose");
    expect(groups[0].flavors).toEqual([x86, arm]);
  });
});
