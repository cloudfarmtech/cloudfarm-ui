/**
 * popover.focus.test.tsx — the trigger-capture half of the focus-return
 * contract, at the primitive that owns it. Mirrors `dialog.focus.test.tsx`
 * exactly: `@radix-ui/react-popover`'s `Content` wraps in the same
 * `FocusScope` that makes Dialog lose its trigger, so the remedy is the same
 * shape.
 */
import { describe, it, expect, vi } from "vitest";
import * as React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Popover, PopoverTrigger, PopoverContent } from "./popover";

function Harness({ onCloseAutoFocus }: { onCloseAutoFocus?: (e: Event) => void }) {
  const [open, setOpen] = React.useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>Open</PopoverTrigger>
      <PopoverContent onCloseAutoFocus={onCloseAutoFocus}>
        <button type="button" autoFocus>
          Inside
        </button>
      </PopoverContent>
    </Popover>
  );
}

describe("PopoverContent — focus return", () => {
  it("returns focus to the trigger when Escape closes the popover", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const trigger = screen.getByRole("button", { name: "Open" });
    await user.click(trigger);
    // Content took focus (autoFocus on its own child) — the exact condition
    // that defeats Radix's own restore.
    expect(document.activeElement).toBe(await screen.findByRole("button", { name: "Inside" }));

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("button", { name: "Inside" })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });

  it("lets a caller's own onCloseAutoFocus win", async () => {
    const user = userEvent.setup();
    const own = vi.fn((e: Event) => e.preventDefault());
    render(<Harness onCloseAutoFocus={own} />);

    const trigger = screen.getByRole("button", { name: "Open" });
    await user.click(trigger);
    await user.keyboard("{Escape}");

    expect(own).toHaveBeenCalled();
  });
});
