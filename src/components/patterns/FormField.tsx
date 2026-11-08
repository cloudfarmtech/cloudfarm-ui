"use client";

// FormField — the shared label/control/error cell for form dialogs. Pure
// presentational: the caller owns field state + validity; FormField shows label,
// required mark, and the error.
import * as React from "react";

import { cn } from "@/lib/utils";
import { Label } from "@/components/ui/label";

import styles from "./FormField.module.css";
import type { HintTone } from "./hint-tone";

export interface FormFieldProps {
  label: string;
  /** The control's id — links label + control + error for a11y. Omit for
   *  fieldset-style controls (e.g. RadioGroup) that have no single focusable
   *  id to point a `<label for>` at and carry their own aria-label instead. */
  htmlFor?: string;
  required?: boolean;
  /** Leading glyph before the label text (one glyph per concept — from
   *  `@/components/icons`). */
  icon?: React.ReactNode;
  /** Muted inline note after the label text (same line). */
  note?: string;
  /** Validation message under the control. FormField wires the control's
   *  aria-describedby/aria-invalid to it automatically (when htmlFor is set
   *  and the caller hasn't already set aria-invalid explicitly) — no per-call-
   *  site a11y wiring required. */
  error?: string;
  /** Muted helper text under the control. Renders below `children`, above `error`. */
  hint?: string;
  /** `hint`'s severity. Text-only at every tone — a field-level hint never
   *  shows an icon (see `hint-tone.ts`). @default "info" */
  tone?: HintTone;
  /** The control — <Input>/<Textarea>/<Select> whose id equals htmlFor. */
  children: React.ReactNode;
  /** Narrow compatibility shim — NOT for new call sites. Applies the
   *  create-client spacing (8px label-gap / 6px hint-gap) used by the Servers,
   *  Volumes, K8s and Load Balancers create screens. Every other consumer uses
   *  the default `--space-2` gap set by `.field` in FormField.module.css — do
   *  not set this on new call sites. */
  legacyCreateSpacing?: boolean;
}

export function FormField({
  label,
  htmlFor,
  required,
  icon,
  note,
  error,
  hint,
  tone = "info",
  children,
  legacyCreateSpacing,
}: FormFieldProps) {
  // The control's aria-invalid must be LINKED to the message below it: an id
  // on the message and an aria-describedby on the control. FormField owns
  // both the message and the id/htmlFor relationship, so it derives the ids
  // and wires the control itself rather than leaving every call site to
  // hand-roll it. Only engages when htmlFor names a real control id — the
  // fieldset/radiogroup case (no htmlFor) has no single focusable id to point
  // at and relies on its aria-label alone.
  const hintId = htmlFor && hint ? `${htmlFor}-hint` : undefined;
  const errorId = htmlFor && error ? `${htmlFor}-error` : undefined;
  const describedByIds = [hintId, errorId].filter((id): id is string => !!id);

  let control = children;
  if (htmlFor && describedByIds.length > 0 && React.isValidElement(children)) {
    const childProps = children.props as {
      "aria-describedby"?: string;
      "aria-invalid"?: boolean | "true" | "false";
    };
    const mergedDescribedBy = Array.from(
      new Set([...(childProps["aria-describedby"]?.split(/\s+/) ?? []), ...describedByIds]),
    ).join(" ");
    control = React.cloneElement(children, {
      "aria-describedby": mergedDescribedBy,
      ...(error && childProps["aria-invalid"] === undefined ? { "aria-invalid": true } : {}),
    } as React.HTMLAttributes<HTMLElement>);
  }

  return (
    <div className={legacyCreateSpacing ? `${styles.field} ${styles.legacyField}` : styles.field}>
      <Label
        className={legacyCreateSpacing ? `${styles.label} ${styles.legacyLabel}` : styles.label}
        htmlFor={htmlFor}
      >
        {icon ? <span className={styles.icon}>{icon}</span> : null}
        {label}
        {required ? <span className={styles.req}>*</span> : null}
        {note ? <span className={styles.note}>{note}</span> : null}
      </Label>
      {control}
      {hint ? (
        <div
          id={hintId}
          className={cn(
            legacyCreateSpacing ? `${styles.hint} ${styles.legacyHint}` : styles.hint,
            tone === "warning" && styles.hintWarning,
            tone === "error" && styles.hintError,
          )}
        >
          {hint}
        </div>
      ) : null}
      {error ? (
        <p
          id={errorId}
          className={legacyCreateSpacing ? `${styles.err} ${styles.legacyErr}` : styles.err}
          role="alert"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
