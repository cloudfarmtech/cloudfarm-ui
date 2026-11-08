/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";
import { transitionRefetch } from "./transition-refetch";

const q = (data: unknown) => ({ state: { data } }) as never;

describe("transitionRefetch", () => {
  const anyPending = (rows: { pending: boolean }[] | undefined) => !!rows?.some((r) => r.pending);
  it("returns the interval while the predicate holds", () => {
    expect(transitionRefetch(anyPending, 5_000)(q([{ pending: true }]))).toBe(5_000);
  });
  it("returns false when the predicate is false or data is undefined", () => {
    expect(transitionRefetch(anyPending, 5_000)(q([{ pending: false }]))).toBe(false);
    expect(transitionRefetch(anyPending, 5_000)(q(undefined))).toBe(false);
  });
});
