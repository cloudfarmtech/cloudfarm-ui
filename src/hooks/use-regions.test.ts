/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import { toRegionOptions, type RegionOption } from "./use-regions";

/**
 * Pure data-transform tests for the regions `select` mapper.
 *
 * `toRegionOptions` is exactly the `select` transform used by `useRegions`
 * (use-regions.ts: `select: toRegionOptions`), so testing it directly exercises
 * the same projection the hook applies to skyline's bare `List[str]` — no
 * network, no QueryClient, fully deterministic and offline.
 *
 * Contract: skyline returns arbitrary region strings that are sent VERBATIM to
 * `/login` (auth.ts `Credentials.region`). The mapper must therefore preserve
 * each raw string untouched as `value`, with `label === value` (no invented
 * display names), and keep input order so the first item drives the login
 * default.
 */

describe("toRegionOptions — happy path", () => {
  it("maps a single region to a {value,label} option (label === raw value)", () => {
    expect(toRegionOptions(["staging"])).toEqual<RegionOption[]>([
      { value: "staging", label: "staging" },
    ]);
  });

  it("maps multiple regions preserving input order", () => {
    expect(toRegionOptions(["fra1", "ams1", "sgp1"])).toEqual<RegionOption[]>([
      { value: "fra1", label: "fra1" },
      { value: "ams1", label: "ams1" },
      { value: "sgp1", label: "sgp1" },
    ]);
  });
});

describe("toRegionOptions — empty / edge", () => {
  it("maps an empty list to [] (drives the login empty state)", () => {
    expect(toRegionOptions([])).toEqual([]);
  });

  it("does not mutate the input array", () => {
    const input = ["fra1", "ams1"];
    const copy = [...input];
    toRegionOptions(input);
    expect(input).toEqual(copy);
  });
});

describe("toRegionOptions — raw value preserved verbatim", () => {
  it("preserves casing, whitespace and punctuation so /login gets the exact string", () => {
    const raw = ["RegionOne", "us-east-1", "eu_central 2", "  pad  "];
    const out = toRegionOptions(raw);

    // value and label are byte-for-byte identical to the backend string.
    out.forEach((option, i) => {
      expect(option.value).toBe(raw[i]);
      expect(option.label).toBe(raw[i]);
    });
  });

  it("keeps an empty-string region as an empty-string option (no coercion)", () => {
    expect(toRegionOptions([""])).toEqual([{ value: "", label: "" }]);
  });
});
