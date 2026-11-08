import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";

import { InlineSkeleton } from "./InlineSkeleton";

describe("InlineSkeleton", () => {
  it("renders exactly one element — no wrapper", () => {
    const { container } = render(<InlineSkeleton className="w-10" />);
    expect(container.childElementCount).toBe(1);
    expect(container.firstElementChild?.childElementCount).toBe(0);
  });

  it("keeps the caller's sizing class alongside the shared bar styling", () => {
    render(<InlineSkeleton className="sizer" data-testid="bar" />);
    const el = screen.getByTestId("bar");
    expect(el).toHaveClass("sizer");
    // The shared shimmer is `skeleton.module.css`'s `.skel`, composed onto every
    // skeleton surface in the product — this primitive included. CSS-modules-hashed,
    // so matched with a substring test, not by an exact class string.
    expect(el.className).toMatch(/skel/);
  });

  it("passes arbitrary props through (test ids, aria)", () => {
    render(<InlineSkeleton data-testid="email-loading" aria-hidden="true" />);
    expect(screen.getByTestId("email-loading")).toHaveAttribute("aria-hidden", "true");
  });
});
