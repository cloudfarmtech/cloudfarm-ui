"use client";

import * as React from "react";

import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";

import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { Glyph } from "@/components/icons";
import styles from "../resource-detail.module.css";

// The standing blocked-edit title shown for every read-only field.
const BLOCKED_TITLE = "Editing isn’t available yet";

export interface DetailFieldProps {
  label: string;
  /** Present → renders the inline Edit affordance. Key-passing callers wrap:
   *  `onEdit={() => onEdit("description")}`. */
  onEdit?: () => void;
  /** Title-suffix noun; defaults to `label` → `Edit {label}`. */
  editLabel?: string;
  /** Verbatim tooltip reason for the Edit button (for example a gate-failure reason). */
  editTitle?: string;
  /** Disables the Edit button (gate failed) without the blocked-preview title. */
  editDisabled?: boolean;
  /** Read-only preview — disables + shows the standing blocked title. */
  blocked?: boolean;
  /**
   * What this field MEANS — an info glyph beside the label carrying the
   * explanation on hover and on focus. For a term whose name does not define
   * itself (a cluster's Auto-scaling / Auto-healing toggles), never for a
   * restatement of the label.
   *
   * It rides `ReasonTooltip`, which is the product's one accessible carrier for
   * both "why is this disabled" and "what does this mean" — so the hint is
   * keyboard-reachable, which a native `title` is not.
   */
  hint?: React.ReactNode;
  /** Extra wrapper class (SecurityGroups `span4`). */
  className?: string;
  children: React.ReactNode;
}

export function DetailField({
  label,
  onEdit,
  editLabel,
  editTitle,
  editDisabled,
  blocked,
  hint,
  className,
  children,
}: DetailFieldProps) {
  const labelNode = <span className={styles.ovLabel}>{label}</span>;
  // Sits between the label and the Edit pencil when a field has both, so the
  // one affordance that DOES something stays furthest from the label text.
  const hintNode = hint ? (
    <ReasonTooltip reason={hint}>
      <span className={styles.ovLabelHint} aria-label={`About ${label}`} role="img">
        <Glyph name="info" size={13} strokeWidth={1.8} />
      </span>
    </ReasonTooltip>
  ) : null;
  // The button's own accessible name is always the plain verb phrase — never
  // the reason it's disabled (the same `Remove fixed IP {ip}` /
  // `ReasonTooltip` split as the row actions in PortsDetailClient).
  const editName = `Edit ${editLabel ?? label}`;
  // Only a genuine explanation earns the reason slot: the standing blocked
  // title, or a caller-supplied `editTitle` that actually says something
  // (a gate-failure reason). There is no auto-generated "Edit {label}"
  // fallback: it would restate `editName` and give every enabled pencil an
  // unnecessary second tab stop.
  const reason = blocked ? BLOCKED_TITLE : editTitle;
  return (
    <div
      className={cn(styles.ovField, className)}
      // A stable selector hook for the detail-page e2e journeys, for the same
      // reason SubResourceTable has `data-cell`: a test that reaches a field's
      // VALUE by walking up from its label span (`getByText(label).locator("..")`)
      // asserts how many wrappers the label sits in, which changes whenever the
      // label ROW does. Matching a hashed CSS-module class would not survive a
      // production build, so the field names itself instead.
      data-field={label}
    >
      {onEdit || hintNode ? (
        <span className={styles.ovLabelRow}>
          {labelNode}
          {hintNode}
          {/* Ghost pencil hugs the label (gap 4px) — clearly belongs to the
              field. Gated → disabled with the explanatory reason, never hidden.
              ReasonTooltip carries an accessible, keyboard-reachable tooltip —
              not a native title=, which a disabled button never exposes to
              keyboard or screen-reader users anyway — and renders no wrapper
              at all when there is nothing to explain. */}
          {onEdit ? (
            <ReasonTooltip reason={reason}>
              <IconButton
                variant="ghost"
                size="sm"
                className="h-6 w-6"
                label={editName}
                disabled={blocked || editDisabled}
                onClick={onEdit}
              >
                <Glyph name="pencil" size={15} strokeWidth={1.6} />
              </IconButton>
            </ReasonTooltip>
          ) : null}
        </span>
      ) : (
        labelNode
      )}
      <div className={styles.ovValue}>{children}</div>
    </div>
  );
}
