"use client";

/**
 * DisclosureReveal — the disclosure expand/collapse for content that is NOT a
 * Radix disclosure.
 *
 * `ui/collapsible` and `ui/accordion` already move on `disclosure-motion.ts`.
 * Some disclosures, though, are plain conditional rendering: the Load Balancers
 * tree reveals a listener's Pools band and its rows as SIBLINGS of the listener
 * row, not as children of a Radix Content, because the flat row list is what
 * gives every node one border rule and one depth-driven left pad. Without this,
 * the subtree would simply appear and everything below it would jump, while
 * every other disclosure in the product eases open.
 *
 * So the gesture is shared rather than the primitive: same clock, same easing,
 * same reduced-motion behaviour, no second definition of how a disclosure
 * moves. Reach for `Collapsible` when the content can be a child of its
 * trigger's container; reach for this when it cannot.
 *
 * `AnimatePresence initial={false}` means a subtree that starts open (the LB
 * tree defaults fully expanded — it IS the management surface) is simply there
 * on first paint, with no animation storm on page load.
 *
 * The caller's class goes on the INNER element, never on the animated box:
 * padding on the box is height it has before the animation starts, which pops
 * at both ends. Same rule as `CollapsibleContent`, and the same reason.
 */

import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import {
  DISCLOSURE_CLOSED,
  DISCLOSURE_CLOSING,
  DISCLOSURE_OPEN,
} from "./disclosure-motion";

export function DisclosureReveal({
  open,
  className,
  children,
}: {
  open: boolean;
  /** Class for the inner element — the caller's own padding and rhythm. */
  className?: string;
  children: React.ReactNode;
}) {
  const reduced = useReducedMotion();
  const content = <div className={className}>{children}</div>;

  // No motion at all under a reduced-motion preference: the content is simply
  // there or not there, as plain conditional rendering does.
  if (reduced) {
    return open ? <div data-slot="disclosure-reveal">{content}</div> : null;
  }

  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          key="disclosure-reveal"
          data-slot="disclosure-reveal"
          className="overflow-hidden"
          initial={DISCLOSURE_CLOSED}
          animate={DISCLOSURE_OPEN}
          exit={DISCLOSURE_CLOSING}
        >
          {content}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
