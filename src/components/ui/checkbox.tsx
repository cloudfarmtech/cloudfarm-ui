import * as React from "react";

import { cn } from "@/lib/utils";

// Branded checkbox. Checked/indeterminate fill uses Info-blue (--color-info), not primary.
export interface CheckboxProps {
  checked?: boolean;
  indeterminate?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  /**
   * Distinct from `disabled` — the control stays focusable and its
   * checked/unchecked fill stays exactly as an editable checkbox's (state
   * must stay legible), but clicking it does nothing. Mirrors `Switch`'s
   * existing `readOnly` prop.
   */
  readOnly?: boolean;
  "aria-label"?: string;
  /**
   * Box size. `md` (20) is the control's own size and the default — forms,
   * dialogs, option rows. `sm` (16) exists for DATA TABLES only, where a row is
   * a dense line of 13px text and the md box reads as the loudest thing in it.
   * The tick and the indeterminate bar scale with the
   * box, so the two sizes are one control at two scales rather than a big glyph
   * squeezed into a small square.
   *
   * There are exactly two. A screen that wants a third number is asking for a
   * design decision, not a prop.
   */
  size?: "sm" | "md";
  className?: string;
}

/** The one place either size is written down: the box, and the tick and
 * indeterminate bar scaled to it. */
const SIZE = {
  sm: { box: "size-4", tick: 10, bar: "w-1.5" },
  md: { box: "size-5", tick: 12, bar: "w-2" },
} as const;

/** The checkbox tick, drawn on a 12-unit grid and rendered at `size` px. */
export function CheckboxTick({ size = SIZE.md.tick }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none">
      <path
        d="M2.5 6.2 5 8.5 9.5 3.5"
        stroke="var(--color-on-primary)"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export const Checkbox = React.forwardRef<HTMLButtonElement, CheckboxProps>(
  (
    {
      checked = false,
      indeterminate = false,
      onCheckedChange,
      disabled,
      readOnly,
      size = "md",
      className,
      ...props
    },
    ref,
  ) => {
    const filled = checked || indeterminate;
    const dims = SIZE[size];
    return (
      <button
        ref={ref}
        type="button"
        role="checkbox"
        aria-checked={indeterminate ? "mixed" : checked}
        aria-readonly={readOnly || undefined}
        disabled={disabled}
        onClick={() => {
          if (disabled || readOnly) return;
          onCheckedChange?.(!checked);
        }}
        className={cn(
          // `align-middle` is load-bearing, not decoration. The button is
          // inline-flex, so it takes part in its line box by BASELINE — and an
          // inline-level box with no in-flow line boxes baselines on its bottom
          // margin edge, while one containing the tick's <svg> baselines on the
          // flex line instead. Checking the box therefore MOVES it by 2px in a
          // data-table row (1px above the cell centre unchecked, 1px below it
          // checked). Aligning to the middle takes the baseline out of
          // the answer, so the control sits in the same place in both states.
          // Ignored wherever the parent is a flex container (the option rows in
          // CheckRow / FormDialog / ConfirmDialog), so it only acts where the
          // baseline matters.
          "inline-flex shrink-0 items-center justify-center align-middle rounded-[var(--radius-sm)] border outline-none transition-colors",
          dims.box,
          filled
            ? "border-[var(--color-info)] bg-[var(--color-info)]"
            : "border-[var(--border-strong)] bg-card",
          "focus-visible:border-[var(--color-ring)] focus-visible:ring-[3px] focus-visible:ring-[var(--color-focus-ring)]",
          "disabled:cursor-not-allowed disabled:opacity-50",
          readOnly && "cursor-default",
          className,
        )}
        {...props}
      >
        {checked ? (
          <CheckboxTick size={dims.tick} />
        ) : indeterminate ? (
          <span
            className={cn(
              "h-0.5 rounded-[var(--radius-full)] bg-[var(--color-on-primary)]",
              dims.bar,
            )}
          />
        ) : null}
      </button>
    );
  },
);
Checkbox.displayName = "Checkbox";
