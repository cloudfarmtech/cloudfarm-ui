/**
 * tooltip.test.tsx — the pattern contract for the tooltip geometry
 * (placement, width and timing).
 *
 * ONE contract test on the shared primitive, not one per consumer: every
 * tooltip in the product renders through `TooltipContent`, so pinning it here
 * covers ReasonTooltip's ~90 call sites, AttributeMarker, InertMarker,
 * DetailHeader, SubResourceTable and security-group-cells at once.
 *
 * WHAT THIS FILE CAN AND CANNOT PROVE. jsdom has no layout engine and applies
 * no stylesheet: `offsetWidth` is 0 and `getBoundingClientRect()` is all
 * zeroes, so a test asserting "the fingerprint does not widen the box past
 * 320px" here would pass while measuring nothing. So this file pins the RULES
 * — the class contract and the prop defaults — exactly as
 * `field-hover.test.ts` pins its CSS rule and leaves the rendered hover to a
 * browser. The MEASURED width cap is a Playwright check
 * (`e2e/tooltip-geometry.spec.ts`), which is where a real layout engine is.
 *
 * Tooltips are opened with `fireEvent.focus` throughout: Radix's focus path
 * has no delay, so the 500ms pointer delay never enters these tests
 * and no fake timers are needed.
 */
import { render, screen, fireEvent } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip";

/** A 40-byte certificate fingerprint: one unbroken token with no space, dash
 *  or slash to wrap at. This is the shape SubResourceTable and DetailHeader
 *  actually feed the tooltip, and the ONLY shape that exercises the wrap rule
 *  — a prose sentence wraps at its spaces and would pass with the rule absent. */
const FINGERPRINT = "A1B2C3D4E5F60718293A4B5C6D7E8F90A1B2C3D4E5F60718293A4B5C6D7E8F90";

function openTooltip(content: React.ReactNode) {
  render(
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={0}>trigger</span>
        </TooltipTrigger>
        <TooltipContent>{content}</TooltipContent>
      </Tooltip>
    </TooltipProvider>,
  );
  fireEvent.focus(screen.getByText("trigger"));
  // Radix renders the visible content plus a visually-hidden a11y copy; the
  // one carrying the geometry classes is the real content box.
  return document.querySelector<HTMLElement>("[data-slot='tooltip-content']")!;
}

describe("Tooltip — the geometry contract", () => {
  it("caps an unbroken 64-char fingerprint at the token and lets it break there", () => {
    const content = openTooltip(FINGERPRINT);
    expect(content).not.toBeNull();
    expect(content.textContent).toContain(FINGERPRINT);

    // The cap itself, as the token — never a literal and never a percentage,
    // so it cannot adapt to window or dialog size.
    expect(content.className).toContain("max-w-[var(--tooltip-max-width)]");

    // The wrap mode. `e2e/tooltip-geometry.spec.ts` measures that an
    // unbroken fingerprint cannot widen or overflow the capped box, but it
    // cannot separate `anywhere` from `break-word` — with max-width clamping,
    // both wrap the token identically. So the CHOICE is pinned here, as a
    // class, which is the only place it can be pinned at all.
    expect(content.className).toContain("wrap-anywhere");
    expect(content.className).not.toContain("break-words");

    // Width is fit-content BOUNDED by the cap — short text still shrink-wraps.
    expect(content.className).toContain("w-fit");

    // Left-aligned wrapping. `text-balance` reads badly at the three-plus lines
    // the cap produces, so it is not used.
    expect(content.className).toContain("text-left");
    expect(content.className).not.toContain("text-balance");

    // Type: the token, not Tailwind's own scale step.
    expect(content.className).toContain("text-[length:var(--fs-xs)]");
    expect(content.className).toContain("leading-[var(--tooltip-line-height)]");
  });

  it("lets a documented exception override the cap through cn(), rather than stacking both", () => {
    // security-group-cells' rule mini-table is the single documented
    // exception. tailwind-merge must let `max-w-none` WIN, not leave both
    // classes on the box where source order decides the winner by accident.
    const content = (() => {
      render(
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <span tabIndex={0}>wide-trigger</span>
            </TooltipTrigger>
            <TooltipContent className="max-w-none">table</TooltipContent>
          </Tooltip>
        </TooltipProvider>,
      );
      fireEvent.focus(screen.getByText("wide-trigger"));
      return document.querySelector<HTMLElement>("[data-slot='tooltip-content']")!;
    })();

    expect(content.className).toContain("max-w-none");
    expect(content.className).not.toContain("max-w-[var(--tooltip-max-width)]");
  });
});

/**
 * `sideOffset`, `collisionPadding` and the provider's two delays are Floating
 * UI / Radix numbers that reach no DOM attribute, and jsdom cannot observe the
 * resulting position. Pin them at the source, the same way `field-hover.test.ts`
 * reads its stylesheet — honest about pinning the DECLARATION, not the effect.
 */
describe("Tooltip — the offsets and timing", () => {
  const SRC = readFileSync(resolve(__dirname, "./tooltip.tsx"), "utf8");

  it("offsets the bubble off its trigger instead of sitting flush against it", () => {
    const match = /sideOffset = (\d+)/.exec(SRC);
    expect(match, "TooltipContent must default sideOffset").not.toBeNull();
    expect(Number(match![1]), "sideOffset 0 puts the bubble flush on the trigger").toBeGreaterThan(0);
    // --space-1.
    expect(Number(match![1])).toBe(4);
  });

  it("keeps collision padding off the viewport edge and leaves the flip to Radix", () => {
    // --space-2.
    expect(/collisionPadding = 8/.test(SRC)).toBe(true);
    // The automatic top→bottom flip IS the positioning rule; disabling it and
    // hand-rolling a side is exactly what a call site must not do.
    expect(/avoidCollisions=\{false\}/.test(SRC)).toBe(false);
  });

  it("defaults the timing on the wrapper, not only at the app root", () => {
    // Nested providers (ReasonTooltip, ClipTooltip, SubResourceTable,
    // DetailHeader, security-group-cells) never see a value set in
    // src/app/providers.tsx.
    expect(/delayDuration = 500/.test(SRC)).toBe(true);
    expect(/skipDelayDuration = 300/.test(SRC)).toBe(true);
  });
});
