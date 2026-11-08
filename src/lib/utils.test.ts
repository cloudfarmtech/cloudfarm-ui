/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import { pluralize } from "./utils";

/* ======================================================================== *
 * count → label pluralization for the detail section subtitles
 * ("1 group" / "0 groups" / "2 ports"). Count 1 is singular; 0 and N+ plural.
 * ======================================================================== */

describe("pluralize", () => {
  it("count 1 ⇒ singular noun", () => {
    expect(pluralize(1, "group")).toBe("1 group");
    expect(pluralize(1, "port")).toBe("1 port");
    expect(pluralize(1, "event")).toBe("1 event");
  });

  it("count 0 ⇒ plural noun", () => {
    expect(pluralize(0, "group")).toBe("0 groups");
    expect(pluralize(0, "port")).toBe("0 ports");
  });

  it("count > 1 ⇒ plural noun", () => {
    expect(pluralize(2, "group")).toBe("2 groups");
    expect(pluralize(3, "port")).toBe("3 ports");
  });

  it("uses an explicit plural form for invariant words (e.g. 'attached')", () => {
    expect(pluralize(1, "attached", "attached")).toBe("1 attached");
    expect(pluralize(0, "attached", "attached")).toBe("0 attached");
    expect(pluralize(2, "attached", "attached")).toBe("2 attached");
  });
});
