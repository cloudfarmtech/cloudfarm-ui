import * as React from "react";

/**
 * The `key` for a dialog's stateful body — remount it fresh on every
 * MEANINGFUL open, instead of an effect that resets state after the fact and
 * shows the user a stale value for a frame.
 *
 * A dialog's `open` prop toggling on its own is not enough to key by directly:
 * `open` flips both ways, and this codebase's dialog chrome
 * (`components/ui/dialog.tsx`) plays a close animation on the SAME mounted
 * instance driven by `AnimatePresence` — `DialogContent` renders
 * `{open ? <DialogSurfaces key="dialog"/> : null}` internally, so if the
 * caller's own body remounts on the close edge too, the exiting instance is
 * torn down with no frames to animate in. The counter here only advances on
 * the false→true edge, so `key` is stable across a close (the exit animation
 * plays undisturbed) and changes exactly once per fresh open (the body mounts
 * clean).
 *
 * `target` covers the case where the dialog is reused for a different row
 * without ever fully closing (e.g. `editing` swaps while `open` stays true) —
 * folded into the key so that edge also remounts, not just the open edge.
 *
 * Implemented as a guarded render update (the same escape hatch
 * `ConfirmDialog` already uses to clear its confirm gate on close), not an
 * effect: the counter has no rendered value of its own, so there is nothing
 * for a delayed effect to show stale for a frame.
 */
export function useDialogResetKey(open: boolean, target: string | number = ""): string {
  const [wasOpen, setWasOpen] = React.useState(open);
  const [epoch, setEpoch] = React.useState(0);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setEpoch((n) => n + 1);
  }
  return `${epoch}:${target}`;
}
