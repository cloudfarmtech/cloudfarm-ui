/**
 * @vitest-environment node
 */
/**
 * image-seed-params.test.ts — unit tests for the Create-image deep-link query
 * parser (`parseImageSeedParams`) that backs the killed-state "Create
 * replacement image" recovery.
 *
 * Pure function only — no DOM, no network. Asserts the full present / absent /
 * partial / malformed matrix the contract promises: each field is validated
 * against the same enum / URL rule the create form enforces and dropped
 * INDEPENDENTLY when malformed, the parser accepts both a URLSearchParams and a
 * plain record identically, and it NEVER throws on garbage input.
 *
 * Expectations are transcribed from the documented contract, not derived from
 * the implementation.
 */

import { describe, it, expect } from "vitest";

import {
  parseImageSeedParams,
  DISK_FORMATS,
  CONTAINER_FORMATS,
  type SeedInput,
} from "./image-seed-params";

/** Build a plain-record SeedInput from a loose map (mirrors a query record). */
function rec(map: Record<string, string | null | undefined>): SeedInput {
  return map;
}

/** Build a URLSearchParams SeedInput (mirrors live `useSearchParams()`). */
function usp(pairs: Array<[string, string]>): URLSearchParams {
  return new URLSearchParams(pairs);
}

/* ===========================================================================
 * Enum exports — the single source of truth shared with the create form.
 * ========================================================================= */

describe("DISK_FORMATS / CONTAINER_FORMATS", () => {
  it("exposes the Glance disk formats the create form offers", () => {
    expect(DISK_FORMATS).toContain("qcow2");
    expect(DISK_FORMATS).toContain("raw");
    expect(DISK_FORMATS).toContain("iso");
  });

  it("exposes the Glance container formats with `bare` as the plain default", () => {
    expect(CONTAINER_FORMATS).toContain("bare");
    expect(CONTAINER_FORMATS).toContain("ovf");
    expect(CONTAINER_FORMATS).toContain("docker");
  });
});

/* ===========================================================================
 * 1. All four present & valid → all four returned.
 * ========================================================================= */

describe("parseImageSeedParams — all present & valid", () => {
  const expected = {
    name: "foo",
    diskFormat: "qcow2",
    containerFormat: "bare",
    sourceUrl: "https://x/y.qcow2",
  };

  it("returns all four fields from a plain record", () => {
    expect(
      parseImageSeedParams(
        rec({
          seed_name: "foo",
          disk_format: "qcow2",
          container_format: "bare",
          source_url: "https://x/y.qcow2",
        }),
      ),
    ).toEqual(expected);
  });

  it("returns the same four fields from a URLSearchParams (shape parity)", () => {
    expect(
      parseImageSeedParams(
        usp([
          ["seed_name", "foo"],
          ["disk_format", "qcow2"],
          ["container_format", "bare"],
          ["source_url", "https://x/y.qcow2"],
        ]),
      ),
    ).toEqual(expected);
  });
});

/* ===========================================================================
 * 2. All absent → empty object, no throw.
 * ========================================================================= */

describe("parseImageSeedParams — all absent", () => {
  it("returns an empty object for an empty record", () => {
    expect(parseImageSeedParams(rec({}))).toEqual({});
  });

  it("returns an empty object for an empty URLSearchParams", () => {
    expect(parseImageSeedParams(usp([]))).toEqual({});
  });
});

/* ===========================================================================
 * 3. Partial — only some params present → only those returned.
 * ========================================================================= */

describe("parseImageSeedParams — partial input", () => {
  it("returns only the name when only seed_name is present", () => {
    expect(parseImageSeedParams(rec({ seed_name: "alpine" }))).toEqual({ name: "alpine" });
  });

  it("returns only disk + container when source_url / name are absent", () => {
    expect(
      parseImageSeedParams(rec({ disk_format: "raw", container_format: "ovf" })),
    ).toEqual({ diskFormat: "raw", containerFormat: "ovf" });
  });

  it("returns only the sourceUrl when only source_url is present", () => {
    expect(
      parseImageSeedParams(rec({ source_url: "http://host/a.img" })),
    ).toEqual({ sourceUrl: "http://host/a.img" });
  });
});

/* ===========================================================================
 * 4. Malformed each field — individually dropped, valid siblings kept.
 * ========================================================================= */

