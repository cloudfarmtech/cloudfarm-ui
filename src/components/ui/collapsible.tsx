"use client";

import * as React from "react";
import { Collapsible as CollapsiblePrimitive } from "radix-ui";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import { cn } from "@/lib/utils";
import {
  DISCLOSURE_CHEVRON_TURN,
  DISCLOSURE_COLLAPSE,
  DISCLOSURE_EXPAND,
  DISCLOSURE_NO_MOTION,
} from "@/components/ui/disclosure-motion";

// Single show/hide disclosure. Used for the instance Fault traceback, the
// Security-group rule tables and the dialog-tier "Details" disclosures. The
// trigger and content are styled per-screen; this primitive owns open/close,
// and the expand/collapse motion.

/**
 * Whether the disclosure is open, shared from `Collapsible` down to
 * `CollapsibleContent` and `CollapsibleChevron`.
 *
 * Radix keeps this in a scoped context of its own, but a scoped context is not
 * readable from outside the primitive package — and `CollapsibleContent` needs
 * it, because it, not Radix, owns the mount: the Radix content is
 * `forceMount`ed and `AnimatePresence` decides when it goes away, so that the
 * collapse has frames to run in.
 *
 * Mirrored here rather than threaded through props because two consumers
 * (the instance Fault traceback, the port Security-group rows) drive the
 * disclosure UNCONTROLLED — they pass no `open` at all and let Radix hold the
 * state. Reading `open ?? selfOpen` covers both.
 */
const CollapsibleOpenContext = React.createContext(false);

/* ----------------------------- disclosure motion ---------------------------
 *
 * How a disclosure expands and collapses is not decided here. It lives in
 * `ui/disclosure-motion`, shared with `ui/accordion`, so that a "Details"
 * group inside a dialog and a section on a detail page open on exactly the
 * same clock.
 */

