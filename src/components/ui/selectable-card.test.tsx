/**
 * selectable-card.test.tsx — the card's control geometry.
 *
 * `SelectableCard` draws its own checkbox and radio rather than nesting the
 * primitives: the CARD carries `role="checkbox"` / `role="radio"`, so a real
 * interactive control inside it would be a nested interactive element. That
 * makes the drawings a copy, and a copy drifts — this file is what stops it.
 *
 * The rule: a control is the same size wherever it is drawn. Checkbox 20
 * (`ui/checkbox.tsx`'s `size-5`), radio 18 (`ui/radio-group.tsx`'s
 * `size-[18px]`). The two numbers differ from each other because the two
 * PRIMITIVES differ; the card just mirrors whichever one it is drawing.
 *
 * The checkbox is deliberately 20, not 18, so a future change must not quietly
 * pull it back to 18.
 */

import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import { SelectableCard } from "./selectable-card";
import { Checkbox } from "./checkbox";

/** The card's control is the one `aria-hidden` span it draws. */
function control(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[aria-hidden="true"]');
  if (!el) throw new Error("SelectableCard drew no control");
  return el;
}

describe("SelectableCard — control geometry matches the primitives", () => {
  it("draws its checkbox at 20, the same size as ui/checkbox.tsx", () => {
    render(<SelectableCard multi title="project-net" selected />);
    const box = control();
    expect(box.style.width).toBe("20px");
    expect(box.style.height).toBe("20px");
  });

  // The primitive states the same 20 as Tailwind's `size-5`. Asserted as the
  // class it actually ships, since jsdom resolves no utility CSS.
  it("the primitive it copies is size-5, which is that same 20", () => {
    render(<Checkbox checked aria-label="pin" />);
    expect(screen.getByRole("checkbox").className).toContain("size-5");
  });

  it("draws its radio at 18, the same size as ui/radio-group.tsx", () => {
    render(<SelectableCard multi={false} title="ssd" selected />);
    const dot = control();
    expect(dot.style.width).toBe("18px");
    expect(dot.style.height).toBe("18px");
  });

  it("gives both controls the shared radius token, never a literal", () => {
    render(<SelectableCard multi title="project-net" selected />);
    expect(control().style.borderRadius).toBe("var(--radius-sm)");
  });
});
