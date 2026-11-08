import * as React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { CreateShell, type CreateSection } from "./CreateShell";

const SECTIONS: CreateSection[] = [
  { id: "general", label: "General", collapsible: true, body: <div>General body</div> },
  { id: "advanced", label: "Advanced", collapsible: true, optional: true, body: <div>Advanced body</div> },
];

function setup(overrides: Partial<React.ComponentProps<typeof CreateShell>> = {}) {
  const onOpenChange = vi.fn();
  const onSubmit = vi.fn();
  render(
    <CreateShell
      backHref="/volumes"
      backLabel="Volumes"
      title="Create Volume"
      sections={SECTIONS}
      open={{ general: true, advanced: false }}
      onOpenChange={onOpenChange}
      ctaLabel="Create volume"
      onSubmit={onSubmit}
      {...overrides}
    />,
  );
  return { onOpenChange, onSubmit };
}

describe("CreateShell", () => {
  it("renders the back link, title, and both section bodies (collapsed sections still mount, hidden via CSS)", () => {
    setup();
    expect(screen.getByRole("link", { name: /volumes/i })).toHaveAttribute("href", "/volumes");
    expect(screen.getByRole("heading", { name: "Create Volume" })).toBeInTheDocument();
    expect(screen.getByText("General body")).toBeInTheDocument();
  });

  it("renders a rail item per section", () => {
    setup();
    expect(screen.getByRole("button", { name: /general/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /advanced/i })).toBeInTheDocument();
  });

  it("shows ctaReason and disables the CTA when a section has an error", () => {
    setup({
      sections: [{ ...SECTIONS[0], error: "Instance name is required." }, SECTIONS[1]],
    });
    expect(screen.getByText("Instance name is required.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create volume" })).toBeDisabled();
  });

  it("aggregates to 'N fields need attention' and disables the CTA when more than one section has an error", () => {
    setup({
      sections: [
        { ...SECTIONS[0], error: "Instance name is required." },
        { ...SECTIONS[1], error: "Select at least one network." },
      ],
    });
    expect(screen.getByText("2 fields need attention")).toBeInTheDocument();
    expect(screen.queryByText("Instance name is required.")).not.toBeInTheDocument();
    expect(screen.queryByText("Select at least one network.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create volume" })).toBeDisabled();
  });

  it("shows the single message verbatim (not '1 field needs attention') when exactly one section has an error", () => {
    setup({
      sections: [{ ...SECTIONS[0], error: "Instance name is required." }, SECTIONS[1]],
    });
    expect(screen.getByText("Instance name is required.")).toBeInTheDocument();
    expect(screen.queryByText(/field.*need/i)).not.toBeInTheDocument();
  });

  it("enables the CTA and hides ctaReason when no section has an error", () => {
    setup();
    expect(screen.getByRole("button", { name: "Create volume" })).toBeEnabled();
    expect(screen.queryByText(/is required/i)).not.toBeInTheDocument();
  });

  it("fires onSubmit when the CTA is clicked and enabled", async () => {
    const { onSubmit } = setup();
    const { default: userEvent } = await import("@testing-library/user-event");
    await userEvent.setup().click(screen.getByRole("button", { name: "Create volume" }));
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("renders the footprint slot when provided", () => {
    setup({ footprint: <div data-testid="footprint-slot">42 GiB</div> });
    expect(screen.getByTestId("footprint-slot")).toBeInTheDocument();
  });

  it("a non-collapsible section always renders its body regardless of the open map", () => {
    setup({
      sections: [{ id: "source", label: "Source", collapsible: false, body: <div>Source body</div> }],
      open: {},
    });
    expect(screen.getByText("Source body")).toBeInTheDocument();
  });

  /* ---- the blocking reason reaches assistive technology --------------------
   * One contract test at the shared owner (CONTRIBUTING.md, "Verification") —
   * asserting the wiring, not the wording. jsdom cannot verify that anything is
   * spoken; these assert the markup a screen reader needs in order to speak it. */
  describe("the footer's blocking reason is perceivable", () => {
    // Reproduces every consumer's click-to-reveal sequence: the CTA is live
    // until the first blocked submit, and it is that click which sets the
    // section errors — which is precisely when the browser blurs the button it
    // has just disabled.
    function ClickToReveal() {
      const [touched, setTouched] = React.useState(false);
      return (
        <CreateShell
          backHref="/volumes"
          backLabel="Volumes"
          title="Create Volume"
          sections={[
            { ...SECTIONS[0], error: touched ? "Size must be at least 1 GiB." : undefined },
            SECTIONS[1],
          ]}
          open={{ general: true, advanced: false }}
          onOpenChange={vi.fn()}
          ctaLabel="Create volume"
          onSubmit={() => setTouched(true)}
        />
      );
    }

    const region = () => document.querySelector('[aria-live="polite"]');

    it("keeps the live region mounted with no reason, so a later reason is an announceable change", () => {
      setup();
      const live = region();
      expect(live).not.toBeNull();
      expect(live).toHaveAttribute("aria-atomic", "true");
      expect(live).toBeEmptyDOMElement();
    });

    it("renders the reason inside that same live region", () => {
      setup({ sections: [{ ...SECTIONS[0], error: "Size must be at least 1 GiB." }, SECTIONS[1]] });
      expect(region()).toContainElement(screen.getByText("Size must be at least 1 GiB."));
    });

    it("describes the CTA with the reason (aria-describedby, not a title alone)", () => {
      setup({ sections: [{ ...SECTIONS[0], error: "Size must be at least 1 GiB." }, SECTIONS[1]] });
      const cta = screen.getByRole("button", { name: "Create volume" });
      const describedBy = cta.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      expect(document.getElementById(describedBy as string)).toHaveTextContent(
        "Size must be at least 1 GiB.",
      );
    });

    it("drops aria-describedby when there is no reason", () => {
      setup();
      expect(screen.getByRole("button", { name: "Create volume" })).not.toHaveAttribute(
        "aria-describedby",
      );
    });

    it("moves focus to the reason after a rejected submit, instead of losing it to <body>", async () => {
      render(<ClickToReveal />);
      await userEvent.setup().click(screen.getByRole("button", { name: "Create volume" }));
      const reason = screen.getByText("Size must be at least 1 GiB.");
      expect(reason).toHaveFocus();
      // Programmatically focusable only — never a stop in the tab order.
      expect(reason).toHaveAttribute("tabindex", "-1");
    });

    it("does not steal focus when a reason is present on first paint with no submit attempt", () => {
      setup({ sections: [{ ...SECTIONS[0], error: "Size must be at least 1 GiB." }, SECTIONS[1]] });
      expect(screen.getByText("Size must be at least 1 GiB.")).not.toHaveFocus();
      expect(document.body).toHaveFocus();
    });

    it("does not steal focus from a control the user is on when an error appears after a SUCCESSFUL submit", async () => {
      // Closes the one residual in the submit-attempt flag: a successful submit
      // leaves it armed, because the effect never fires while `ctaReason` stays
      // absent. The activeElement guard is what contains that — without it, an
      // error raised later (here by a control inside a section) would yank focus
      // out of whatever the user is using. Delete the guard and this fails.
      function LateError() {
        const [broken, setBroken] = React.useState(false);
        return (
          <CreateShell
            backHref="/volumes"
            backLabel="Volumes"
            title="Create Volume"
            sections={[
              {
                ...SECTIONS[0],
                error: broken ? "Size must be at least 1 GiB." : undefined,
                body: (
                  <button type="button" onClick={() => setBroken(true)}>
                    Break it
                  </button>
                ),
              },
              SECTIONS[1],
            ]}
            open={{ general: true, advanced: false }}
            onOpenChange={vi.fn()}
            ctaLabel="Create volume"
            onSubmit={() => {}}
          />
        );
      }

      render(<LateError />);
      const user = userEvent.setup();
      // A submit that goes through: no reason appears, so the effect never runs.
      await user.click(screen.getByRole("button", { name: "Create volume" }));
      const breaker = screen.getByRole("button", { name: "Break it" });
      await user.click(breaker);
      expect(screen.getByText("Size must be at least 1 GiB.")).toBeInTheDocument();
      expect(breaker).toHaveFocus();
    });

    it("does not steal focus on a submit the CTA did not block (caller-supplied reason, CTA live)", async () => {
      // A caller may supply `ctaReason` while no section errors (Images does):
      // the CTA stays enabled and the submit goes through, so focus must not move.
      const { onSubmit } = setup({ ctaReason: "Name is required." });
      const cta = screen.getByRole("button", { name: "Create volume" });
      await userEvent.setup().click(cta);
      expect(onSubmit).toHaveBeenCalledOnce();
      expect(screen.getByText("Name is required.")).not.toHaveFocus();
    });
  });
});
