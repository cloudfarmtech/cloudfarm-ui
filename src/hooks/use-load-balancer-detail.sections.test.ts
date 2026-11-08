/**
 * @vitest-environment node
 */
/**
 * use-load-balancer-detail.sections.test.ts — the Listeners section's state.
 *
 * The section renders the tree, and the tree's rows come from TWO reads: the
 * `/status` call gives the listener/pool skeleton, the enrichment call gives
 * the pools, members, health monitors and L7 policies hanging off it. The state
 * therefore cannot come from `/status` alone: in the window where the status
 * tree has landed and the enrichment has not, reporting "ready" would make
 * every node state a fact nobody knows yet — "No L7 policies: all traffic on
 * this listener goes to the default pool.", "No pools yet.", "No members yet.".
 *
 * A rejected enrichment READ reaches the same false certainty by another route
 * and stays there, because an unanswered read reaches the tree as `[]` and the
 * tree renders `[]` as an answer. `treeReadFailed` (see
 * `use-load-balancer-detail.enrichment.test.ts` for which read counts) is the
 * section's error rather than a silent degradation.
 */

import { describe, it, expect } from "vitest";

import { listenersSectionState } from "./use-load-balancer-detail";

const settled = { isError: false, isLoading: false, isFetching: false };
const loading = { isError: false, isLoading: true, isFetching: true };

describe("listenersSectionState", () => {
  it("stays LOADING while the enrichment read has not landed", () => {
    // `/status` is settled, but reporting "ready" here would make the tree
    // render its empty states as answers.
    expect(
      listenersSectionState({
        status: settled,
        enrichment: { isError: false, hasData: false, treeReadFailed: false },
        enrichmentExpected: true,
      }),
    ).toBe("loading");
  });

  it("is READY once both reads have landed", () => {
    expect(
      listenersSectionState({
        status: settled,
        enrichment: { isError: false, hasData: true, treeReadFailed: false },
        enrichmentExpected: true,
      }),
    ).toBe("ready");
  });

  it("stays READY through a poll refetch, rather than flashing a skeleton", () => {
    // The opposite end of the same expression. On a five-second transition
    // poll the enrichment data is present-but-stale; gating on `hasData`
    // rather than on `isFetching` is what keeps the tree on screen.
    expect(
      listenersSectionState({
        status: { isError: false, isLoading: false, isFetching: true },
        enrichment: { isError: false, hasData: true, treeReadFailed: false },
        enrichmentExpected: true,
      }),
    ).toBe("ready");
  });

  it("is LOADING while the STATUS read is in flight, whatever the enrichment says", () => {
    expect(
      listenersSectionState({
        status: loading,
        enrichment: { isError: false, hasData: true, treeReadFailed: false },
        enrichmentExpected: true,
      }),
    ).toBe("loading");
  });

  it("is ERROR when the status read failed — the section owns its own retry", () => {
    expect(
      listenersSectionState({
        status: { isError: true, isLoading: false, isFetching: false },
        enrichment: { isError: false, hasData: true, treeReadFailed: false },
        enrichmentExpected: true,
      }),
    ).toBe("error");
  });

  it("is ERROR when a tree read went unanswered", () => {
    // `fetchEnrichment` substitutes `[]` for a read
    // that rejected, and the tree renders `[]` as an answer — "No members
    // yet.", "No L7 policies: all traffic on this listener goes to the default
    // pool." — about a load balancer that may have both. The query itself
    // SUCCEEDS (every read is settled on its own), which is why this cannot be
    // read off `isError`.
    expect(
      listenersSectionState({
        status: settled,
        enrichment: { isError: false, hasData: true, treeReadFailed: true },
        enrichmentExpected: true,
      }),
    ).toBe("error");
  });

  it("errors on a flagged POLL tick, even with a tree already on screen", () => {
    // Deliberate, and the one place the "don't disturb a rendered tree" rule
    // does NOT apply: the flag rides with the data, so this tick's arrays are
    // already the substituted empty ones. The section errors until a tick
    // comes back whole — the same thing it already does when a `/status` poll
    // fails over live data.
    expect(
      listenersSectionState({
        status: { isError: false, isLoading: false, isFetching: true },
        enrichment: { isError: false, hasData: true, treeReadFailed: true },
        enrichmentExpected: true,
      }),
    ).toBe("error");
  });

  it("is ERROR when the whole enrichment query rejected with nothing to show", () => {
    // The same rule for a hard rejection: nothing to render the tree from.
    expect(
      listenersSectionState({
        status: settled,
        enrichment: { isError: true, hasData: false, treeReadFailed: false },
        enrichmentExpected: true,
      }),
    ).toBe("error");
  });

  it("stays READY when a POLL refetch of the enrichment rejects over live data", () => {
    // The other half of the clause. The enrichment query polls, so a single
    // lost background refetch sets `isError` with the previous, complete data
    // still cached and still on screen — replacing a rendered tree with an
    // error box there is the mirror image of the skeleton flash.
    expect(
      listenersSectionState({
        status: settled,
        enrichment: { isError: true, hasData: true, treeReadFailed: false },
        enrichmentExpected: true,
      }),
    ).toBe("ready");
  });

  it("does not fail the section for an enrichment that cannot run yet", () => {
    // `enabled`-gated on the primary read: with no load balancer there is
    // nothing to enrich, so nothing to report as failed either.
    expect(
      listenersSectionState({
        status: settled,
        enrichment: { isError: true, hasData: false, treeReadFailed: false },
        enrichmentExpected: false,
      }),
    ).toBe("ready");
  });

  it("does not wait on an enrichment that cannot run yet", () => {
    // Before the primary read produces a load balancer there is nothing to
    // enrich, so the enrichment's undefined data must not hold the section.
    expect(
      listenersSectionState({
        status: settled,
        enrichment: { isError: false, hasData: false, treeReadFailed: false },
        enrichmentExpected: false,
      }),
    ).toBe("ready");
  });
});
