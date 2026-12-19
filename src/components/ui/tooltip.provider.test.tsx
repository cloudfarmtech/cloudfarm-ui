/**
 * tooltip.provider.test.tsx — every Tooltip shares the nearest TooltipProvider
 * (so the app root's timing and skip window reach every tooltip), and a
 * Tooltip with no provider above it still works on its own.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip";

describe("Tooltip provider sharing", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("works with no provider above it", async () => {
    render(
      <Tooltip>
        <TooltipTrigger>alone</TooltipTrigger>
        <TooltipContent>alone tip</TooltipContent>
      </Tooltip>,
    );
    fireEvent.focus(screen.getByText("alone"));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("alone tip");
  });

  it("ReasonTooltip takes its timing from the provider above it, not a provider of its own", () => {
    vi.useFakeTimers();
    render(
      <TooltipProvider delayDuration={0}>
        <ReasonTooltip reason="why it is disabled">
          <span>badge</span>
        </ReasonTooltip>
      </TooltipProvider>,
    );
    fireEvent.pointerMove(screen.getByText("badge").parentElement as HTMLElement, { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole("tooltip")).toHaveTextContent("why it is disabled");
  });
});
