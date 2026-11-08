/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import { readyMeta } from "./async-state";

// readyMeta is the single home for the accordion meta-count ready-gate. Every
// detail client routes its section meta-count through it so no page can
// half-suppress: the count is shown only once the owning section's read has
// settled to "ready", never as a stale or zero flash while loading or errored.
describe("readyMeta", () => {
  it("shows the value once the section is ready", () => {
    expect(readyMeta("ready", 3)).toBe("3");
    expect(readyMeta("ready", 0)).toBe("0");
  });

  it("suppresses the value (empty string) while loading or errored", () => {
    expect(readyMeta("loading", 3)).toBe("");
    expect(readyMeta("error", 3)).toBe("");
    // A valid zero is suppressed too while not ready — never a 0 flash.
    expect(readyMeta("loading", 0)).toBe("");
  });

  it("treats an undefined state as ready (primary-read sections)", () => {
    // Sections whose data rides the primary detail read have no independent
    // sub-read; their state is undefined and they always show the count.
    expect(readyMeta(undefined, 5)).toBe("5");
    expect(readyMeta(undefined, 0)).toBe("0");
  });

  it("passes string values through unchanged when ready", () => {
    // Composite metas (e.g. networks DHCP "2 · admin") gate as one unit.
    expect(readyMeta("ready", "2 · admin")).toBe("2 · admin");
    expect(readyMeta("loading", "2 · admin")).toBe("");
  });
});
