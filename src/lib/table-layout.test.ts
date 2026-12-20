import { describe, it, expect, beforeEach, vi } from "vitest";

import {
  resolveColMeta,
  resolveFlexIndex,
  resolveActionWidth,
  trackFor,
  buildAutoTemplate,
  buildPxTemplate,
  readWidths,
  writeWidths,
  resetWidths,
  storageKey,
  readRawWidths,
  writeRawWidths,
  rawColumnWidthStorage,
  versionedColumnWidthStorage,
  type ColumnLike,
} from "./table-layout";

describe("table-layout — meta resolution", () => {
  it("resolves a preset's bounds, honoring explicit overrides and legacy strong/flex", () => {
    expect(resolveColMeta({ preset: "primaryName" })).toMatchObject({ widthMode: "flex", minWidth: 140, isPrimary: true });
    expect(resolveColMeta({ preset: "numeric" })).toMatchObject({ widthMode: "hug", maxWidth: 140, align: "end" });
    // explicit maxWidth overrides the preset cap
    expect(resolveColMeta({ preset: "text", maxWidth: 320 }).maxWidth).toBe(320);
    // legacy flags still map onto the meta
    expect(resolveColMeta({ flex: true }).widthMode).toBe("flex");
    expect(resolveColMeta({ strong: true }).isPrimary).toBe(true);
    // default cap when none given
    expect(resolveColMeta({}).maxWidth).toBe(260);
  });

  it("tooltip defaults to truncate", () => {
    expect(resolveColMeta({ truncate: false }).tooltip).toBe(false);
    expect(resolveColMeta({ truncate: true }).tooltip).toBe(true);
    expect(resolveColMeta({ tooltip: false, truncate: true }).tooltip).toBe(false);
  });
});

describe("table-layout — flex index", () => {
  it("prefers explicit flex, then isPrimary/strong, then the last data column", () => {
    // explicit flex wins
    expect(resolveFlexIndex([{ preset: "id" }, { widthMode: "flex" }, { preset: "text" }])).toBe(1);
    // no flex → primary/strong
    expect(resolveFlexIndex([{ preset: "id" }, { strong: true }, { preset: "text" }])).toBe(1);
    // neither → last data column (a rule/kv table with no name column)
    expect(resolveFlexIndex([{ preset: "text" }, { preset: "text" }, { preset: "text" }])).toBe(2);
    // the trailing action column is never the flex track
    expect(resolveFlexIndex([{ preset: "text" }, { preset: "text" }, { isActions: true }])).toBe(1);
  });

  // The flex index is a name, not a sizing decision: it says which column
  // carries the row's identity, and does not pick the one track that absorbs the
  // slack. Two flex columns is therefore not an error — both take the identity
  // share — and nothing warns about it.
  it("takes the first of two flex columns without warning — both get the identity share", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cols: ColumnLike[] = [{ key: "a", widthMode: "flex" }, { key: "b", widthMode: "flex" }];
    expect(resolveFlexIndex(cols)).toBe(0);
    expect(warn).not.toHaveBeenCalled();
    // 130 = the default floor: a bare legacy `flex` flag carries no preset, so
    // it earns the identity SHARE but not the identity floor.
    expect(buildAutoTemplate(cols, 0)).toBe("minmax(130px, 1.8fr) minmax(130px, 1.8fr)");
    warn.mockRestore();
  });
});

