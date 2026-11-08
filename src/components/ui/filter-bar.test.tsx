import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { FilterBar, type FilterField, type FilterToken } from "./filter-bar";

/**
 * Covers the per-facet `state` contract only. A facet is not always a
 * predicate over rows the page already holds: one can be answered by another
 * service, so it can be pending and it can fail — without ever disabling the
 * bar or the facets beside it.
 */
const OWNER: FilterField = {
  key: "owner",
  label: "Owner",
  options: [
    { value: "user", label: "Your buckets" },
    { value: "system", label: "System" },
  ],
};
const NAME: FilterField = { key: "name", label: "Name", freeText: true };

async function openField(label: string) {
  await userEvent.click(screen.getByRole("combobox"));
  await userEvent.click(screen.getByRole("option", { name: new RegExp(label, "i") }));
}

describe("FilterBar per-facet state", () => {
  it("leaves a facet with no state exactly as it was", async () => {
    render(<FilterBar fields={[OWNER, NAME]} />);
    await userEvent.click(screen.getByRole("combobox"));

    // A bare count, and the assertion is ANCHORED at the end: a plain "2"
    // would still pass against "2 values" and prove nothing. The
    // whitespace class is deliberate — jsdom concatenates the label and hint
    // spans with no separator ("Owner2") where Chromium inserts one, and this
    // test is about the noun being gone, not about either engine's spacing.
    expect(screen.getByRole("option", { name: /Owner/ })).toHaveTextContent(/Owner\s*2$/);
  });

  describe("loading", () => {
    it("keeps the field pickable and skeletons its value list", async () => {
      render(<FilterBar fields={[{ ...OWNER, options: [], state: "loading" }, NAME]} />);
      await openField("Owner");

      // No options yet, and no "No matches" claim either — nothing has been
      // answered, so neither statement would be true.
      expect(screen.queryByRole("option")).not.toBeInTheDocument();
      expect(screen.queryByText(/No matches/i)).not.toBeInTheDocument();
    });

    it("warns on the field row that the list is not the whole answer", async () => {
      render(<FilterBar fields={[{ ...OWNER, state: "loading" }, NAME]} />);
      await userEvent.click(screen.getByRole("combobox"));

      expect(screen.getByRole("option", { name: /Owner/ })).toHaveTextContent("partial list");
    });

    it("does not disturb the other facets", async () => {
      render(<FilterBar fields={[{ ...OWNER, state: "loading" }, NAME]} />);
      await userEvent.click(screen.getByRole("combobox"));

      expect(screen.getByRole("option", { name: /Name/ })).toHaveTextContent("contains");
    });
  });

  describe("error", () => {
    const failed: FilterField = {
      ...OWNER,
      state: "error",
      note: "Showing the built-in list — it may be incomplete.",
      onRetry: vi.fn(),
    };

    it("still offers the fallback options, because the filter still works", async () => {
      render(<FilterBar fields={[failed, NAME]} />);
      await openField("Owner");

      expect(screen.getByRole("option", { name: "Your buckets" })).toBeInTheDocument();
      expect(screen.getByRole("option", { name: "System" })).toBeInTheDocument();
    });

    it("says under the list what the fallback is", async () => {
      render(<FilterBar fields={[failed, NAME]} />);
      await openField("Owner");

      expect(screen.getByText(/may be incomplete/i)).toBeInTheDocument();
    });

    it("offers a retry that re-asks the service", async () => {
      const onRetry = vi.fn();
      render(<FilterBar fields={[{ ...failed, onRetry }, NAME]} />);
      await openField("Owner");

      await userEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(onRetry).toHaveBeenCalledOnce();
    });

    it("repeats the note under the bar once a token belongs to that facet", () => {
      // By then the panel is closed, and what is on screen is being filtered by
      // a list that may be incomplete — the warning has to outlive the popover.
      const tokens: FilterToken[] = [
        { field: "owner", value: "system", fieldLabel: "Owner", valueLabel: "System" },
      ];
      render(<FilterBar fields={[failed, NAME]} value={tokens} />);

      expect(screen.getByText(/may be incomplete/i)).toBeInTheDocument();
    });

    it("says it once even when the facet is filtered on twice", () => {
      const tokens: FilterToken[] = [
        { field: "owner", value: "system", fieldLabel: "Owner", valueLabel: "System" },
        { field: "owner", value: "user", fieldLabel: "Owner", valueLabel: "Your buckets" },
      ];
      render(<FilterBar fields={[failed, NAME]} value={tokens} />);

      expect(screen.getAllByText(/may be incomplete/i)).toHaveLength(1);
    });

    it("stays quiet under the bar while no token belongs to it", () => {
      render(<FilterBar fields={[failed, NAME]} />);

      expect(screen.queryByText(/may be incomplete/i)).not.toBeInTheDocument();
    });
  });
});
