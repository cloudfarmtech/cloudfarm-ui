import * as React from "react";

import { Glyph } from "@/components/icons";

import { ReasonTooltip } from "./reason-tooltip";

import styles from "./InertMarker.module.css";

// The marker for a tree node whose CONFIGURATION makes it do nothing, even though every status
// the API reports for it is healthy (an L7 policy with no enabled rules).
// Deliberately NOT a StatusCell: a status chip mirrors a state the backend
// reported, this is derived client-side from the node's own children. Sits
// at the end of the node's meta run, before the chip track.

export function InertMarker({
  label = "Not enforced",
  reason,
  size = 14,
}: {
  /** What is wrong, in two or three words. */
  label?: string;
  /** Why — one sentence, in product language. Rendered as the tooltip and the
   *  accessible name; always supply it. */
  reason?: string;
  size?: number;
}) {
  return (
    <ReasonTooltip reason={reason}>
      {/* ReasonTooltip already supplies the sole focusable trigger span
       *  (tabIndex 0) around this element when `reason` is set — this span
       *  itself stays untabbable so a marker never carries two nested tab
       *  stops for one control (matches AttributeMarker). */}
      <span
        role="note"
        aria-label={reason ? `${label} — ${reason}` : label}
        className={styles.marker}
      >
        <span aria-hidden="true" className={styles.icon}>
          <Glyph name="alert" size={size} strokeWidth={1.8} />
        </span>
        {label}
      </span>
    </ReasonTooltip>
  );
}
