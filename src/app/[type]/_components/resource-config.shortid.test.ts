/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import { shortId } from "./resource-config";

/**
 * shortId(): the dense ID-column display helper. It is DISPLAY-ONLY:
 * the full UUID stays the copied value + cell title (see the `id` column in
 * resource-config.tsx → `<CopyCell value={r.id} display={shortId(r.id)} />`), so
 * the abbreviation must never become the value used for copy.
 */

describe("shortId — full UUID abbreviation", () => {
  it("strips dashes and takes the first 8 hex chars, UNBROKEN", () => {
    expect(shortId("a3f9c21e-1d4b-4c8a-9f2e-0b7a1c3d5e60")).toBe("a3f9c21e");
    expect(shortId("b7d29f04-2e5c-4a1b-8c3d-1f6b2a4e7d80")).toBe("b7d29f04");
    expect(shortId("9a142c60-9f3b-4c82-8d4e-8f6b5c7d1e69")).toBe("9a142c60");
  });
  it("inserts no separator of its own — the output is a prefix of the id's own first group", () => {
    const id = "9c8b7a6f-1111-4222-8333-444444444444";
    expect(shortId(id)).toBe("9c8b7a6f");
    expect(id.startsWith(shortId(id))).toBe(true);
  });
  it("preserves case from the input", () => {
    expect(shortId("A3F9C21E-1D4B-4C8A-9F2E-0B7A1C3D5E60")).toBe("A3F9C21E");
  });
  it("works on an 8-hex no-dash input", () => {
    expect(shortId("abcd1234")).toBe("abcd1234");
  });
});

describe("shortId — fallback for short / non-UUID input", () => {
  it("returns the original value when fewer than 8 hex chars remain", () => {
    expect(shortId("abc")).toBe("abc");
    expect(shortId("1234567")).toBe("1234567"); // 7 chars → fallback
  });
  it("returns the empty string unchanged", () => {
    expect(shortId("")).toBe("");
  });
  it("does not throw on a value with no hex at all", () => {
    expect(shortId("--")).toBe("--");
  });
});

describe("shortId — purity / display-only contract", () => {
  it("is pure: same input → same output, repeated calls agree", () => {
    const id = "a3f9c21e-1d4b-4c8a-9f2e-0b7a1c3d5e60";
    expect(shortId(id)).toBe(shortId(id));
  });
  it("does not mutate or return the original full UUID (copy must use the full id, not this)", () => {
    const id = "a3f9c21e-1d4b-4c8a-9f2e-0b7a1c3d5e60";
    const out = shortId(id);
    expect(out).not.toBe(id);
    expect(id).toBe("a3f9c21e-1d4b-4c8a-9f2e-0b7a1c3d5e60"); // unchanged
    expect(out.length).toBeLessThan(id.length);
  });
});
