import * as React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect } from "vitest";
import { Dropdown } from "@/components/ui/dropdown";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { ReasonTooltip } from "./reason-tooltip";

// Radix's Tooltip.Root reads its delay/skip config from a TooltipProvider
// ancestor and throws without one. In the app this is mounted once at the
// root (src/app/providers.tsx); tests render ReasonTooltip in isolation, so
// they supply the same provider directly — matching the wrapper pattern
// used for other Radix-tooltip-bearing components (e.g.
// RoutersDetailClient.dash.test.tsx).
function renderWithProvider(ui: React.ReactElement) {
  return render(<TooltipProvider>{ui}</TooltipProvider>);
}

// jsdom has no ResizeObserver, and TooltipContent's Arrow measures itself
// with one (@radix-ui/react-use-size) — the global stub in src/test/setup.ts
// covers it for every test file, so none is needed here.

describe("ReasonTooltip", () => {
  it("renders children with no wrapper when reason is empty", () => {
    const { container } = renderWithProvider(
      <ReasonTooltip>
        <button>Delete</button>
      </ReasonTooltip>,
    );
    // No extra span, no tabIndex — just the button itself.
    expect(container.innerHTML).toBe("<button>Delete</button>");
  });

  it("wraps children in a focusable trigger when reason is set", () => {
    renderWithProvider(
      <ReasonTooltip reason="Detach the volume first.">
        <button disabled>Delete</button>
      </ReasonTooltip>,
    );
    const trigger = screen.getByText("Delete").closest("[tabindex]");
    expect(trigger).toHaveAttribute("tabIndex", "0");
  });

  it("shows the reason on focus (the keyboard path a native title= never had)", async () => {
    renderWithProvider(
      <ReasonTooltip reason="Detach the volume first.">
        <button disabled>Delete</button>
      </ReasonTooltip>,
    );
    const trigger = screen.getByText("Delete").closest("[tabindex]") as HTMLElement;
    fireEvent.focus(trigger);
    expect(await screen.findByText("Detach the volume first.")).toBeInTheDocument();

    // A visible tooltip node alone isn't proof a screen reader announces it —
    // Radix wires that through `aria-describedby` on the trigger pointing at
    // the content's id. Confirm that link actually resolves to the reason
    // text, not just that some DOM node containing it exists somewhere.
    const describedBy = trigger.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toContain(
      "Detach the volume first.",
    );
  });

  it("shows the reason on hover", async () => {
    renderWithProvider(
      <ReasonTooltip reason="Detach the volume first.">
        <button disabled>Delete</button>
      </ReasonTooltip>,
    );
    const trigger = screen.getByText("Delete").closest("[tabindex]") as HTMLElement;
    // Radix's TooltipTrigger opens on `onPointerMove` (not `pointerenter`),
    // gated on `pointerType !== "touch"` — mirror that exactly rather than a
    // synthetic pointerenter, which the trigger never listens for.
    fireEvent.pointerMove(trigger, { pointerType: "mouse" });
    expect(await screen.findByText("Detach the volume first.")).toBeInTheDocument();
  });

  it("never sets a title attribute anywhere", () => {
    const { container } = renderWithProvider(
      <ReasonTooltip reason="Detach the volume first.">
        <button disabled>Delete</button>
      </ReasonTooltip>,
    );
    expect(container.querySelector("[title]")).toBeNull();
  });

  it("works standalone with no TooltipProvider ancestor of its own", async () => {
    // ReasonTooltip carries its own local TooltipProvider so every consumer
    // — including a bare unit test with no provider tree at all — gets a
    // working tooltip without depending on the app root's provider
    // (src/app/providers.tsx). Deliberately NOT using renderWithProvider here.
    render(
      <ReasonTooltip reason="Detach the volume first.">
        <button disabled>Delete</button>
      </ReasonTooltip>,
    );
    const trigger = screen.getByText("Delete").closest("[tabindex]") as HTMLElement;
    expect(trigger).not.toBeNull();
    fireEvent.focus(trigger);
    expect(await screen.findByText("Detach the volume first.")).toBeInTheDocument();
  });
});

// The slottable contract. A parent `asChild` Slot (Radix's DropdownMenu.Trigger,
// DialogTrigger, PopoverTrigger) clones its props and ref onto whatever it is
// given; ReasonTooltip has to hand those to the child element or they vanish.
// Tested once, here at the shared owner — not once per consuming screen.
describe("ReasonTooltip — forwarding props and ref from a parent Slot", () => {
  it("forwards props and ref to the child when there is no reason", () => {
    const ref = React.createRef<HTMLElement>();
    const { container } = renderWithProvider(
      <ReasonTooltip ref={ref} aria-expanded="false" id="from-parent">
        <button>Delete</button>
      </ReasonTooltip>,
    );
    const button = screen.getByRole("button", { name: "Delete" });
    expect(button).toHaveAttribute("id", "from-parent");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(ref.current).toBe(button);
    // Still no wrapper — forwarding must not add a node.
    expect(container.firstElementChild).toBe(button);
  });

  it("forwards to the child, not to the tooltip's wrapper span, when a reason is set", () => {
    // The load-bearing half: trigger identity must not depend on whether the
    // control has an explanation attached. If these landed on the focusable
    // span instead, a disabled control with a reason would become one that
    // opens a menu.
    const ref = React.createRef<HTMLElement>();
    renderWithProvider(
      <ReasonTooltip ref={ref} reason="Read-only in this project." id="from-parent">
        <button disabled>Delete</button>
      </ReasonTooltip>,
    );
    const button = screen.getByRole("button", { name: "Delete" });
    expect(button).toHaveAttribute("id", "from-parent");
    expect(ref.current).toBe(button);
    expect(button.closest("[tabindex]")).not.toHaveAttribute("id", "from-parent");
  });

  it("leaves a non-element child rendering bare rather than slotting it", () => {
    // Radix's Slot THROWS ("failed to slot onto its children") on a single
    // non-element child, so this branch has to stay out of Slot entirely.
    const { container } = renderWithProvider(<ReasonTooltip>Nothing to explain</ReasonTooltip>);
    expect(container.innerHTML).toBe("Nothing to explain");
  });
});

