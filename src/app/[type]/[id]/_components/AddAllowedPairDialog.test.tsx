/**
 * `AddAllowedPairDialog` stays mounted across opens (its parent renders it
 * unconditionally, toggling only `open`), so this pins the two things a
 * key-remount body must not regress —
 *  - fresh fields on a second open, not the previous open's stale values;
 *  - focus still returns to the trigger, because the remount changes which
 *    `Dialog` root instance is doing the capturing (see the hook's doc comment).
 */
import { describe, it, expect } from "vitest";
import * as React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { AddAllowedPairDialog } from "./AddAllowedPairDialog";

function Harness() {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Add pair
      </button>
      <AddAllowedPairDialog open={open} onClose={() => setOpen(false)} onSubmit={() => setOpen(false)} />
    </>
  );
}

describe("AddAllowedPairDialog — reset on open", () => {
  it("shows fresh defaults on a second open, not the first open's stale value", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole("button", { name: "Add pair" }));
    const ipField = await screen.findByLabelText(/IP address/);
    await user.type(ipField, "10.0.0.5");
    expect(ipField).toHaveValue("10.0.0.5");

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Add pair" }));

    const reopenedIpField = await screen.findByLabelText(/IP address/);
    expect(reopenedIpField).toHaveValue("");
  });

  it("returns focus to the trigger after close", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const trigger = screen.getByRole("button", { name: "Add pair" });
    await user.click(trigger);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));

    expect(document.activeElement).toBe(trigger);
  });
});
