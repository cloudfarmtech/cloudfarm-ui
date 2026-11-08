/**
 * @vitest-environment node
 */
/**
 * flavor-seed-params.test.ts — unit tests for the create-flow preselect
 * parser (`parseFlavorSeed`). PURE, no DOM. Accepts both URLSearchParams and a
 * plain record; trims; present → { flavorId }; blank/whitespace → omitted;
 * absent → {}; never throws.
 */

import { describe, it, expect } from "vitest";

import { parseFlavorSeed } from "./flavor-seed-params";

describe("parseFlavorSeed — URLSearchParams input", () => {
  it("present id → { flavorId }", () => {
    expect(parseFlavorSeed(new URLSearchParams("flavor=fl-123"))).toEqual({ flavorId: "fl-123" });
  });

  it("trims surrounding whitespace from the id", () => {
    expect(parseFlavorSeed(new URLSearchParams("flavor=%20fl-9%20"))).toEqual({ flavorId: "fl-9" });
  });

  it("blank value → omitted ({})", () => {
    expect(parseFlavorSeed(new URLSearchParams("flavor="))).toEqual({});
  });

  it("whitespace-only value → omitted ({})", () => {
    expect(parseFlavorSeed(new URLSearchParams("flavor=%20%20"))).toEqual({});
  });

  it("absent param → {}", () => {
    expect(parseFlavorSeed(new URLSearchParams(""))).toEqual({});
    expect(parseFlavorSeed(new URLSearchParams("other=x"))).toEqual({});
  });
});

describe("parseFlavorSeed — plain record input", () => {
  it("present id → { flavorId }", () => {
    expect(parseFlavorSeed({ flavor: "fl-abc" })).toEqual({ flavorId: "fl-abc" });
  });

  it("trims, and whitespace-only → {}", () => {
    expect(parseFlavorSeed({ flavor: "  fl-x  " })).toEqual({ flavorId: "fl-x" });
    expect(parseFlavorSeed({ flavor: "   " })).toEqual({});
  });

  it("null / undefined / absent → {}", () => {
    expect(parseFlavorSeed({ flavor: null })).toEqual({});
    expect(parseFlavorSeed({ flavor: undefined })).toEqual({});
    expect(parseFlavorSeed({})).toEqual({});
  });

  it("never throws on odd input shapes", () => {
    expect(() => parseFlavorSeed({})).not.toThrow();
    expect(() => parseFlavorSeed(new URLSearchParams())).not.toThrow();
  });
});
