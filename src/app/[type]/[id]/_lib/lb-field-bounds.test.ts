/**
 * @vitest-environment node
 */
/**
 * Each expectation below names a value Octavia accepts or rejects — the
 * boundaries are quoted from its own fault strings (see lb-field-bounds.ts),
 * not inferred.
 */

import { describe, it, expect } from "vitest";

import {
  isValidExpectedCodes,
  isValidMaxRetries,
  isValidPort,
  isValidUrlPath,
  isValidWeight,
} from "./lb-field-bounds";

describe("isValidPort", () => {
  it("accepts the full legal range", () => {
    expect(isValidPort(1)).toBe(true);
    expect(isValidPort(80)).toBe(true);
    expect(isValidPort(18080)).toBe(true);
    expect(isValidPort(65535)).toBe(true);
  });

  it("rejects 0 and negatives", () => {
    expect(isValidPort(0)).toBe(false);
    expect(isValidPort(-1)).toBe(false);
  });

  it("rejects above 65535, which Octavia answers with a 400", () => {
    expect(isValidPort(65536)).toBe(false);
    expect(isValidPort(70000)).toBe(false);
  });

  it("rejects non-integers and NaN", () => {
    expect(isValidPort(80.5)).toBe(false);
    expect(isValidPort(Number.NaN)).toBe(false);
  });
});

describe("isValidWeight", () => {
  it("accepts 0 — Octavia's way of draining a member without removing it", () => {
    expect(isValidWeight(0)).toBe(true);
  });

  it("accepts the rest of the range up to 256", () => {
    expect(isValidWeight(1)).toBe(true);
    expect(isValidWeight(10)).toBe(true);
    expect(isValidWeight(256)).toBe(true);
  });

  it("rejects 257 and negatives", () => {
    expect(isValidWeight(257)).toBe(false);
    expect(isValidWeight(-5)).toBe(false);
  });

  it("rejects NaN, which an emptied number input produces", () => {
    expect(isValidWeight(Number.NaN)).toBe(false);
  });
});

describe("isValidMaxRetries", () => {
  it("accepts 1 through 10", () => {
    expect(isValidMaxRetries(1)).toBe(true);
    expect(isValidMaxRetries(3)).toBe(true);
    expect(isValidMaxRetries(10)).toBe(true);
  });

  it("rejects 0 and 11", () => {
    expect(isValidMaxRetries(0)).toBe(false);
    expect(isValidMaxRetries(11)).toBe(false);
  });
});

describe("isValidExpectedCodes", () => {
  it("accepts a single code, a list, and a range", () => {
    expect(isValidExpectedCodes("200")).toBe(true);
    expect(isValidExpectedCodes("200,204")).toBe(true);
    expect(isValidExpectedCodes("200, 204")).toBe(true);
    expect(isValidExpectedCodes("200-299")).toBe(true);
  });

  it("rejects free text and malformed codes", () => {
    expect(isValidExpectedCodes("abc")).toBe(false);
    expect(isValidExpectedCodes("20")).toBe(false);
    expect(isValidExpectedCodes("")).toBe(false);
    expect(isValidExpectedCodes("200-")).toBe(false);
  });
});

describe("isValidUrlPath", () => {
  it("accepts paths rooted at /", () => {
    expect(isValidUrlPath("/")).toBe(true);
    expect(isValidUrlPath("/health")).toBe(true);
    expect(isValidUrlPath("/healthz?ready=1")).toBe(true);
  });

  it("rejects a bare segment, which Octavia refuses", () => {
    expect(isValidUrlPath("health")).toBe(false);
  });

  it("rejects a path with whitespace in it", () => {
    expect(isValidUrlPath("/two words")).toBe(false);
  });
});
