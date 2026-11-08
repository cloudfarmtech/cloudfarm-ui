/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  resolveRowMotion,
  MOVE_SORT,
  MOVE_CHANGE,
  FOLLOWABLE_SHIFT,
} from "./table-motion";

/**
 * The list table's motion policy.
 *
 * This is the whole of the "a background refetch must not move the table"
 * requirement, and it is testable only here: a browser test can show that a
 * sort moves the rows, but the case that matters — a poll returning the same
 * rows in a different order, every few seconds, forever — is a decision, not a
 * rendering.
 */

const ask = (
  prev: (string | number)[],
  next: (string | number)[],
  sortClicked = false,
  reduced = false,
) => resolveRowMotion({ prev, next, sortClicked, reduced });

const PAGE = ["a", "b", "c", "d", "e"];

describe("resolveRowMotion", () => {
  it("stands still for a refetch that changed nothing", () => {
    expect(ask(PAGE, PAGE)).toEqual({ swap: false, move: 0 });
  });

  it("stands still for a reorder nobody asked for", () => {
    // A status crossing another's under the active sort, or a backend that
    // came back shuffled. The rows land in their new order in the same frame.
    expect(ask(PAGE, ["c", "a", "b", "e", "d"])).toEqual({ swap: false, move: 0 });
  });

  it("moves for a sort the user clicked", () => {
    expect(ask(PAGE, [...PAGE].reverse(), true)).toEqual({
      swap: false,
      move: MOVE_SORT,
    });
  });

  it("does not move for a sort click that reordered nothing", () => {
    // Clicking the header a table is already sorted by. There is nowhere to go.
    expect(ask(PAGE, PAGE, true)).toEqual({ swap: false, move: 0 });
  });

  it("closes the gap when a row is deleted", () => {
    expect(ask(PAGE, ["a", "b", "d", "e"])).toEqual({ swap: false, move: MOVE_CHANGE });
  });

  it("opens a place when a row is created", () => {
    expect(ask(PAGE, ["a", "b", "c", "d", "e", "f"])).toEqual({
      swap: false,
      move: MOVE_CHANGE,
    });
  });

  it("moves for a handful leaving together — a bulk delete is still a delete", () => {
    expect(ask(PAGE, ["a", "b", "e"])).toEqual({ swap: false, move: MOVE_CHANGE });
  });

  it("swaps once more of the page went than stayed", () => {
    // A bulk delete big enough to take most of the page is not an edit to the
    // rows on screen any more, and three rows fading out over each other reads
    // worse than the table simply being what is left. The line is the same one
    // that catches a filter: more changed than stayed.
    expect(ask(PAGE, ["a", "e"])).toEqual({ swap: true, move: 0 });
  });

  it("swaps a page turn outright", () => {
    expect(ask(PAGE, ["f", "g", "h", "i", "j"])).toEqual({ swap: true, move: 0 });
  });

  it("swaps a filter that narrows the page to a few of the same rows", () => {
    // The case a "did anything survive" rule gets wrong: 3 rows survive, so it
    // is not a page turn — but 47 rows fading out one over another is exactly
    // the flicker none of this is allowed to have.
    const fifty = Array.from({ length: 50 }, (_, i) => `r${i}`);
    expect(ask(fifty, ["r0", "r1", "r2"])).toEqual({ swap: true, move: 0 });
  });

  it("swaps rows arriving where there were none", () => {
    // The first load, or a skeleton resolving. A page of rows fading in one at
    // a time is a cascade, and there is no such thing here.
    expect(ask([], PAGE)).toEqual({ swap: true, move: 0 });
  });

  it("swaps the last rows out rather than fading them over the empty state", () => {
    expect(ask(PAGE, [])).toEqual({ swap: true, move: 0 });
  });

  it("does nothing at all when there is nothing on either side", () => {
    expect(ask([], [])).toEqual({ swap: false, move: 0 });
  });

  it("keeps every decision under reduced motion, and drops only the movement", () => {
    // Rows still arrive and leave; a page turn is still a page turn. What goes
    // is travel — nothing slides across the table.
    expect(ask(PAGE, [...PAGE].reverse(), true, true)).toEqual({ swap: false, move: 0 });
    expect(ask(PAGE, ["a", "b", "d", "e"], false, true)).toEqual({ swap: false, move: 0 });
    expect(ask(PAGE, ["f", "g", "h", "i", "j"], false, true)).toEqual({ swap: true, move: 0 });
  });

  it("does not move rows further than the eye can follow", () => {
    // A move has a fixed duration and an unbounded distance. Reversing a
    // 50-row page would send the top row 2499px in 200ms — 12,500px/s, in
    // ~300px steps — which strobes and reads as the table stuttering even though
    // every frame arrived on time. Past the cap the table is simply in its new
    // order.
    const fifty = Array.from({ length: 50 }, (_, i) => `r${i}`);
    expect(resolveRowMotion({
      prev: fifty,
      next: [...fifty].reverse(),
      sortClicked: true,
      reduced: false,
    })).toEqual({ swap: false, move: 0 });
  });

  it("still moves a sweeping page when the rows themselves barely shift", () => {
    // 50 rows, but the sort only swaps neighbours: every row travels one place
    // and the whole table can be followed.
    const fifty = Array.from({ length: 50 }, (_, i) => `r${i}`);
    const nudged = [...fifty];
    [nudged[10], nudged[11]] = [nudged[11], nudged[10]];
    expect(resolveRowMotion({
      prev: fifty,
      next: nudged,
      sortClicked: true,
      reduced: false,
    })).toEqual({ swap: false, move: MOVE_SORT });
  });

  it("draws the line at FOLLOWABLE_SHIFT row heights, not at a row count", () => {
    // The default page holds ten rows, so the table most people look at still
    // animates a full reversal — the cap is about DISTANCE, not table size.
    const page = Array.from({ length: FOLLOWABLE_SHIFT }, (_, i) => `r${i}`);
    expect(
      resolveRowMotion({ prev: page, next: [...page].reverse(), sortClicked: true, reduced: false }),
    ).toEqual({ swap: false, move: MOVE_SORT });

    const oneMore = Array.from({ length: FOLLOWABLE_SHIFT + 2 }, (_, i) => `r${i}`);
    expect(
      resolveRowMotion({
        prev: oneMore,
        next: [...oneMore].reverse(),
        sortClicked: true,
        reduced: false,
      }),
    ).toEqual({ swap: false, move: 0 });
  });

  it("reads ids by identity, not by position", () => {
    // Numeric ids (the table's own index fallback) and string ids sit in the
    // same set; a row is the same row because its id is the same.
    expect(ask([1, 2, 3], [3, 2, 1], true)).toEqual({ swap: false, move: MOVE_SORT });
  });
});
