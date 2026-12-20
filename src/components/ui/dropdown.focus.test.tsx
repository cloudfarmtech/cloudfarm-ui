/**
 * dropdown.focus.test.tsx — the focus-return contract, tested ONCE at the
 * shared owner rather than once per consuming screen.
 *
 * Selecting a Dropdown item unmounts the button that was focused. Without this
 * contract, focus would fall to `<body>` on every list screen in the product
 * — and worse, when the item opened a dialog, the dialog would record the
 * doomed menu item as its focus-return target and drop the user at the top of
 * the document after every delete.
 *
 * The ORDER is the load-bearing part: focus must move back to the trigger
 * BEFORE the item's own handler runs, because that handler is what schedules
 * the dialog. React commits after the handler returns, so a dialog mounting
 * later sees the trigger as the focused element and restores to it with no
 * dialog-side co-operation.
 */

import { describe, it, expect, vi } from "vitest";
import * as React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Dropdown } from "./dropdown";

describe("Dropdown — focus return on item selection", () => {
  it("returns focus to the trigger after an item is selected", async () => {
    const user = userEvent.setup();
    render(<Dropdown items={[{ label: "Delete", onClick: () => {} }]} />);

    const trigger = screen.getByRole("button", { name: "Actions" });
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));

    // Never <body>: the menu item that was focused no longer exists.
    expect(document.activeElement).toBe(trigger);
  });

  it("focuses the trigger BEFORE running the item's handler", async () => {
    // The ordering guarantee the dialog case depends on. An item handler that
    // opens a dialog must observe the trigger already focused, so the dialog
    // captures a return target that will still be mounted when it closes.
    const user = userEvent.setup();
    const focusedWhenHandlerRan = vi.fn();

    render(
      <Dropdown
        items={[{ label: "Delete", onClick: () => focusedWhenHandlerRan(document.activeElement) }]}
      />,
    );

    const trigger = screen.getByRole("button", { name: "Actions" });
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));

    expect(focusedWhenHandlerRan).toHaveBeenCalledWith(trigger);
  });

  it("returns focus to a CUSTOM trigger's own focusable element", async () => {
    // Consumers pass their own trigger (a Button, a link). `focusTrigger`
    // queries inside the trigger slot rather than assuming the default dots
    // button, so those screens get the same contract.
    const user = userEvent.setup();
    render(
      <Dropdown
        trigger={<button type="button">More</button>}
        items={[{ label: "Delete", onClick: () => {} }]}
      />,
    );

    const trigger = screen.getByRole("button", { name: "More" });
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));

    expect(document.activeElement).toBe(trigger);
  });

  it("does not move focus when a DISABLED item is clicked", async () => {
    // A disabled item is inert — it must not close the menu or steal focus
    // back to the trigger, or a blocked action would look like it did
    // something. Escape afterwards still restores focus to the trigger, so the
    // click left no selection state behind.
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<Dropdown items={[{ label: "Delete", disabled: true, onClick }]} />);

    const trigger = screen.getByRole("button", { name: "Actions" });
    await user.click(trigger);
    const item = screen.getByRole("menuitem", { name: "Delete" });
    await user.click(item);

    expect(onClick).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(document.activeElement).not.toBe(trigger);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });

  it("still returns focus to the trigger on Escape", async () => {
    // The Escape path — pinned so the item-selection path cannot regress it.
    const user = userEvent.setup();
    render(<Dropdown items={[{ label: "Delete", onClick: () => {} }]} />);

    const trigger = screen.getByRole("button", { name: "Actions" });
    await user.click(trigger);
    await user.keyboard("{Escape}");

    expect(document.activeElement).toBe(trigger);
  });
});

