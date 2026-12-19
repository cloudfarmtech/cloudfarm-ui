import type { TargetAndTransition, Transition } from "motion/react";

/* ---------------------------------------------------------------------------
 * disclosure-motion.ts — ONE definition of how a disclosure expands and
 * collapses, for every disclosure in the product.
 *
 * Three primitives read it: `ui/collapsible` (the dialog-tier "Details" and
 * "Advanced" groups, the instance Fault traceback, the Security-group rule
 * tables), `ui/accordion` (the detail-page sections) and `ui/disclosure-reveal`
 * (disclosures that are plain conditional rendering, not a Radix primitive).
 * They are the same gesture at different scales, so they move on the same
 * clock — a section on a server page and a disclosure inside a dialog must not
 * feel like two different products.
 *
 * Height, opacity and the chevron's turn — nothing else. No `scale`: scaling a
 * block of text stretches the glyphs for the length of the animation, where
 * animating the height of a clipped box moves the same fully-drawn text into
 * view. No spring: a disclosure changes the height of everything below it (in
 * a dialog, the footer; on a detail page, every section under this one), and a
 * spring's settle would keep that creeping after the block has visibly
 * arrived. No offset on the content either — the reveal IS the clip opening,
 * not the text sliding in behind it. And nothing staggered: the rows of a
 * section arrive together, as one block.
 *
 * Every value carries its own `type: "tween"` rather than one at the top,
 * because a value's transition merges with its parent's: a single stray `type`
 * up there would be inherited by values whose durations are then read on the
 * wrong clock.
 * ------------------------------------------------------------------------- */

/** Decelerating — the block covers most of its travel immediately, then eases in to rest. */
export const EASE_DISCLOSURE = [0.22, 1, 0.36, 1] as const;

/**
 * Expanding: 260ms of height under a 160ms fade held back by 40ms, so the
 * content does not start resolving until the box has somewhere to put it.
 */
export const DISCLOSURE_EXPAND: Transition = {
  height: { type: "tween", duration: 0.26, ease: EASE_DISCLOSURE },
  opacity: { type: "tween", duration: 0.16, delay: 0.04, ease: EASE_DISCLOSURE },
};

/** Collapsing: the content fades out in 100ms, well inside the 200ms the box takes to close over it. */
export const DISCLOSURE_COLLAPSE: Transition = {
  height: { type: "tween", duration: 0.2, ease: EASE_DISCLOSURE },
  opacity: { type: "tween", duration: 0.1, ease: EASE_DISCLOSURE },
};

/**
 * The content box's three states, shared by every disclosure's animated box:
 * closed is no height and no opacity, open is its natural height.
 */
export const DISCLOSURE_CLOSED: TargetAndTransition = { height: 0, opacity: 0 };
export const DISCLOSURE_OPEN: TargetAndTransition = {
  height: "auto",
  opacity: 1,
  transition: DISCLOSURE_EXPAND,
};
export const DISCLOSURE_CLOSING: TargetAndTransition = {
  height: 0,
  opacity: 0,
  transition: DISCLOSURE_COLLAPSE,
};

/** The chevron's turn between the two states — shorter than the height, so it is never the thing still moving. */
export const DISCLOSURE_CHEVRON_TURN: Transition = {
  type: "tween",
  duration: 0.18,
  ease: EASE_DISCLOSURE,
};

/** Under `prefers-reduced-motion` the chevron changes angle without travelling. */
export const DISCLOSURE_NO_MOTION: Transition = { duration: 0 };
