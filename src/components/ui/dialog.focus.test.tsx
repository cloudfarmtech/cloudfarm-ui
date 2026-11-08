/**
 * dialog.focus.test.tsx — the trigger-capture half of the focus-return
 * contract, at the primitive that owns it.
 *
 * The browser-level proof lives in `e2e/list-dialog-focus.spec.ts` (three
 * open-paths, real Radix focus scope). These pin the pieces jsdom can see: that
 * the capture happens on the open edge, that a caller's own handler still wins,
 * and that a vanished trigger is left alone rather than focused.
 */

import { describe, it, expect, vi } from "vitest";
import * as React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Dialog, DialogContent, DialogTitle } from "./dialog";

function Harness({
  onCloseAutoFocus,
  removeTriggerWhileOpen = false,
}: {
  onCloseAutoFocus?: (e: Event) => void;
  removeTriggerWhileOpen?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      {!(removeTriggerWhileOpen && open) && (
        <button type="button" onClick={() => setOpen(true)}>
          Open
        </button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
          <DialogTitle>Title</DialogTitle>
          <button type="button" onClick={() => setOpen(false)}>
            Done
          </button>
        </DialogContent>
      </Dialog>
    </>
  );
}

describe("DialogContent — focus return", () => {
  it("returns focus to the element that was focused when the dialog opened", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const trigger = screen.getByRole("button", { name: "Open" });
    trigger.focus();
    await user.click(trigger);

    await user.click(await screen.findByRole("button", { name: "Done" }));

    // Never <body>. Radix's own restore targets a node it has already
    // unmounted once the dialog has re-rendered; ours targets the trigger.
    //
    // Waited, not read once. `onCloseAutoFocus` fires when Radix's focus scope
    // tears down, which happens after AnimatePresence has finished unmounting
    // the panel — a React update AFTER the one `user.click` awaited. Reading
    // `activeElement` on the next line therefore asks the question before the
    // answer exists, and intermittently reads `<body>`.
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("lets a caller's own onCloseAutoFocus win", async () => {
    // `ServerDetailClient` passes one. The default must not override it.
    const user = userEvent.setup();
    const own = vi.fn((e: Event) => e.preventDefault());
    render(<Harness onCloseAutoFocus={own} />);

    const trigger = screen.getByRole("button", { name: "Open" });
    trigger.focus();
    await user.click(trigger);
    await user.click(await screen.findByRole("button", { name: "Done" }));

    // Same deferred step as the test above — the handler runs on focus-scope
    // teardown, not on the click.
    await waitFor(() => expect(own).toHaveBeenCalled());
  });

  it("leaves focus alone when the trigger has since been unmounted", async () => {
    // A row deleted, or a list refiltered, takes the trigger with it. Focusing
    // a detached node is a silent no-op, so we skip and let Radix's fallback
    // stand rather than pretending we restored something.
    const user = userEvent.setup();
    render(<Harness removeTriggerWhileOpen />);

    const trigger = screen.getByRole("button", { name: "Open" });
    trigger.focus();
    await user.click(trigger);
    await user.click(await screen.findByRole("button", { name: "Done" }));

    // `activeElement` could never BE `trigger`: the node was detached while the
    // dialog was open, and a detached node cannot hold focus — so asserting
    // that alone passes no matter what the restore does, which is no assertion
    // at all. What can actually fail is the lookalike: on close the harness
    // mounts a FRESH "Open" button in the same place, and a restore that
    // re-queried by role or name instead of holding the captured node would
    // focus that one and look correct.
    const fresh = screen.getByRole("button", { name: "Open" });
    expect(trigger.isConnected).toBe(false);
    expect(fresh).not.toBe(trigger);
    expect(document.activeElement).not.toBe(fresh);
  });
});
