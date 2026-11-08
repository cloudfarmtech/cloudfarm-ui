import * as React from "react";

import { ReasonTooltip } from "./reason-tooltip";

import styles from "./AttributeMarker.module.css";

/**
 * AttributeMarker — the ATTRIBUTE-MARKER tier: one word beside an identity,
 * naming a binary fact about whose the record is or how the platform treats
 * it. `Managed` on a service-owned bucket; `Default` on the security group
 * Neutron creates for every project.
 *
 * Deliberately NOT `Badge`. Badge is the CHIP tier — a value on an axis the
 * row could also be sorted or filtered by, drawn at the chip padding step.
 * A marker qualifies the identity it sits next to and is always the same one
 * word, which is why it is quieter and why it never takes a column of its own
 * (a column would assert an independent sortable axis for a value that is one
 * word on a minority of rows).
 *
 * Give a `reason` whenever the word implies a cost to the operator — the
 * single word alone cannot say what it costs; the reason is both the tooltip
 * and the accessible name. Omit it only for a plain classification word with
 * nothing to explain (flavor Category, server-group Policy).
 *
 * `icon` renders an authored glyph before the label (server-group Policy is
 * the only current consumer — its mirror-chevron glyph, not a per-value hue,
 * is what tells pack from spread). Do not add an icon anywhere else without a
 * one-glyph-per-concept justification; most markers stay label-only.
 *
 * `size` selects the sm (default; list cells) or md (detail headers,
 * View-dialog rows) step. Both are the same geometry family — only padding
 * and type size move.
 */
export function AttributeMarker({
  label,
  reason,
  icon,
  size = "sm",
  className,
}: {
  /** The one word. Sentence case. */
  label: string;
  /** Why it is marked, and what follows from it — one sentence, product
   *  language. Rendered as the tooltip and the accessible name. Omit for a
   *  plain classification word with no cost to explain. */
  reason?: string;
  /** An authored glyph rendered before the label. Rare — see above. */
  icon?: React.ReactNode;
  size?: "sm" | "md";
  className?: string;
}) {
  const classes = [styles.marker, size === "md" ? styles.md : styles.sm, className]
    .filter(Boolean)
    .join(" ");
  return (
    <ReasonTooltip reason={reason}>
      {/* ReasonTooltip already supplies the sole focusable trigger span
       *  (tabIndex 0) around this element when `reason` is set — this span
       *  itself stays untabbable so a marker never carries two nested tab
       *  stops for one control. */}
      <span
        role="note"
        aria-label={reason ? `${label} — ${reason}` : undefined}
        className={classes}
      >
        {icon}
        {label}
      </span>
    </ReasonTooltip>
  );
}
