import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { InertMarker } from "./InertMarker";

describe("InertMarker", () => {
  it("defaults to the label 'Not enforced'", () => {
    render(<InertMarker reason="This policy has no rules." />);
    expect(screen.getByText("Not enforced")).toBeInTheDocument();
  });

  it("carries the reason as the accessible name", () => {
    render(<InertMarker reason="Every rule on this policy is disabled." />);
    const marker = screen.getByRole("note");
    expect(marker).toHaveAccessibleName("Not enforced — Every rule on this policy is disabled.");
  });

  it("shows the reason as an accessible tooltip, not a title attribute", async () => {
    const { container } = render(
      <InertMarker reason="Every rule on this policy is disabled." />,
    );
    const trigger = screen.getByText("Not enforced").closest("[tabindex]") as HTMLElement;
    expect(trigger).not.toBeNull();
    // Exactly one tab stop per marker — ReasonTooltip's own trigger span,
    // not a second one nested on the role="note" element it wraps.
    expect(container.querySelectorAll("[tabindex]")).toHaveLength(1);
    fireEvent.focus(trigger);
    expect(
      await screen.findByText("Every rule on this policy is disabled."),
    ).toBeInTheDocument();
    expect(screen.getByRole("note")).not.toHaveAttribute("title");
  });

  it("accepts a custom label", () => {
    render(<InertMarker label="Suspended" reason="Paused by an operator." />);
    expect(screen.getByText("Suspended")).toBeInTheDocument();
  });
});
