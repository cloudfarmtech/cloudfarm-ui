"use client";

import * as React from "react";
import { LayoutGroup, motion, useReducedMotion } from "motion/react";
import type { Transition } from "motion/react";

// Compact single-select toggle: a muted track with the active option lifted
// onto a white pill. Use for binary / short either-or choices (boot source,
// IP mode, auth method). Controlled via `value` + `onChange(value)`.

/**
 * The pill TRAVELS; it does not blink out of one segment and into the next.
 * A single `motion.span` carries the lifted surface for the whole control and
 * moves between segments on a shared `layoutId`, so the eye follows the
 * selection across the track instead of re-finding it. Same gesture the switch
 * thumb makes (`ui/switch`), so it moves on the same clock — a lifted element
 * sliding between resting positions must not feel like two different products.
 *
 * The label colour is deliberately left on its CSS `transition`: it crossfades
 * underneath while the pill is still in flight, so the segment being left has
 * already dimmed by the time the surface clears it.
 *
 * No `whileTap` press scale to go with it, unlike Button/IconButton: a scale
 * on the segment is a transform on the pill's own ancestor, and the pill would
 * then project into a box that is still shrinking for part of its flight.
 * `ui/switch` keeps transforms off its layout element for the same reason. The
 * travel is the feedback.
 */
const PILL_SPRING: Transition = {
  type: "spring",
  // Time to first ARRIVE at the next segment, not the time to settle — a low
  // `bounce` lands snappy on a control this small without wobbling.
  visualDuration: 0.22,
  bounce: 0.2,
};

export interface SegmentedOption {
  label: React.ReactNode;
  value: string;
  /** Optional leading icon node. */
  icon?: React.ReactNode;
}

export interface SegmentedControlProps {
  value?: string;
  onChange?: (value: string) => void;
  options: SegmentedOption[];
  size?: "sm" | "md";
  disabled?: boolean;
  fullWidth?: boolean;
  /** Wire this to an enclosing field's label so `<label htmlFor>` has a target.
   *  Without it a FormDialog field renders a label pointing at nothing. */
  id?: string;
  "aria-label"?: string;
  style?: React.CSSProperties;
}

/**
 * `minH` is the control's own box height, and `sm`'s is the `sm` Button's
 * `min-h-[28px]` — the two are always adjacent (the resource-list toolbar puts
 * Refresh, the auto-refresh cadence and Columns in one row, and that toolbar is
 * this variant's only caller). Sized from its padding alone it would come out
 * at ~35px, 7px taller than every button beside it. The buttons stretch to fill
 * the box, so the travelling pill still covers a whole segment.
 */
const SIZES: Record<"sm" | "md", { pad: string; fs: string; gap: number; minH?: number }> = {
  sm: { pad: "0 12px", fs: "var(--fs-sm)", gap: 6, minH: 28 },
  md: { pad: "7px 15px", fs: "0.8125rem", gap: 7 },
};

export function SegmentedControl({
  value,
  onChange,
  options,
  size = "md",
  disabled = false,
  fullWidth = false,
  id,
  "aria-label": ariaLabel,
  style,
}: SegmentedControlProps) {
  const s = SIZES[size] ?? SIZES.md;
  const reduced = useReducedMotion();
  // Namespaces the pill to THIS control. A create form routinely renders two
  // segmented controls at once (boot source and IP mode on the server form);
  // a bare `layoutId` would let the pill fly from one control into the other.
  const layoutNamespace = React.useId();
  // Under `prefers-reduced-motion` the pill still lands in the right segment —
  // dropping `layoutId` leaves it mounting exactly where it belongs — it just
  // gets there instantly. Same opt-out shape the switch and the dialog use:
  // drop the animation entirely rather than animate a duration of zero.
  const animated = !reduced && !disabled;

  return (
    <LayoutGroup id={layoutNamespace}>
      <div
        id={id}
        role="tablist"
        aria-label={ariaLabel}
        style={{
          display: fullWidth ? "flex" : "inline-flex",
          width: fullWidth ? "100%" : "auto",
          alignSelf: fullWidth ? "stretch" : "flex-start",
          background: "var(--color-surface-muted)",
          border: "1px solid var(--border-default)",
          borderRadius: "var(--radius-md)",
          padding: 3,
          gap: 3,
          minHeight: s.minH,
          opacity: disabled ? 0.6 : 1,
          ...style,
        }}
      >
        {options.map((o) => {
          const active = o.value === value;
          return (
            <button
              key={o.value}
              type="button"
              role="tab"
              aria-selected={active}
              disabled={disabled}
              onClick={() => {
                if (!disabled && onChange) onChange(o.value);
              }}
              style={{
                position: "relative",
                flex: fullWidth ? 1 : "0 0 auto",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: s.gap,
                padding: s.pad,
                border: "none",
                borderRadius: "var(--radius-sm)",
                // The lifted surface belongs to the pill below, never to the
                // button — two layers drawing it would double the shadow the
                // moment the travelling pill overlaps its destination.
                background: "transparent",
                color: active ? "var(--text-heading)" : "var(--text-muted)",
                fontFamily: "var(--font-heading)",
                fontWeight: "var(--fw-semibold)" as React.CSSProperties["fontWeight"],
                fontSize: s.fs,
                lineHeight: 1.2,
                cursor: disabled ? "not-allowed" : "pointer",
                transition: "color var(--dur-fast) var(--ease-standard)",
                whiteSpace: "nowrap",
              }}
            >
              {active ? (
                <motion.span
                  aria-hidden="true"
                  layoutId={animated ? `${layoutNamespace}-pill` : undefined}
                  // Without this the pill springs after EVERY ancestor reflow,
                  // and these controls sit inside accordion sections that
                  // animate their own height — the pill would visibly trail
                  // its own segment each time a section opened. Pinning the
                  // measurement to `value` means it moves when, and only when,
                  // the selection moves.
                  layoutDependency={value}
                  transition={PILL_SPRING}
                  style={{
                    position: "absolute",
                    inset: 0,
                    borderRadius: "var(--radius-sm)",
                    background: "var(--color-surface)",
                    boxShadow: "var(--shadow-card)",
                  }}
                />
              ) : null}
              {/* Its own stacking context above the pill: the surface is
                  painted behind the label rather than over it, without either
                  layer needing a z-index literal. */}
              <span
                style={{
                  position: "relative",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: s.gap,
                }}
              >
                {o.icon}
                {o.label}
              </span>
            </button>
          );
        })}
      </div>
    </LayoutGroup>
  );
}
