/**
 * date-picker.focus.test.tsx — the highest-risk interaction of this control:
 * a Radix `Popover` (this control's own) mounted INSIDE a Radix `Dialog`
 * (`FormDialog`'s own shell, and every raw `DialogContent` consumer). Escape
 * must close only the popover, leave the dialog open, and return focus to the
 * DatePicker's own trigger — never bubble to close the dialog underneath, and
 * never drop focus to <body> or the calendar's own (unmounted) focused day.
 */
import { describe, it, expect } from "vitest";
import * as React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { DatePicker } from "./date-picker";

function Harness() {
  const [value, setValue] = React.useState("");
  return (
    <Dialog open onOpenChange={() => {}}>
      <DialogContent>
        <DialogTitle>Create secret</DialogTitle>
        <label htmlFor="cf-secret-expiration">Expiration</label>
        <DatePicker id="cf-secret-expiration" value={value} onChange={setValue} />
      </DialogContent>
    </Dialog>
  );
}

describe("DatePicker's Popover nested in a Dialog — Escape ordering", () => {
  it("Escape closes only the popover, leaves the dialog open, and returns focus to the DatePicker trigger", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    // The trigger's accessible name resolves from <label htmlFor> — it is a
    // real <button>, so this needed none of DateTimeField's role="group"
    // plumbing.
    const trigger = screen.getByRole("button", { name: "Expiration" });
    await user.click(trigger);

    // The popover is open — the calendar grid is present, and mount autofocus
    // (Radix's own FocusScope, racing RDP's `autoFocus`) has already moved DOM
    // focus onto something INSIDE the popover panel — a nav chevron or a day
    // button, whichever mount-focus effect wins is not the point. This is the
    // condition Dialog's own focus-restore has to survive: the "previously
    // focused element" a naive implementation would capture is that inner
    // control, not the trigger.
    const grid = await screen.findByRole("grid");
    const panel = document.querySelector('[data-slot="popover-content"]');
    expect(grid).toBeInTheDocument();
    expect(panel).not.toBeNull();
    expect(document.activeElement).not.toBe(trigger);
    expect(panel!.contains(document.activeElement)).toBe(true);

    await user.keyboard("{Escape}");

    // The popover is gone…
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    // …the DIALOG is still open (Escape did not bubble to it)…
    expect(screen.getByText("Create secret")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expiration" })).toBeInTheDocument();
    // …and focus landed back on the DatePicker's own trigger, not <body> and
    // not the dialog's outer chrome.
    expect(document.activeElement).toBe(trigger);
  });
});