function Collapsible({
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof CollapsiblePrimitive.Root>) {
  // Mirror the uncontrolled case so `isOpen` is true whoever owns the state.
  // Radix stays the one that decides — `onOpenChange` fires either way, and the
  // Root is still driven by `isOpen` — this only makes the answer readable to
  // our own content and chevron.
  const [selfOpen, setSelfOpen] = React.useState(defaultOpen ?? false);
  const isOpen = open ?? selfOpen;
  const handleOpenChange = (next: boolean) => {
    if (open === undefined) setSelfOpen(next);
    onOpenChange?.(next);
  };

  return (
    <CollapsibleOpenContext.Provider value={isOpen}>
      <CollapsiblePrimitive.Root
        data-slot="collapsible"
        open={isOpen}
        onOpenChange={handleOpenChange}
        {...props}
      />
    </CollapsibleOpenContext.Provider>
  );
}

function CollapsibleTrigger({
  className,
  ...props
}: React.ComponentProps<typeof CollapsiblePrimitive.Trigger>) {
  return (
    <CollapsiblePrimitive.Trigger
      data-slot="collapsible-trigger"
      className={cn(
        "group flex w-full cursor-pointer items-center border-none bg-transparent p-0 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--color-focus-ring)]",
        className,
      )}
      {...props}
    />
  );
}

type CollapsibleContentProps = React.ComponentProps<typeof CollapsiblePrimitive.Content>;

/**
 * The animated content.
 *
 * `AnimatePresence` is here because the content genuinely LEAVES the DOM when
 * the disclosure is shut — that is Radix's own semantics, and the one worth
 * keeping: a collapsed group in a form dialog holds real fields, and fields
 * that are only clipped out of sight stay in the tab order and stay readable to
 * a screen reader. So the content unmounts, and `AnimatePresence` is what gives
 * the collapse frames to run in before it does.
 *
 * Inside it, `CollapsiblePrimitive.Content` is `forceMount`ed and composed
 * `asChild` onto a `motion.div` — Radix hands its props and its ref down to a
 * real DOM component, exactly as `ui/dialog` composes the dialog panel.
 * `forceMount` is what stops Radix's own `Presence` from deleting the children
 * the instant `open` goes false, which would leave the exit animating an empty
 * box.
 *
 * The caller's own class goes on the INNER element, not on the animated box.
 * A disclosure's styling is its padding and its inner rhythm (both dialog
 * disclosures open with `padding-top: var(--space-3)`), and padding on the
 * animated box is height the box has before the animation starts: the expand
 * would begin 12px tall rather than at nothing, and the collapse would end
 * there — a visible pop at each end, and everything below it jumping by that
 * much. Inside the clip, the same padding is simply part of what slides into
 * view. Both branches build the same two elements so that the structure a
 * caller styles against does not depend on a motion preference.
 *
 * Toggling faster than the animation is safe and needs no guard: the mounted
 * child keeps a stable key, so a re-open mid-collapse hands `AnimatePresence`
 * back the SAME element and motion retargets it from wherever it currently is,
 * rather than mounting a second copy alongside the one still leaving.
 */
function CollapsibleContent({ className, children, ...props }: CollapsibleContentProps) {
  const open = React.useContext(CollapsibleOpenContext);
  const reduced = useReducedMotion();

  // No motion at all under a reduced-motion preference: the content is simply
  // there or not there. A fade would still be movement-free, but the ask is a
  // disclosure that shows and hides, and Radix already does exactly that — so
  // this branch hands the job back rather than animating a duration of zero.
  if (reduced) {
    return (
      <CollapsiblePrimitive.Content
        data-slot="collapsible-content"
        className="overflow-hidden"
        {...props}
      >
        <div className={className}>{children}</div>
      </CollapsiblePrimitive.Content>
    );
  }

  return (
    <AnimatePresence initial={false}>
      {open ? (
        <CollapsiblePrimitive.Content asChild forceMount {...props}>
          <motion.div
            key="collapsible-content"
            data-slot="collapsible-content"
            className="overflow-hidden"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1, transition: DISCLOSURE_EXPAND }}
            exit={{ height: 0, opacity: 0, transition: DISCLOSURE_COLLAPSE }}
          >
            <div className={className}>{children}</div>
          </motion.div>
        </CollapsiblePrimitive.Content>
      ) : null}
    </AnimatePresence>
  );
}

/**
 * The disclosure's chevron, turned by the same open state that drives the
 * content.
 *
 * It lives here rather than in each screen's CSS so that the turn and the
 * expand are one decision, taken once.
 *
 * The two idioms in the product differ only in their angles, so those are the
 * props: a chevron that RESTS pointing right and turns down to open (the dialog
 * disclosures, `-90 → 0`), and one that rests pointing down and turns over
 * (the detail-page rows, `0 → 180`).
 *
 * Callers keep their own class for colour and size. The rotation is written
 * inline by motion and an inline transform beats a class, so a caller must not
 * also declare `transform` for this element.
 */
function CollapsibleChevron({
  className,
  children,
  closedAngle = -90,
  openAngle = 0,
  ...props
}: React.ComponentProps<typeof motion.span> & {
  /** Where the chevron rests while the disclosure is shut. @default -90 */
  closedAngle?: number;
  /** Where it turns to once the disclosure is open. @default 0 */
  openAngle?: number;
}) {
  const open = React.useContext(CollapsibleOpenContext);
  const reduced = useReducedMotion();

  return (
    <motion.span
      data-slot="collapsible-chevron"
      className={className}
      // `initial={false}` so a disclosure that mounts already open shows its
      // chevron turned rather than turning it on arrival.
      initial={false}
      animate={{ rotate: open ? openAngle : closedAngle }}
      transition={reduced ? DISCLOSURE_NO_MOTION : DISCLOSURE_CHEVRON_TURN}
      {...props}
    >
      {children}
    </motion.span>
  );
}

export { Collapsible, CollapsibleTrigger, CollapsibleContent, CollapsibleChevron };
