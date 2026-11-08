/**
 * accordion.test.tsx — the contract every detail-page section inherits from
 * `ui/accordion`, where the primitive owns the mount rather than Radix.
 *
 * Nothing here is about timing: the vitest setup turns motion's animations off
 * outright (`MotionGlobalConfig.skipAnimations`), so under jsdom the expand and
 * the collapse both resolve within the act. How it MOVES is guarded in the
 * browser, in `e2e/collapsible-motion.spec.ts`, against the same shared
 * `ui/disclosure-motion` definition. What is guarded here is what a consumer's
 * own tests depend on and what an animated content wrapper could quietly
 * break: that a shut section is genuinely empty, and that both the controlled
 * case (every detail page) and the uncontrolled one still open at all.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from "./accordion";

describe("Accordion — section heading level", () => {
  it("renders the trigger heading at level 2 so it follows a page h1 without skipping a level", () => {
    render(
      <Accordion type="single" collapsible>
        <AccordionItem value="overview">
          <AccordionTrigger meta="3">Overview</AccordionTrigger>
          <AccordionContent>body</AccordionContent>
        </AccordionItem>
      </Accordion>,
    );
    const heading = screen.getByRole("heading", { level: 2 });
    expect(heading).toContainElement(screen.getByRole("button", { name: /Overview/ }));
  });
});

/** Two sections, the shape every detail page builds: controlled `type="multiple"`. */
function Sections(props: {
  value?: string[];
  defaultValue?: string[];
  onValueChange?: (value: string[]) => void;
}) {
  return (
    <Accordion type="multiple" {...props}>
      <AccordionItem value="overview">
        <AccordionTrigger>Overview</AccordionTrigger>
        <AccordionContent className="body">
          <button type="button">Overview action</button>
        </AccordionContent>
      </AccordionItem>
      <AccordionItem value="network">
        <AccordionTrigger>Network</AccordionTrigger>
        <AccordionContent>
          <button type="button">Network action</button>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}

describe("Accordion — the mount the animation owns", () => {
  it("holds nothing while a section is shut — a collapsed table is out of the tab order, not merely clipped", () => {
    render(<Sections value={[]} onValueChange={() => {}} />);
    expect(screen.queryByRole("button", { name: "Overview action" })).toBeNull();
    expect(screen.getByRole("button", { name: "Overview" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("opens controlled, and reports every toggle to its owner", async () => {
    // `AccordionContent` renders from the open values this wrapper mirrors
    // down, not from Radix's scoped context. A detail page passing
    // `value`/`onValueChange` would never render a section if that mirror were
    // wrong, and no consumer test would say why.
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const { rerender } = render(<Sections value={[]} onValueChange={onValueChange} />);

    await user.click(screen.getByRole("button", { name: "Overview" }));
    expect(onValueChange).toHaveBeenCalledWith(["overview"]);

    rerender(<Sections value={["overview"]} onValueChange={onValueChange} />);
    expect(screen.getByRole("button", { name: "Overview action" })).toBeInTheDocument();
    // Only the open one — the mirror is read per item, not per accordion.
    expect(screen.queryByRole("button", { name: "Network action" })).toBeNull();
  });

  it("opens uncontrolled, and closes again in single/collapsible mode", async () => {
    // `type="single" collapsible` closes by reporting "", which is not an open
    // item — the one value shape the mirror has to special-case.
    const user = userEvent.setup();
    render(
      <Accordion type="single" collapsible>
        <AccordionItem value="overview">
          <AccordionTrigger>Overview</AccordionTrigger>
          <AccordionContent>
            <button type="button">Overview action</button>
          </AccordionContent>
        </AccordionItem>
      </Accordion>,
    );

    await user.click(screen.getByRole("button", { name: "Overview" }));
    expect(screen.getByRole("button", { name: "Overview action" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Overview" }));
    expect(screen.queryByRole("button", { name: "Overview action" })).toBeNull();
  });

  it("mounts already-open without a toggle", () => {
    render(<Sections defaultValue={["network"]} />);
    expect(screen.getByRole("button", { name: "Network action" })).toBeInTheDocument();
  });

  it("puts the section's rule, padding and the caller's class INSIDE the clipped box, never on it", () => {
    // The animated box carries the height, and a border-top plus 40px of
    // vertical padding on it is height the box has before the animation
    // starts — the expand would begin at a visible hairline rather than at
    // nothing, and every section below would jump by that much at each end.
    render(<Sections value={["overview"]} onValueChange={() => {}} />);

    const box = document.querySelector('[data-slot="accordion-content"]')!;
    expect(box).toHaveClass("overflow-hidden");
    expect(box).not.toHaveClass("body");
    expect(box.firstElementChild).toHaveClass("body");
    expect(box.firstElementChild).toHaveClass("border-t");
    expect(box.firstElementChild).toContainElement(
      screen.getByRole("button", { name: "Overview action" }),
    );
  });

  it("gives the chevron one home, driven by state rather than by a class", () => {
    // The turn is written inline by motion, so nothing else may declare a
    // transform for this element — a `rotate-180` utility would lose to it and
    // leave the chevron pointing the wrong way.
    render(<Sections value={["overview"]} onValueChange={() => {}} />);
    const chevrons = document.querySelectorAll('[data-slot="accordion-chevron"]');
    expect(chevrons).toHaveLength(2);
    chevrons.forEach((c) => expect(c.className).not.toMatch(/rotate-/));
  });
});
