/**
 * @vitest-environment node
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatDate, formatDateTime, shortId } from "./format";

// Cinder (and Nova) return `created_at`/`updated_at` as NAIVE
// ISO-8601 — no trailing `Z` / offset — while Neutron timestamps carry `Z`.
// `new Date(naive)` parses a naive string as browser-LOCAL time, so the raw
// UTC digits get displayed unconverted (e.g. a 10:10 CEST volume shows
// "08:10"), while a `Z`-suffixed sibling resource correctly converts and
// shows "10:10". These tests pin the process timezone to a fixed non-UTC
// zone so the assertions are deterministic regardless of the host machine.
describe("naive (no-Z) OpenStack timestamps are treated as UTC", () => {
  const ORIGINAL_TZ = process.env.TZ;

  beforeAll(() => {
    process.env.TZ = "Asia/Tokyo"; // UTC+9, fixed, no DST — deterministic
  });

  afterAll(() => {
    process.env.TZ = ORIGINAL_TZ;
  });

  it("formatDateTime renders a naive timestamp identically to its Z-suffixed equivalent", () => {
    const naive = "2026-07-22T08:10:00.000000";
    const withZ = "2026-07-22T08:10:00.000000Z";
    expect(formatDateTime(naive)).toBe(formatDateTime(withZ));
  });

  // Uses a time near midnight UTC so the +9h Tokyo shift crosses the date
  // boundary — otherwise a date-only formatter can't distinguish the bug.
  it("formatDate renders a naive timestamp identically to its Z-suffixed equivalent", () => {
    const naive = "2026-07-22T23:10:00.000000";
    const withZ = "2026-07-22T23:10:00.000000Z";
    expect(formatDate(naive)).toBe(formatDate(withZ));
  });

  it("still converts a Z-suffixed timestamp to local time", () => {
    // 2026-07-22T08:10:00Z in Asia/Tokyo (UTC+9) is 17:10 local.
    expect(formatDateTime("2026-07-22T08:10:00Z")).toBe("22 Jul 2026, 17:10");
  });

  it("still converts an already-offset timestamp as-is", () => {
    // An explicit +02:00 offset must not be re-interpreted as UTC.
    // 2026-07-22T08:10:00+02:00 is 06:10 UTC, i.e. 15:10 in Asia/Tokyo.
    expect(formatDateTime("2026-07-22T08:10:00+02:00")).toBe("22 Jul 2026, 15:10");
  });

  it("does not force a bare date-only string (no time component) into a UTC datetime", () => {
    // "YYYY-MM-DD" with no `T` is already spec-defined as UTC midnight — it
    // must be left untouched, not have `Z` appended (that would produce a
    // non-standard "YYYY-MM-DDZ" string with unspecified parsing behaviour).
    expect(formatDate("2026-07-22")).toBe(formatDate("2026-07-22T00:00:00Z"));
  });
});

describe("formatDate", () => {
  it("renders a valid ISO date in en-GB 2-digit form", () => {
    expect(formatDate("2026-06-05T12:00:00Z")).toMatch(/^\d{2} [A-Z][a-z]{2} \d{4}$/);
  });
  it("falls back to an em dash by default", () => {
    expect(formatDate(null)).toBe("—");
    expect(formatDate(undefined)).toBe("—");
    expect(formatDate("not-a-date")).toBe("—");
  });
  it("honours a custom empty fallback", () => {
    expect(formatDate(null, "")).toBe("");
    expect(formatDate("bogus", "")).toBe("");
  });
});

describe("formatDateTime", () => {
  it("renders date + time in en-GB form", () => {
    expect(formatDateTime("2026-06-05T12:34:00Z")).toMatch(/^\d{2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}$/);
  });
  it("falls back on bad input", () => {
    expect(formatDateTime(null)).toBe("—");
    expect(formatDateTime("bogus", "")).toBe("");
  });
});

describe("shortId", () => {
  it("takes the first 8 hex chars, unbroken — it inserts no separator of its own", () => {
    expect(shortId("a3f9c21e-1234-5678-9abc-def012345678")).toBe("a3f9c21e");
  });
  it("returns short input unchanged", () => {
    expect(shortId("abc")).toBe("abc");
  });
});
