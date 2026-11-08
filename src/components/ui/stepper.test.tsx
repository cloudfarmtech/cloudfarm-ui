import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Stepper } from "./stepper";

// The horizontal branch has no consumer in `src/` (CreateShell renders the
// vertical rail), so these tests are what proves its markup: it is built from
// real <ul>/<li> elements rather than `role="list"` / `role="listitem"`, and
// nothing else in the suite renders this branch.
const STEPS = [
  { id: "a", label: "Choose a source" },
  { id: "b", label: "Size it" },
  { id: "c", label: "Review" },
];

describe("Stepper — horizontal", () => {
  it("renders a real list: one <li> per step, and the connectors hidden from AT", () => {
    const { container } = render(<Stepper steps={STEPS} current={1} orientation="horizontal" />);

    const list = screen.getByRole("list");
    expect(list.tagName).toBe("UL");

    // Three steps announced, and only three: the two visual connectors between
    // them are <li aria-hidden> so a <ul> only ever holds list items.
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(list.querySelectorAll(":scope > li")).toHaveLength(5);
    expect(container.querySelectorAll('li[aria-hidden="true"]')).toHaveLength(2);
  });

  it("marks the current step with aria-current and shows every label", () => {
    render(<Stepper steps={STEPS} current={1} orientation="horizontal" />);

    const items = screen.getAllByRole("listitem");
    expect(items[1]).toHaveAttribute("aria-current", "step");
    expect(items[0]).not.toHaveAttribute("aria-current");
    for (const step of STEPS) expect(screen.getByText(step.label)).toBeInTheDocument();
  });
});

describe("Stepper — vertical", () => {
  it("stays a labelled nav with one button per step", () => {
    render(<Stepper steps={STEPS} current={1} orientation="vertical" onStepClick={() => {}} />);

    expect(screen.getByRole("navigation", { name: "Steps" })).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(3);
    expect(screen.getByRole("button", { name: /Size it/ })).toHaveAttribute("aria-current", "step");
  });
});

describe("Stepper — status tone", () => {
  // A `status: "warning"` step renders the amber treatment (the CreateShell
  // rail's validation-warning dot): amber marker background + amber label text.
  it("renders a 'warning' step with the amber marker and amber label", () => {
    const steps = [
      { id: "a", label: "Choose a source", status: "warning" as const },
      { id: "b", label: "Size it" },
    ];
    render(<Stepper steps={steps} current={0} orientation="vertical" onStepClick={() => {}} />);

    // The vertical rail's button has no aria-label suffix (its accessible name
    // comes from the visible label text alone) — only the horizontal
    // `stepButton` helper appends " (warning)"/" (error)"; see the third test
    // below for that.
    const button = screen.getByRole("button", { name: "Choose a source" });
    // The marker is the first child of the aria-hidden decorative wrapper
    // span (which itself carries a `style` attribute, so a bare
    // `span[style]` match would find the wrapper instead of the marker).
    const marker = button.querySelector('span[aria-hidden="true"] > span');
    expect(marker).toHaveStyle({ background: "var(--color-warning)" });

    const label = screen.getByText("Choose a source");
    expect(label).toHaveStyle({ color: "var(--color-warning-fg)" });
  });

  // A `status: "error"` step is a distinct danger tier: it must NOT reuse the
  // warning colors — real danger red, not amber.
  it("renders an 'error' step with the danger marker and danger label, distinct from warning", () => {
    const steps = [
      { id: "a", label: "Choose a source", status: "error" as const },
      { id: "b", label: "Size it" },
    ];
    render(<Stepper steps={steps} current={0} orientation="vertical" onStepClick={() => {}} />);

    const button = screen.getByRole("button", { name: "Choose a source" });
    // The marker is the first child of the aria-hidden decorative wrapper
    // span (which itself carries a `style` attribute, so a bare
    // `span[style]` match would find the wrapper instead of the marker).
    const marker = button.querySelector('span[aria-hidden="true"] > span');
    expect(marker).toHaveStyle({ background: "var(--color-danger)" });
    expect(marker).not.toHaveStyle({ background: "var(--color-warning)" });

    const label = screen.getByText("Choose a source");
    expect(label).toHaveStyle({ color: "var(--color-danger-fg)" });
    expect(label).not.toHaveStyle({ color: "var(--color-warning-fg)" });
  });

  it("uses the same treatment for both tones in the horizontal orientation, and announces the tone", () => {
    const steps = [
      { id: "a", label: "Choose a source", status: "warning" as const },
      { id: "b", label: "Size it", status: "error" as const },
    ];
    render(<Stepper steps={steps} current={0} orientation="horizontal" />);

    const warningLabel = screen.getByText("Choose a source");
    expect(warningLabel).toHaveStyle({ color: "var(--color-warning-fg)" });
    expect(screen.getByRole("button", { name: "Choose a source (warning)" })).toBeInTheDocument();

    const errorLabel = screen.getByText("Size it");
    expect(errorLabel).toHaveStyle({ color: "var(--color-danger-fg)" });
    expect(screen.getByRole("button", { name: "Size it (error)" })).toBeInTheDocument();
  });
});
