/**
 * dropdown-menu.focus.test.tsx — the focus-return contract for the lightweight
 * menu, tested ONCE at the shared owner rather than once per consuming screen.
 *
 * The sibling `Dropdown` (`dropdown.focus.test.tsx`) carries the same contract.
 * Selecting an item unmounts `DropdownMenuContent` and with it the button that
 * was focused, so without it focus would fall to `<body>` — and when the item
 * opened a dialog, that dialog would record the doomed row as its focus-return
 * target and drop the user at the top of the document on close. The Images,
 * Routers, Ports and Kubernetes detail screens each open a dialog straight
 * from a `DropdownMenuItem`.
 *
 * The ORDER is the load-bearing part: focus must move back to the trigger
 * BEFORE the item's own handler runs, because that handler is what schedules
 * the dialog. `.focus()` is synchronous DOM and React has not flushed the
 * handler's state updates yet, so a dialog mounting later sees the trigger as
 * the focused element and restores to it with no dialog-side co-operation.
 */

import { describe, it, expect, vi } from "vitest";
import * as React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "./dropdown-menu";

function renderMenu(onSelect: () => void) {
  return render(
    <DropdownMenu>
      <DropdownMenuTrigger>More</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem onSelect={onSelect}>Delete</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>,
  );
}

describe("DropdownMenu — focus return on item selection", () => {
  it("returns focus to the trigger after an item is selected", async () => {
    const user = userEvent.setup();
    renderMenu(() => {});

    const trigger = screen.getByRole("button", { name: "More" });
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));

    // Never <body>: the menu item that was focused no longer exists.
    expect(document.activeElement).toBe(trigger);
  });

  it("focuses the trigger BEFORE running the item's handler", async () => {
    // The ordering guarantee the dialog case depends on, and the assertion that
    // actually pins this defect. An item handler that opens a dialog must
    // observe the trigger already focused, so the dialog captures a return
    // target that will still be mounted when it closes.
    const user = userEvent.setup();
    const focusedWhenHandlerRan = vi.fn();
    renderMenu(() => focusedWhenHandlerRan(document.activeElement));

    const trigger = screen.getByRole("button", { name: "More" });
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));

    expect(focusedWhenHandlerRan).toHaveBeenCalledWith(trigger);
  });

  it("still registers the trigger when a consumer forwards its own ref", async () => {
    // Consumers style and instrument the trigger (`data-action-more` on the
    // instance action bar); a forwarded ref must not displace the menu's own
    // registration, or `focusTrigger` has nowhere to send focus.
    const user = userEvent.setup();
    const ownRef = React.createRef<HTMLButtonElement>();
    const focusedWhenHandlerRan = vi.fn();

    render(
      <DropdownMenu>
        <DropdownMenuTrigger ref={ownRef}>More</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem
            onSelect={() => focusedWhenHandlerRan(document.activeElement)}
          >
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    const trigger = screen.getByRole("button", { name: "More" });
    expect(ownRef.current).toBe(trigger);

    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));

    expect(focusedWhenHandlerRan).toHaveBeenCalledWith(trigger);
  });
});
