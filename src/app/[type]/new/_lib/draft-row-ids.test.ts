/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import { reconcileDraftRowIds, type DraftIdRow } from "./draft-row-ids";

/**
 * The five shapes a draft key/value editor's `onChange` can produce, and the
 * one case (removing a content-identical row) this reconciliation cannot
 * resolve from the page side alone — see the module doc comment.
 */

const rows = (...pairs: [string, string][]): DraftIdRow[] =>
  pairs.map(([key, value], i) => ({ id: `id-${i}`, key, value }));

const nextId = () => "new-id";

describe("reconcileDraftRowIds", () => {
  it("a keystroke edit (same length) zips every row to its own id by position", () => {
    const prev = rows(["a", "1"], ["b", "2"], ["c", "3"]);
    const pairs: [string, string][] = [
      ["a", "1"],
      ["b", "22"], // row b's value edited
      ["c", "3"],
    ];
    expect(reconcileDraftRowIds(prev, pairs, nextId)).toEqual([
      { id: "id-0", key: "a", value: "1" },
      { id: "id-1", key: "b", value: "22" },
      { id: "id-2", key: "c", value: "3" },
    ]);
  });

  it("the trailing '+' append gives only the new last row a fresh id", () => {
    const prev = rows(["a", "1"], ["b", "2"]);
    const pairs: [string, string][] = [
      ["a", "1"],
      ["b", "2"],
      ["", ""],
    ];
    expect(reconcileDraftRowIds(prev, pairs, nextId)).toEqual([
      { id: "id-0", key: "a", value: "1" },
      { id: "id-1", key: "b", value: "2" },
      { id: "new-id", key: "", value: "" },
    ]);
  });

  it("removing the FIRST row keeps every survivor's own id, not the removed row's", () => {
    const prev = rows(["a", "1"], ["b", "2"], ["c", "3"]);
    const pairs: [string, string][] = [
      ["b", "2"],
      ["c", "3"],
    ];
    expect(reconcileDraftRowIds(prev, pairs, nextId)).toEqual([
      { id: "id-1", key: "b", value: "2" },
      { id: "id-2", key: "c", value: "3" },
    ]);
  });

  it("removing a MIDDLE row keeps the row after it on ITS OWN id (the core case)", () => {
    const prev = rows(["a", "1"], ["b", "2"], ["c", "3"]);
    const pairs: [string, string][] = [
      ["a", "1"],
      ["c", "3"],
    ];
    // Naive zip-by-index would assign prev[1] ("b"'s id) to the surviving "c"
    // row. The correct answer keeps "c" on id-2, its own id all along.
    expect(reconcileDraftRowIds(prev, pairs, nextId)).toEqual([
      { id: "id-0", key: "a", value: "1" },
      { id: "id-2", key: "c", value: "3" },
    ]);
  });

  it("removing the LAST row leaves every earlier row's id untouched", () => {
    const prev = rows(["a", "1"], ["b", "2"], ["c", "3"]);
    const pairs: [string, string][] = [
      ["a", "1"],
      ["b", "2"],
    ];
    expect(reconcileDraftRowIds(prev, pairs, nextId)).toEqual([
      { id: "id-0", key: "a", value: "1" },
      { id: "id-1", key: "b", value: "2" },
    ]);
  });

  it("documented residual: removing one of several content-identical rows cannot be resolved from pairs alone", () => {
    // Three still-blank rows: removing any one of them is indistinguishable
    // from removing the last, since the divergence scan finds no content
    // difference. This is the gap named in the module doc comment, not a bug
    // in the scan itself.
    const prev = rows(["", ""], ["", ""], ["", ""]);
    const pairs: [string, string][] = [
      ["", ""],
      ["", ""],
    ];
    expect(reconcileDraftRowIds(prev, pairs, nextId)).toEqual([
      { id: "id-0", key: "", value: "" },
      { id: "id-1", key: "", value: "" },
    ]);
  });
});
