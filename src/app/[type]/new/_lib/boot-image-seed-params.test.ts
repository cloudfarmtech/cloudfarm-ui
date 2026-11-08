/**
 * @vitest-environment node
 */
/**
 * boot-image-seed-params.test.ts — unit tests for the Launch-from-image deep-link
 * parser (`parseBootImageSeed`). PURE, no DOM. Accepts both URLSearchParams and
 * a plain record, and degrades to an empty seed rather than throwing.
 */

import { describe, it, expect } from "vitest";

import { parseBootImageSeed } from "./boot-image-seed-params";

describe("parseBootImageSeed — URLSearchParams input", () => {
  it("extracts the image id", () => {
    expect(parseBootImageSeed(new URLSearchParams("image=img-123"))).toEqual({
      imageId: "img-123",
    });
  });

  it("trims surrounding whitespace", () => {
    expect(parseBootImageSeed(new URLSearchParams("image=%20img-9%20"))).toEqual({
      imageId: "img-9",
    });
  });

  it("treats a blank param as no seed", () => {
    expect(parseBootImageSeed(new URLSearchParams("image="))).toEqual({});
    expect(parseBootImageSeed(new URLSearchParams("image=%20%20"))).toEqual({});
  });

  it("ignores an absent or unrelated query", () => {
    expect(parseBootImageSeed(new URLSearchParams(""))).toEqual({});
    expect(parseBootImageSeed(new URLSearchParams("flavor=fl-1"))).toEqual({});
  });
});

describe("parseBootImageSeed — plain record input", () => {
  it("reads the same key off a record", () => {
    expect(parseBootImageSeed({ image: "img-7" })).toEqual({ imageId: "img-7" });
    expect(parseBootImageSeed({ image: null })).toEqual({});
    expect(parseBootImageSeed({})).toEqual({});
  });
});
