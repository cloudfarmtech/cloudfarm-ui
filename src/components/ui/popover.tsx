"use client";

import * as React from "react";
import { Popover as PopoverPrimitive } from "radix-ui";

import { cn } from "@/lib/utils";

// Popover — thin primitive over Radix's Popover (bundled in the existing
// `radix-ui` package, the same spelling `dialog.tsx`/`tooltip.tsx` already use:
// `import { X as Y } from "radix-ui"`). House style matches
// `dropdown-menu.tsx`'s floating panel (bg-popover / border-default /
// shadow-lg / radius-md) — the two are the same visual object, an anchored
// panel over a trigger, so they read as one system rather than two.
//
// WHY RADIX AND NOT THE HAND-ROLLED `Dropdown`/`combobox.tsx` popovers: those
// predate this primitive and manage their own Escape/outside-click listeners
// directly on `document`, which never joins Radix's own dismissable-layer
// stack. A Radix `Popover` DOES join that stack — the same one `Dialog` is
// built on — so when this popover is mounted INSIDE a Radix `Dialog` (the
// Create secret / Expiration case), Escape closes only the topmost layer (the
// popover) and never bubbles to the dialog underneath.
//
// FOCUS RETURN HAS THE SAME PITFALL `dialog.tsx` GUARDS AGAINST, because it
// comes from the same package: `@radix-ui/react-popover`'s `Content` wraps
// its children in a `FocusScope` from `@radix-ui/react-focus-scope` exactly
// like `Dialog.Content` does, non-modal included — the "capture previously
// focused element" effect re-runs on every render of an OPEN popover (its deps
// include handlers Radix rebuilds every render via `composeEventHandlers`), so
// by the time the calendar grid has moved focus onto a day, THAT is what gets
// captured as "previously focused." Closing then focuses a day button that
// often no longer exists (a different month is showing) or simply isn't the
// trigger, and a keyboard user is dropped at the top of the document — the
// exact failure mode `dialog.tsx`'s long comment documents for Dialog. It is
// handled the same way, at the primitive, so every Popover consumer gets it,
// not one per call site: capture the trigger DURING RENDER on the closed→open edge,
// before the popover has taken focus, and restore to it on close unless the
// caller supplies its own `onCloseAutoFocus`.

// A value, not a ref — see `dialog.tsx`'s note: the capture happens during
// render, and a render React discards must not leave a trigger behind.
const PopoverTriggerFocusContext = React.createContext<HTMLElement | null>(null);

/** Whatever holds focus right now — a real element, never `<body>`. */
function focusedTrigger(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body ? active : null;
}

function Popover({ open, ...props }: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  // Seeded `open: false`, not `open` — see `dialog.tsx`'s identical seeding
  // note: a popover that mounts already open (none do today, but the primitive
  // should not assume) must still treat that first render as the edge, not skip
  // it.
  const [captured, setCaptured] = React.useState<{
    open: boolean;
    trigger: HTMLElement | null;
  }>({ open: false, trigger: null });
  const isOpen = open ?? false;
  // Closing keeps the captured trigger: the content restores focus to it while
  // the close is being committed.
  let trigger = captured.trigger;
  if (isOpen !== captured.open) {
    if (isOpen) trigger = focusedTrigger();
    setCaptured({ open: isOpen, trigger });
  }

  return (
    <PopoverTriggerFocusContext.Provider value={trigger}>
      <PopoverPrimitive.Root data-slot="popover" open={open} {...props} />
    </PopoverTriggerFocusContext.Provider>
  );
}

function PopoverTrigger(props: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

function PopoverAnchor(props: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
}

function useRestoreTriggerFocus() {
  const trigger = React.useContext(PopoverTriggerFocusContext);
  return React.useCallback(
    (event: Event) => {
      // A trigger that vanished (its row was deleted, its list refiltered) is
      // left alone — same call `dialog.tsx` makes, there is nowhere better to
      // send focus than Radix's own fallback.
      if (!trigger || !trigger.isConnected) return;
      event.preventDefault();
      trigger.focus();
    },
    [trigger],
  );
}

function PopoverContent({
  className,
  align = "start",
  sideOffset = 6,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content>) {
  const restoreTriggerFocus = useRestoreTriggerFocus();
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        onCloseAutoFocus={onCloseAutoFocus ?? restoreTriggerFocus}
        className={cn(
          "z-50 w-auto rounded-[var(--radius-md)] border border-[var(--border-default)] bg-popover text-foreground shadow-[var(--shadow-lg)] outline-none",
          className,
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  );
}

export { Popover, PopoverTrigger, PopoverAnchor, PopoverContent };
