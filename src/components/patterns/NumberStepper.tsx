"use client";

import * as React from "react";

import { Glyph } from "@/components/icons";
import { cn } from "@/lib/utils";

import styles from "./FormDialog.module.css";

/** Keys that step the value: direction, and whether the step is `pageStep`. */
const STEP_KEYS: Partial<Record<string, { sign: 1 | -1; page: boolean }>> = {
  ArrowUp: { sign: 1, page: false },
  ArrowDown: { sign: -1, page: false },
  PageUp: { sign: 1, page: true },
  PageDown: { sign: -1, page: true },
};

/**
 * Numeric stepper with a floor — sizes, counts, quotas. The value is TYPED as
 * well as stepped: free typing while focused, clamped into [min,max] on
 * Enter or blur, Escape reverts, arrows step.
 */
export function NumberStepper({
  id,
  value,
  min = 0,
  max,
  step = 1,
  pageStep,
  unit,
  onChange,
  disabled,
}: {
  /** Forwarded to the inner input, so a field's `<label htmlFor>` resolves. */
  id?: string;
  value: number;
  min?: number;
  max?: number;
  /** Button/arrow-key increment. Typing is NOT restricted to multiples. */
  step?: number;
  /**
   * PageUp/PageDown increment — the WAI-ARIA APG spinbutton pattern's larger
   * jump. Defaults to 10x `step`, matching the APG's own example ratio.
   */
  pageStep?: number;
  /** Shown after the value ("GiB"). Never typed by the user. */
  unit?: string;
  /** Fires on COMMIT (Enter, blur, button, arrow) — not per keystroke. */
  onChange?: (value: number) => void;
  disabled?: boolean;
}) {
  const page = pageStep ?? step * 10;
  // `draft` is the half-typed string; null means "showing the committed value".
  // Focus is CSS (:focus-within), not state — the ring belongs to the control.
  const [draft, setDraft] = React.useState<string | null>(null);
  const clamp = (n: number) => Math.min(max ?? Infinity, Math.max(min, n));
  const set = (n: number) => {
    setDraft(null);
    if (n !== value) onChange?.(clamp(n));
  };
  const commit = () => {
    const raw = draft ?? String(value);
    const n = parseInt(raw.replace(/[^0-9]/g, ""), 10);
    const clamped = clamp(n);
    setDraft(null);
    if (!Number.isNaN(n) && clamped !== value) onChange?.(clamped);
  };
  const shown = draft ?? String(value);
  const stepFrom = draft == null ? value : (parseInt(draft, 10) || value);
  return (
    <div
      className={cn(styles.stepper, disabled && styles.stepperDisabled)}
    >
      <button
        type="button"
        aria-label="Decrease"
        disabled={disabled || value <= min}
        className={cn(styles.iconBtn, styles.stepperBtn)}
        onClick={() => set(value - step)}
      >
        <Glyph name="minus" size={14} strokeWidth={2} />
      </button>
      <span className={styles.stepperValue}>
        <input
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          className={styles.stepperInput}
          value={shown}
          disabled={disabled}
          // A text input's implicit role is textbox, which does not support the
          // aria-value* properties. spinbutton does, and is what this control is.
          role="spinbutton"
          aria-valuenow={value}
          aria-valuemin={min}
          aria-valuemax={max}
          // A raw number alone does not say what it counts. Mirroring the
          // visible unit (or, absent one, the value itself — APG's own
          // fallback for a spinbutton with no separate unit) means a screen
          // reader announces the same thing a sighted operator reads.
          aria-valuetext={unit ? `${value} ${unit}` : String(value)}
          style={{ width: `${Math.max(2, shown.length) + 1}ch` }}
          onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, ""))}
          onFocus={(e) => e.target.select()}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              // Enter must COMMIT the typed value before the form reads it, so
              // native submission is suppressed here and re-issued below —
              // letting it through unchanged would submit the previous value.
              // Suppressing it and stopping would leave Enter doing nothing:
              // the submit button is `disabled` until the commit lands, so
              // implicit submission is blocked and the dialog could not be
              // completed from the keyboard.
              e.preventDefault();
              const form = e.currentTarget.form;
              commit();
              if (!form) return;
              // Next tick: the commit's onChange has re-rendered by then, so the
              // button's `disabled` reflects the value just entered. Clicking
              // the real button (rather than `form.requestSubmit()`) keeps every
              // disabled/validity rule the dialog already enforces.
              setTimeout(() => {
                const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
                if (submit && !submit.disabled) submit.click();
              }, 0);
            } else if (e.key === "Escape") {
              setDraft(null);
            } else {
              const delta = STEP_KEYS[e.key];
              if (delta == null) return;
              e.preventDefault();
              set(stepFrom + (delta.page ? page : step) * delta.sign);
            }
          }}
        />
        {unit ? <span className={styles.stepperUnit}>{unit}</span> : null}
      </span>
      <button
        type="button"
        aria-label="Increase"
        disabled={disabled || (max != null && value >= max)}
        className={cn(styles.iconBtn, styles.stepperBtn)}
        onClick={() => set(value + step)}
      >
        <Glyph name="plus" size={14} strokeWidth={2} />
      </button>
    </div>
  );
}
