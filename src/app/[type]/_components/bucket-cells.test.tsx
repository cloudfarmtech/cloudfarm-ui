import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import { MissDash } from "@/components/patterns/ValueCell";

import { BucketSizeCell, ObjectCountCell } from "./bucket-cells";

/**
 * The three states of a bucket's count and size are load-bearing, not cosmetic:
 * a bucket that reads "0 objects" but actually holds hundreds reads as safe to
 * delete. "Still counting", "the store never reported it" and a genuine zero
 * must stay distinguishable — including to someone who is not using a mouse.
 */
const UNKNOWN = "The object store hasn’t reported this. It isn’t zero.";

describe("bucket metric cells — the unknown state is reachable without a mouse", () => {
  it("names the object count's em-dash and carries the reason as its description", () => {
    render(<ObjectCountCell value={null} />);
    const dash = screen.getByRole("img", { name: "Unknown" });
    // Short name, full sentence as the description: naming it with the whole
    // sentence would have a screen reader read it twice.
    expect(dash).toHaveAccessibleDescription(UNKNOWN);
  });

  it("does the same for the size cell", () => {
    render(<BucketSizeCell value={null} />);
    expect(screen.getByRole("img", { name: "Unknown" })).toHaveAccessibleDescription(UNKNOWN);
  });

  it("keeps a genuine zero a plain number, with nothing to explain", () => {
    // The collapse this whole file exists to prevent.
    render(<ObjectCountCell value={0} />);
    expect(screen.getByText("0")).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
  });
});

describe("MissDash — an ordinary absent value stays decorative", () => {
  it("is still role=presentation when no explanation is supplied", () => {
    // Most call sites render a dash that means nothing more than "empty", where
    // the column header already carries the meaning. Announcing "No value" on
    // every one of them would be noise, not access.
    const { container } = render(<MissDash />);
    const dash = container.querySelector("span")!;
    expect(dash).toHaveAttribute("role", "presentation");
    expect(dash).toHaveAttribute("title", "No value");
    expect(dash).not.toHaveAttribute("aria-label");
  });
});