describe("parseImageSeedParams — malformed fields dropped", () => {
  it("omits a whitespace-only seed_name", () => {
    expect(parseImageSeedParams(rec({ seed_name: "   " }))).toEqual({});
  });

  it("omits an empty-string seed_name", () => {
    expect(parseImageSeedParams(rec({ seed_name: "" }))).toEqual({});
  });

  it("omits a disk_format not in DISK_FORMATS", () => {
    expect(parseImageSeedParams(rec({ disk_format: "bogus" }))).toEqual({});
  });

  it("omits a container_format not in CONTAINER_FORMATS", () => {
    expect(parseImageSeedParams(rec({ container_format: "zzz" }))).toEqual({});
  });

  it.each(["notaurl", "ftp://x", "javascript:alert(1)", "//x/y", "   "])(
    "omits an invalid source_url (%s)",
    (bad) => {
      expect(parseImageSeedParams(rec({ source_url: bad }))).toEqual({});
    },
  );
});

/* ===========================================================================
 * 5. Independent drop — one bad field never drops the valid others.
 * ========================================================================= */

describe("parseImageSeedParams — independent field validation", () => {
  it("drops ONLY the invalid disk_format, keeps the three valid fields", () => {
    expect(
      parseImageSeedParams(
        rec({
          seed_name: "keep",
          disk_format: "bogus",
          container_format: "bare",
          source_url: "https://x/y.qcow2",
        }),
      ),
    ).toEqual({
      name: "keep",
      containerFormat: "bare",
      sourceUrl: "https://x/y.qcow2",
    });
  });

  it("drops ONLY the invalid source_url, keeps the three valid fields", () => {
    expect(
      parseImageSeedParams(
        rec({
          seed_name: "keep",
          disk_format: "qcow2",
          container_format: "bare",
          source_url: "javascript:alert(1)",
        }),
      ),
    ).toEqual({
      name: "keep",
      diskFormat: "qcow2",
      containerFormat: "bare",
    });
  });

  it("drops EVERY malformed field at once, keeping none", () => {
    expect(
      parseImageSeedParams(
        rec({
          seed_name: "   ",
          disk_format: "bogus",
          container_format: "zzz",
          source_url: "notaurl",
        }),
      ),
    ).toEqual({});
  });
});

/* ===========================================================================
 * 6. Name trimming.
 * ========================================================================= */

describe("parseImageSeedParams — name trimming", () => {
  it("trims surrounding whitespace from seed_name", () => {
    expect(parseImageSeedParams(rec({ seed_name: " foo " }))).toEqual({ name: "foo" });
  });

  it("trims a valid source_url and disk/container too", () => {
    expect(
      parseImageSeedParams(
        rec({
          disk_format: " qcow2 ",
          container_format: " bare ",
          source_url: " https://x/y.qcow2 ",
        }),
      ),
    ).toEqual({
      diskFormat: "qcow2",
      containerFormat: "bare",
      sourceUrl: "https://x/y.qcow2",
    });
  });
});

/* ===========================================================================
 * 7. Never throws on garbage — null-ish values, dup keys, extra keys.
 * ========================================================================= */

describe("parseImageSeedParams — never throws on garbage", () => {
  it("tolerates null/undefined record values (treated as absent)", () => {
    expect(
      parseImageSeedParams(
        rec({
          seed_name: null,
          disk_format: undefined,
          container_format: null,
          source_url: undefined,
        }),
      ),
    ).toEqual({});
  });

  it("ignores extra/unknown keys", () => {
    expect(
      parseImageSeedParams(
        rec({ seed_name: "foo", evil: "drop me", another: "ignored" }),
      ),
    ).toEqual({ name: "foo" });
  });

  it("uses the FIRST value for duplicate URLSearchParams keys (URLSearchParams.get semantics)", () => {
    const params = usp([
      ["seed_name", "first"],
      ["seed_name", "second"],
    ]);
    expect(parseImageSeedParams(params)).toEqual({ name: "first" });
  });

  it("does not throw on a fully empty/garbage record", () => {
    expect(() => parseImageSeedParams(rec({}))).not.toThrow();
    expect(() =>
      parseImageSeedParams(rec({ seed_name: null, disk_format: null })),
    ).not.toThrow();
  });
});