// The composition this component exists for, driven end to end rather than
// asserted as "props were spread": three nested Slots (DropdownMenu.Trigger →
// ReasonTooltip → TooltipTrigger) plus the ref that carries focus return.
describe("ReasonTooltip as a Dropdown's trigger", () => {
  function renderDropdownWithReasonTrigger(reason?: string) {
    return render(
      <Dropdown
        trigger={
          <ReasonTooltip reason={reason}>
            <button type="button">More</button>
          </ReasonTooltip>
        }
        items={[{ label: "Delete", onClick: () => {} }]}
      />,
    );
  }

  it("opens the menu on click and returns focus to the trigger BUTTON", async () => {
    const user = userEvent.setup();
    renderDropdownWithReasonTrigger("Read-only in this project.");

    const trigger = screen.getByRole("button", { name: "More" });
    // The trigger's own aria state proves Radix's props reached the button.
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");

    await user.click(trigger);
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));

    // Specifically the button. `Dropdown`'s `focusTrigger` matches
    // `button, [href], [tabindex]`, which the tooltip's focusable span
    // satisfies too — so asserting only "something got focus" would pass with
    // the ref on the wrong element.
    expect(document.activeElement).toBe(trigger);
  });

  it("keeps a disabled trigger disabled, and still explains it to the keyboard", async () => {
    // The motivating case: the actions control is disabled and the tooltip is
    // the only carrier of why. Two facts are this component's contract and are
    // pinned here — Slot's prop merge lets the child win on non-handlers, so
    // the button keeps its own `disabled`, and the reason still opens on focus
    // of the wrapper span. Both would be different if the forwarded props went
    // to the span instead: the button's disabledness would stop mattering.
    //
    // What is deliberately NOT asserted is whether the menu opens. Radix gates
    // its trigger on its OWN `disabled` prop
    // (@radix-ui/react-dropdown-menu: `if (!disabled && event.button === 0)`),
    // which `Dropdown` does not expose, so a disabled custom trigger is only as
    // inert as the environment's willingness to fire `pointerdown` on a
    // disabled element — jsdom does, browsers do not. That gap belongs to
    // `Dropdown`'s API, not to this forwarding contract.
    render(
      <Dropdown
        trigger={
          <ReasonTooltip reason="You do not own this project.">
            <button type="button" disabled>
              More
            </button>
          </ReasonTooltip>
        }
        items={[{ label: "Delete", onClick: () => {} }]}
      />,
    );

    const trigger = screen.getByRole("button", { name: "More", hidden: true });
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");

    fireEvent.focus(trigger.closest("[tabindex]") as HTMLElement);
    expect(await screen.findByText("You do not own this project.")).toBeInTheDocument();
  });

  it("works the same with no reason attached", async () => {
    const user = userEvent.setup();
    renderDropdownWithReasonTrigger(undefined);

    const trigger = screen.getByRole("button", { name: "More" });
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));

    expect(document.activeElement).toBe(trigger);
  });
});

describe("ReasonTooltip — an enabled control is its own trigger", () => {
  it.each([
    ["a native button", <button key="b">Rotate</button>],
    ["Button", <Button key="b">Rotate</Button>],
    ["IconButton", <IconButton key="b" label="Rotate">↻</IconButton>],
  ])("%s: one Tab stop, and the reason describes the focused button", async (_name, child) => {
    const user = userEvent.setup();
    render(
      <>
        <ReasonTooltip reason="Rotates the key; the old one stops working.">{child}</ReasonTooltip>
        <button>after</button>
      </>,
    );
    const rotate = screen.getByRole("button", { name: "Rotate" });

    await user.tab();
    expect(rotate).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Rotates the key");
    expect(rotate).toHaveAccessibleDescription(/Rotates the key/);

    await user.tab();
    expect(screen.getByRole("button", { name: "after" })).toHaveFocus();
  });

  it("still wraps a disabled Button in a focusable span", async () => {
    const user = userEvent.setup();
    render(
      <ReasonTooltip reason="Detach the volume first.">
        <Button disabled>Delete</Button>
      </ReasonTooltip>,
    );
    await user.tab();
    const focused = document.activeElement as HTMLElement;
    expect(focused.tagName).toBe("SPAN");
    expect(focused).toContainElement(screen.getByRole("button", { name: "Delete" }));
  });
});