// Radix changes the mechanism behind the contract above, so these pin the
// observable end state under Radix's own focus and keyboard handling:
describe("Dropdown — Radix-specific focus/keyboard mechanics", () => {
  it("leaves focus on whatever the handler focused, not the trigger", async () => {
    // The "focuses the trigger BEFORE running the item's handler" test above
    // only samples `document.activeElement` at handler-run time — it is blind
    // to Radix's OWN `onCloseAutoFocus`, which fires later, on close, and
    // (unguarded) would restore focus to the trigger a second time after the
    // handler's own target has already taken it.
    //
    // Caveat: this assertion passes in jsdom whether or not the
    // `suppressCloseFocusRef` guard in `dropdown.tsx` is present — Radix's
    // composed `onCloseAutoFocus` default does not re-fire here, with either a
    // plain untrapped target or a real, modal `DialogShell` (whose own trapped
    // `FocusScope` would additionally self-heal a stray refocus regardless).
    // React Testing Library flushes effects synchronously in a way real browser paint/animation
    // timing does not, which is very likely why the race this guards against
    // surfaces only in `e2e/list-dialog-focus.spec.ts`, in an actual browser.
    // This test pins the observable, required end state (the handler's own
    // focus target wins) rather than the mechanism, but it is not proof the
    // `suppressCloseFocusRef` guard is load-bearing at the unit level — that
    // proof is the e2e spec.
    function Harness() {
      const [handlerFocusTarget, setHandlerFocusTarget] = React.useState(false);
      const inputRef = React.useRef<HTMLInputElement>(null);
      React.useLayoutEffect(() => {
        if (handlerFocusTarget) inputRef.current?.focus();
      }, [handlerFocusTarget]);
      return (
        <>
          <Dropdown items={[{ label: "Delete", onClick: () => setHandlerFocusTarget(true) }]} />
          {handlerFocusTarget ? <input ref={inputRef} aria-label="handler target" /> : null}
        </>
      );
    }
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole("button", { name: "Actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));

    const target = await screen.findByRole("textbox", { name: "handler target" });
    expect(document.activeElement).toBe(target);
  });

  it("Tab closes the menu and returns focus to the trigger", async () => {
    // Radix's own menu `preventDefault()`s Tab inside the content but does
    // NOT close on it (per `@radix-ui/react-menu`'s source);
    // `dropdown.tsx`'s own `onKeyDown` is what makes Tab close here.
    const user = userEvent.setup();
    render(<Dropdown items={[{ label: "Delete", onClick: () => {} }]} />);
    const trigger = screen.getByRole("button", { name: "Actions" });

    await user.click(trigger);
    await screen.findByRole("menu");
    await user.keyboard("{Tab}");

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });

  it("ArrowDown/Home/End reach a disabled item, which does not activate", async () => {
    // A disabled item stays in Radix's roving sequence, so a keyboard user
    // reaches it and hears it is unavailable; Enter and Space on it do nothing.
    const user = userEvent.setup();
    const onDisabled = vi.fn();
    render(
      <Dropdown
        items={[
          { label: "First", onClick: () => {} },
          { label: "Disabled", disabled: true, onClick: onDisabled },
          { label: "Last", onClick: () => {} },
        ]}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Actions" }));
    const first = await screen.findByRole("menuitem", { name: "First" });
    const disabled = screen.getByRole("menuitem", { name: "Disabled" });
    const last = screen.getByRole("menuitem", { name: "Last" });
    expect(first).toHaveFocus();

    await user.keyboard("{ArrowDown}");
    expect(disabled).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(onDisabled).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeInTheDocument();

    await user.keyboard("{ArrowDown}");
    expect(last).toHaveFocus();

    await user.keyboard("{Home}");
    expect(first).toHaveFocus();

    await user.keyboard("{End}");
    expect(last).toHaveFocus();
  });

  it("opens on the first ENABLED item when a disabled one leads the list", async () => {
    const user = userEvent.setup();
    render(
      <Dropdown
        items={[
          { label: "Disabled", disabled: true, onClick: () => {} },
          { label: "Enabled", onClick: () => {} },
        ]}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Actions" }));
    expect(await screen.findByRole("menuitem", { name: "Enabled" })).toHaveFocus();
  });

  it("opens on the first item when every item is disabled", async () => {
    const user = userEvent.setup();
    render(
      <Dropdown
        items={[
          { label: "Only", disabled: true, onClick: () => {} },
          { label: "Other", disabled: true, onClick: () => {} },
        ]}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Actions" }));
    expect(await screen.findByRole("menuitem", { name: "Only" })).toHaveFocus();
  });
});
