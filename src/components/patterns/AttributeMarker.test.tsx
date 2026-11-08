import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";

import { AttributeMarker } from "./AttributeMarker";

// AttributeMarker routes its reason through ReasonTooltip, whose
// Tooltip.Root reads delay/skip config from a TooltipProvider ancestor and
// throws without one. In the app this is mounted once at the root
// (src/app/providers.tsx); tests render AttributeMarker in isolation, so
// they supply the same provider directly — matching reason-tooltip.test.tsx.
function renderWithProvider(ui: React.ReactElement) {
  return render(<TooltipProvider>{ui}</TooltipProvider>);
}

// jsdom has no ResizeObserver, and TooltipContent's Arrow measures itself
// with one (@radix-ui/react-use-size) — the global stub in src/test/setup.ts
// covers it for every test file, so none is needed here.

describe("AttributeMarker", () => {
  it("renders its one word", () => {
    renderWithProvider(<AttributeMarker label="Locked" reason="Deletion is prevented." />);
    expect(screen.getByText("Locked")).toBeInTheDocument();
  });

  it("carries the reason as the accessible name", () => {
    renderWithProvider(<AttributeMarker label="Default" reason="It cannot be deleted." />);
    const marker = screen.getByRole("note");
    expect(marker).toHaveAccessibleName("Default — It cannot be deleted.");
  });

  it("shows the reason as an accessible tooltip, not a title attribute", async () => {
    const { container } = renderWithProvider(
      <AttributeMarker
        label="Default"
        reason="The default security group — it can’t be deleted"
      />,
    );
    const trigger = screen.getByText("Default").closest("[tabindex]") as HTMLElement;
    expect(trigger).not.toBeNull();
    // Exactly one tab stop per marker — ReasonTooltip's own trigger span,
    // not a second one nested on the role="note" element it wraps.
    expect(container.querySelectorAll("[tabindex]")).toHaveLength(1);
    fireEvent.focus(trigger);
    expect(
      await screen.findByText("The default security group — it can’t be deleted"),
    ).toBeInTheDocument();
    expect(screen.getByRole("note")).not.toHaveAttribute("title");
  });

  it("is never toned — the tier is one muted treatment everywhere", () => {
    const { container } = renderWithProvider(
      <AttributeMarker label="Managed" reason="Service-owned." />,
    );
    expect((container.firstElementChild as HTMLElement).getAttribute("style")).toBeNull();
  });

  it("omits the reason (no title, no aria-label) for a plain classification word", () => {
    render(<AttributeMarker label="Compute optimized" />);
    const marker = screen.getByText("Compute optimized");
    expect(marker).not.toHaveAttribute("title");
    expect(marker).not.toHaveAttribute("aria-label");
  });

  it("changes only padding/type size between the sm and md steps", () => {
    const { container: sm } = render(<AttributeMarker label="Default" size="sm" />);
    const { container: md } = render(<AttributeMarker label="Default" size="md" />);
    expect(sm.firstElementChild?.className).not.toEqual(md.firstElementChild?.className);
  });

  it("renders an authored icon before the label", () => {
    render(<AttributeMarker label="Affinity" icon={<svg data-testid="marker-icon" />} />);
    const marker = screen.getByRole("note");
    expect(marker.querySelector('[data-testid="marker-icon"]')).toBeInTheDocument();
    expect(marker.textContent).toBe("Affinity");
  });
});
