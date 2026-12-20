"use client";

import * as React from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { Glyph } from "@/components/icons";
import { cn } from "@/lib/utils";

import type { FormDialogField } from "./form-dialog-types";
import styles from "./FormDialog.module.css";

export const SPAN_CLASS = { 1: undefined, 2: styles.span2, 3: styles.span3 } as const;
export const HINT_TONE_CLASS = { info: undefined, warning: styles.hintWarning, error: styles.hintError } as const;

/** The control a field shows when exactly one value is legal for the
 *  choice made above it: the value itself, on the muted field surface, with
 *  the lock glyph. Never a one-option select, never a disabled input. */
function LockedValue({ field }: { field: FormDialogField }) {
  return (
    <div className={cn(styles.lockedValue, field.mono && styles.lockedValueMono)}>
      <span aria-hidden="true" className={styles.lockedValueIcon}>
        <Glyph name="lock" size={14} />
      </span>
      <span className={styles.lockedValueText}>{field.value as React.ReactNode}</span>
    </div>
  );
}

/** `control` with `describedBy` added to its `aria-describedby`, when it is
 *  the single element whose `id` is `id`; otherwise `control` unchanged. */
function describeControl(control: React.ReactNode, id: string | undefined, describedBy: string | undefined): React.ReactNode {
  if (!id || !describedBy) return control;
  if (!React.isValidElement<{ id?: string; "aria-describedby"?: string }>(control)) return control;
  if (control.props.id !== id) return control;
  const ids = new Set([...(control.props["aria-describedby"]?.split(/\s+/).filter(Boolean) ?? []), describedBy]);
  return React.cloneElement(control, { "aria-describedby": [...ids].join(" ") });
}

export function FormDialogFieldRow({ field }: { field: FormDialogField }) {
  const auto = React.useId();
  // The hint is wired to the control with aria-describedby — a sentence a
  // sighted user reads above the input has to reach a screen reader too, and a
  // bare <span> next to the control does not. A screen reader reads the
  // description of the focused element only, so the id goes on the control
  // itself whenever the control is the element `field.id` names (the label's
  // `htmlFor` target), merged with any ids the call site already set. A
  // composite control (a Fragment, a picker) keeps it on the wrapper.
  const hintId = field.hint ? `${field.id ?? auto}-hint` : undefined;
  // Memoised on the control element: when FormDialogFieldRow re-renders on its own (focus)
  // and the caller's element is unchanged, React must see the SAME element and
  // skip the input. A fresh clone would re-commit the controlled input with
  // its old value in the middle of an edit and undo it.
  const describedControl = React.useMemo(
    () => describeControl(field.control, field.id, hintId),
    [field.control, field.id, hintId],
  );
  // A field the schema forbids for the current choice is not rendered at
  // all: an impossible field is not a field, and disabling it teaches nothing.
  if (field.hidden) return null;
  // A boolean field's text sits beside the box: the Checkbox carries the
  // label, so there is no separate label row. hint/error indent 26px (18px
  // box + 8px gap) to align to the label's text column, not the box.
  // The error message carries an id derived from the field's id, so a call site
  // can point its control's `aria-describedby` at it — the same `<id>-error`
  // convention `FormField` uses. Without it the message renders beside the
  // control and nothing links the two: a screen-reader user who tabs back into
  // a marked field hears `invalid` and no reason.
  // Opt-in: a field with no `id`, or a call site that does not set
  // `aria-describedby`, gets no link. FormDialog cannot clone the
  // control the way FormField does — several fields pass a Fragment as
  // `control` — so the link is completed at the call site.
  const errorId = field.id && field.error ? `${field.id}-error` : undefined;
  if (field.check) {
    const c = field.check;
    return (
      <div className={cn(styles.field, SPAN_CLASS[field.span ?? 1])}>
        <label className={styles.checkRow}>
          <Checkbox checked={c.checked} disabled={c.disabled} onCheckedChange={c.onChange} />
          <span className={styles.checkLabel}>{c.label}</span>
        </label>
        {field.hint ? (
          <span
            className={cn(styles.hint, styles.checkIndent, field.tone && HINT_TONE_CLASS[field.tone])}
          >
            {field.hint}
          </span>
        ) : null}
        {field.error ? (
          <span id={errorId} role="alert" className={cn(styles.fieldError, styles.checkIndent)}>
            <span aria-hidden="true" className={styles.fieldErrorIcon}>
              <Glyph name="alert" size={13} strokeWidth={1.9} />
            </span>
            {field.error}
          </span>
        ) : null}
      </div>
    );
  }
  const belowControl = field.hintPlacement !== "above-control";
  // A hint below the control pulls itself 4px closer to the control with
  // `marginTop: calc(var(--space-2) * -0.5)`; the "above the control"
  // placement keeps the plain `.hint` box-model instead.
  const hintNode = field.hint ? (
    <span
      id={hintId}
      className={cn(
        styles.hint,
        belowControl && styles.hintBelowControl,
        field.tone && HINT_TONE_CLASS[field.tone],
      )}
    >
      {field.hint}
    </span>
  ) : null;
  return (
    <div className={cn(styles.field, SPAN_CLASS[field.span ?? 1])}>
      {field.label != null ? (
        <label className={styles.label} htmlFor={field.id}>
          {field.label}
          {field.required ? (
            <span aria-hidden="true" className={styles.required}>
              *
            </span>
          ) : null}
        </label>
      ) : null}
      {belowControl ? null : hintNode}
      {field.locked ? (
        <LockedValue field={field} />
      ) : (
        <div
          className={field.error ? styles.invalid : undefined}
          aria-describedby={describedControl === field.control ? hintId : undefined}
        >
          {describedControl}
        </div>
      )}
      {belowControl ? hintNode : null}
      {field.error ? (
        <span id={errorId} role="alert" className={styles.fieldError}>
          <span aria-hidden="true" className={styles.fieldErrorIcon}>
            <Glyph name="alert" size={13} strokeWidth={1.9} />
          </span>
          <span className={styles.fieldErrorText}>{field.error}</span>
        </span>
      ) : null}
    </div>
  );
}