describe("table-layout — templates", () => {
  it("resolveActionWidth: 0 → 0, 1 → 56, ≥2 → 84", () => {
    expect(resolveActionWidth(0)).toBe(0);
    expect(resolveActionWidth(1)).toBe(56);
    expect(resolveActionWidth(2)).toBe(84);
    expect(resolveActionWidth(5)).toBe(84);
  });

  // Every data track is minmax(floor, share fr). No intrinsic keyword is used —
  // `fit-content()` is invalid as a <track-breadth> inside minmax() and drops
  // the whole declaration, and `max-content` would let a long value push a
  // track past its share, which is the concentration defect the model exists to
  // remove.
  it("trackFor: every data track is minmax(floor, share fr)", () => {
    expect(trackFor(resolveColMeta({ preset: "primaryName" }))).toBe("minmax(140px, 1.8fr)");
    expect(trackFor(resolveColMeta({ preset: "status" }))).toBe("minmax(120px, 1fr)");
    expect(trackFor(resolveColMeta({ preset: "ip", minWidth: 120 }))).toBe("minmax(120px, 1.1fr)");
    expect(trackFor(resolveColMeta({ preset: "mac" }))).toBe("minmax(140px, 1fr)");
  });

  it("trackFor: a column with no preset takes the default floor and share", () => {
    expect(trackFor(resolveColMeta({ key: "legacy" }))).toBe("minmax(130px, 1.3fr)");
  });

  it("trackFor: the fixed action track is the only px track", () => {
    expect(trackFor(resolveColMeta({ preset: "actions", fixedWidth: 56 }))).toBe("56px");
  });

  it("an explicit maxWidth tightens the share, never widens it, never below half", () => {
    // k8s-detail Role / database-configurations-detail Type keep their intent.
    expect(resolveColMeta({ preset: "text", maxWidth: 130 }).share).toBe(0.7); // 1.4 * 0.5
    expect(resolveColMeta({ preset: "text", maxWidth: 195 }).share).toBe(1.05); // 1.4 * 0.75
    // Above the reference scale it must not widen.
    expect(resolveColMeta({ preset: "text", maxWidth: 520 }).share).toBe(1.4);
    // Never below half, however small the request.
    expect(resolveColMeta({ preset: "text", maxWidth: 10 }).share).toBe(0.7);
  });

  it("a preset's own maxWidth is not a tightness hint — only an explicit one is", () => {
    expect(resolveColMeta({ preset: "cidr" }).share).toBe(1.1);
  });

  it("buildAutoTemplate: shared data tracks + fixed action track, no fit-content anywhere", () => {
    const cols: ColumnLike[] = [
      { key: "name", preset: "primaryName" },
      { key: "cidr", preset: "cidr" },
      { key: "ver", preset: "ipVersion" },
    ];
    expect(buildAutoTemplate(cols, 2)).toBe(
      "minmax(140px, 1.8fr) minmax(140px, 1.1fr) minmax(96px, 0.6fr) 84px",
    );
    expect(buildAutoTemplate(cols, 0)).toBe(
      "minmax(140px, 1.8fr) minmax(140px, 1.1fr) minmax(96px, 0.6fr)",
    );
    expect(buildAutoTemplate(cols, 2)).not.toContain("fit-content");
  });

  // With fit-content() tracks, name · status · actions would render ~80/10/10
  // because those tracks take no free space. The shares divide it ~64/36.
  it("a sparse section divides its width instead of concentrating it", () => {
    const cols: ColumnLike[] = [
      { key: "name", preset: "primaryName" },
      { key: "status", preset: "status" },
    ];
    expect(buildAutoTemplate(cols, 1)).toBe("minmax(140px, 1.8fr) minmax(120px, 1fr) 56px");
  });

  it("buildPxTemplate: maps column ids → px, floored at 64, keeps the action track", () => {
    const cols: ColumnLike[] = [{ key: "a" }, { key: "b" }];
    expect(buildPxTemplate(cols, { a: 200, b: 20 }, 1)).toBe("200px 64px 56px");
  });
});

