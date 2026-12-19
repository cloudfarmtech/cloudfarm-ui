"use client";

import * as React from "react";
import { motion, useReducedMotion } from "motion/react";
import type { Transition, Variants } from "motion/react";

import { cn } from "@/lib/utils";

// Switch. On-fill uses Info-blue (--color-info), not primary. Focus uses the focus
// tokens (--color-ring border + --color-focus-ring ring), never primary.

/**
 * The thumb travels with a layout animation, not a `translate-x` class: the
 * track flips its `justify-*` and motion springs the thumb between the two
 * resting positions. `visualDuration` is the time to first ARRIVE at the far
 * side (not the time to settle), so a low `bounce` lands snappy without
 * wobbling.
 */
export const THUMB_SPRING: Transition = {
  type: "spring",
  visualDuration: 0.22,
  bounce: 0.2,
};

/** Press feedback, propagated from the track's `whileTap`. */
const THUMB_PRESS: Variants = {
  pressed: { scale: 0.85 },
};

export interface SwitchProps {
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  readOnly?: boolean;
  label?: React.ReactNode;
  hint?: React.ReactNode;
  "aria-label"?: string;
  className?: string;
  id?: string;
}

export const Switch = React.forwardRef<HTMLButtonElement, SwitchProps>(
  (
    {
      checked = false,
      onChange,
      onCheckedChange,
      disabled,
      readOnly,
      label,
      hint,
      className,
      id,
      ...props
    },
    ref,
  ) => {
    const generatedLabelId = React.useId();
    // When a visible label is present but no explicit aria-label is passed,
    // associate the label to the button so the switch is never nameless.
    const labelId =
      label != null && props["aria-label"] == null
        ? generatedLabelId
        : undefined;

    const inert = disabled || readOnly;
    const reduced = useReducedMotion();
    // Under `prefers-reduced-motion` the thumb still lands in the right place —
    // the `justify-*` flip alone puts it there — it just gets there instantly.
    // Same opt-out shape the dialog and the collapsible use: drop the animation
    // entirely rather than animate a duration of zero.
    const animated = !reduced && !inert;

    const toggle = () => {
      if (inert) return;
      const next = !checked;
      onChange?.(next);
      onCheckedChange?.(next);
    };

    const control = (
      <motion.button
        ref={ref}
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-readonly={readOnly || undefined}
        aria-labelledby={labelId}
        disabled={disabled}
        onClick={toggle}
        // Propagates the "pressed" label down to the thumb's own variants.
        whileTap={animated ? "pressed" : undefined}
        className={cn(
          "inline-flex h-[20px] w-[34px] shrink-0 items-center rounded-[var(--radius-full)] border outline-none transition-colors",
          checked
            ? "justify-end border-[var(--color-info)] bg-[var(--color-info)]"
            : "justify-start border-[var(--border-strong)] bg-card",
          "focus-visible:border-[var(--color-ring)] focus-visible:ring-[3px] focus-visible:ring-[var(--color-focus-ring)]",
          "disabled:cursor-not-allowed disabled:opacity-50",
          readOnly && "cursor-default",
          className,
        )}
        {...props}
      >
        {/* Static flex child, not absolutely positioned: `items-center` on the
            track centres the thumb whatever the border adds, so the vertical
            offset cannot drift out of sync with the track's box.
            Two spans, not one: the outer carries the layout animation — which
            here only ever translates, so nothing distorts — and the inner one
            owns the press scale, keeping a transform off the layout element. */}
        <motion.span
          aria-hidden="true"
          layout={animated}
          transition={THUMB_SPRING}
          className="mx-[2px] size-[14px] shrink-0"
        >
          <motion.span
            variants={THUMB_PRESS}
            transition={THUMB_SPRING}
            className={cn(
              "block size-full rounded-[var(--radius-full)] transition-colors",
              checked
                ? "bg-[var(--color-on-primary)]"
                : "bg-[var(--border-strong)]",
            )}
          />
        </motion.span>
      </motion.button>
    );

    if (label == null && hint == null) return control;

    return (
      <span
        className={cn(
          "inline-flex gap-[var(--space-2)]",
          hint ? "items-start" : "items-center",
        )}
      >
        {control}
        <span className="inline-flex flex-col gap-[2px]">
          {label != null ? (
            <span
              id={labelId}
              onClick={toggle}
              className={cn(
                "font-[family-name:var(--font-body)] text-[length:var(--fs-sm)] leading-[var(--lh-relaxed)]",
                disabled
                  ? "cursor-not-allowed text-[var(--text-muted)]"
                  : readOnly
                    ? "cursor-default text-[var(--text-body)]"
                    : "cursor-pointer text-[var(--text-body)]",
              )}
            >
              {label}
            </span>
          ) : null}
          {hint != null ? (
            <span className="font-[family-name:var(--font-body)] text-[length:var(--fs-xs)] leading-[1.45] text-[var(--text-muted)]">
              {hint}
            </span>
          ) : null}
        </span>
      </span>
    );
  },
);
Switch.displayName = "Switch";
