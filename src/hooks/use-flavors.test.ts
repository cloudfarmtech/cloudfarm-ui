/**
 * @vitest-environment node
 */
/**
 * use-flavors.test.ts — unit tests for the PURE Flavors-list row mapper
 * (no network, no React — the query / scope wiring is not covered here):
 *
 *  - toFlavorRow   raw Nova Flavor (MV >= 2.61 detail) → FlavorRow projection
 *
 * Mapping expectations are transcribed from the documented contract on
 * toFlavorRow (swap "" → 0; isPublic default true; disabled default false;
 * category via flavorCategory; extra-specs honesty: present {} stays {},
 * ABSENT → specs null + specsUnavailable), NOT derived from the implementation.
 */

import { describe, it, expect } from "vitest";

import type { Flavor } from "@/lib/openstack/nova";
import type { FlavorFamily } from "@/app/[type]/new/_lib/flavor-groups";
import { toFlavorRow } from "./use-flavors";

function mkFlavor(over: Partial<Flavor> = {}): Flavor {
  return {
    id: "fl-1",
    name: "m1.small",
    vcpus: 1,
    ram: 2048,
    disk: 20,
    ...over,
  };
}

const families: FlavorFamily[] = [
  {
    architecture: "x86_architecture",
    categories: [{ name: "memory_optimized", properties: [] }],
  },
];

describe("toFlavorRow — core projection", () => {
  it("copies id/name/vcpus/ram/disk straight through", () => {
    const r = toFlavorRow(
      mkFlavor({ id: "fl-9", name: "c1.large", vcpus: 4, ram: 8192, disk: 60 }),
      [],
    );
    expect(r).toMatchObject({ id: "fl-9", name: "c1.large", vcpus: 4, ram: 8192, disk: 60 });
  });

  it("defaults ephemeral to 0 when the extension field is absent", () => {
    expect(toFlavorRow(mkFlavor(), []).ephemeral).toBe(0);
    expect(toFlavorRow(mkFlavor({ "OS-FLV-EXT-DATA:ephemeral": 50 }), []).ephemeral).toBe(50);
  });
});

describe("toFlavorRow — swap normalization", () => {
  it('Nova "" (unset) → 0', () => {
    expect(toFlavorRow(mkFlavor({ swap: "" }), []).swap).toBe(0);
  });

  it("numeric swap passes through", () => {
    expect(toFlavorRow(mkFlavor({ swap: 2048 }), []).swap).toBe(2048);
  });

  it("numeric-string swap coerces to number", () => {
    expect(toFlavorRow(mkFlavor({ swap: "512" }), []).swap).toBe(512);
  });

  it("absent swap → 0", () => {
    expect(toFlavorRow(mkFlavor(), []).swap).toBe(0);
  });
});

describe("toFlavorRow — isPublic / disabled defaults", () => {
  it("isPublic defaults to true when the flag is absent", () => {
    expect(toFlavorRow(mkFlavor(), []).isPublic).toBe(true);
  });

  it("explicit os-flavor-access:is_public=false → Private", () => {
    expect(toFlavorRow(mkFlavor({ "os-flavor-access:is_public": false }), []).isPublic).toBe(false);
  });

  it("disabled defaults to false when the flag is absent", () => {
    expect(toFlavorRow(mkFlavor(), []).disabled).toBe(false);
  });

  it("explicit OS-FLV-DISABLED:disabled=true → disabled", () => {
    expect(toFlavorRow(mkFlavor({ "OS-FLV-DISABLED:disabled": true }), []).disabled).toBe(true);
  });
});

describe("toFlavorRow — category via flavorCategory", () => {
  it("resolves the category id when extra_specs match a family category", () => {
    const r = toFlavorRow(
      mkFlavor({ extra_specs: { ":category": "memory_optimized" } }),
      families,
    );
    expect(r.category).toBe("memory");
  });

  it("null when no family matches", () => {
    const r = toFlavorRow(mkFlavor({ extra_specs: { "hw:foo": "bar" } }), families);
    expect(r.category).toBeNull();
  });

  it("null when the taxonomy is absent (families empty)", () => {
    const r = toFlavorRow(mkFlavor({ extra_specs: { ":category": "memory_optimized" } }), []);
    expect(r.category).toBeNull();
  });
});

describe("toFlavorRow — extra-specs honesty", () => {
  it("extra_specs present and non-empty → specs set, not unavailable", () => {
    const r = toFlavorRow(mkFlavor({ extra_specs: { "hw:cpu_policy": "shared" } }), []);
    expect(r.specs).toEqual({ "hw:cpu_policy": "shared" });
    expect(r.specsUnavailable).toBeUndefined();
  });

  it("extra_specs present but EMPTY {} → specs stays {} (NOT unavailable)", () => {
    const r = toFlavorRow(mkFlavor({ extra_specs: {} }), []);
    expect(r.specs).toEqual({});
    expect(r.specsUnavailable).toBeUndefined();
  });

  it("extra_specs ABSENT → specs null + specsUnavailable true (never fabricated)", () => {
    const r = toFlavorRow(mkFlavor(), []);
    expect(r.specs).toBeNull();
    expect(r.specsUnavailable).toBe(true);
  });

  it("description passes through / defaults to null", () => {
    expect(toFlavorRow(mkFlavor({ description: "Balanced" }), []).description).toBe("Balanced");
    expect(toFlavorRow(mkFlavor(), []).description).toBeNull();
  });

  // `rxtx_factor` is a float and 0 is a legitimate value, so the projection
  // tests the TYPE, never truthiness — `?? null` on a 0 would erase it.
  it("rxtx_factor passes through, including 0; absent → null", () => {
    expect(toFlavorRow(mkFlavor({ rxtx_factor: 1.0 }), []).rxtx).toBe(1);
    expect(toFlavorRow(mkFlavor({ rxtx_factor: 2.5 }), []).rxtx).toBe(2.5);
    expect(toFlavorRow(mkFlavor({ rxtx_factor: 0 }), []).rxtx).toBe(0);
    expect(toFlavorRow(mkFlavor(), []).rxtx).toBeNull();
  });
});
