import { useReducedMotion } from "motion/react";
import type { TargetAndTransition, Transition } from "motion/react";

/**
 * The single spring every button press animates with — regular and compact
 * controls alike, so a press reads the same product-wide.
 */
export const PRESS_SPRING: Transition = {
  type: "spring",
  stiffness: 600,
  damping: 32,
  mass: 0.4,
};

const PRESS_TAP: TargetAndTransition = { scale: 0.98, y: 1, transition: PRESS_SPRING };
const PRESS_TAP_COMPACT: TargetAndTransition = { scale: 0.96, transition: PRESS_SPRING };

export interface PressTapOptions {
  /** Compact icon-only controls get a smaller scale and no `y` nudge. */
  compact?: boolean;
  /** Native `disabled` — this codebase expresses a "loading" button as
   * `disabled={isPending}` (there is no separate `loading` prop anywhere in
   * the API), so gating on `disabled` alone covers both without inventing
   * new surface. */
  disabled?: boolean;
}

/**
 * Centralized press feedback for every Button/IconButton press: a light
 * `scale` (plus a 1px `y` nudge for regular buttons) on `whileTap`, or
 * `undefined` to opt the control out of animating entirely.
 *
 * Under `prefers-reduced-motion` this drops `scale`/`y` from the target
 * ENTIRELY (returns `undefined`) rather than animating a duration of zero —
 * mirrors `useDialogMotion` and `CollapsibleContent`. The remaining pressed
 * feedback then comes from each control's own `active:` background class,
 * plain CSS unaffected by a motion preference — visible relative to the
 * control's resting state (keyboard focus, touch), though each variant's
 * `active:` currently reuses its own `hover:` token, so a desktop mouse
 * press that follows a hover shows no further background change. A visually
 * distinct pressed shade would need its own design token.
 */
export function usePressTap(options: PressTapOptions): TargetAndTransition | undefined {
  const reduced = useReducedMotion();

  if (options.disabled || reduced) return undefined;

  return options.compact ? PRESS_TAP_COMPACT : PRESS_TAP;
}
