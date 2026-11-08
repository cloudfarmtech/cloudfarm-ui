import * as React from "react";

import { cn } from "@/lib/utils";

// Default border is `--border-subtle` (the hairline gray), not the shared
// `border-input`/`--color-input` alias (`--border-default`, one shade
// stronger) — an input at rest uses `--border-subtle`, distinct from Button's
// outline border which stays on `--border-default`. Select/Textarea mirror this
// for the same reason.
//
// THE FORM FIELD'S MOTION, for this primitive and for every field that
// mirrors it (Select, Textarea, the DatePicker trigger). A field animates
// colour and nothing else: `transition-[color,background-color,border-color,
// box-shadow]`.
//
// All four properties have to be named. Focus and `aria-invalid` repaint the
// border, `disabled`/`readOnly` repaint the fill; with `border-color` and
// `background-color` left out, the border snaps to `--color-ring` the instant
// focus lands while the ring underneath fades in over Tailwind's default
// 150ms — one gesture arriving on two clocks, which reads as a glitch rather
// than as focus. Tailwind's defaults for that clock are already `--dur-fast`
// (150ms) and `--ease-standard`, the same pair `dropdown`/`combobox` set by
// hand for their row hover, so no duration or easing utility is added here.
//
// Nothing else moves. A field does not scale on press the way Button does
// (`button-press.ts`) — a field is not a button — and no chevron turns on
// focus, because focus is not "open". These four fields must stay in step:
// two of them sitting in the same dialog on different clocks is the exact
// incoherence this rule exists to prevent.
interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  /** Render the value in the monospace token face (IDs, CIDRs, UUIDs, MACs). */
  mono?: boolean;
  /**
   * A numeric field whose typed string SURVIVES into React state.
   *
   * `type="number"` does not do that. The HTML value-sanitization algorithm
   * discards any string that is not a valid floating-point number, so typing
   * `abc` leaves `e.target.value === ""` — React state never sees it, the
   * "blank is valid" rule passes, the key is omitted from the payload, and the
   * backend quietly applies its own default. On an OPTIONAL numeric field that
   * is a silent data loss: the resource is created without the setting the user
   * asked for, submit stays enabled and nothing is marked.
   * A REQUIRED field is spared only because `requiredError` fires on the empty
   * string.
   *
   * `type="text"` + `inputMode="numeric"` keeps the numeric keypad on touch and
   * hands the raw string to the validator, which already owns the grammar
   * ("<label> must be a whole number"). No `pattern`: native constraint
   * validation would refuse `-1` and `1.5` in the browser's own voice instead of
   * letting the shared rule state why they are wrong. Same shape as
   * `AddRuleDialog`'s protocol/ICMP fields and `FormDialog`'s stepper.
   *
   * Callers may still pass `inputMode`/`autoComplete` to override.
   */
  numeric?: boolean;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  (
    { className, type = "text", mono = false, numeric = false, inputMode, autoComplete, ...props },
    ref,
  ) => (
    <input
      ref={ref}
      type={numeric ? "text" : type}
      inputMode={inputMode ?? (numeric ? "numeric" : undefined)}
      autoComplete={autoComplete ?? (numeric ? "off" : undefined)}
      className={cn(
        "cf-field w-full rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-card px-4 py-[var(--field-pad-y)] text-[length:var(--fs-control)] text-foreground outline-none transition-[color,background-color,border-color,box-shadow] placeholder:text-muted-foreground",
        "focus-visible:border-[var(--color-ring)] focus-visible:ring-[3px] focus-visible:ring-[var(--color-focus-ring)]",
        "disabled:cursor-default disabled:bg-[var(--color-surface-muted)] disabled:opacity-70",
        "read-only:cursor-default read-only:bg-[var(--color-surface-muted)]",
        "aria-[invalid=true]:border-destructive aria-[invalid=true]:focus-visible:ring-0",
        // Family and size, not weight. The mono input overrides no weight, so it
        // keeps the field's normal one — a heavier weight would make every id,
        // path and key read heavier than the label above it. The size steps down
        // to `--fs-control-mono` (14) because the mono face reads larger than the
        // proportional one at the same nominal size, so a UUID at 15 would sit
        // heavier than the label naming it.
        mono && "font-[family-name:var(--font-mono)] text-[length:var(--fs-control-mono)]",
        className,
      )}
      {...props}
    />
  ),
);
Input.displayName = "Input";