describe("table-layout — persistence (v2, keyed by column id)", () => {
  beforeEach(() => localStorage.clear());

  it("writes and reads a v2 object keyed by column id", () => {
    writeWidths("net:subnets", { name: 300, cidr: 120 });
    expect(JSON.parse(localStorage.getItem(storageKey("net:subnets"))!)).toEqual({
      version: 2,
      columns: { name: 300, cidr: 120 },
    });
    expect(readWidths("net:subnets", ["name", "cidr"])).toEqual({ name: 300, cidr: 120 });
  });

  it("returns only ids that still exist; unknown table → null", () => {
    writeWidths("t", { a: 100, gone: 90 });
    expect(readWidths("t", ["a"])).toEqual({ a: 100 });
    expect(readWidths("missing", ["a"])).toBeNull();
  });

  it("ignores widths frozen under the earlier sizing model (v1)", () => {
    localStorage.setItem(
      "subtable:secgroups:rules:v1",
      JSON.stringify({ version: 1, columns: { dir: 110, proto: 90, remote: 130 } }),
    );
    expect(readWidths("secgroups:rules", ["dir", "proto", "remote"])).toBeNull();
  });

  it("ignores a legacy positional array instead of migrating it", () => {
    localStorage.setItem("subtable:t", JSON.stringify([100, 120, 84]));
    expect(readWidths("t", ["a", "b"])).toBeNull();
  });

  it("readWidths drops non-finite column values", () => {
    localStorage.setItem(
      storageKey("t"),
      JSON.stringify({ version: 2, columns: { name: "abc", cidr: 140 } }),
    );
    expect(readWidths("t", ["name", "cidr"])).toEqual({ cidr: 140 });
  });

  it("resetWidths clears v2 plus every retired key generation", () => {
    writeWidths("t", { a: 100 });
    localStorage.setItem("subtable:t:v1", JSON.stringify({ version: 1, columns: { a: 100 } }));
    localStorage.setItem("subtable:t", JSON.stringify([100]));
    resetWidths("t");
    expect(localStorage.getItem(storageKey("t"))).toBeNull();
    expect(localStorage.getItem("subtable:t:v1")).toBeNull();
    expect(localStorage.getItem("subtable:t")).toBeNull();
  });
});

describe("table-layout — persistence (raw, unversioned — the list data-table's wire shape)", () => {
  beforeEach(() => localStorage.clear());

  it("writes and reads a bare { colKey: px } map under the caller's own key", () => {
    writeRawWidths("cf-servers-cols", { name: 300, status: 120 });
    expect(JSON.parse(localStorage.getItem("cf-servers-cols")!)).toEqual({ name: 300, status: 120 });
    expect(readRawWidths("cf-servers-cols")).toEqual({ name: 300, status: 120 });
  });

  it("a missing key reads as {}", () => {
    expect(readRawWidths("nope")).toEqual({});
  });

  it("malformed JSON reads as {}", () => {
    localStorage.setItem("k", "{not json");
    expect(readRawWidths("k")).toEqual({});
  });

  it("a non-object payload (array, string, null) reads as {}", () => {
    localStorage.setItem("arr", JSON.stringify([100, 120]));
    expect(readRawWidths("arr")).toEqual({});
    localStorage.setItem("str", JSON.stringify("hello"));
    expect(readRawWidths("str")).toEqual({});
    localStorage.setItem("null", JSON.stringify(null));
    expect(readRawWidths("null")).toEqual({});
  });

  it("drops non-numeric entries, keeps the finite numeric ones", () => {
    // JSON has no NaN/Infinity literal — `JSON.stringify` already turns those
    // into `null` before this ever reaches localStorage, so the non-numeric
    // shapes worth guarding against are the ones JSON *can* carry: a string,
    // a boolean, a nested object, and `null` itself.
    localStorage.setItem(
      "mixed",
      JSON.stringify({ good: 150, str: "150", flag: true, nested: { x: 1 }, bad: null }),
    );
    expect(readRawWidths("mixed")).toEqual({ good: 150 });
  });
});

describe("table-layout — column width storage adapters", () => {
  beforeEach(() => localStorage.clear());

  it("the raw adapter reads and writes the bare map under the caller's key; an empty store reads as null; nothing to clear", () => {
    expect(rawColumnWidthStorage.read("cf-x-cols", ["name"])).toBeNull();
    rawColumnWidthStorage.write("cf-x-cols", { name: 200 });
    expect(JSON.parse(localStorage.getItem("cf-x-cols")!)).toEqual({ name: 200 });
    expect(rawColumnWidthStorage.read("cf-x-cols", ["name"])).toEqual({ name: 200 });
    expect(rawColumnWidthStorage.clear).toBeUndefined();
  });

  it("the versioned adapter reads, writes and clears the v2 envelope by table id", () => {
    versionedColumnWidthStorage.write("t", { name: 200, cidr: 120 });
    expect(JSON.parse(localStorage.getItem(storageKey("t"))!)).toEqual({
      version: 2,
      columns: { name: 200, cidr: 120 },
    });
    expect(versionedColumnWidthStorage.read("t", ["name"])).toEqual({ name: 200 });
    versionedColumnWidthStorage.clear?.("t");
    expect(localStorage.getItem(storageKey("t"))).toBeNull();
  });
});
