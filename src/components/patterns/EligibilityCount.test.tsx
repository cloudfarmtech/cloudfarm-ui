import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { EligibilityCount } from "./EligibilityCount";

describe("EligibilityCount", () => {
  it("renders the eligible count", () => {
    render(<EligibilityCount eligible={3} selected={5} />);
    expect(screen.getByText("3/5")).toBeInTheDocument();
  });

  it("is purely visual — no title attribute, no tooltip trigger", () => {
    const { container } = render(<EligibilityCount eligible={3} selected={5} />);
    // Every real usage nests this pill inside an already-interactive Button;
    // the reason belongs on that enclosing control, not on a focusable
    // trigger nested inside it. See EligibilityCount.tsx's doc comment.
    expect(screen.getByText("3/5")).not.toHaveAttribute("title");
    expect(container.querySelectorAll("[tabindex]")).toHaveLength(0);
  });

  it("renders nothing when every selected row is eligible", () => {
    const { container } = render(<EligibilityCount eligible={5} selected={5} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when no selected row is eligible", () => {
    const { container } = render(<EligibilityCount eligible={0} selected={5} />);
    expect(container).toBeEmptyDOMElement();
  });
});
