/**
 * collapsible.test.tsx — the contract every disclosure in the product inherits
 * from `ui/collapsible`, whose primitive owns the mount rather than Radix.
 *
 * Nothing here is about timing: the vitest setup turns motion's animations off
 * outright (`MotionGlobalConfig.skipAnimations`), so under jsdom the expand and
 * the collapse both resolve within the act. How it MOVES is guarded in the
 * browser, in `e2e/collapsible-motion.spec.ts`. What is guarded here is what a
 * consumer's own tests depend on and what an animated content wrapper could
 * quietly break: that a shut disclosure is genuinely empty, and that the
 * uncontrolled case still opens at all.
 */
import * as React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  Collapsible,
  CollapsibleChevron,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./collapsible";

function Disclosure(props: React.ComponentProps<typeof Collapsible>) {
  return (
    <Collapsible {...props}>
      <CollapsibleTrigger>
        <CollapsibleChevron className="chev">▾</CollapsibleChevron>
        Details
      </CollapsibleTrigger>
      <CollapsibleContent className="body">
        <input aria-label="Advanced knob" />
      </CollapsibleContent>
    </Collapsible>
  );
}

describe("Collapsible", () => {
  it("holds nothing while it is shut — a collapsed field is out of the tab order, not merely clipped", () => {
    render(<Disclosure />);
    expect(screen.queryByLabelText("Advanced knob")).toBeNull();
    expect(screen.getByRole("button", { name: /Details/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("opens uncontrolled — the primitive mirrors Radix's own state to decide the mount", async () => {
    // `CollapsibleContent` renders from a context the wrapper provides, not
    // from Radix's scoped one. A consumer that passes no `open` at all (the
    // instance Fault traceback, the port Security-group rows) would never
    // render its content if that mirror were wrong, and no consumer test would
    // say why.
    const user = userEvent.setup();
    render(<Disclosure />);

    await user.click(screen.getByRole("button", { name: /Details/ }));
    expect(screen.getByLabelText("Advanced knob")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Details/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    await user.click(screen.getByRole("button", { name: /Details/ }));
    expect(screen.queryByLabelText("Advanced knob")).toBeNull();
  });

  it("opens controlled, and reports every toggle to its owner", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const { rerender } = render(<Disclosure open={false} onOpenChange={onOpenChange} />);
    expect(screen.queryByLabelText("Advanced knob")).toBeNull();

    await user.click(screen.getByRole("button", { name: /Details/ }));
    expect(onOpenChange).toHaveBeenCalledWith(true);

    rerender(<Disclosure open onOpenChange={onOpenChange} />);
    expect(screen.getByLabelText("Advanced knob")).toBeInTheDocument();
  });

  it("mounts already-open without a toggle", () => {
    render(<Disclosure defaultOpen />);
    expect(screen.getByLabelText("Advanced knob")).toBeInTheDocument();
  });

  it("puts the caller's class INSIDE the clipped box, never on it", async () => {
    // The animated box carries the height, and padding on it is height the box
    // has before the animation starts — the expand would begin, and the
    // collapse end, at the padding rather than at nothing. Every disclosure in
    // the product passes a class whose whole job is padding.
    const user = userEvent.setup();
    render(<Disclosure />);
    await user.click(screen.getByRole("button", { name: /Details/ }));

    const box = document.querySelector('[data-slot="collapsible-content"]')!;
    expect(box).not.toHaveClass("body");
    expect(box.firstElementChild).toHaveClass("body");
    expect(box.firstElementChild).toContainElement(screen.getByLabelText("Advanced knob"));
  });

  it("gives the chevron one home — the caller brings a class, not a rotation", () => {
    render(<Disclosure />);
    const chevron = document.querySelector('[data-slot="collapsible-chevron"]');
    expect(chevron).toHaveClass("chev");
  });
});
